import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMokie, type Mokie } from '../src/app.ts';
import { deepMerge } from '../src/engine/engine.ts';

/** backend answering with raw headers (case preserved) */
const PRODUCT = { id: 1, name: 'Widget', price: 10, nested: { a: 1, b: 2 }, tags: ['x'], debug: 'secret' };
let backend: http.Server;
let m: Mokie;
let port: number;
let dir: string;

beforeAll(async () => {
  backend = http.createServer((req, res) => {
    const url = req.url ?? '';
    const json = (status: string, body: unknown, extra: string[] = []) => {
      const buf = Buffer.from(JSON.stringify(body));
      const [code, ...reason] = status.split(' ');
      res.writeHead(Number(code), reason.join(' '), ['Content-Type', 'application/json', 'X-Backend-Case', 'Kept', 'Set-Cookie', 'a=1', 'Set-Cookie', 'b=2', ...extra, 'Content-Length', String(buf.length)]);
      res.end(buf);
    };
    if (url.startsWith('/products')) return json('201 Created Custom', PRODUCT, ['X-Remove-Me', 'yes']);
    if (url.startsWith('/list')) return json('200 OK', { items: [{ id: 1 }, { id: 2 }] });
    if (url.startsWith('/fail')) return json('500 Internal Server Error', { error: 'boom' });
    if (url.startsWith('/gzip')) {
      const buf = zlib.gzipSync(JSON.stringify({ zipped: true }));
      res.writeHead(200, ['Content-Type', 'application/json', 'Content-Encoding', 'gzip', 'Content-Length', String(buf.length)]);
      return res.end(buf);
    }
    if (url.startsWith('/text')) {
      res.writeHead(200, ['Content-Type', 'text/plain', 'Content-Length', '5']);
      return res.end('hello');
    }
    json('200 OK', { untouched: true });
  });
  await new Promise<void>((r) => backend.listen(0, '127.0.0.1', r));
  const bport = (backend.address() as AddressInfo).port;

  dir = mkdtempSync(join(tmpdir(), 'mokie-enrich-'));
  m = await createMokie({ port: 0, host: '127.0.0.1', dbPath: join(dir, 'e.db'), uiDir: '/nonexistent', publicUrl: '' });
  await api('POST', '/backends', { name: 'b', baseUrl: `http://127.0.0.1:${bport}`, matchValue: '/' });
  await m.app.listen({ port: 0, host: '127.0.0.1' });
  port = (m.app.server.address() as AddressInfo).port;
});

afterAll(async () => {
  await m.close();
  await new Promise((r) => backend.close(r));
  rmSync(dir, { recursive: true, force: true });
});

async function api(method: string, url: string, payload?: unknown) {
  const r = await m.app.inject({ method: method as any, url: `/_admin/api${url}`, payload: payload as any });
  if (r.statusCode >= 400) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
  return r.json();
}
const enrichMock = (o: Record<string, unknown>) =>
  api('POST', '/mocks', { name: 'enrich', method: 'GET', mode: 'enrich', response: { status: 200, headers: {}, body: '' }, ...o });

/** real HTTP request: returns status line parts, raw headers and parsed body */
function get(path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; reason: string; raw: string[]; headers: http.IncomingHttpHeaders; text: string; json: () => any }>(
    (resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path, headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString();
            resolve({ status: res.statusCode!, reason: res.statusMessage!, raw: res.rawHeaders, headers: res.headers, text, json: () => JSON.parse(text) });
          });
        })
        .on('error', reject);
    },
  );
}

describe('deepMerge', () => {
  it('merges objects, replaces arrays and values, "$remove" deletes', () => {
    expect(deepMerge({ a: 1, n: { x: 1, y: 2 }, l: [1, 2], d: 1 }, { b: 2, n: { y: 3, z: { k: 1, gone: '$remove' } }, l: [3], d: '$remove' })).toEqual({
      a: 1,
      b: 2,
      n: { x: 1, y: 3, z: { k: 1 } },
      l: [3],
    });
  });
});

