import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMokie, type Mokie } from '../src/app.ts';

/** Admin API, engine edge cases, flow sessions, live events and the static UI. */
let backend: http.Server;
let backendUrl: string;
let m: Mokie;
let dir: string;

beforeAll(async () => {
  backend = http.createServer((req, res) => {
    if (req.url?.startsWith('/bin')) {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    }
    if (req.url?.startsWith('/big')) {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('x'.repeat(3000));
    }
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'identity' });
    res.end(JSON.stringify({ from: 'backend', url: req.url }));
  });
  await new Promise<void>((r) => backend.listen(0, '127.0.0.1', r));
  backendUrl = `http://127.0.0.1:${(backend.address() as AddressInfo).port}`;

  dir = mkdtempSync(join(tmpdir(), 'mokie-admin-'));
  const uiDir = join(dir, 'ui');
  mkdirSync(join(uiDir, 'assets'), { recursive: true });
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><title>Mokie UI</title>');
  writeFileSync(join(uiDir, 'assets', 'app.js'), 'console.log(1)');
  m = await createMokie({ port: 8080, host: '127.0.0.1', dbPath: join(dir, 'a.db'), uiDir, publicUrl: '' });
});

afterAll(async () => {
  await m.close();
  await new Promise((r) => backend.close(r));
  rmSync(dir, { recursive: true, force: true });
});

const raw = (method: string, url: string, payload?: unknown) => m.app.inject({ method: method as any, url: `/_admin/api${url}`, payload: payload as any });
async function api(method: string, url: string, payload?: unknown) {
  const r = await raw(method, url, payload);
  if (r.statusCode >= 400) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
  return r.json();
}
const hit = (method: string, url: string, o: { payload?: unknown; headers?: Record<string, string> } = {}) =>
  m.app.inject({ method: method as any, url, payload: o.payload as any, headers: { host: 'mokie.test', ...o.headers } });
const lastTraffic = async () => (await api('GET', '/traffic?limit=1'))[0];

describe('static admin UI', () => {
  it('serves files, falls back to index.html for routes, 404 for missing assets and API', async () => {
    const page = await m.app.inject({ url: '/_admin/' });
    expect(page.body).toContain('Mokie UI');
    expect((await m.app.inject({ url: '/_admin/assets/app.js' })).body).toBe('console.log(1)');
    expect((await m.app.inject({ url: '/_admin/mocks/12' })).body).toContain('Mokie UI');
    const asset = await m.app.inject({ url: '/_admin/assets/missing.js?v=1' });
    expect(asset.statusCode).toBe(404);
    expect(asset.body).toBe('not found');
    const apiMissing = await m.app.inject({ url: '/_admin/api/nope' });
    expect(apiMissing.statusCode).toBe(404);
    expect(apiMissing.json()).toEqual({ error: 'not found' });
  });
});

describe('fallback without a backend', () => {
  it('answers 404 by default and 502 when configured', async () => {
    const r = await hit('GET', '/nothing');
    expect(r.statusCode).toBe(404);
    expect(r.json().mokie).toMatch(/nessun backend/);
    expect((await lastTraffic()).source).toBe('fallback');

    await api('PUT', '/settings', { noBackendFallback: 'badGateway' });
    expect((await hit('GET', '/nothing')).statusCode).toBe(502);
    await api('PUT', '/settings', { noBackendFallback: 'notFound' });
  });
});

describe('settings', () => {
  it('reads, updates and validates', async () => {
    expect(await api('GET', '/settings')).toMatchObject({ publicUrl: '', trafficRetention: 5000 });
    expect(await api('PUT', '/settings', { trafficRetention: 100 })).toMatchObject({ trafficRetention: 100 });
    const bad = await raw('PUT', '/settings', { maxBodyBytes: 10 });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'Dati non validi', details: [expect.objectContaining({ path: ['maxBodyBytes'] })] });
  });
});

