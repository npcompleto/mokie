import type { HeaderChange, TrafficWire, WireMessage } from '@mokie/shared';
import type { CapturedExchange, IncomingReq } from '../engine/types.ts';
import { isTextual } from '../engine/request.ts';
import { maskValue } from './mask.ts';

/**
 * Raw view of the traffic: the messages exactly as they went over the wire, plus what Mokie changed between what it
 * received and what it sent. Differences are computed on the real values; only what is stored is masked/truncated.
 */

type Head = { start: string; raw: string[] };

/** Split "START\r\nName: value\r\n...\r\n\r\n" into the start line and a raw [name, value, ...] list. */
export function parseHead(head: string): Head {
  const lines = head.replace(/(\r\n)+$/, '').split('\r\n');
  const raw: string[] = [];
  for (const line of lines.slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) raw.push(line.slice(0, i), line.slice(i + 1).trim());
  }
  return { start: lines[0] ?? '', raw };
}

export const headOf = (start: string, raw: string[]) => {
  let s = start + '\r\n';
  for (let i = 0; i < raw.length; i += 2) s += `${raw[i]}: ${raw[i + 1]}\r\n`;
  return s + '\r\n';
};

const lowerSet = (names: readonly string[]) => new Set(names.map((n) => n.toLowerCase()));
const maskOne = (masked: Set<string>, name: string, value: string) => (masked.has(name.toLowerCase()) ? maskValue(name.toLowerCase(), value) : value);

/** Head for display: "\n" line ends, masked values; names, order and spacing of everything else untouched. */
function displayHead(head: string, masked: Set<string>): string {
  const lines = head.replace(/(\r\n)+$/, '').split('\r\n');
  return lines
    .map((line, n) => {
      if (n === 0) return line;
      const i = line.indexOf(':');
      if (i <= 0 || !masked.has(line.slice(0, i).trim().toLowerCase())) return line;
      const value = line.slice(i + 1);
      const lead = value.match(/^\s*/)![0];
      return line.slice(0, i + 1) + lead + maskValue(line.slice(0, i).trim().toLowerCase(), value.trim());
    })
    .join('\n');
}

const get = (raw: string[], name: string) => {
  const v: string[] = [];
  for (let i = 0; i < raw.length; i += 2) if (raw[i].toLowerCase() === name) v.push(raw[i + 1]);
  return v.length ? v.join(', ') : undefined;
};

/** Body as text when it is readable as is (textual, not compressed), otherwise a note: never decoded or re-encoded. */
function bodyText(buf: Buffer, raw: string[], max: number): { text: string; note?: string } {
  if (!buf.length) return { text: '' };
  const enc = get(raw, 'content-encoding');
  const type = get(raw, 'content-type');
  if (enc && enc.toLowerCase() !== 'identity') return { text: '', note: `${buf.length} bytes codificati (${enc}): il contenuto decodificato è nella vista normale` };
  if (!isTextual(type)) return { text: '', note: `${buf.length} bytes binari${type ? ` (${type})` : ''}` };
  const s = buf.subarray(0, max).toString('utf8');
  return buf.length > max ? { text: s, note: `troncato a ${max} bytes su ${buf.length} (limite "dimensione massima body" nelle Impostazioni)` } : { text: s };
}

type Ctx = { masked: Set<string>; max: number; reqBody: string; resBody: string };

function message(head: string, body: Buffer, c: Ctx): WireMessage {
  const { raw } = parseHead(head);
  const { text, note } = bodyText(body, raw, c.max);
  const m: WireMessage = { head: displayHead(head, c.masked), bytes: body.length };
  if (note) m.note = note;
  // the same text is already stored as the entry's body: don't store it twice
  if (text && text === c.reqBody) m.bodyRef = 'req';
  else if (text && text === c.resBody) m.bodyRef = 'res';
  else if (text) m.body = text;
  return m;
}

/** Header differences between two raw lists: added, removed, value changed, name spelled differently. */
export function diffHeaders(from: string[], to: string[], maskedNames: readonly string[] = []): HeaderChange[] {
  const masked = lowerSet(maskedNames);
  const group = (raw: string[]) => {
    const g = new Map<string, { name: string; values: string[] }>();
    for (let i = 0; i < raw.length; i += 2) {
      const k = raw[i].toLowerCase();
      const cur = g.get(k) ?? { name: raw[i], values: [] };
      cur.values.push(raw[i + 1]);
      g.set(k, cur);
    }
    return g;
  };
  const a = group(from);
  const b = group(to);
  const show = (name: string, values: string[]) => values.map((v) => maskOne(masked, name, v)).join(', ');
  const out: HeaderChange[] = [];
  for (const [k, x] of a) {
    const y = b.get(k);
    if (!y) out.push({ kind: 'removed', name: x.name, from: show(x.name, x.values) });
    else {
      if (x.name !== y.name) out.push({ kind: 'renamed', name: y.name, from: x.name, to: y.name });
      if (x.values.join('\0') !== y.values.join('\0')) out.push({ kind: 'changed', name: y.name, from: show(x.name, x.values), to: show(y.name, y.values) });
    }
  }
  for (const [k, y] of b) if (!a.has(k)) out.push({ kind: 'added', name: y.name, to: show(y.name, y.values) });
  return out;
}

export function clientRequestHead(inReq: IncomingReq): string {
  const raw = inReq.rawHeaders?.length
    ? inReq.rawHeaders
    : Object.entries(inReq.headers).flatMap(([k, v]) => (v === undefined ? [] : (Array.isArray(v) ? v : [v]).flatMap((x) => [k, x])));
  return headOf(`${inReq.method} ${inReq.url} HTTP/${inReq.httpVersion ?? '1.1'}`, raw);
}

/** Build the stored raw view of one request. */
export function buildWire(
  inReq: IncomingReq,
  exchanges: CapturedExchange[],
  response: { head: string; body: Buffer } | undefined,
  opts: { masked: readonly string[]; maxBody: number; reqBody: string; resBody: string },
): TrafficWire {
  const c: Ctx = { masked: lowerSet(opts.masked), max: opts.maxBody, reqBody: opts.reqBody, resBody: opts.resBody };
  const clientHead = clientRequestHead(inReq);
  const clientRaw = parseHead(clientHead).raw;
  const wire: TrafficWire = {
    clientRequest: message(clientHead, inReq.rawBody, c),
    exchanges: exchanges.map((x) => ({
      url: x.url,
      request: message(x.requestHead, x.requestBody, c),
      requestChanges: diffHeaders(clientRaw, parseHead(x.requestHead).raw, opts.masked),
      requestBodyChanged: !x.requestBody.equals(inReq.rawBody),
      ...(x.responseHead !== undefined ? { response: message(x.responseHead, x.responseBody ?? Buffer.alloc(0), c) } : {}),
      ...(x.error ? { error: x.error } : {}),
    })),
  };
  if (response) {
    wire.clientResponse = message(response.head, response.body, c);
    const last = exchanges.at(-1);
    if (last?.responseHead !== undefined) {
      wire.responseChanges = diffHeaders(parseHead(last.responseHead).raw, parseHead(response.head).raw, opts.masked);
      wire.responseBodyChanged = !(last.responseBody ?? Buffer.alloc(0)).equals(response.body);
    }
  }
  return wire;
}
