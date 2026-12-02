import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server as HttpsServer } from 'node:https';
import Fastify from 'fastify';
import { createMokie, type Mokie } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { readTls, watchTls } from '../src/tls.ts';

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

let dir: string;
/** self-signed certificate for localhost / 127.0.0.1 */
function makeCert(name: string) {
  const cert = join(dir, `${name}.crt`);
  const key = join(dir, `${name}.key`);
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
    '-subj', `/CN=${name}`, '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', cert,
  ], { stdio: 'ignore' });
  return { cert, key };
}

type Res = { status: number; body: string; subject: string };
function get(port: number, path: string, ca: Buffer[], method = 'GET', payload?: unknown): Promise<Res> {
  return new Promise((resolve, reject) => {
    const data = payload === undefined ? undefined : JSON.stringify(payload);
    const r = https.request(
      {
        host: '127.0.0.1', port, path, method, ca, servername: 'localhost', agent: false,
        headers: { host: `localhost:${port}`, ...(data ? { 'content-type': 'application/json' } : {}) },
      },
      (res) => {
        const subject = (res.socket as import('node:tls').TLSSocket).getPeerCertificate().subject?.CN ?? '';
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, subject: String(subject) }));
      },
    );
    r.on('error', reject);
    r.end(data);
  });
}