describe('backends', () => {
  it('CRUD, 404 on unknown ids, 400 on invalid ids', async () => {
    const b = await api('POST', '/backends', { name: 'tmp', baseUrl: 'http://127.0.0.1:1', matchValue: '/down' });
    expect(await api('PUT', `/backends/${b.id}`, { ...b, name: 'down' })).toMatchObject({ name: 'down' });
    expect((await raw('PUT', '/backends/9999', { ...b })).statusCode).toBe(404);
    expect((await raw('PUT', '/backends/abc', { ...b })).statusCode).toBe(400);
    expect((await raw('POST', '/backends', { name: 'x', baseUrl: 'not a url' })).statusCode).toBe(400);

    // unreachable backend → 502 with the error
    const r = await hit('GET', '/down/x');
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ mokie: 'backend non raggiungibile', backend: 'http://127.0.0.1:1' });
    expect(await lastTraffic()).toMatchObject({ source: 'error', backendId: b.id });

    await api('DELETE', `/backends/${b.id}`);
    expect((await api('GET', '/backends')).some((x: { id: number }) => x.id === b.id)).toBe(false);
  });

  it('a real backend for the rest of the suite', async () => {
    await api('POST', '/backends', { name: 'main', baseUrl: backendUrl, matchValue: '/' });
    expect((await hit('GET', '/hello')).json()).toEqual({ from: 'backend', url: '/hello' });
  });
});

describe('collections and mocks', () => {
  it('collection CRUD; mocks of a disabled collection are inactive', async () => {
    const c = await api('POST', '/collections', { name: 'scenario' });
    await api('POST', '/mocks', { name: 'in collection', pathPattern: '/col', collectionId: c.id, response: { status: 200, body: 'mocked' } });
    expect((await hit('GET', '/col')).body).toBe('mocked');
    await api('PUT', `/collections/${c.id}`, { ...c, enabled: false });
    expect((await hit('GET', '/col')).json()).toMatchObject({ from: 'backend' });
    expect((await raw('PUT', '/collections/9999', { name: 'x' })).statusCode).toBe(404);
    await api('DELETE', `/collections/${c.id}`);
    expect((await api('GET', '/collections')).find((x: { id: number }) => x.id === c.id)).toBeUndefined();
  });

  it('validates templates, scripts and path regexes', async () => {
    const r = await raw('POST', '/mocks', { name: 'bad', pathPattern: '^/(', script: 'return (', response: { body: '{{#if x}}' } });
    expect(r.statusCode).toBe(400);
    const { details } = r.json();
    expect(details).toHaveLength(3);
    expect(details[0]).toMatch(/^Template risposta/);
    expect(details[1]).toMatch(/^Script/);
    expect(details[2]).toMatch(/^Path regex/);
    expect((await raw('POST', '/mocks', { name: '' })).statusCode).toBe(400);
  });

  it('get, enable/disable, duplicate, delete', async () => {
    const mk = await api('POST', '/mocks', { name: 'toggle', pathPattern: '/toggle', response: { status: 200, body: 'on' } });
    expect(await api('GET', `/mocks/${mk.id}`)).toMatchObject({ name: 'toggle' });
    expect((await raw('GET', '/mocks/9999')).json()).toEqual({ error: 'Mock non trovata' });

    expect(await api('PATCH', `/mocks/${mk.id}/enabled`, { enabled: false })).toMatchObject({ enabled: false });
    expect((await hit('GET', '/toggle')).json()).toMatchObject({ from: 'backend' });
    await api('PATCH', `/mocks/${mk.id}/enabled`, { enabled: true });
    expect((await hit('GET', '/toggle')).body).toBe('on');
    expect((await raw('PATCH', '/mocks/9999/enabled', { enabled: true })).statusCode).toBe(404);

    const copy = await api('POST', `/mocks/${mk.id}/duplicate`);
    expect(copy).toMatchObject({ name: 'toggle (copia)', pathPattern: '/toggle' });
    expect(copy.id).not.toBe(mk.id);
    await api('DELETE', `/mocks/${mk.id}`);
    await api('DELETE', `/mocks/${copy.id}`);
    expect((await hit('GET', '/toggle')).json()).toMatchObject({ from: 'backend' });
    expect((await raw('PUT', '/mocks/9999', { name: 'x', pathPattern: '/x' })).statusCode).toBe(404);
  });

  it('response delay and header templates', async () => {
    await api('POST', '/mocks', {
      name: 'slow',
      pathPattern: '/slow/:id',
      response: { status: 202, delayMs: 60, headers: { 'X-Id': '{{params.id}}' }, body: '{"id":"{{params.id}}"}' },
    });
    const t0 = Date.now();
    const r = await hit('GET', '/slow/5');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(55);
    expect(r.statusCode).toBe(202);
    expect(r.headers['x-id']).toBe('5');
    expect(r.json()).toEqual({ id: '5' });
  });

  it('explain reports every evaluation and the backend', async () => {
    const r = await api('POST', '/mocks/explain', { url: '/slow/1' });
    expect(r.winner).toMatchObject({ name: 'slow' });
    expect(r.backend).toMatchObject({ name: 'main' });
    expect(r.request.params).toEqual({ id: '1' });
    // its collection was deleted: the mock is active again (no collection) but the path does not match
    expect(r.evaluations.find((e: { name: string }) => e.name === 'in collection')).toMatchObject({ active: true, pathOk: false, matched: false });
    const none = await api('POST', '/mocks/explain', { url: '/zzz' });
    expect(none.winner).toBeNull();
  });

  it('"Chiama" reports binary bodies as a placeholder and passes headers through', async () => {
    const r = await api('POST', '/mocks/call', { url: '/bin', headers: { 'X-Upper': 'A' } });
    expect(r).toMatchObject({ status: 200, source: 'proxy', body: '[binary 4 bytes]', mockId: null });
    expect((await raw('POST', '/mocks/call', { url: 'no-slash' })).statusCode).toBe(400);
  });
});

