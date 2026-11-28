import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMokie, type Mokie } from '../src/app.ts';
import { DEFAULT_MASKED_HEADERS, isMasked, maskHeaders } from '../src/traffic/mask.ts';

describe('maskHeaders', () => {
  const m = (h: Record<string, string>) => maskHeaders(h, DEFAULT_MASKED_HEADERS);

  it('keeps the auth scheme', () => {
    expect(m({ authorization: 'Bearer abc.def.ghi' }).authorization).toBe('Bearer ***');
    expect(m({ authorization: 'Basic dXNlcjpwYXNz' }).authorization).toBe('Basic ***');
    expect(m({ authorization: 'opaque-token' }).authorization).toBe('***');
    expect(m({ 'proxy-authorization': 'Basic x' })['proxy-authorization']).toBe('Basic ***');
  });

  it('keeps cookie names and Set-Cookie attributes', () => {
    expect(m({ cookie: 'sid=s3cr3t; theme=dark' }).cookie).toBe('sid=***; theme=***');
    expect(m({ 'set-cookie': 'sid=s3cr3t; Path=/; HttpOnly' })['set-cookie']).toBe('sid=***; Path=/; HttpOnly');
    expect(m({ 'set-cookie': 'a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/, b=2; Secure' })['set-cookie']).toBe(
      'a=***; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/, b=***; Secure',
    );
  });

  it('masks other listed headers entirely and leaves the rest alone', () => {
    const out = m({ 'x-api-key': 'k-123', 'content-type': 'application/json', 'x-tenant-id': 't1', empty: '' });
    expect(out).toEqual({ 'x-api-key': '***', 'content-type': 'application/json', 'x-tenant-id': 't1', empty: '' });
    expect(maskHeaders({ 'x-custom-secret': 'v' }, ['X-Custom-Secret'])['x-custom-secret']).toBe('***');
    expect(maskHeaders({ authorization: 'Bearer t' }, [])).toEqual({ authorization: 'Bearer t' });
  });

  it('does not modify the input', () => {
    const h = { authorization: 'Bearer t' };
    m(h);
    expect(h.authorization).toBe('Bearer t');
    expect(isMasked('Bearer ***')).toBe(true);
    expect(isMasked('Bearer t')).toBe(false);
  });
});

describe('traffic log masking', () => {
  let backend: FastifyInstance;
  let mokie: Mokie;
  let dir: string;
  let seen: Record<string, unknown> = {};
  const api = (method: string, url: string, payload?: unknown) =>
    mokie.app.inject({ method: method as any, url: `/_admin${url}`, payload: payload as any }).then((r) => r.json());

  beforeAll(async () => {
    backend = Fastify();
    backend.get('/login', async (req, reply) => {
      seen = { ...req.headers };
      reply.header('set-cookie', 'sid=server-secret; Path=/; HttpOnly');
      return { ok: true };
    });
    await backend.listen({ port: 0, host: '127.0.0.1' });
    dir = mkdtempSync(join(tmpdir(), 'mokie-mask-'));
    mokie = await createMokie({ port: 8080, host: '127.0.0.1', dbPath: join(dir, 'db'), uiDir: '/nonexistent', publicUrl: '' });
    const { port } = backend.server.address() as { port: number };
    await api('POST', '/api/backends', { name: 'b', baseUrl: `http://127.0.0.1:${port}`, matchValue: '/' });
  });

  afterAll(async () => {
    await mokie.close();
    await backend.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = () =>
    mokie.app.inject({
      method: 'GET',
      url: '/login',
      headers: { host: 'mokie.test', authorization: 'Bearer client-secret', cookie: 'sid=client-secret', 'x-api-key': 'k-1', 'x-tenant-id': 't1' },
    });

  it('forwards the real values but records masked ones', async () => {
    const res = await call();
    expect(res.headers['set-cookie']).toBe('sid=server-secret; Path=/; HttpOnly');
    expect(seen).toMatchObject({ authorization: 'Bearer client-secret', cookie: 'sid=client-secret', 'x-api-key': 'k-1' });

    const [last] = await api('GET', '/api/traffic?limit=1');
    const t = await api('GET', `/api/traffic/${last.id}`);
    expect(t.reqHeaders).toMatchObject({ authorization: 'Bearer ***', cookie: 'sid=***', 'x-api-key': '***', 'x-tenant-id': 't1' });
    expect(t.resHeaders['set-cookie']).toBe('sid=***; Path=/; HttpOnly');
    expect(JSON.stringify(t)).not.toMatch(/client-secret|server-secret|k-1/);
  });

  it('"Crea mock" suggests `exists` for masked headers and drops masked Set-Cookie', async () => {
    const [last] = await api('GET', '/api/traffic?limit=1');
    const draft = await api('POST', `/api/traffic/${last.id}/to-mock`);
    const json = JSON.stringify(draft);
    expect(json).not.toMatch(/\*\*\*/);
    const byKey = (k: string) => draft.suggestedConditions.find((c: { key: string }) => c.key === k);
    expect(byKey('authorization')).toMatchObject({ source: 'header', operator: 'exists', value: '' });
    expect(byKey('x-api-key')).toMatchObject({ operator: 'exists', value: '' });
    expect(byKey('x-tenant-id')).toMatchObject({ operator: 'equals', value: 't1' });
    expect(draft.mock.response.headers['set-cookie']).toBeUndefined();
  });

  it('is configurable from the settings (empty list = no masking)', async () => {
    expect((await api('GET', '/api/settings')).maskHeaders).toEqual(DEFAULT_MASKED_HEADERS);
    const s = await api('PUT', '/api/settings', { maskHeaders: [' X-Tenant-Id ', 'x-tenant-id'] });
    expect(s.maskHeaders).toEqual(['x-tenant-id']);
    await call();
    let [last] = await api('GET', '/api/traffic?limit=1');
    let t = await api('GET', `/api/traffic/${last.id}`);
    expect(t.reqHeaders).toMatchObject({ 'x-tenant-id': '***', authorization: 'Bearer client-secret' });

    expect((await mokie.app.inject({ method: 'PUT', url: '/_admin/api/settings', payload: { maskHeaders: ['bad header'] } })).statusCode).toBe(400);

    await api('PUT', '/api/settings', { maskHeaders: [] });
    await call();
    [last] = await api('GET', '/api/traffic?limit=1');
    t = await api('GET', `/api/traffic/${last.id}`);
    expect(t.reqHeaders['x-tenant-id']).toBe('t1');
  });
});
