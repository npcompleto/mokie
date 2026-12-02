import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMokie, type Mokie } from '../src/app.ts';
import { caseInsensitiveHeaders, rawFromEntries } from '../src/engine/proxy.ts';

/**
 * Header names must reach clients and backends exactly as written: `personId` stays `personId`.
 * Checked on the wire (rawHeaders), since parsed headers are always lower-cased by Node.
 */

let dir: string;
let backend: http.Server;
let backendRaw: string[] = [];
let m: Mokie;
let port: number;

type Wire = { status: number; raw: string[]; body: string };
function request(path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, method, headers: { Host: 'mokie.test', ...headers }, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, raw: res.rawHeaders, body }));
    });
    r.on('error', reject);
    r.end();
  });
}
/** header names on the wire, plus value lookup by exact name */
const names = (raw: string[]) => raw.filter((_, i) => i % 2 === 0);
const value = (raw: string[], name: string) => raw[raw.indexOf(name) + 1];

const admin = (method: string, url: string, payload?: unknown) =>
  m.app.inject({ method: method as any, url, payload: payload as any, headers: { host: 'localhost' } });
const mock = async (body: Record<string, unknown>) => {
  const r = await admin('POST', '/_admin/api/mocks', { method: 'ANY', ...body });
  expect(r.statusCode, r.body).toBe(200);
};

beforeAll(async () => {
  backend = http.createServer((req, res) => {
    backendRaw = req.rawHeaders;
    res.writeHead(200, ['personId', 'b-1', 'Content-Type', 'application/json', 'X-Request-ID', 'rid']);
    res.end(JSON.stringify({ from: 'backend' }));
  });
  await new Promise<void>((r) => backend.listen(0, '127.0.0.1', r));
  const bport = (backend.address() as { port: number }).port;

  dir = mkdtempSync(join(tmpdir(), 'mokie-header-case-'));
  m = await createMokie({ port: 0, host: '127.0.0.1', dbPath: join(dir, 't.db'), uiDir: '/nonexistent', publicUrl: '' });
  await m.app.listen({ port: 0, host: '127.0.0.1' });
  port = (m.app.server.address() as { port: number }).port;
  expect((await admin('POST', '/_admin/api/backends', { name: 'b', baseUrl: `http://127.0.0.1:${bport}`, matchValue: '/' })).statusCode).toBe(200);

  await mock({
    name: 'replace',
    pathPattern: '/mock',
    response: { status: 201, headers: { personId: '{{query.id}}', 'X-Trace-ID': 'abc', 'Content-Type': 'application/json' }, body: '{"ok":true}' },
  });
  await mock({ name: 'no content type', pathPattern: '/raw', response: { headers: { personId: '1' }, body: 'x' } });
  await mock({ name: 'enrich', pathPattern: '/enrich', mode: 'enrich', response: { headers: { accountId: 'a-9' }, body: '{"extra":1}' } });
  await mock({ name: 'script', pathPattern: '/script', script: `return { status: 200, headers: { personId: 's-1', 'Set-Cookie': ['a=1', 'b=2'] }, body: { ok: 1 } };` });
  await mock({
    name: 'script forward',
    pathPattern: '/script-forward',
    script: `const r = await forward();\nr.headers['Seen-Lower'] = r.headers['personid'];\nreturn r;`,
  });
});

afterAll(async () => {
  await m.close();
  await new Promise((r) => backend.close(r));
  rmSync(dir, { recursive: true, force: true });
});

