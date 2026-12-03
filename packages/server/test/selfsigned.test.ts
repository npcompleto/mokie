import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext } from 'node:tls';
import { createMokie, type Mokie } from '../src/app.ts';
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
  it('generates once, then reuses; regenerates for other names, close to expiry or when forced', () => {
    const dir = join(tmp(), 'tls');
    const first = ensureSelfSigned(dir, ['mokie.ns.svc']);
    expect(first).toMatchObject({ generated: true, reason: 'primo avvio' });
    expect(statSync(first.keyFile).mode & 0o777).toBe(0o600);
    const fp = () => new X509Certificate(readFileSync(first.certFile)).fingerprint256;
    const before = fp();

    expect(ensureSelfSigned(dir, ['MOKIE.ns.svc']).generated).toBe(false);
    expect(fp()).toBe(before);

    expect(ensureSelfSigned(dir, ['mokie.ns.svc', 'mokie.apps.example.com'])).toMatchObject({ generated: true, reason: 'nomi aggiunti: mokie.apps.example.com' });
    expect(certificateHosts(new X509Certificate(readFileSync(first.certFile)))).toEqual(
      expect.arrayContaining(['mokie.ns.svc', 'mokie.apps.example.com', 'localhost', '127.0.0.1', '::1']),
    );
    expect(ensureSelfSigned(dir, ['mokie.ns.svc'])).toMatchObject({ generated: true, reason: 'nomi rimossi: mokie.apps.example.com' });
    expect(ensureSelfSigned(dir, ['mokie.ns.svc'], { now: new Date(Date.now() + 800 * DAY) }).reason).toMatch(/^scade il /);
    const forced = fp();
    expect(ensureSelfSigned(dir, ['mokie.ns.svc'], { force: true }).generated).toBe(true);
    expect(fp()).not.toBe(forced);
  });
});

/** GET over HTTPS trusting only `ca`, or over plain HTTP */
function get(proto: 'http' | 'https', port: number, ca?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const opts = { host: '127.0.0.1', port, path: '/__mokie/health', agent: false, servername: 'mokie.test', ca };
    (proto === 'https' ? https : http)
      .get(opts, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      })
      .on('error', reject);
  });
}

describe('HTTPS with a self-signed certificate, managed from the console', () => {
  let dir: string;
  let m: Mokie;
  let port: number;
  const start = async () => {
    m = await createMokie({ port: 0, host: '127.0.0.1', dbPath: join(dir, 'mokie.db'), uiDir: '/nonexistent', publicUrl: '' });
    await m.app.listen({ port: 0, host: '127.0.0.1' });
    port = (m.app.server.address() as { port: number }).port;
  };
  const admin = (method: string, url: string, payload?: unknown) =>
    m.app.inject({ method: method as any, url, payload: payload as any, headers: { host: 'localhost' } });
  const download = async () => (await admin('GET', '/_admin/api/tls/certificate')).body;

  beforeAll(async () => {
    dir = tmp();
    await start();
  });
  afterAll(async () => {
    await m.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('off by default: plain HTTP, nothing to download', async () => {
    expect((await admin('GET', '/_admin/api/tls')).json()).toEqual({ mode: 'off', hosts: [], defaultHosts: ['localhost', '127.0.0.1', '::1'] });
    expect((await admin('GET', '/_admin/api/tls/certificate')).statusCode).toBe(404);
    expect(await get('http', port)).toBe(200);
    await expect(get('https', port)).rejects.toThrow();
  });

  it('turned on from the console: HTTPS and HTTP on the same port, at once', async () => {
    const r = await admin('PUT', '/_admin/api/tls', { enabled: true, hosts: ['mokie.test', ' Mokie.Example.com ', 'localhost'] });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ mode: 'self-signed', hosts: ['mokie.test', 'mokie.example.com'] });
    expect(r.json().certificate.hosts).toEqual(expect.arrayContaining(['mokie.test', 'mokie.example.com', 'localhost', '127.0.0.1', '::1']));
    expect(statSync(join(dir, 'tls', 'mokie.key')).mode & 0o777).toBe(0o600);

    const ca = await download();
    expect(ca).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(ca).not.toMatch(/PRIVATE KEY/);
    expect(await get('https', port, ca)).toBe(200);
    expect(await get('http', port)).toBe(200);
    // a client that does not trust it is refused
    await expect(get('https', port)).rejects.toThrow(/self.signed/i);
  });

  it('DER download is the same certificate', async () => {
    const der = await admin('GET', '/_admin/api/tls/certificate?format=der');
    expect(der.headers['content-disposition']).toBe('attachment; filename="mokie.cer"');
    expect(new X509Certificate(der.rawPayload).fingerprint256).toBe(new X509Certificate(await download()).fingerprint256);
  });

  it('rejects invalid names', async () => {
    const r = await admin('PUT', '/_admin/api/tls', { enabled: true, hosts: ['mokie.test', 'not a host'] });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toContain('not a host');
  });

  it('changing the names or regenerating: a new certificate, served at once', async () => {
    const old = await download();
    await admin('PUT', '/_admin/api/tls', { enabled: true, hosts: ['mokie.test'] });
    const renamed = await download();
    expect(renamed).not.toBe(old);
    await expect(get('https', port, old)).rejects.toThrow();
    expect(await get('https', port, renamed)).toBe(200);

    expect((await admin('POST', '/_admin/api/tls/regenerate')).statusCode).toBe(200);
    const regenerated = await download();
    expect(regenerated).not.toBe(renamed);
    expect(await get('https', port, regenerated)).toBe(200);
  });

  it('survives a restart with the same certificate', async () => {
    const before = await download();
    await m.close();
    await start();
    expect((await admin('GET', '/_admin/api/tls')).json().mode).toBe('self-signed');
    expect(await download()).toBe(before);
    expect(await get('https', port, before)).toBe(200);
  });

  it('turned off: HTTP only again, the certificate is kept for next time', async () => {
    const kept = await download();
    expect((await admin('PUT', '/_admin/api/tls', { enabled: false, hosts: ['mokie.test'] })).json().mode).toBe('off');
    await expect(get('https', port, kept)).rejects.toThrow();
    expect(await get('http', port)).toBe(200);
    expect((await admin('POST', '/_admin/api/tls/regenerate')).statusCode).toBe(409);
    await admin('PUT', '/_admin/api/tls', { enabled: true, hosts: ['mokie.test'] });
    expect(await download()).toBe(kept);
  });
});

describe('HTTPS from MOKIE_TLS_CERT/KEY', () => {
  it('is shown, downloadable, and not editable from the console', async () => {
    const dir = tmp();
    const { cert, key } = createSelfSigned(['files.test']);
    writeFileSync(join(dir, 'c.pem'), cert);
    writeFileSync(join(dir, 'k.pem'), key);
    const m = await createMokie({
      port: 0,
      host: '127.0.0.1',
      dbPath: join(dir, 'mokie.db'),
      uiDir: '/nonexistent',
      publicUrl: '',
      tls: { certFile: join(dir, 'c.pem'), keyFile: join(dir, 'k.pem') },
    });
    const admin = (method: string, url: string, payload?: unknown) =>
      m.app.inject({ method: method as any, url, payload: payload as any, headers: { host: 'localhost' } });
    const info = (await admin('GET', '/_admin/api/tls')).json();
    expect(info.mode).toBe('files');
    expect(info.certificate.hosts).toContain('files.test');
    expect((await admin('GET', '/_admin/api/tls/certificate')).body).toBe(cert);
    expect((await admin('PUT', '/_admin/api/tls', { enabled: true, hosts: [] })).statusCode).toBe(409);
    await m.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
