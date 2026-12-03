import type { Backend } from '@mokie/shared';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import type { CapturedExchange, IncomingReq, MokieRequest } from './types.ts';
import { headOf } from '../traffic/wire.ts';


/** Pick the backend for a request: host matches first, then the longest matching prefix. */
export function selectBackend(backends: Backend[], req: MokieRequest): Backend | undefined {
  const enabled = backends.filter((b) => b.enabled);
  const host = (req.headers['host'] ?? '').toLowerCase();
  const byHost = enabled.filter(
    (b) => b.matchType === 'host' && (host === b.matchValue.toLowerCase() || host.split(':')[0] === b.matchValue.toLowerCase()),
  );
  if (byHost.length) return byHost.sort((a, b) => b.priority - a.priority)[0];
  return enabled
    .filter((b) => b.matchType === 'prefix' && prefixMatches(b.matchValue, req.path))
    .sort((a, b) => b.priority - a.priority || normPrefix(b.matchValue).length - normPrefix(a.matchValue).length)[0];
}

const normPrefix = (p: string) => '/' + p.replace(/^\/+|\/+$/g, '');
function prefixMatches(prefix: string, path: string) {
  const p = normPrefix(prefix);
  return p === '/' || path === p || path.startsWith(p + '/');
}

/** Split a raw request target into path and query string ("?..." included), without any normalization. */
export function splitTarget(url: string): { path: string; search: string } {
  const i = url.indexOf('?');
  return i < 0 ? { path: url, search: '' } : { path: url.slice(0, i), search: url.slice(i) };
}

/**
 * Backend URL for a request. The request target is used exactly as received: no dot-segment resolution, no slash
 * merging, no re-encoding (`new URL()` would do all of that).
 */
export function buildTargetUrl(backend: Backend, req: Pick<MokieRequest, 'url'>): string {
  let { path, search } = splitTarget(req.url);
  if (backend.matchType === 'prefix' && backend.stripPrefix) {
    const p = normPrefix(backend.matchValue);
    if (p !== '/' && (path === p || path.startsWith(p + '/'))) path = path.slice(p.length) || '/';
  }
  return backend.baseUrl.replace(/\/+$/, '') + path + search;
}

export type ProxiedResponse = {
  status: number;
  statusMessage: string;
  /** lower-cased, for logs / scripts (no content-length) */
  headers: Record<string, string | string[]>;
  /** end-to-end headers exactly as the backend sent them: [name, value, name, value, ...] */
  rawHeaders: string[];
  body: Buffer;
  /** body with content-encoding removed */
  decoded: Buffer;
};

/** Raw header list helpers: names keep their case and order, duplicates stay separate. */
const isHopByHop = (name: string, extra: Set<string>) => HOP_BY_HOP_RAW.has(name.toLowerCase()) || extra.has(name.toLowerCase());
const HOP_BY_HOP_RAW = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

/** Headers named in `Connection: a, b` are hop-by-hop too (RFC 9110 §7.6.1). */
function connectionTokens(raw: string[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < raw.length; i += 2)
    if (raw[i].toLowerCase() === 'connection') for (const t of raw[i + 1].split(',')) if (t.trim()) out.add(t.trim().toLowerCase());
  return out;
}

function endToEnd(raw: string[]): string[] {
  const extra = connectionTokens(raw);
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 2) if (!isHopByHop(raw[i], extra)) out.push(raw[i], raw[i + 1]);
  return out;
}

/** Set a header in a raw list: the first occurrence keeps its position and name case, the others are dropped. */
export function setRaw(raw: string[], name: string, value: string): string[] {
  const n = name.toLowerCase();
  const out: string[] = [];
  let done = false;
  for (let i = 0; i < raw.length; i += 2) {
    if (raw[i].toLowerCase() !== n) out.push(raw[i], raw[i + 1]);
    else if (!done) (out.push(raw[i], value), (done = true));
  }
  if (!done) out.push(name, value);
  return out;
}

/**
 * Raw header list from name → value pairs, names kept exactly as written (`personId` stays `personId`).
 * Array values become repeated headers (e.g. several Set-Cookie); a name repeated with another case replaces the value
 * and keeps the first spelling; `skip` (lower-case) names are left out.
 */
