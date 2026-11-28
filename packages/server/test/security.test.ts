import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMokie, type Mokie } from '../src/app.ts';
import { hostnameOf, isHostAllowed } from '../src/admin/guard.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/index.ts';
import { itemMatches } from '../src/engine/items.ts';
import { parseCookies, parseQuery } from '../src/engine/request.ts';
import { render } from '../src/engine/template.ts';
import { getIn, InvalidStatePathError, StateStore } from '../src/state/store.ts';

let m: Mokie;
let dir: string;

const polluted = () => Object.keys(Object.prototype);
const inject = (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  m.app.inject({ method: method as any, url, payload: payload as any, headers: { host: 'localhost:8080', ...headers } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mokie-security-'));
  m = await createMokie({
    port: 8080,
    host: '127.0.0.1',
    adminAllowedHosts: ['mokie.example.com', '.apps.example.com'],
    dbPath: join(dir, 'test.db'),
    uiDir: '/nonexistent',
    publicUrl: '',
  });
});

afterEach(() => {
  // never leak a pollution into other tests
  for (const k of polluted()) delete (Object.prototype as any)[k];
});

afterAll(async () => {
  await m.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('state: prototype pollution', () => {
  it('rejects reserved segments on every write operation', () => {
    const db = openDb(join(dir, 'state.db'));
    const s = new StateStore(db);
    s.set('orders.A1', { status: 'NEW' });
    for (const path of ['__proto__.x', 'orders.__proto__.status', 'orders.constructor.prototype.x', 'prototype', 'a[__proto__].b']) {
      expect(() => s.set(path, 1), `set ${path}`).toThrow(InvalidStatePathError);
      expect(() => s.merge(path, { x: 1 }), `merge ${path}`).toThrow(InvalidStatePathError);
      expect(() => s.incr(path), `incr ${path}`).toThrow(InvalidStatePathError);
      expect(() => s.push(path, 1), `push ${path}`).toThrow(InvalidStatePathError);
      expect(() => s.remove(path), `remove ${path}`).toThrow(InvalidStatePathError);
    }
    expect(polluted()).toEqual([]);
    expect(s.get('orders')).toEqual({ A1: { status: 'NEW' } });
    db.close();
  });

  it('reads only own properties', () => {
    expect(getIn({ a: {} }, ['a', 'constructor'])).toBeUndefined();
    expect(getIn({ a: {} }, ['a', '__proto__'])).toBeUndefined();
    expect(getIn({ a: {} }, ['a', 'toString'])).toBeUndefined();
    expect(getIn({ a: { b: 1 } }, ['a', 'b'])).toBe(1);
  });

  it('does not let an unauthenticated mock request pollute Object.prototype', async () => {
    const r = await inject('POST', '/_admin/api/mocks', {
      name: 'ship',
      method: 'PUT',
      pathPattern: '/orders/:id',
      effects: [{ op: 'set', path: 'orders.{{params.id}}.status', value: 'SHIPPED' }],
      response: { status: 200, headers: {}, body: '{"ok":true}' },
    });
    expect(r.statusCode).toBe(200);
    expect((await inject('PUT', '/orders/A1', {})).statusCode).toBe(200);

    for (const id of ['__proto__', 'constructor', '%5F%5Fproto%5F%5F']) {
      const res = await inject('PUT', `/orders/${id}`, {});
      expect(res.statusCode, id).toBe(400);
      expect(res.json().mokieError).toMatch(/riservato/);
    }
    expect(polluted()).toEqual([]);
    expect(({} as any).status).toBeUndefined();
    // the state is unchanged (the failing effects were rolled back) and the server keeps working
    expect((await inject('GET', '/_admin/api/state')).json()).toEqual({ orders: { A1: { status: 'SHIPPED' } } });
  });

  it('does not let find/filter criteria walk into a prototype', () => {
    const ctx = { list: [{ cf: 'A' }], query: { field: '__proto__.polluted' } };
    expect(() => render(`{{#each (filter list query.field 'x')}}{{/each}}`, ctx)).toThrow(/Campo non valido/);
    expect(() => render(`{{find list 'constructor.prototype.x' 1}}`, ctx)).toThrow(/Campo non valido/);
    expect(polluted()).toEqual([]);
    expect(render(`{{json (find list 'cf' 'A')}}`, ctx)).toBe('{"cf":"A"}');
    // criteria keys only match own fields of the elements
    expect(itemMatches({ a: 1 }, { constructor: {} })).toBe(false);
  });

  it('keeps __proto__ as a plain key in query and cookies', () => {
    const q = parseQuery('?__proto__=a&__proto__=b&x=1');
    expect(Object.getPrototypeOf(q)).toBe(Object.prototype);
    expect(Object.hasOwn(q, '__proto__')).toBe(true);
    expect(q.x).toBe('1');
    const c = parseCookies('__proto__=x; sid=1');
    expect(Object.getPrototypeOf(c)).toBe(Object.prototype);
    expect(c.sid).toBe('1');
    expect(polluted()).toEqual([]);
  });
});

describe('admin: Host and Origin checks', () => {
  it('allows loopback names, IP literals, configured hosts and subdomains', async () => {
    for (const host of ['localhost', 'localhost:8080', 'app.localhost:8080', '127.0.0.1:8080', '[::1]:8080', '192.168.1.20:8080', 'mokie.example.com', 'mokie-admin.apps.example.com']) {
      expect((await inject('GET', '/_admin/api/health', undefined, { host })).statusCode, host).toBe(200);
    }
  });

  it('rejects other hosts (DNS rebinding)', async () => {
    for (const host of ['evil.example', 'evil.example:8080', 'mokie.example.com.evil.example', 'example.com', 'localhost.evil.example']) {
      const r = await inject('GET', '/_admin/api/state', undefined, { host });
      expect(r.statusCode, host).toBe(403);
      expect(r.json().error).toMatch(/MOKIE_ADMIN_ALLOWED_HOSTS/);
    }
    const ui = await inject('GET', '/_admin/', undefined, { host: 'evil.example' });
    expect(ui.statusCode).toBe(403);
    expect(ui.headers['content-type']).toMatch(/text\/plain/);
  });

  it('allows the public URL host, also when changed at runtime from the settings', async () => {
    expect((await inject('GET', '/_admin/api/health', undefined, { host: 'mokie.corp.test' })).statusCode).toBe(403);
    expect((await inject('PUT', '/_admin/api/settings', { publicUrl: 'https://mokie.corp.test' })).statusCode).toBe(200);
    expect((await inject('GET', '/_admin/api/health', undefined, { host: 'mokie.corp.test' })).statusCode).toBe(200);
    await inject('PUT', '/_admin/api/settings', { publicUrl: '' });
  });

  it('rejects state-changing requests from foreign origins', async () => {
    const body = { name: 'snap' };
    for (const origin of ['https://evil.example', 'null', 'http://mokie.example.com.evil.example']) {
      const r = await inject('POST', '/_admin/api/state/snapshots', body, { origin });
      expect(r.statusCode, origin).toBe(403);
      expect(r.json().error).toMatch(/origine non ammessa/);
    }
    for (const origin of ['http://localhost:5173', 'https://mokie.example.com', 'http://127.0.0.1:8080']) {
      expect((await inject('POST', '/_admin/api/state/snapshots', body, { origin })).statusCode, origin).toBe(200);
    }
    // no Origin (curl, CI scripts): allowed
    expect((await inject('POST', '/_admin/api/state/snapshots', body)).statusCode).toBe(200);
    // reads are not checked against Origin (the browser does not expose cross-origin responses anyway)
    expect((await inject('GET', '/_admin/api/state', undefined, { origin: 'https://evil.example' })).statusCode).toBe(200);
  });

  it('does not touch mock traffic', async () => {
    const r = await inject('GET', '/anything', undefined, { host: 'evil.example', origin: 'https://evil.example' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toMatchObject({ mokie: expect.any(String) });
    expect(r.headers['content-security-policy']).toBeUndefined();
  });

  it('sends security headers on admin responses, also on rejections', async () => {
    for (const [url, host] of [
      ['/_admin/api/health', 'localhost'],
      ['/_admin/', 'localhost'],
      ['/_admin/api/health', 'evil.example'],
    ]) {
      const h = (await inject('GET', url, undefined, { host })).headers;
      expect(h['x-content-type-options'], url).toBe('nosniff');
      expect(h['x-frame-options'], url).toBe('DENY');
      expect(h['content-security-policy'], url).toMatch(/frame-ancestors 'none'/);
      expect(h['cross-origin-resource-policy'], url).toBe('same-origin');
    }
  });

  it('can be disabled with *', async () => {
    const d2 = mkdtempSync(join(tmpdir(), 'mokie-security-star-'));
    const m2 = await createMokie({ port: 8080, host: '127.0.0.1', adminAllowedHosts: ['*'], dbPath: join(d2, 'db'), uiDir: '/nonexistent', publicUrl: '' });
    try {
      expect((await m2.app.inject({ method: 'GET', url: '/_admin/api/health', headers: { host: 'anything.example' } })).statusCode).toBe(200);
    } finally {
      await m2.close();
      rmSync(d2, { recursive: true, force: true });
    }
  });
});

describe('guard helpers and config', () => {
  it('parses host names', () => {
    expect(hostnameOf('Mokie.Example.com:8080')).toBe('mokie.example.com');
    expect(hostnameOf('[::1]:8080')).toBe('::1');
    expect(hostnameOf('https://a.b:1/x', true)).toBe('a.b');
    expect(hostnameOf('')).toBeUndefined();
    expect(hostnameOf('not a url', true)).toBeUndefined();
  });

  it('matches allowlist entries', () => {
    expect(isHostAllowed('a.apps.example.com', ['.apps.example.com'])).toBe(true);
    expect(isHostAllowed('apps.example.com', ['.apps.example.com'])).toBe(true);
    expect(isHostAllowed('xapps.example.com', ['.apps.example.com'])).toBe(false);
    expect(isHostAllowed('evil.example', [])).toBe(false);
  });

  it('reads MOKIE_ADMIN_ALLOWED_HOSTS and binds to loopback by default', () => {
    expect(loadConfig({ MOKIE_ADMIN_ALLOWED_HOSTS: 'Mokie.Example.com, .apps.example.com  other' }).adminAllowedHosts).toEqual([
      'mokie.example.com',
      '.apps.example.com',
      'other',
    ]);
    expect(loadConfig({}).adminAllowedHosts).toEqual([]);
    expect(loadConfig({}).host).toBe('localhost');
    expect(loadConfig({ MOKIE_HOST: '0.0.0.0' }).host).toBe('0.0.0.0');
  });
});

describe('flow pages: redirect target', () => {
  const start = async (redirect_url: string) => {
    const pay = await inject('POST', '/payments', { orderId: `R${Math.random()}`, redirect_url, amount: 1 }, { host: 'mokie.test' });
    const token = (pay.json().paymentUrl as string).split('/').pop();
    return inject('GET', `/__mokie/p/${token}?choose=ok`, undefined, { host: 'mokie.test' });
  };

  beforeAll(async () => {
    const bundle = JSON.parse(readFileSync(new URL('../../../examples/payment-flow.json', import.meta.url), 'utf8'));
    expect((await inject('POST', '/_admin/api/import', bundle)).statusCode).toBe(200);
  });

  it('refuses schemes that run or embed content in the browser', async () => {
    for (const url of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', 'file:///etc/passwd', 'blob:https://a/b', 'about:blank']) {
      const r = await start(url);
      expect(r.statusCode, url).toBe(200);
      expect(r.headers.location, url).toBeUndefined();
      expect(r.body, url).toMatch(/non è consentito/);
    }
  });

  it('allows http(s) and app deep links', async () => {
    for (const url of ['https://shop.example/done', 'http://localhost:3000/done', 'myapp://payment/result']) {
      const r = await start(url);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location, url).toMatch(new RegExp('^' + url.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '\\?status=OK'));
    }
  });
});
