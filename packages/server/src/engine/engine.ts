import type { Mock, TrafficEntry } from '@mokie/shared';
import { randomUUID } from 'node:crypto';
import type { Repos } from '../db/repos.ts';
import type { StateStore } from '../state/store.ts';
import { itemMatches, itemsOf } from './items.ts';
import type { Bus } from '../traffic/bus.ts';
import { FLOW_PREFIX, FlowService } from '../flows/service.ts';
import { applyEffects } from './effects.ts';
import { evaluateMock, findMock, type MockEvaluation } from './matcher.ts';
import { caseInsensitiveHeaders, forward, isCertError, rawFromEntries, rawToMap, selectBackend, setRaw, type ProxiedResponse } from './proxy.ts';
import { flattenHeaders, isTextual, parseBody, toMokieRequest } from './request.ts';
import { runScript } from './sandbox.ts';
import { maskHeaders } from '../traffic/mask.ts';
import { isIgnoredPath } from '../traffic/ignore.ts';
import { buildWire } from '../traffic/wire.ts';
import { render, type TemplateContext } from './template.ts';
import type { IncomingReq, MokieRequest, OutgoingRes } from './types.ts';

const PASS = Symbol('pass');
const firstHeader = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** objects merged field by field, anything else replaced; "$remove" deletes the field */
export function deepMerge(a: unknown, b: unknown): unknown {
  if (b === '$remove') return undefined;
  if (!isPlainObject(a) || !isPlainObject(b)) return stripRemove(b);
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const m = deepMerge(a[k], v);
    if (m === undefined) delete out[k];
    else out[k] = m;
  }
  return out;
}
const stripRemove = (v: unknown): unknown =>
  isPlainObject(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '$remove').map(([k, x]) => [k, stripRemove(x)])) : v;
/**
 * A response built by Mokie (mock or script): header names go out exactly as written (`personId`, not `personid`),
 * so it is sent as a raw header list like proxied responses. Content-Length always matches the body; framing headers
 * and Content-Encoding (the body is never encoded) are not taken from the mock.
 */