export function rawFromEntries(entries: Iterable<[string, unknown]>, skip: readonly string[] = []): string[] {
  let raw: string[] = [];
  for (const [name, v] of entries) {
    if (v === undefined || v === null || skip.includes(name.toLowerCase())) continue;
    if (Array.isArray(v)) {
      raw = raw.filter((_, i, a) => (i % 2 === 0 ? a[i] : a[i - 1]).toLowerCase() !== name.toLowerCase());
      for (const x of v) raw.push(name, String(x));
    } else raw = setRaw(raw, name, String(v));
  }
  return raw;
}

/** Lower-cased map of a raw list (for logs, templates and lookups); repeated headers become arrays. */
export function rawToMap(raw: string[], skip: readonly string[] = ['content-length']): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (let i = 0; i < raw.length; i += 2) {
    const k = raw[i].toLowerCase();
    if (skip.includes(k)) continue;
    const cur = out[k];
    out[k] = cur === undefined ? raw[i + 1] : Array.isArray(cur) ? [...cur, raw[i + 1]] : [cur, raw[i + 1]];
  }
  return out;
}

/**
 * Headers object with the names as the backend sent them (iteration, JSON, returning it from a script keep the case),
 * read case-insensitively: `h['content-type']` and `h['Content-Type']` both work.
 */
export function caseInsensitiveHeaders(raw: string[], skip: readonly string[] = []): Record<string, string | string[]> {
  const target: Record<string, string | string[]> = {};
  const names = new Map<string, string>();
  for (let i = 0; i < raw.length; i += 2) {
    const lower = raw[i].toLowerCase();
    if (skip.includes(lower)) continue;
    const name = names.get(lower) ?? raw[i];
    names.set(lower, name);
    const cur = target[name];
    target[name] = cur === undefined ? raw[i + 1] : Array.isArray(cur) ? [...cur, raw[i + 1]] : [cur, raw[i + 1]];
  }
  const key = (p: string | symbol) => (typeof p === 'string' && !Object.hasOwn(target, p) ? names.get(p.toLowerCase()) ?? p : p);
  return new Proxy(target, {
    get: (t, p) => Reflect.get(t, key(p)),
    has: (t, p) => Reflect.has(t, key(p)),
    set: (t, p, v) => {
      if (typeof p === 'string' && !names.has(p.toLowerCase())) names.set(p.toLowerCase(), p);
      return Reflect.set(t, key(p), v);
    },
    deleteProperty: (t, p) => {
      const k = key(p);
      if (typeof p === 'string') names.delete(p.toLowerCase());
      return Reflect.deleteProperty(t, k);
    },
  });
}

/** methods Node sends without a body (and without framing headers) when none is given */
const NO_BODY_METHODS = new Set(['GET', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT']);

const getRaw = (raw: string[], name: string) => {
  const vals: string[] = [];
  for (let i = 0; i < raw.length; i += 2) if (raw[i].toLowerCase() === name) vals.push(raw[i + 1]);
  return vals.length ? vals.join(', ') : undefined;
};

/** Raw request headers: as received when available, otherwise rebuilt from the parsed object (e.g. admin "Chiama"). */
function requestRawHeaders(inReq: IncomingReq): string[] {
  if (inReq.rawHeaders?.length) return [...inReq.rawHeaders];
  const out: string[] = [];
  for (const [k, v] of Object.entries(inReq.headers)) {
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) out.push(k, x);
  }
  return out;
}

const agents = {
  http: new http.Agent({ keepAlive: true }),
  https: new https.Agent({ keepAlive: true }),
  /** backends with `insecureTls`: own pool, so a connection that skipped verification is never reused for the others */
  httpsInsecure: new https.Agent({ keepAlive: true, rejectUnauthorized: false }),
};

/** Certificate verification errors (Node/OpenSSL codes): the 502 then suggests the backend option. */
const CERT_ERRORS = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);
export const isCertError = (e: unknown) => CERT_ERRORS.has((e as { code?: string })?.code ?? '');

/**
 * Forward a request to the backend, changing nothing but `Host` (pointed at the backend) and the `X-Forwarded-*`
 * headers. Method, request target, header names/order/duplicates and body bytes go out as received; the response
 * comes back raw (status line, headers, undecoded body).
 */
