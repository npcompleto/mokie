import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import https from 'node:https';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext } from 'node:tls';
import { createMokie, type Mokie } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { certificateHosts, createSelfSigned, ensureSelfSigned } from '../src/selfsigned.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'mokie-selfsigned-'));
const DAY = 86_400_000;

describe('createSelfSigned', () => {
  it('a valid X.509 v3 certificate for the given names, signed by its own key', () => {
    const { cert, key } = createSelfSigned(['mokie.ns.svc', '*.apps.example.com', '10.0.0.7', 'localhost', '127.0.0.1', '::1']);
    const x = new X509Certificate(cert);
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.subject).toContain('CN=Mokie (mokie.ns.svc)');
    expect(x.checkHost('mokie.ns.svc')).toBe('mokie.ns.svc');
    expect(x.checkHost('mokie.apps.example.com')).toBeTruthy();
    expect(x.checkIP('10.0.0.7')).toBe('10.0.0.7');
    expect(x.checkIP('::1')).toBeTruthy();
    expect(x.ca).toBe(false);
    expect(x.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']); // serverAuth
    const days = (new Date(x.validTo).getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(820);
    expect(days).toBeLessThan(826);
    expect(() => createSecureContext({ cert, key })).not.toThrow();
  });
});

describe('ensureSelfSigned', () => {
  it('generates once, then reuses; regenerates for a new name or close to expiry', () => {
    const dir = join(tmp(), 'tls');
    const first = ensureSelfSigned(dir, ['mokie.ns.svc']);
    expect(first).toMatchObject({ generated: true, reason: 'primo avvio' });
    expect(statSync(first.keyFile).mode & 0o777).toBe(0o600);
    const fp = () => new X509Certificate(readFileSync(first.certFile)).fingerprint256;
    const before = fp();

    expect(ensureSelfSigned(dir, ['mokie.ns.svc']).generated).toBe(false);
    expect(fp()).toBe(before);

    const more = ensureSelfSigned(dir, ['mokie.ns.svc', 'mokie.apps.example.com']);
    expect(more).toMatchObject({ generated: true, reason: 'nomi mancanti: mokie.apps.example.com' });
    expect(certificateHosts(new X509Certificate(readFileSync(first.certFile)))).toEqual(
      expect.arrayContaining(['mokie.ns.svc', 'mokie.apps.example.com', 'localhost', '127.0.0.1', '::1']),
    );

    const later = ensureSelfSigned(dir, ['mokie.ns.svc'], new Date(Date.now() + 800 * DAY));
    expect(later.generated).toBe(true);
    expect(later.reason).toMatch(/^scade il /);
  });
});

describe('configuration', () => {
  it('MOKIE_TLS_SELF_SIGNED: certificate next to the database, extra names from MOKIE_TLS_HOSTS', () => {
    const c = loadConfig({ MOKIE_TLS_SELF_SIGNED: 'true', MOKIE_DB_PATH: '/data/mokie.db', MOKIE_TLS_HOSTS: 'mokie.ns.svc, mokie.apps.example.com' });
    expect(c.selfSignedTls).toEqual({ dir: '/data/tls', hosts: ['mokie.ns.svc', 'mokie.apps.example.com'] });
    expect(c.tls).toBeUndefined();
    expect(loadConfig({ MOKIE_TLS_SELF_SIGNED: 'true', MOKIE_TLS_DIR: '/certs' }).selfSignedTls?.dir).toBe('/certs');
    expect(loadConfig({}).selfSignedTls).toBeUndefined();
  });

  it('cannot be combined with MOKIE_TLS_CERT/KEY', () => {
    expect(() => loadConfig({ MOKIE_TLS_SELF_SIGNED: '1', MOKIE_TLS_CERT: '/a.crt', MOKIE_TLS_KEY: '/a.key' })).toThrow(/alternative/);
  });
});

describe('HTTPS with a self-signed certificate, downloaded from the admin', () => {
  let dir: string;
  let m: Mokie;
  let port: number;
  const admin = (url: string) => m.app.inject({ method: 'GET', url, headers: { host: 'localhost' } });

  beforeAll(async () => {
    dir = tmp();
    m = await createMokie({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'mokie.db'),
      uiDir: '/nonexistent',
      publicUrl: '',
      selfSignedTls: { dir: join(dir, 'tls'), hosts: ['mokie.test'] },
    });
    await m.app.listen({ port: 0, host: '127.0.0.1' });
    port = (m.app.server.address() as { port: number }).port;
  });
  afterAll(async () => {
    await m.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('generates and stores the certificate on the first start', () => {
    expect(m.config.tls).toEqual({ certFile: join(dir, 'tls', 'mokie.crt'), keyFile: join(dir, 'tls', 'mokie.key') });
  });

  it('shows its details', async () => {
    const r = (await admin('/_admin/api/tls')).json();
    expect(r).toMatchObject({ enabled: true, selfSigned: true, hosts: expect.arrayContaining(['mokie.test', 'localhost']) });
    expect(r.fingerprint256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });

  it('the downloaded certificate (PEM or DER, never the key) lets a client verify the server', async () => {
    const r = await admin('/_admin/api/tls/certificate');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-disposition']).toBe('attachment; filename="mokie.crt"');
    expect(r.body).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(r.body).not.toMatch(/PRIVATE KEY/);

    const der = await admin('/_admin/api/tls/certificate?format=der');
    expect(der.headers['content-disposition']).toBe('attachment; filename="mokie.cer"');
    expect(new X509Certificate(der.rawPayload).fingerprint256).toBe(new X509Certificate(r.body).fingerprint256);

    const status = await new Promise<number>((resolve, reject) =>
      https
        .get({ host: '127.0.0.1', port, path: '/__mokie/health', servername: 'mokie.test', ca: r.body, agent: false }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        })
        .on('error', reject),
    );
    expect(status).toBe(200);
  });

  it('without the certificate the client refuses the connection', async () => {
    await expect(
      new Promise((resolve, reject) => https.get({ host: '127.0.0.1', port, path: '/', agent: false }, resolve).on('error', reject)),
    ).rejects.toThrow(/self.signed/i);
  });
});

describe('without HTTPS', () => {
  it('reports it disabled and has nothing to download', async () => {
    const dir = tmp();
    const m = await createMokie({ port: 0, host: '127.0.0.1', dbPath: join(dir, 'mokie.db'), uiDir: '/nonexistent', publicUrl: '' });
    const get = (url: string) => m.app.inject({ method: 'GET', url, headers: { host: 'localhost' } });
    expect((await get('/_admin/api/tls')).json()).toEqual({ enabled: false });
    expect((await get('/_admin/api/tls/certificate')).statusCode).toBe(404);
    await m.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
