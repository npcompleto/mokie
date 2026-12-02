import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { BackendInputSchema } from '@mokie/shared';
import { createMokie, type Mokie } from '../src/app.ts';

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('backend insecureTls flag', () => {
  it('defaults to false', () => {
    expect(BackendInputSchema.parse({ name: 'b', baseUrl: 'https://x.test' }).insecureTls).toBe(false);
  });
});

describe.skipIf(!hasOpenssl)('https backend with a self-signed certificate', () => {
  let dir: string;
  let backend: FastifyInstance;
  let bport: number;
  let m: Mokie;

  const admin = (method: string, url: string, payload?: unknown) =>
    m.app.inject({ method: method as any, url, payload: payload as any, headers: { host: 'localhost' } });
  const call = (url: string) => m.app.inject({ method: 'GET', url, headers: { host: 'mokie.test' } });
  const addBackend = async (name: string, prefix: string, insecureTls?: boolean) => {
    const r = await admin('POST', '/_admin/api/backends', {
      name,
      baseUrl: `https://127.0.0.1:${bport}`,
      matchValue: prefix,
      stripPrefix: true,
      ...(insecureTls === undefined ? {} : { insecureTls }),
    });
    expect(r.statusCode).toBe(200);
    return r.json();
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mokie-backend-tls-'));
    const cert = join(dir, 'b.crt');
    const key = join(dir, 'b.key');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
      '-subj', '/CN=self-signed-backend', '-keyout', key, '-out', cert,
    ], { stdio: 'ignore' });
    backend = Fastify({ https: { cert: readFileSync(cert), key: readFileSync(key) } }) as unknown as FastifyInstance;
    backend.get('/*', async (req) => ({ from: 'tls-backend', url: req.url }));
    await backend.listen({ port: 0, host: '127.0.0.1' });
    bport = (backend.server.address() as { port: number }).port;
    m = await createMokie({ port: 0, host: '127.0.0.1', dbPath: join(dir, 't.db'), uiDir: '/nonexistent', publicUrl: '' });
  });

  afterAll(async () => {
    await m.close();
    await backend.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('rejects the certificate by default, with a hint about the option', async () => {
    await addBackend('strict', '/strict');
    const r = await call('/strict/x');
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ mokie: 'backend non raggiungibile', error: expect.stringMatching(/self.signed/i) });
    expect(r.json().hint).toContain('Ignora gli errori del certificato TLS');
    expect(r.json().hint).toContain('"strict"');
  });

  it('accepts it with insecureTls, and the strict backend keeps verifying (separate connection pool)', async () => {
    const b = await addBackend('lax', '/lax', true);
    expect(b.insecureTls).toBe(true);
    const ok = await call('/lax/hello?q=1');
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ from: 'tls-backend', url: '/hello?q=1' });
    // same host and port, right after a connection that skipped verification
    expect((await call('/strict/x')).statusCode).toBe(502);
  });

  it('can be switched on and off, and round-trips through export/import', async () => {
    const list = (await admin('GET', '/_admin/api/backends')).json() as { id: number; name: string; insecureTls: boolean }[];
    const strict = list.find((b) => b.name === 'strict')!;
    const { id, ...rest } = strict as any;
    expect((await admin('PUT', `/_admin/api/backends/${id}`, { ...rest, insecureTls: true })).json().insecureTls).toBe(true);
    expect((await call('/strict/x')).statusCode).toBe(200);
    await admin('PUT', `/_admin/api/backends/${id}`, { ...rest, insecureTls: false });
    expect((await call('/strict/x')).statusCode).toBe(502);

    const bundle = (await admin('GET', '/_admin/api/export')).json();
    expect(bundle.backends.map((b: any) => [b.name, b.insecureTls])).toEqual(
      expect.arrayContaining([
        ['strict', false],
        ['lax', true],
      ]),
    );
  });
});