describe.skipIf(!hasOpenssl)('TLS (MOKIE_TLS_CERT / MOKIE_TLS_KEY)', () => {
  let a: { cert: string; key: string };
  let b: { cert: string; key: string };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'mokie-tls-'));
    a = makeCert('cert-a');
    b = makeCert('cert-b');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  describe('configuration', () => {
    it('is off by default and needs both variables', () => {
      expect(loadConfig({}).tls).toBeUndefined();
      expect(() => loadConfig({ MOKIE_TLS_CERT: '/x.crt' })).toThrow(/vanno impostate insieme/);
      expect(() => loadConfig({ MOKIE_TLS_KEY: '/x.key' })).toThrow(/vanno impostate insieme/);
      expect(loadConfig({ MOKIE_TLS_CERT: '/x.crt', MOKIE_TLS_KEY: '/x.key' }).tls).toEqual({ certFile: '/x.crt', keyFile: '/x.key' });
    });

    it('rejects missing files and a key that does not match the certificate', () => {
      expect(() => readTls({ certFile: join(dir, 'nope.crt'), keyFile: a.key })).toThrow(/impossibile leggere/);
      expect(() => readTls({ certFile: a.cert, keyFile: b.key })).toThrow(/non validi/);
      expect(readTls({ certFile: a.cert, keyFile: a.key }).cert.length).toBeGreaterThan(0);
    });

    it('does not start with an invalid pair', async () => {
      await expect(
        createMokie({ port: 0, host: '127.0.0.1', dbPath: join(dir, 'bad.db'), uiDir: '/nonexistent', publicUrl: '', tls: { certFile: a.cert, keyFile: b.key } }),
      ).rejects.toThrow(/non validi/);
    });
  });

  describe('single port', () => {
    let m: Mokie;
    let port: number;
    const ca = () => [readFileSync(a.cert)];

    beforeAll(async () => {
      m = await createMokie({
        port: 0, host: '127.0.0.1', dbPath: join(dir, 'single.db'), uiDir: '/nonexistent', publicUrl: '',
        tls: { certFile: a.cert, keyFile: a.key },
      });
      await m.app.listen({ port: 0, host: '127.0.0.1' });
      port = (m.app.server.address() as { port: number }).port;
    });
    afterAll(() => m.close());

    it('serves mocks, flows and the admin over HTTPS', async () => {
      const health = await get(port, '/__mokie/health', ca());
      expect(health).toMatchObject({ status: 200, subject: 'cert-a' });
      expect((await get(port, '/_admin/api/health', ca())).status).toBe(200);
    });

    it('generates https:// URLs', async () => {
      const page = await get(port, '/_admin/api/flow-pages', ca(), 'POST', { slug: 'pay', title: 'Pay' });
      const id = JSON.parse(page.body).id;
      const s = await get(port, `/_admin/api/flow-pages/${id}/sessions`, ca(), 'POST', {});
      expect(JSON.parse(s.body).url).toMatch(new RegExp(`^https://localhost:${port}/__mokie/p/`));
    });

    it('forwards to backends with X-Forwarded-Proto: https', async () => {
      const backend = Fastify();
      backend.all('/*', async (req) => ({ proto: req.headers['x-forwarded-proto'] }));
      await backend.listen({ port: 0, host: '127.0.0.1' });
      try {
        const bport = (backend.server.address() as { port: number }).port;
        await get(port, '/_admin/api/backends', ca(), 'POST', { name: 'b', baseUrl: `http://127.0.0.1:${bport}`, matchValue: '/' });
        expect(JSON.parse((await get(port, '/anything', ca())).body)).toEqual({ proto: 'https' });
      } finally {
        await backend.close();
      }
    });

    it('refuses plain HTTP on the TLS port', async () => {
      const res = await fetch(`http://127.0.0.1:${port}/__mokie/health`).then(
        (r) => r.status,
        () => 'error',
      );
      expect(res).not.toBe(200);
    });
  });

  describe('separate admin port', () => {
    let m: Mokie;
    beforeAll(async () => {
      m = await createMokie({
        port: 8443, host: '127.0.0.1', adminPort: 9090, adminHost: '127.0.0.1', dbPath: join(dir, 'admin.db'),
        uiDir: '/nonexistent', publicUrl: '', tls: { certFile: a.cert, keyFile: a.key },
      });
    });
    afterAll(() => m.close());

    it('keeps the admin port on HTTP and points generated URLs at the HTTPS mock port', async () => {
      const admin = (method: string, url: string, payload?: unknown) =>
        m.adminApp.inject({ method: method as any, url, payload: payload as any, headers: { host: 'localhost:9090' } });
      const id = (await admin('POST', '/_admin/api/flow-pages', { slug: 'pay', title: 'Pay', ctas: [] })).json().id;
      expect((await admin('POST', `/_admin/api/flow-pages/${id}/sessions`, {})).json().url).toMatch(/^https:\/\/localhost:8443\/__mokie\/p\//);
      const call = await admin('POST', '/_admin/api/mocks/call', { url: '/__mokie/health' });
      expect(call.json().status).toBe(200);
      expect(m.adminApp.server).not.toBe(m.app.server);
    });
  });

  describe('certificate rotation', () => {
    it('reloads a changed certificate without a restart, and keeps the current one when the new pair is broken', async () => {
      const files = { certFile: join(dir, 'live.crt'), keyFile: join(dir, 'live.key') };
      copyFileSync(a.cert, files.certFile);
      copyFileSync(a.key, files.keyFile);
      const m = await createMokie({ port: 0, host: '127.0.0.1', dbPath: join(dir, 'rot.db'), uiDir: '/nonexistent', publicUrl: '', tls: files });
      await m.app.listen({ port: 0, host: '127.0.0.1' });
      const port = (m.app.server.address() as { port: number }).port;
      const logs: string[] = [];
      const stop = watchTls(files, readTls(files), () => [m.app.server as unknown as HttpsServer], { intervalMs: 20, log: (l) => logs.push(l) });
      const ca = [readFileSync(a.cert), readFileSync(b.cert)];
      const waitFor = async (cond: () => boolean) => {
        for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
      };
      try {
        expect((await get(port, '/__mokie/health', ca)).subject).toBe('cert-a');

        // half-written rotation: new certificate, old key → ignored, the old pair keeps serving
        copyFileSync(b.cert, files.certFile);
        await waitFor(() => logs.some((l) => l.includes('resta in uso')));
        expect((await get(port, '/__mokie/health', ca)).subject).toBe('cert-a');

        copyFileSync(b.key, files.keyFile);
        await waitFor(() => logs.some((l) => l.includes('ricaricato')));
        expect((await get(port, '/__mokie/health', ca)).subject).toBe('cert-b');

        writeFileSync(files.certFile, 'not a certificate');
        await new Promise((r) => setTimeout(r, 100));
        expect((await get(port, '/__mokie/health', ca)).subject).toBe('cert-b');
      } finally {
        stop();
        await m.close();
      }
    });
  });
});
