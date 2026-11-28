import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMokie, type Mokie } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

let backend: FastifyInstance;
let backendHits = 0;
let m: Mokie;
let dir: string;

const admin = (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  m.adminApp.inject({ method: method as any, url, payload: payload as any, headers: { host: 'localhost:9090', ...headers } });
const main = (method: string, url: string, payload?: unknown) =>
  m.app.inject({ method: method as any, url, payload: payload as any, headers: { host: 'mokie.test' } });

beforeAll(async () => {
  backend = Fastify();
  backend.all('/*', async (req) => {
    backendHits++;
    return { from: 'backend', url: req.url, forwardedHost: req.headers['x-forwarded-host'] };
  });
  await backend.listen({ port: 0, host: '127.0.0.1' });
  const { port } = backend.server.address() as { port: number };

  dir = mkdtempSync(join(tmpdir(), 'mokie-admin-port-'));
  m = await createMokie({
    port: 8080,
    host: '127.0.0.1',
    adminPort: 9090,
    adminHost: '127.0.0.1',
    adminAllowedHosts: ['mokie.apps.example.com'],
    dbPath: join(dir, 'test.db'),
    uiDir: '/nonexistent',
    publicUrl: '',
  });
  const r = await admin('POST', '/_admin/api/backends', { name: 'fake', baseUrl: `http://127.0.0.1:${port}`, matchValue: '/' });
  expect(r.statusCode).toBe(200);
});

afterAll(async () => {
  await m.close();
  await backend.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('separate admin port (MOKIE_ADMIN_PORT)', () => {
  it('uses two distinct servers', () => {
    expect(m.adminApp).not.toBe(m.app);
  });

  it('serves the admin UI + API on the admin port', async () => {
    expect((await admin('GET', '/_admin/api/health')).json()).toEqual({ ok: true, port: 8080, adminPort: 9090 });
    expect((await admin('GET', '/_admin')).headers.location).toBe('/_admin/');
    expect((await admin('GET', '/_admin/')).body).toContain('UI non compilata');
    expect((await admin('GET', '/')).headers.location).toBe('/_admin/');
  });

  it('does not proxy anything from the admin port', async () => {
    const before = backendHits;
    expect((await admin('GET', '/orders/1')).statusCode).toBe(404);
    expect((await admin('POST', '/_admin/whatever', {})).statusCode).toBe(404);
    expect(backendHits).toBe(before);
  });

  it('answers 404 on /_admin/ of the main port, for every method, without reaching the backend', async () => {
    const before = backendHits;
    for (const [method, url] of [
      ['GET', '/_admin'],
      ['GET', '/_admin/'],
      ['GET', '/_admin/api/health'],
      ['GET', '/_admin/api/mocks'],
      ['POST', '/_admin/api/import'],
      ['DELETE', '/_admin/api/traffic'],
      ['GET', '/_admin/assets/index.js'],
    ]) {
      const r = await main(method, url, method === 'GET' ? undefined : {});
      expect(r.statusCode, `${method} ${url}`).toBe(404);
      expect(r.json()).toEqual({ error: 'not found' });
    }
    expect(backendHits).toBe(before);
  });

  it('keeps mocks, proxy and flow pages on the main port', async () => {
    expect((await main('GET', '/__mokie/health')).statusCode).toBe(200);
    expect((await main('GET', '/api/health')).json()).toMatchObject({ from: 'backend', url: '/api/health' });
    // /_administrator is not the admin prefix: it belongs to the backend
    expect((await main('GET', '/_administrator')).json()).toMatchObject({ from: 'backend' });
  });

  it('builds flow URLs on the mock port when the admin is reached on its own port', async () => {
    const bundle = JSON.parse(readFileSync(new URL('../../../examples/payment-flow.json', import.meta.url), 'utf8'));
    expect((await admin('POST', '/_admin/api/import', bundle)).statusCode).toBe(200);
    const pages = (await admin('GET', '/_admin/api/flow-pages')).json() as { id: number; slug: string }[];
    const page = pages.find((p) => p.slug === 'payment')!;
    const s = (await admin('POST', `/_admin/api/flow-pages/${page.id}/sessions`, { context: {} })).json();
    expect(s.url).toMatch(/^http:\/\/localhost:8080\/__mokie\/p\//);
    // behind a proxy the public host has no admin port and is kept as is
    const s2 = (await admin('POST', `/_admin/api/flow-pages/${page.id}/sessions`, { context: {} }, { host: 'mokie.apps.example.com' })).json();
    expect(s2.url).toMatch(/^http:\/\/mokie\.apps\.example\.com\/__mokie\/p\//);
  });

  it('"Chiama" sends the request to the mock pipeline with the mock port as host', async () => {
    const r = (await admin('POST', '/_admin/api/mocks/call', { method: 'GET', url: '/echo-host' })).json();
    expect(r.source).toBe('proxy');
    expect(JSON.parse(r.body)).toMatchObject({ from: 'backend', url: '/echo-host', forwardedHost: 'localhost:8080' });
  });

  it('listens on two real ports', async () => {
    const dir2 = mkdtempSync(join(tmpdir(), 'mokie-admin-port-live-'));
    const m2 = await createMokie({ port: 0, host: '127.0.0.1', adminPort: 0, adminHost: '127.0.0.1', dbPath: join(dir2, 'db'), uiDir: '/nonexistent', publicUrl: '' });
    try {
      await m2.app.listen({ port: 0, host: '127.0.0.1' });
      await m2.adminApp.listen({ port: 0, host: '127.0.0.1' });
      const mainPort = (m2.app.server.address() as { port: number }).port;
      const adminPort = (m2.adminApp.server.address() as { port: number }).port;
      expect(adminPort).not.toBe(mainPort);
      expect((await fetch(`http://127.0.0.1:${adminPort}/_admin/api/health`)).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${mainPort}/_admin/api/health`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${mainPort}/__mokie/health`)).status).toBe(200);
    } finally {
      await m2.close();
      rmSync(dir2, { recursive: true, force: true });
    }
  });
});

describe('loadConfig: admin port', () => {
  it('keeps a single port by default', () => {
    const c = loadConfig({});
    expect(c.port).toBe(8080);
    expect(c.adminPort).toBeUndefined();
    expect(c.adminHost).toBeUndefined();
  });

  it('reads MOKIE_ADMIN_PORT and binds it to loopback by default', () => {
    const c = loadConfig({ MOKIE_ADMIN_PORT: '9090' });
    expect(c.adminPort).toBe(9090);
    expect(c.adminHost).toBe('127.0.0.1');
    expect(loadConfig({ MOKIE_ADMIN_PORT: '9090', MOKIE_ADMIN_HOST: '0.0.0.0' }).adminHost).toBe('0.0.0.0');
  });

  it('rejects invalid or clashing ports', () => {
    expect(() => loadConfig({ MOKIE_ADMIN_PORT: 'abc' })).toThrow(/MOKIE_ADMIN_PORT/);
    expect(() => loadConfig({ MOKIE_ADMIN_PORT: '70000' })).toThrow(/MOKIE_ADMIN_PORT/);
    expect(() => loadConfig({ MOKIE_PORT: '8080', MOKIE_ADMIN_PORT: '8080' })).toThrow(/diversa/);
  });
});