function generated(status: number, headers: [string, unknown][], body: Buffer): Omit<OutgoingRes, 'source'> {
  let raw = rawFromEntries(headers, ['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'keep-alive']);
  if (!raw.some((h, i) => i % 2 === 0 && h.toLowerCase() === 'content-type')) raw.push('Content-Type', 'application/octet-stream');
  raw = setRaw(raw, 'Content-Length', String(body.length));
  return { status, headers: rawToMap(raw), rawHeaders: raw, body, sendDate: true };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Engine {
  readonly flows: FlowService;

  constructor(
    private repos: Repos,
    private state: StateStore,
    private bus: Bus,
  ) {
    this.flows = new FlowService(repos, state);
  }

  /** Build the template / script context for a request. */
  makeContext(req: MokieRequest, dryRun = false): TemplateContext {
    const ids = new Map<string, string>();
    const ctx: TemplateContext = {
      req,
      params: req.params,
      query: req.query,
      headers: req.headers,
      cookies: req.cookies,
      body: req.body,
      state: this.state.all(),
      vars: {},
    };
    Object.defineProperty(ctx, '__runtime', {
      enumerable: false,
      value: {
        flowUrl: (slug: string, c: Record<string, unknown>) =>
          dryRun ? `${req.baseUrl}/__mokie/p/<dry-run:${slug}>` : this.flows.createSession(slug, c, req.baseUrl).url,
        // stable per-request ids: {{id 'order'}} returns the same uuid in effects and response
        id: (name: string) => ids.get(name) ?? (ids.set(name, randomUUID()), ids.get(name)!),
      },
    });
    return ctx;
  }

  /**
   * Entry point for every request hitting the proxy port. `send` writes the response and returns the head it put on
   * the wire (start line + headers): the traffic entry is recorded after it, so the raw view shows what really went out.
   */
  async handle(inReq: IncomingReq, send?: (res: OutgoingRes) => { head: string; body: Buffer } | undefined): Promise<OutgoingRes> {
    const started = performance.now();
    const settings = this.repos.getSettings();
    inReq.exchanges = [];
    const req = toMokieRequest(inReq, settings.publicUrl);
    let res: OutgoingRes;
    try {
      if (req.path.startsWith('/__mokie/')) res = await this.handleInternal(req);
      else res = await this.dispatch(inReq, req);
    } catch (e) {
      res = {
        // 400 for errors caused by the request itself (e.g. a reserved segment in a templated state path)
        status: (e as { statusCode?: number }).statusCode === 400 ? 400 : 500,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ mokieError: (e as Error).message })),
        source: 'error',
        note: (e as Error).message,
      };
    }
    const ms = performance.now() - started;
    const sent = send?.(res);
    if (!isIgnoredPath(req.path, settings.ignoredPaths)) {
      this.record(inReq, req, res, sent, ms, settings.trafficRetention, settings.maxBodyBytes, settings.maskHeaders);
    }
    return res;
  }

  private async dispatch(inReq: IncomingReq, req: MokieRequest): Promise<OutgoingRes> {
    const ev = findMock(this.repos.activeMocks(), req, this.state.all(), (r) => this.makeContext(r));
    if (ev) {
      const out = await this.respondWithMock(ev, inReq, { ...req, params: ev.params });
      if (out !== PASS) return out;
    }
    return this.passthrough(inReq, req);
  }

  async passthrough(inReq: IncomingReq, req: MokieRequest, note = ''): Promise<OutgoingRes> {
    const backend = selectBackend(this.repos.listBackends(), req);
    if (!backend) {
      const s = this.repos.getSettings();
      const status = s.noBackendFallback === 'badGateway' ? 502 : 404;
      return {
        status,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ mokie: 'nessun mock attivo e nessun backend configurato per questo path', path: req.path })),
        source: 'fallback',
        note: note || 'no mock, no backend',
      };
    }
    try {
      const r = await forward(backend, inReq, req);
      return {
        status: r.status,
        statusMessage: r.statusMessage,
        headers: r.headers,
        rawHeaders: r.rawHeaders,
        body: r.body,
        logBody: r.decoded,
        source: 'proxy',
        backendId: backend.id,
        note,
      };
    } catch (e) {
      return {
        status: 502,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(
          JSON.stringify({
            mokie: 'backend non raggiungibile',
            backend: backend.baseUrl,
            error: (e as Error).message,
            ...(isCertError(e) && !backend.insecureTls
              ? { hint: `certificato del backend non verificabile: se è un ambiente di test con un certificato self-signed, attiva "Ignora gli errori del certificato TLS" sul backend "${backend.name}"` }
              : {}),
          }),
        ),
        source: 'error',
        backendId: backend.id,
        note: `backend error: ${(e as Error).message}`,
      };
    }
  }

  private async respondWithMock(ev: MockEvaluation, inReq: IncomingReq, req: MokieRequest): Promise<OutgoingRes | typeof PASS> {
    const mock = ev.mock;
    const ctx = this.makeContext(req);
    const base = { source: 'mock' as const, mockId: mock.id };

    // enrich mode: call the backend first, its response is available to script, effects and templates as `backend`
    let upstream: { res: ProxiedResponse; backendId: number; original: string } | undefined;
    if (mock.mode === 'enrich') {
      const backend = selectBackend(this.repos.listBackends(), req);
      const fail = (msg: string): OutgoingRes => ({
        status: 502,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ mokie: msg, mock: mock.name })),
        source: 'error',
        mockId: mock.id,
        backendId: backend?.id ?? null,
        note: `${mock.name}: ${msg}`,
      });
      if (!backend) return fail('modalità arricchimento: nessun backend configurato per questo path');
      let res: ProxiedResponse;
      try {
        res = await forward(backend, inReq, req);
      } catch (e) {
        return fail(`backend non raggiungibile: ${(e as Error).message}`);
      }
      if (mock.enrich.skipOnError && res.status >= 400) {
        return {
          status: res.status,
          statusMessage: res.statusMessage,
          headers: res.headers,
          rawHeaders: res.rawHeaders,
          body: res.body,
          logBody: res.decoded,
          source: 'proxy',
          mockId: mock.id,
          backendId: backend.id,
          note: `${mock.name}: arricchimento saltato (backend ${res.status})`,
        };
      }
      const body = parseBody(res.decoded, firstHeader(res.headers['content-type']));
      ctx.backend = { status: res.status, headers: flattenHeaders(res.headers), body };
      upstream = { res, backendId: backend.id, original: JSON.stringify(body ?? null) };
    }

    let scripted: unknown;
    if (mock.script.trim()) {
      scripted = await runScript(mock.script, this.scriptScope(mock, inReq, req, ctx));
      if (scripted === PASS) return PASS;
    }

    applyEffects(mock.effects, this.state, ctx);
    ctx.state = this.state.all();

    let out: OutgoingRes;
    if (scripted !== undefined && scripted !== null && typeof scripted === 'object') {
      out = { ...this.fromScriptResult(scripted as Record<string, unknown>), ...base, backendId: upstream?.backendId ?? null };
    } else if (upstream) {
      out = { ...this.enrichResponse(mock, ctx, upstream.res, upstream.original), ...base, backendId: upstream.backendId };
    } else {
      const spec = mock.response;
      const headers = Object.entries(spec.headers ?? {}).map(([k, v]): [string, string] => [k, render(v, ctx)]);
      out = { ...generated(spec.status, headers, Buffer.from(render(spec.body ?? '', ctx))), ...base };
    }
    if (mock.response.delayMs) await sleep(mock.response.delayMs);
    out.note = out.note ? `${mock.name}: ${out.note}` : mock.name;
    return out;
  }

  /**
   * Build the enriched response: backend status line and headers (case and order kept) plus the mock's headers,
   * body merged with (or replaced by) the mock body. Content-Encoding is dropped since the body is sent decoded.
   */
  private enrichResponse(mock: Mock, ctx: TemplateContext, res: ProxiedResponse, original: string): Omit<OutgoingRes, 'source'> {
    const spec = mock.response;
    const view = ctx.backend as { body: unknown };
    const rendered = render(spec.body ?? '', ctx);
    let body: Buffer;
    let note = '';
    if (mock.enrich.bodyMode === 'template') body = Buffer.from(rendered);
    else {
      let current = view.body;
      if (rendered.trim()) {
        let patch: unknown;
        try {
          patch = JSON.parse(rendered);
        } catch (e) {
          throw new Error(`body del mock non è JSON valido: ${(e as Error).message}`);
        }
        if (current !== null && typeof current === 'object') current = deepMerge(current, patch);
        else note = 'risposta del backend non JSON: body lasciato invariato';
      }
      // untouched → the backend's bytes as they were (keeps its formatting)
      if (JSON.stringify(current ?? null) === original) body = res.decoded;
      else body = Buffer.from(typeof current === 'string' ? current : JSON.stringify(current));
    }

    let raw = res.rawHeaders;
    const drop = (name: string) => (raw = raw.filter((_, i, a) => (i % 2 === 0 ? a[i] : a[i - 1]).toLowerCase() !== name));
    drop('content-encoding');
    drop('content-length');
    for (const [k, v] of Object.entries(spec.headers ?? {})) {
      const value = render(v, ctx);
      if (value === '') drop(k.toLowerCase());
      else raw = setRaw(raw, k, value);
    }
    raw = setRaw(raw, 'Content-Length', String(body.length));
    const headers = rawToMap(raw);
    const keep = mock.enrich.keepStatus;
    return {
      status: keep ? res.status : spec.status,
      statusMessage: keep ? res.statusMessage : undefined,
      headers,
      rawHeaders: raw,
      body,
      note,
    };
  }

  private fromScriptResult(r: Record<string, unknown>): Omit<OutgoingRes, 'source'> {
    const headers = Object.entries((r.headers as Record<string, unknown>) ?? {});
    let body: Buffer;
    if (r.body === undefined || r.body === null) body = Buffer.alloc(0);
    else if (typeof r.body === 'string') body = Buffer.from(r.body);
    else if (Buffer.isBuffer(r.body)) body = r.body;
    else {
      body = Buffer.from(JSON.stringify(r.body));
      if (!headers.some(([k]) => k.toLowerCase() === 'content-type')) headers.push(['Content-Type', 'application/json']);
    }
    return generated(Number(r.status) || 200, headers, body);
  }

  /** API exposed to mock scripts. */
  private scriptScope(mock: Mock, inReq: IncomingReq, req: MokieRequest, ctx: TemplateContext) {
    const state = this.state;
    const logs: unknown[][] = [];
    return {
      req,
      params: req.params,
      query: req.query,
      headers: req.headers,
      body: req.body,
      cookies: req.cookies,
      vars: ctx.vars,
      /** enrich mode: the backend response ({status, headers, body}); change backend.body and return nothing to enrich it */
      backend: ctx.backend,
      state: {
        get: (p = '') => state.get(p),
        set: (p: string, v: unknown) => state.set(p, v),
        merge: (p: string, v: unknown) => state.merge(p, v),
        incr: (p: string, by = 1) => state.incr(p, by),
        push: (p: string, v: unknown) => state.push(p, v),
        remove: (p: string) => state.remove(p),
        /** remove the elements matching criteria, e.g. state.pull('payments.CF1', { titleid: '123' }) */
        pull: (p: string, criteria: unknown) => state.pull(p, criteria),
        /** merge patch into the matching elements, e.g. state.update('payments.CF1', { titleid: '123' }, { status: 'PAID' }) */
        update: (p: string, criteria: unknown, patch: unknown) => state.updateWhere(p, criteria, patch),
        /** first matching element / all matching elements */
        find: (p: string, criteria: unknown) => itemsOf(state.get(p)).find((x) => itemMatches(x, criteria)),
        filter: (p: string, criteria: unknown) => itemsOf(state.get(p)).filter((x) => itemMatches(x, criteria)),
        all: () => state.all(),
      },
      flow: {
        url: (slug: string, c: Record<string, unknown> = {}) => this.flows.createSession(slug, c, req.baseUrl).url,
        create: (slug: string, c: Record<string, unknown> = {}) => this.flows.createSession(slug, c, req.baseUrl),
      },
      template: (t: string) => render(t, { ...ctx, state: state.all() }),
      respond: (status: number | Record<string, unknown>, body?: unknown, headers?: Record<string, string>) =>
        typeof status === 'object' ? status : { status, body, headers },
      /** Forward to the backend (optionally overriding method/path/headers/body) and get the decoded response. */
      forward: async (o: { method?: string; path?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
        const backend = selectBackend(this.repos.listBackends(), req);
        if (!backend) throw new Error('nessun backend configurato per questo path');
        const body = o.body === undefined ? undefined : typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
        const r = await forward(backend, inReq, req, { ...o, body });
        const text = r.decoded.toString('utf8');
        let parsed: unknown = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* text */
        }
        // names as the backend sent them (returning this response keeps them), readable in any case
        const headers = caseInsensitiveHeaders(r.rawHeaders, ['content-encoding', 'content-length']);
        return { status: r.status, headers, body: parsed };
      },
      /** Give up on this mock and let the request go to the backend. */
      pass: () => PASS,
      sleep,
      uuid: () => randomUUID(),
      log: (...a: unknown[]) => logs.push(a),
      console: { log: (...a: unknown[]) => console.log(`[mock ${mock.id}]`, ...a) },
    };
  }

  private async handleInternal(req: MokieRequest): Promise<OutgoingRes> {
    const toOut = (r: { status: number; headers: Record<string, string>; body: string; note: string }): OutgoingRes => ({
      status: r.status,
      headers: r.headers,
      body: Buffer.from(r.body),
      source: 'flow',
      note: r.note,
    });
    if (req.path.startsWith(FLOW_PREFIX)) {
      const rest = req.path.slice(FLOW_PREFIX.length).split('/').map(decodeURIComponent);
      const [token, kind, ctaId] = rest;
      if (rest.length === 1 && req.method === 'GET') return toOut(await this.flows.show(token, req.query));
      if (kind === 'cta' && ctaId && (req.method === 'POST' || req.method === 'GET')) return toOut(await this.flows.choose(token, ctaId));
    }
    if (req.path === '/__mokie/health') {
      return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('{"ok":true}'), source: 'flow' };
    }
    return { status: 404, headers: { 'content-type': 'text/plain' }, body: Buffer.from('mokie: not found'), source: 'flow' };
  }

  /** Dry-run: explain how each mock evaluates against a sample request (no side effects). */
  explain(inReq: IncomingReq) {
    const req = toMokieRequest(inReq, this.repos.getSettings().publicUrl);
    const state = this.state.all();
    const noFlow = (r: MokieRequest) => this.makeContext(r, true);
    const active = new Set(this.repos.activeMocks().map((m) => m.id));
    const evaluations = this.repos.listMocks().map((m) => ({ active: active.has(m.id), ...evaluateMock(m, req, state, noFlow) }));
    const winner = evaluations.find((e) => e.active && e.matched);
    const backend = selectBackend(this.repos.listBackends(), req);
    return {
      request: { method: req.method, path: req.path, query: req.query, params: winner?.params ?? {} },
      winner: winner ? { id: winner.mock.id, name: winner.mock.name } : null,
      backend: backend ? { id: backend.id, name: backend.name, baseUrl: backend.baseUrl } : null,
      evaluations: evaluations.map((e) => ({
        mockId: e.mock.id,
        name: e.mock.name,
        active: e.active,
        methodOk: e.methodOk,
        pathOk: e.pathOk,
        matched: e.matched,
        params: e.params,
        conditions: e.conditions,
      })),
    };
  }

  private record(
    inReq: IncomingReq,
    req: MokieRequest,
    res: OutgoingRes,
    sent: { head: string; body: Buffer } | undefined,
    ms: number,
    retention: number,
    maxBody: number,
    masked: string[],
  ) {
    const resHeaders = maskHeaders(flattenHeaders(res.headers), masked);
    const entry: Omit<TrafficEntry, 'id' | 'wire'> = {
      ts: new Date().toISOString(),
      method: req.method,
      url: req.url,
      path: req.path,
      reqHeaders: maskHeaders(req.headers, masked),
      reqBody: bodyForLog(req.rawBody ? Buffer.from(req.rawBody) : Buffer.alloc(0), req.headers['content-type'], maxBody),
      status: res.status,
      resHeaders,
      resBody: bodyForLog(res.logBody ?? res.body, resHeaders['content-type'], maxBody),
      durationMs: Math.round(ms),
      source: res.source,
      mockId: res.mockId ?? null,
      backendId: res.backendId ?? null,
      note: res.note ?? '',
    };
    try {
      const wire = buildWire(inReq, inReq.exchanges ?? [], sent, { masked, maxBody, reqBody: entry.reqBody, resBody: entry.resBody });
      const saved = this.repos.insertTraffic({ ...entry, wire }, retention);
      const { reqHeaders, reqBody, resHeaders: _rh, resBody, wire: _w, ...summary } = saved;
      this.bus.emit('traffic', summary);
    } catch (e) {
      console.error('mokie: failed to record traffic', e);
    }
  }
}

function bodyForLog(buf: Buffer, contentType: string | undefined, max: number): string {
  if (!buf.length) return '';
  if (!isTextual(contentType)) return `[binary ${buf.length} bytes${contentType ? `, ${contentType}` : ''}]`;
  const s = buf.subarray(0, max).toString('utf8');
  return buf.length > max ? `${s}\n…[troncato, ${buf.length} bytes totali]` : s;
}