describe('header names keep their case on the wire', () => {
  it('mock response', async () => {
    const r = await request('/mock?id=42');
    expect(r.status).toBe(201);
    expect(names(r.raw)).toEqual(expect.arrayContaining(['personId', 'X-Trace-ID', 'Content-Type', 'Content-Length', 'Date']));
    expect(names(r.raw)).not.toContain('personid');
    expect(value(r.raw, 'personId')).toBe('42');
    expect(value(r.raw, 'Content-Length')).toBe(String(Buffer.byteLength('{"ok":true}')));
    expect(r.body).toBe('{"ok":true}');
  });

  it('mock response without Content-Type keeps the previous default, HEAD has no body', async () => {
    const r = await request('/raw');
    expect(value(r.raw, 'personId')).toBe('1');
    expect(value(r.raw, 'Content-Type')).toBe('application/octet-stream');
    const head = await request('/raw', {}, 'HEAD');
    expect(value(head.raw, 'Content-Length')).toBe('1');
    expect(head.body).toBe('');
  });

  it('passthrough: client → backend and backend → client', async () => {
    const r = await request('/pass', { personId: 'c-1' });
    expect(names(backendRaw)).toContain('personId');
    expect(names(r.raw)).toEqual(expect.arrayContaining(['personId', 'X-Request-ID']));
  });

  it('enrich: backend headers and mock headers', async () => {
    const r = await request('/enrich', { personId: 'c-2' });
    expect(names(backendRaw)).toContain('personId');
    expect(names(r.raw)).toEqual(expect.arrayContaining(['personId', 'accountId', 'X-Request-ID']));
    expect(JSON.parse(r.body)).toEqual({ from: 'backend', extra: 1 });
  });

  it('script response, with repeated headers from arrays', async () => {
    const r = await request('/script');
    expect(value(r.raw, 'personId')).toBe('s-1');
    expect(r.raw.filter((_, i) => i % 2 === 1 && (r.raw[i - 1] === 'Set-Cookie'))).toEqual(['a=1', 'b=2']);
    expect(value(r.raw, 'Content-Type')).toBe('application/json');
  });

  it('script forward(): returning the backend response keeps its names, lookups work in any case', async () => {
    const r = await request('/script-forward');
    expect(value(r.raw, 'personId')).toBe('b-1');
    expect(value(r.raw, 'Seen-Lower')).toBe('b-1');
    expect(names(r.raw)).toContain('X-Request-ID');
  });

  it('admin "Chiama": request headers as typed, response headers as received', async () => {
    const r = await admin('POST', '/_admin/api/mocks/call', { url: '/pass', headers: { personId: 'ui-1' } });
    expect(names(backendRaw)).toContain('personId');
    expect(backendRaw[backendRaw.indexOf('personId') + 1]).toBe('ui-1');
    expect(r.json().headers).toMatchObject({ personId: 'b-1', 'X-Request-ID': 'rid' });
    expect(r.json().body).toBe('{"from":"backend"}');
  });

  it('traffic log still uses lower-case names (filters, masking, "Crea mock")', async () => {
    await request('/mock?id=7');
    const list = (await admin('GET', '/_admin/api/traffic?limit=1')).json();
    const entry = (await admin('GET', `/_admin/api/traffic/${(list.items ?? list)[0].id}`)).json();
    expect(entry.resHeaders.personid).toBe('7');
  });
});

describe('header helpers', () => {
  it('rawFromEntries keeps names, replaces case-insensitive duplicates, expands arrays, skips names', () => {
    expect(rawFromEntries([['personId', 1], ['PERSONID', 2], ['Set-Cookie', ['a', 'b']], ['Content-Length', 9]], ['content-length'])).toEqual([
      'personId', '2', 'Set-Cookie', 'a', 'Set-Cookie', 'b',
    ]);
  });

  it('caseInsensitiveHeaders keeps names for iteration and JSON, reads in any case', () => {
    const h = caseInsensitiveHeaders(['personId', '1', 'Set-Cookie', 'a', 'set-cookie', 'b', 'Content-Length', '3'], ['content-length']);
    expect(Object.keys(h)).toEqual(['personId', 'Set-Cookie']);
    expect(h.personid).toBe('1');
    expect('PERSONID' in h).toBe(true);
    expect(h['set-cookie']).toEqual(['a', 'b']);
    expect(JSON.parse(JSON.stringify(h))).toEqual({ personId: '1', 'Set-Cookie': ['a', 'b'] });
    h['personid'] = '2';
    expect(Object.keys(h)).toEqual(['personId', 'Set-Cookie']);
    delete h.PersonId;
    expect(Object.keys(h)).toEqual(['Set-Cookie']);
  });
});