export async function forward(
  backend: Backend,
  inReq: IncomingReq,
  req: MokieRequest,
  overrides?: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer },
): Promise<ProxiedResponse> {
  const target = new URL(backend.baseUrl);
  const full = overrides?.path ? backend.baseUrl.replace(/\/+$/, '') + overrides.path : buildTargetUrl(backend, req);
  // path as a raw string: everything after scheme://authority
  const pathOnBackend = full.slice(full.indexOf('/', full.indexOf('//') + 2)) || '/';

  let raw = endToEnd(requestRawHeaders(inReq));
  raw = setRaw(raw, 'Host', target.host);
  const clientHost = req.headers['host'] ?? '';
  const prevFor = getRaw(raw, 'x-forwarded-for');
  if (inReq.remoteAddress) raw = setRaw(raw, 'X-Forwarded-For', [prevFor, inReq.remoteAddress].filter(Boolean).join(', '));
  if (!getRaw(raw, 'x-forwarded-host')) raw = setRaw(raw, 'X-Forwarded-Host', clientHost);
  if (!getRaw(raw, 'x-forwarded-proto')) raw = setRaw(raw, 'X-Forwarded-Proto', req.baseUrl.startsWith('https') ? 'https' : 'http');
  for (const [k, v] of Object.entries({ ...backend.headersOverride, ...(overrides?.headers ?? {}) })) raw = setRaw(raw, k, v);

  const method = (overrides?.method ?? inReq.method).toUpperCase();
  let body = inReq.rawBody;
  if (overrides?.body !== undefined) {
    body = Buffer.isBuffer(overrides.body) ? overrides.body : Buffer.from(overrides.body);
    raw = setRaw(raw, 'Content-Length', String(body.length));
  } else if (getRaw(raw, 'content-length') === undefined && (body.length || !NO_BODY_METHODS.has(method))) {
    // the client sent it chunked, or sent no framing at all: the body is fully buffered here, so send its length.
    // Without it Node would add `Transfer-Encoding: chunked` to an empty POST/PUT/PATCH, which some backends reject.
    raw = setRaw(raw, 'Content-Length', String(body.length));
  }

  const isHttps = target.protocol === 'https:';
  // what actually goes over the wire, for the raw view of the traffic
  const captured: CapturedExchange = { url: full, requestHead: '', requestBody: body };
  inReq.exchanges?.push(captured);
  return new Promise<ProxiedResponse>((resolve, reject) => {
    const fail = (e: Error) => {
      captured.error = e.message;
      reject(e);
    };
    const r = (isHttps ? https : http).request(
      {
        protocol: target.protocol,
        hostname: target.hostname.replace(/^\[|\]$/g, ''),
        port: target.port || (isHttps ? 443 : 80),
        method,
        path: pathOnBackend,
        headers: raw,
        setHost: false,
        agent: isHttps ? (backend.insecureTls ? agents.httpsInsecure : agents.https) : agents.http,
        ...(isHttps && backend.insecureTls ? { rejectUnauthorized: false } : {}),
        insecureHTTPParser: true,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', fail);
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          captured.responseHead = headOf(`HTTP/${res.httpVersion} ${res.statusCode} ${res.statusMessage ?? ''}`.trimEnd(), res.rawHeaders);
          captured.responseBody = buf;
          const rawOut = endToEnd(res.rawHeaders);
          const headers: Record<string, string | string[]> = {};
          for (let i = 0; i < rawOut.length; i += 2) {
            const k = rawOut[i].toLowerCase();
            if (k === 'content-length') continue;
            const cur = headers[k];
            headers[k] = cur === undefined ? rawOut[i + 1] : Array.isArray(cur) ? [...cur, rawOut[i + 1]] : [cur, rawOut[i + 1]];
          }
          resolve({
            status: res.statusCode ?? 502,
            statusMessage: res.statusMessage ?? '',
            headers,
            rawHeaders: rawOut,
            body: buf,
            decoded: decode(buf, headers['content-encoding']),
          });
        });
      },
    );
    r.setTimeout(60_000, () => r.destroy(new Error('backend timeout')));
    r.on('error', fail);
    r.end(body.length ? body : undefined);
    // start line and headers exactly as Node serialized them (including what it adds itself, e.g. Connection)
    captured.requestHead = (r as unknown as { _header?: string })._header ?? '';
  });
}

function decode(buf: Buffer, enc: string | string[] | undefined): Buffer {
  const e = (Array.isArray(enc) ? enc[0] : enc ?? '').toLowerCase().trim();
  try {
    if (e === 'gzip' || e === 'x-gzip') return zlib.gunzipSync(buf);
    if (e === 'br') return zlib.brotliDecompressSync(buf);
    if (e === 'deflate') return zlib.inflateSync(buf);
    if (e === 'zstd' && 'zstdDecompressSync' in zlib) return (zlib as any).zstdDecompressSync(buf);
  } catch {
    /* fall through */
  }
  return buf;
}
