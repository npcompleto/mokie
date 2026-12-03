import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TrafficEntry } from '@mokie/shared';
import { createMokie, type Mokie } from '../src/app.ts';
import { diffHeaders, parseHead } from '../src/traffic/wire.ts';

/**
 * Raw view of the traffic: client → Mokie, Mokie → backend, backend → Mokie, Mokie → client, exactly as on the wire.
 */

let dir: string;
let backend: http.Server;
let backendRaw: string[] = [];
let m: Mokie;
let port: number;

/** Send bytes as they are (no client library adding or fixing headers) and return the raw response. */
function rawRequest(text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(text)); // Connection: close: the server ends it
    let out = '';
    s.on('data', (c) => (out += c));
    s.on('end', () => resolve(out));
    s.on('error', reject);
  });
}

const admin = (method: string, url: string, payload?: unknown) =>
  m.app.inject({ method: method as any, url, payload: payload as any, headers: { host: 'localhost' } });
const last = async (): Promise<TrafficEntry> => {
  const [s] = (await admin('GET', '/_admin/api/traffic?limit=1')).json();
  return (await admin('GET', `/_admin/api/traffic/${s.id}`)).json();
};
const lines = (head: string) => head.split('\n');

beforeAll(async () => {
  backend = http.createServer((req, res) => {
    backendRaw = req.rawHeaders;
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/gzip') {
        const z = zlib.gzipSync('{"zipped":true}');
        res.writeHead(200, ['Content-Type', 'application/json', 'Content-Encoding', 'gzip', 'Content-Length', String(z.length)]);
        return res.end(z);
      }
      const out = JSON.stringify({ got: body });
      res.writeHead(200, 'Fine', ['personId', 'b-1', 'Content-Type', 'application/json', 'Set-Cookie', 'sid=secret; Path=/', 'Content-Length', String(out.length)]);
      res.end(out);
    });
  });
  await new Promise<void>((r) => backend.listen(0, '127.0.0.1', r));
  const bport = (backend.address() as { port: number }).port;

  dir = mkdtempSync(join(tmpdir(), 'mokie-wire-'));
  m = await createMokie({ port: 0, host: '127.0.0.1', dbPath: join(dir, 't.db'), uiDir: '/nonexistent', publicUrl: '' });
  await m.app.listen({ port: 0, host: '127.0.0.1' });
  port = (m.app.server.address() as { port: number }).port;
  await admin('POST', '/_admin/api/backends', { name: 'b', baseUrl: `http://127.0.0.1:${bport}`, matchValue: '/' });
  await admin('POST', '/_admin/api/backends', { name: 'down', baseUrl: 'http://127.0.0.1:1', matchValue: '/down' });
  await admin('POST', '/_admin/api/mocks', {
    method: 'GET',
    name: 'mock',
    pathPattern: '/mock',
    response: { status: 200, headers: { personId: 'm-1', 'Content-Type': 'text/plain' }, body: 'hello' },
  });
});

afterAll(async () => {
  await m.close();
  await new Promise((r) => backend.close(r));
  rmSync(dir, { recursive: true, force: true });
});