describe('scripts', () => {
  it('can use the whole script API', async () => {
    await api('POST', '/flow-pages', { slug: 'scripted', title: 'S', ctas: [{ id: 'ok', label: 'OK' }] });
    await api('POST', '/mocks', {
      name: 'api tour',
      method: 'POST',
      pathPattern: '/tour/:id',
      script: `
        state.set('tour', { id: params.id });
        state.merge('tour', { q: query.q, h: headers['x-h'], c: cookies.c, b: body.n });
        state.push('tour.list', 1);
        state.push('tour.list', 2);
        state.remove('tour.list');
        log('hello', 1);
        console.log('from script');
        const url = flow.url('scripted', { a: 1 });
        const s = flow.create('scripted');
        return respond({ status: 201, headers: { 'X-Tpl': template('{{params.id}}-{{state.tour.q}}'), 'Content-Length': '1' },
          body: { tour: state.get('tour'), all: Object.keys(state.all()).includes('tour'), url, token: s.token, uuid: uuid(), vars } });
      `,
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const r = await hit('POST', '/tour/7?q=x', { payload: { n: 3 }, headers: { 'x-h': 'H', cookie: 'c=C' } });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[mock \d+\]$/), 'from script');
    log.mockRestore();
    expect(r.statusCode).toBe(201);
    expect(r.headers['content-type']).toBe('application/json');
    expect(r.headers['x-tpl']).toBe('7-x');
    const b = r.json();
    expect(b.tour).toEqual({ id: '7', q: 'x', h: 'H', c: 'C', b: 3 });
    expect(b.all).toBe(true);
    expect(b.url).toMatch(/^http:\/\/mokie\.test\/__mokie\/p\//);
    expect(b.token).toBeTruthy();
    expect(b.uuid).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('respond(status, body, headers), string and empty bodies', async () => {
    await api('POST', '/mocks', {
      name: 'variants',
      pathPattern: '/variants',
      script: `if (query.k === 'text') return respond(418, 'teapot', { 'Content-Type': 'text/plain' });
               if (query.k === 'empty') return respond(204);
               return { body: [1] };`,
    });
    const t = await hit('GET', '/variants?k=text');
    expect([t.statusCode, t.body, t.headers['content-type']]).toEqual([418, 'teapot', 'text/plain']);
    const e = await hit('GET', '/variants?k=empty');
    expect([e.statusCode, e.body]).toEqual([204, '']);
    const d = await hit('GET', '/variants');
    expect([d.statusCode, d.json()]).toEqual([200, [1]]);
  });

  it('forward can change method, path and body; content-encoding is dropped', async () => {
    await api('POST', '/mocks', {
      name: 'fwd',
      pathPattern: '/fwd',
      script: `const r = await forward({ path: '/other', body: { a: 1 } }); return { status: 200, headers: r.headers, body: { got: r.body, ce: r.headers['content-encoding'] ?? null } };`,
    });
    expect((await hit('GET', '/fwd')).json()).toEqual({ got: { from: 'backend', url: '/other' }, ce: null });
  });

  it('a script returning nothing falls back to the declared response', async () => {
    await api('POST', '/mocks', { name: 'noreturn', pathPattern: '/noreturn', script: `state.incr('noreturn')`, response: { status: 200, body: '{{state.noreturn}}' } });
    expect((await hit('GET', '/noreturn')).body).toBe('1');
  });

  it('errors in scripts become a 500 recorded as error', async () => {
    await api('POST', '/mocks', { name: 'boom', pathPattern: '/boom', script: `throw new Error('kaput')` });
    const r = await hit('GET', '/boom');
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ mokieError: expect.stringContaining('kaput') });
    expect(await lastTraffic()).toMatchObject({ source: 'error', path: '/boom' });
  });
});

describe('state API', () => {
  it('replace, set and delete keys, reset, validation', async () => {
    expect(await api('PUT', '/state', { a: 1, b: { c: 2 } })).toEqual({ a: 1, b: { c: 2 } });
    expect((await raw('PUT', '/state', [1])).statusCode).toBe(400);
    expect(await api('PUT', '/state/key', { path: 'b.d', value: [1] })).toEqual({ a: 1, b: { c: 2, d: [1] } });
    expect(await api('DELETE', '/state/key?path=b.c')).toEqual({ a: 1, b: { d: [1] } });
    expect((await raw('DELETE', '/state/key')).statusCode).toBe(400);
    expect(await api('DELETE', '/state')).toEqual({});
    expect(await api('GET', '/state')).toEqual({});
  });

  it('snapshots', async () => {
    await api('PUT', '/state', { v: 1 });
    const { id } = await api('POST', '/state/snapshots', { name: 'uno' });
    await api('PUT', '/state', { v: 2 });
    expect(await api('GET', '/state/snapshots')).toEqual([expect.objectContaining({ id, name: 'uno' })]);
    expect(await api('POST', `/state/snapshots/${id}/restore`)).toEqual({ v: 1 });
    expect((await raw('POST', '/state/snapshots/9999/restore')).statusCode).toBe(404);
    await api('DELETE', `/state/snapshots/${id}`);
    expect(await api('GET', '/state/snapshots')).toEqual([]);
  });
});

describe('flow pages and sessions', () => {
  let pageId: number;
  const pathOf = (url: string) => new URL(url).pathname;
  const session = async (context: Record<string, unknown> = {}) => (await api('POST', `/flow-pages/${pageId}/sessions`, { context })).url as string;

  it('CRUD and duplicates', async () => {
    const p = await api('POST', '/flow-pages', {
      slug: 'checkout',
      title: 'Checkout',
      ctas: [
        { id: 'ok', label: 'OK', redirectParams: { status: 'OK', empty: '' }, effects: [{ op: 'set', path: 'checkout', value: '{{ctx.orderId}}' }] },
        { id: 'slow', label: 'Slow', delayMs: 30 },
      ],
    });
    pageId = p.id;
    expect(await api('PUT', `/flow-pages/${p.id}`, { ...p, title: 'Pagamento' })).toMatchObject({ title: 'Pagamento' });
    expect((await raw('PUT', '/flow-pages/9999', { slug: 'x', title: 'x' })).statusCode).toBe(404);
    const dup = await raw('POST', '/flow-pages', { slug: 'checkout', title: 'again' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe('Valore duplicato');
    expect((await raw('POST', '/flow-pages', { slug: 'no spaces', title: 'x' })).statusCode).toBe(400);
  });

  it('test sessions use the public URL when set', async () => {
    expect(await session()).toMatch(/^http:\/\/localhost:80\/__mokie\/p\//);
    await api('PUT', '/settings', { publicUrl: 'https://mock.example/' });
    expect(await session()).toMatch(/^https:\/\/mock\.example\/__mokie\/p\//);
    await api('PUT', '/settings', { publicUrl: '' });
    expect((await raw('POST', '/flow-pages/9999/sessions', {})).statusCode).toBe(404);
  });

  it('renders the page, redirects with params, applies effects', async () => {
    const url = await session({ redirectUrl: 'http://shop.test/back', orderId: 'A1' });
    const page = await hit('GET', pathOf(url));
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Pagamento');
    const click = await hit('GET', `${pathOf(url)}/cta/ok`);
    expect(click.statusCode).toBe(303);
    expect(click.headers.location).toBe('http://shop.test/back?status=OK');
    expect((await api('GET', '/state')).checkout).toBe('A1');
    expect((await hit('GET', pathOf(url))).statusCode).toBe(409);
  });

  it('error pages: unknown session, unknown CTA, missing or invalid redirect, expired, deleted page', async () => {
    expect((await hit('GET', '/__mokie/p/nope')).statusCode).toBe(404);

    const u1 = await session({ redirectUrl: 'http://shop.test/' });
    const bad = await hit('POST', `${pathOf(u1)}/cta/missing`);
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('Azione non valida');

    const u2 = await session();
    const noRedirect = await hit('POST', `${pathOf(u2)}/cta/slow`);
    expect(noRedirect.statusCode).toBe(200);
    expect(noRedirect.body).toContain('Nessun redirect URL');

    const u3 = await session({ redirectUrl: 'not a url' });
    expect((await hit('POST', `${pathOf(u3)}/cta/ok`)).body).toContain('Redirect URL non valido');

    const u4 = await session({ redirectUrl: 'http://shop.test/' });
    const token = pathOf(u4).split('/').pop()!;
    m.repos.db.prepare('UPDATE flow_sessions SET created_at = ? WHERE token = ?').run('2000-01-01T00:00:00.000Z', token);
    expect((await hit('GET', pathOf(u4))).statusCode).toBe(410);
    expect((await hit('GET', pathOf(u4))).statusCode).toBe(410); // stays expired
    expect((await api('GET', '/flow-sessions')).find((s: { token: string }) => s.token === token).status).toBe('expired');

    const u5 = await session();
    await api('DELETE', `/flow-pages/${pageId}`);
    const gone = await hit('GET', pathOf(u5));
    expect(gone.statusCode).toBe(404);
    expect(gone.body).toContain('Pagina non trovata');

    await api('DELETE', '/flow-sessions');
    expect(await api('GET', '/flow-sessions')).toEqual([]);
  });

  it('internal paths: health, unknown, wrong method', async () => {
    expect((await hit('GET', '/__mokie/health')).json()).toEqual({ ok: true });
    expect((await hit('GET', '/__mokie/other')).statusCode).toBe(404);
    expect((await hit('DELETE', '/__mokie/p/tok/cta/ok')).statusCode).toBe(404);
  });
});

describe('traffic log', () => {
  it('filters, details, binary and truncated bodies, clear', async () => {
    await api('PUT', '/settings', { maxBodyBytes: 1024 });
    await hit('GET', '/bin');
    expect((await api('GET', `/traffic/${(await lastTraffic()).id}`)).resBody).toBe('[binary 4 bytes, image/png]');
    await hit('POST', '/big', { payload: 'y'.repeat(2000), headers: { 'content-type': 'text/plain' } });
    const big = await api('GET', `/traffic/${(await lastTraffic()).id}`);
    expect(big.reqBody).toMatch(/…\[troncato, 2000 bytes totali\]$/);
    expect(big.resBody).toMatch(/…\[troncato, 3000 bytes totali\]$/);
    await api('PUT', '/settings', { maxBodyBytes: 256 * 1024 });

    const all = await api('GET', '/traffic');
    const proxied = await api('GET', '/traffic?source=proxy');
    expect(proxied.length).toBeGreaterThan(0);
    expect(proxied.every((t: { source: string }) => t.source === 'proxy')).toBe(true);
    const older = await api('GET', `/traffic?beforeId=${all[0].id}&limit=2`);
    expect(older).toHaveLength(2);
    expect(older[0].id).toBeLessThan(all[0].id);
    expect((await raw('GET', '/traffic?limit=0')).statusCode).toBe(400);
    expect((await raw('GET', '/traffic/999999')).statusCode).toBe(404);
    expect((await raw('POST', '/traffic/999999/to-mock')).statusCode).toBe(404);

    await api('DELETE', '/traffic');
    expect(await api('GET', '/traffic')).toEqual([]);
  });

  it('retention prunes old entries (checked every 50 requests)', async () => {
    await api('PUT', '/settings', { trafficRetention: 3 });
    for (let i = 0; i < 50; i++) await hit('GET', `/r${i}`);
    const t = (await api('GET', '/traffic?limit=1000')).map((x: { path: string }) => x.path);
    expect(t.length).toBeLessThan(50);
    expect(t.slice(0, 3)).toEqual(['/r49', '/r48', '/r47']);
    await api('PUT', '/settings', { trafficRetention: 5000 });
  });
});

describe('live events (SSE)', () => {
  it('streams traffic, state and config changes until the client disconnects', async () => {
    await m.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (m.app.server.address() as AddressInfo).port;
    let text = '';
    const req = http.get({ host: '127.0.0.1', port, path: '/_admin/api/events' });
    const res = await new Promise<http.IncomingMessage>((r) => req.on('response', r));
    expect(res.headers['content-type']).toBe('text/event-stream');
    res.on('data', (c) => (text += c));
    const waitFor = async (s: string) => {
      for (let i = 0; i < 100 && !text.includes(s); i++) await new Promise((r) => setTimeout(r, 10));
      expect(text).toContain(s);
    };
    await waitFor(': connected');
    await api('PUT', '/state/key', { path: 'sse', value: 1 });
    await waitFor('event: state\ndata: ["sse"]');
    await api('POST', '/collections', { name: 'sse' });
    await waitFor('event: config\ndata: "collections"');
    await hit('GET', '/sse-traffic');
    await waitFor('"path":"/sse-traffic"');

    const before = m.bus.listenerCount('traffic');
    req.destroy();
    for (let i = 0; i < 100 && m.bus.listenerCount('traffic') === before; i++) await new Promise((r) => setTimeout(r, 10));
    expect(m.bus.listenerCount('traffic')).toBe(before - 1);
  });
});

describe('datasets', () => {
  it('deletes a dataset and 404s on unknown ones', async () => {
    const d = await api('POST', '/datasets', { name: 'tmp-ds', target: 'tmpDs', data: [1] });
    await api('DELETE', `/datasets/${d.id}`);
    expect((await api('GET', '/datasets')).some((x: { id: number }) => x.id === d.id)).toBe(false);
    expect((await raw('POST', `/datasets/${d.id}/load`)).statusCode).toBe(404);
    expect((await raw('PUT', `/datasets/${d.id}`, { name: 'x', target: 'x' })).statusCode).toBe(404);
  });
});

describe('import / export', () => {
  it('exports with state and imports in replace mode', async () => {
    await api('PUT', '/state', { exported: true });
    const col = await api('POST', '/collections', { name: 'exp-col' });
    await api('POST', '/mocks', { name: 'exp', pathPattern: '/exp', collectionId: col.id });
    await api('POST', '/flow-pages', { slug: 'exp-page', title: 'Old' });
    const bundle = await api('GET', '/export?state=1');
    expect(bundle.state).toEqual({ exported: true });
    expect(bundle.mocks.find((x: { name: string }) => x.name === 'exp').collection).toBe('exp-col');
    expect((await api('GET', '/export')).state).toBeUndefined();

    // merge import: existing flow page (same slug) is updated, existing collection reused
    const page = bundle.flowPages.find((p: { slug: string }) => p.slug === 'exp-page');
    page.title = 'New';
    await api('POST', '/import', { ...bundle, mocks: [], backends: [], datasets: [], state: undefined });
    const pages = await api('GET', '/flow-pages');
    expect(pages.filter((p: { slug: string }) => p.slug === 'exp-page')).toEqual([expect.objectContaining({ title: 'New' })]);
    expect((await api('GET', '/collections')).filter((c: { name: string }) => c.name === 'exp-col')).toHaveLength(1);

    const res = await api('POST', '/import?mode=replace', {
      version: 1,
      backends: [{ name: 'only', baseUrl: backendUrl }],
      collections: [],
      mocks: [{ name: 'solo', pathPattern: '/solo', collection: 'missing' }],
      flowPages: [],
      state: { replaced: 1 },
    });
    expect(res).toMatchObject({ backends: 1, mocks: 1, flowPages: 0 });
    expect((await api('GET', '/mocks')).map((x: { name: string; collectionId: unknown }) => [x.name, x.collectionId])).toEqual([['solo', null]]);
    expect((await api('GET', '/backends')).map((x: { name: string }) => x.name)).toEqual(['only']);
    expect(await api('GET', '/flow-pages')).toEqual([]);
    expect(await api('GET', '/collections')).toEqual([]);
    expect(await api('GET', '/state')).toEqual({ replaced: 1 });
    expect((await raw('POST', '/import', { mocks: 'nope' })).statusCode).toBe(400);
  });
});