describe('enrich mode', () => {
  it('merges the mock JSON into the backend response, keeping status line and headers', async () => {
    await enrichMock({
      pathPattern: '/products/:id',
      response: {
        status: 200,
        headers: { 'X-Mocked': 'by {{params.id}}', 'X-Remove-Me': '' },
        body: '{"label":"{{backend.body.name}} per {{headers.personid}}","nested":{"b":3,"c":{{add backend.body.price 5}}},"tags":["y"],"debug":"$remove"}',
      },
    });
    const r = await get('/products/1', { personid: 'CF1' });
    expect(r.status).toBe(201);
    expect(r.reason).toBe('Created Custom');
    expect(r.json()).toEqual({ id: 1, name: 'Widget', price: 10, nested: { a: 1, b: 3, c: 15 }, tags: ['y'], label: 'Widget per CF1' });
    // backend headers keep their case and duplicates; mock headers added; emptied header removed
    expect(r.raw).toContain('X-Backend-Case');
    expect(r.headers['set-cookie']).toEqual(['a=1', 'b=2']);
    expect(r.raw).toContain('X-Mocked');
    expect(r.headers['x-mocked']).toBe('by 1');
    expect(r.headers['x-remove-me']).toBeUndefined();
    expect(Number(r.headers['content-length'])).toBe(Buffer.byteLength(r.text));

    const t = (await api('GET', '/traffic?limit=1'))[0];
    expect(t).toMatchObject({ source: 'mock', path: '/products/1', status: 201 });
    expect(t.mockId).not.toBeNull();
    expect(t.backendId).not.toBeNull();
  });

  it('template mode replaces the body using backend data', async () => {
    await enrichMock({
      pathPattern: '/list',
      enrich: { bodyMode: 'template' },
      response: { status: 200, headers: {}, body: '{"count": {{length backend.body.items}}, "data": {{json backend.body.items}} }' },
    });
    expect((await get('/list')).json()).toEqual({ count: 2, data: [{ id: 1 }, { id: 2 }] });
  });

  it('can use its own status instead of the backend one', async () => {
    await enrichMock({ pathPattern: '/products/:id', priority: 10, conditions: [{ source: 'query', key: 'own', operator: 'exists' }], enrich: { keepStatus: false }, response: { status: 299, headers: {}, body: '' } });
    const r = await get('/products/2?own=1');
    expect(r.status).toBe(299);
    expect(r.json()).toEqual(PRODUCT); // empty mock body → backend body untouched
  });

  it('errors from the backend pass through untouched by default (no effects)', async () => {
    const mk = await enrichMock({
      pathPattern: '/fail',
      effects: [{ op: 'incr', path: 'enrichedErrors' }],
      response: { status: 200, headers: { 'X-Mocked': '1' }, body: '{"enriched":true}' },
    });
    const r = await get('/fail');
    expect(r.status).toBe(500);
    expect(r.json()).toEqual({ error: 'boom' });
    expect(r.headers['x-mocked']).toBeUndefined();
    expect((await api('GET', '/state')).enrichedErrors).toBeUndefined();
    expect((await api('GET', '/traffic?limit=1'))[0].note).toMatch(/arricchimento saltato/);

    await api('PUT', `/mocks/${mk.id}`, { ...mk, enrich: { ...mk.enrich, skipOnError: false } });
    const r2 = await get('/fail');
    expect(r2.status).toBe(500);
    expect(r2.json()).toEqual({ error: 'boom', enriched: true });
    expect((await api('GET', '/state')).enrichedErrors).toBe(1);
  });

  it('decodes compressed backend responses before merging', async () => {
    await enrichMock({ pathPattern: '/gzip', response: { status: 200, headers: {}, body: '{"more":1}' } });
    const r = await get('/gzip');
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.json()).toEqual({ zipped: true, more: 1 });
  });

  it('leaves non-JSON bodies unchanged in merge mode', async () => {
    await enrichMock({ pathPattern: '/text', response: { status: 200, headers: { 'X-Mocked': '1' }, body: '{"a":1}' } });
    const r = await get('/text');
    expect(r.text).toBe('hello');
    expect(r.headers['x-mocked']).toBe('1');
    expect((await api('GET', '/traffic?limit=1'))[0].note).toMatch(/non JSON/);
  });

  it('a mock body that is not valid JSON is an error in merge mode', async () => {
    await enrichMock({ pathPattern: '/badjson', response: { status: 200, headers: {}, body: '{"a": {{backend.body.untouched}}' } });
    const r = await get('/badjson');
    expect(r.status).toBe(500);
    expect(r.json().mokieError).toMatch(/non è JSON valido/);
  });

  it('effects and scripts see the backend response', async () => {
    await enrichMock({
      pathPattern: '/scripted',
      effects: [{ op: 'set', path: 'lastBackend', value: '{{json backend.body}}' }],
      script: `backend.body.fromScript = state.incr('enrichCount');\nbackend.body.untouched = undefined;`,
      response: { status: 200, headers: {}, body: '{"merged":true}' },
    });
    const r = await get('/scripted');
    expect(r.json()).toEqual({ fromScript: 1, merged: true });
    expect((await api('GET', '/state')).lastBackend).toEqual({ fromScript: 1 });
  });

  it('when conditions do not match, the request is a plain passthrough', async () => {
    await enrichMock({ pathPattern: '/cond', conditions: [{ source: 'header', key: 'x-enrich', operator: 'equals', value: 'yes' }], response: { status: 200, headers: {}, body: '{"e":1}' } });
    expect((await get('/cond')).json()).toEqual({ untouched: true });
    expect((await get('/cond', { 'x-enrich': 'yes' })).json()).toEqual({ untouched: true, e: 1 });
  });

  it('mode is persisted and exported', async () => {
    const bundle = await api('GET', '/export');
    const mk = bundle.mocks.find((x: { pathPattern: string }) => x.pathPattern === '/list');
    expect(mk).toMatchObject({ mode: 'enrich', enrich: { bodyMode: 'template', keepStatus: true, skipOnError: true } });
  });

  it('answers 502 when no backend is configured', async () => {
    const [b] = await api('GET', '/backends');
    await api('PUT', `/backends/${b.id}`, { ...b, enabled: false });
    const r = await get('/products/1');
    expect(r.status).toBe(502);
    expect(r.json().mokie).toMatch(/nessun backend/);
    await api('PUT', `/backends/${b.id}`, { ...b, enabled: true });
  });
});