describe('raw view of proxied traffic', () => {
  it('records the four messages exactly as on the wire, and what Mokie changed', async () => {
    const res = await rawRequest(
      'POST /pass?a=1 HTTP/1.1\r\nHost: client.test\r\npersonId: c-1\r\nX-Custom:  spaced\r\nAuthorization: Bearer tok\r\nContent-Type: application/json\r\nContent-Length: 7\r\nConnection: close\r\n\r\n{"x":1}',
    );
    expect(res.split('\r\n')[0]).toBe('HTTP/1.1 200 Fine');
    const { wire } = await last();
    expect(wire).toBeTruthy();

    // client → Mokie: names and order as sent; the token is masked
    expect(lines(wire!.clientRequest.head)).toEqual([
      'POST /pass?a=1 HTTP/1.1',
      'Host: client.test',
      'personId: c-1',
      'X-Custom: spaced',
      'Authorization: Bearer ***',
      'Content-Type: application/json',
      'Content-Length: 7',
      'Connection: close',
    ]);
    expect(wire!.clientRequest).toMatchObject({ bytes: 7, bodyRef: 'req' });

    // Mokie → backend: what Node really wrote, matching what the backend received
    const [x] = wire!.exchanges;
    expect(x.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/pass\?a=1$/);
    const sent = parseHead(x.request.head.replaceAll('\n', '\r\n'));
    expect(sent.start).toBe('POST /pass?a=1 HTTP/1.1');
    expect(sent.raw.filter((_, i) => i % 2 === 0)).toEqual(backendRaw.filter((_, i) => i % 2 === 0));
    expect(x.requestBodyChanged).toBe(false);
    const changes = Object.fromEntries(x.requestChanges.map((c) => [c.name, c.kind]));
    expect(changes).toMatchObject({ Host: 'changed', 'X-Forwarded-For': 'added', 'X-Forwarded-Host': 'added', 'X-Forwarded-Proto': 'added' });
    expect(changes).not.toHaveProperty('personId');
    expect(changes).not.toHaveProperty('Authorization');

    // backend → Mokie and Mokie → client
    expect(lines(x.response!.head)).toEqual(
      expect.arrayContaining(['HTTP/1.1 200 Fine', 'personId: b-1', 'Set-Cookie: sid=***; Path=/']),
    );
    expect(lines(wire!.clientResponse!.head)[0]).toBe('HTTP/1.1 200 Fine');
    expect(lines(wire!.clientResponse!.head)).toContain('personId: b-1');
    expect(wire!.responseBodyChanged).toBe(false);
    expect(wire!.clientResponse).toMatchObject({ bodyRef: 'res' });
  });

  it('an empty POST without framing headers goes out with Content-Length: 0, not chunked', async () => {
    await rawRequest('POST /empty HTTP/1.1\r\nHost: client.test\r\nConnection: close\r\n\r\n');
    expect(backendRaw).toContain('Content-Length');
    expect(backendRaw[backendRaw.indexOf('Content-Length') + 1]).toBe('0');
    expect(backendRaw.map((h) => h.toLowerCase())).not.toContain('transfer-encoding');
    const { wire } = await last();
    expect(wire!.exchanges[0].requestChanges).toEqual(expect.arrayContaining([{ kind: 'added', name: 'Content-Length', to: '0' }]));
  });

  it('a value that differs only behind the mask is still reported as changed', async () => {
    const list = (await admin('GET', '/_admin/api/backends')).json();
    const b = list.find((x: { name: string }) => x.name === 'b');
    const { id, ...rest } = b;
    await admin('PUT', `/_admin/api/backends/${id}`, { ...rest, headersOverride: { Authorization: 'Bearer other' } });
    await rawRequest('GET /x HTTP/1.1\r\nHost: client.test\r\nAuthorization: Bearer mine\r\nConnection: close\r\n\r\n');
    const { wire } = await last();
    expect(wire!.exchanges[0].requestChanges).toContainEqual({ kind: 'changed', name: 'Authorization', from: 'Bearer ***', to: 'Bearer ***' });
    await admin('PUT', `/_admin/api/backends/${id}`, { ...rest, headersOverride: {} });
  });

  it('a compressed body is not decoded in the raw view', async () => {
    await rawRequest('GET /gzip HTTP/1.1\r\nHost: client.test\r\nConnection: close\r\n\r\n');
    const { wire, resBody } = await last();
    expect(resBody).toBe('{"zipped":true}');
    expect(wire!.exchanges[0].response!.note).toMatch(/codificati \(gzip\)/);
    expect(wire!.exchanges[0].response!.body).toBeUndefined();
    expect(lines(wire!.clientResponse!.head)).toContain('Content-Encoding: gzip');
  });

  it('a backend that cannot be reached: the request Mokie built and the error', async () => {
    await rawRequest('GET /down/x HTTP/1.1\r\nHost: client.test\r\nConnection: close\r\n\r\n');
    const { wire, status } = await last();
    expect(status).toBe(502);
    expect(wire!.exchanges[0].error).toMatch(/ECONNREFUSED/);
    expect(wire!.exchanges[0].response).toBeUndefined();
    expect(lines(wire!.clientResponse!.head)[0]).toBe('HTTP/1.1 502 Bad Gateway');
  });

  it('a mock: no backend exchange, the response as sent', async () => {
    await rawRequest('GET /mock HTTP/1.1\r\nHost: client.test\r\nConnection: close\r\n\r\n');
    const { wire } = await last();
    expect(wire!.exchanges).toEqual([]);
    expect(lines(wire!.clientResponse!.head)).toEqual(expect.arrayContaining(['HTTP/1.1 200 OK', 'personId: m-1', 'Content-Length: 5']));
    expect(wire!.responseChanges).toBeUndefined();
  });

  it('a request sent from the admin ("Chiama") has no response on the wire', async () => {
    await admin('POST', '/_admin/api/mocks/call', { url: '/mock' });
    const { wire } = await last();
    expect(wire!.clientRequest.head.startsWith('GET /mock HTTP/1.1')).toBe(true);
    expect(wire!.clientResponse).toBeUndefined();
  });
});

describe('diffHeaders', () => {
  it('added, removed, changed, renamed; repeated headers compared as a list', () => {
    expect(
      diffHeaders(['Host', 'a', 'personId', '1', 'Connection', 'close', 'Set-Cookie', 'x=1', 'Set-Cookie', 'y=2'], [
        'Host', 'b', 'personid', '1', 'Set-Cookie', 'x=1', 'Set-Cookie', 'y=2', 'X-New', 'n',
      ]),
    ).toEqual([
      { kind: 'changed', name: 'Host', from: 'a', to: 'b' },
      { kind: 'renamed', name: 'personid', from: 'personId', to: 'personid' },
      { kind: 'removed', name: 'Connection', from: 'close' },
      { kind: 'added', name: 'X-New', to: 'n' },
    ]);
  });
});
