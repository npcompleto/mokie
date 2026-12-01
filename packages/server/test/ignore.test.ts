import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMokie, type Mokie } from '../src/app.ts';
import { checkIgnoredPath, isIgnoredPath } from '../src/traffic/ignore.ts';

describe('isIgnoredPath', () => {
  it('uses the mock path syntax', () => {
    const p = ['/__mokie/health', '/orders/:id', '/static/*', '^/metrics'];
    expect(isIgnoredPath('/__mokie/health', p)).toBe(true);
    expect(isIgnoredPath('/__mokie/health/', p)).toBe(true);
    expect(isIgnoredPath('/orders/7', p)).toBe(true);
    expect(isIgnoredPath('/static/a/b.js', p)).toBe(true);
    expect(isIgnoredPath('/metrics/jvm', p)).toBe(true);
    expect(isIgnoredPath('/orders', p)).toBe(false);
    expect(isIgnoredPath('/orders/7/items', p)).toBe(false);
    expect(isIgnoredPath('/__mokie/healthz', p)).toBe(false);
    expect(isIgnoredPath('/anything', [])).toBe(false);
  });

  it('skips invalid patterns instead of failing', () => {
    expect(isIgnoredPath('/x', ['^(', '/x'])).toBe(true);
  });

  it('validates patterns', () => {
    expect(checkIgnoredPath('/ok/:id')).toBeNull();
    expect(checkIgnoredPath('^/ok$')).toBeNull();
    expect(checkIgnoredPath('health')).toMatch(/deve iniziare con \//);
    expect(checkIgnoredPath('^/(')).toMatch(/regex non valida/);
  });
});

describe('ignored paths in the traffic log', () => {
  let m: Mokie;
  let dir: string;
  const api = (method: string, url: string, payload?: unknown) =>
    m.app.inject({ method: method as any, url: `/_admin/api${url}`, payload: payload as any });
  const hit = (url: string) => m.app.inject({ method: 'GET', url, headers: { host: 'mokie.test' } });
  const paths = async () => (await api('GET', '/traffic')).json().map((t: { path: string }) => t.path);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mokie-ignore-'));
    m = await createMokie({ port: 8080, host: '127.0.0.1', dbPath: join(dir, 'i.db'), uiDir: '/nonexistent', publicUrl: '' });
    await api('POST', '/mocks', { name: 'ping', pathPattern: '/ping', response: { status: 200, body: 'pong' } });
  });
  afterAll(async () => {
    await m.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('records everything by default', async () => {
    expect((await api('GET', '/settings')).json().ignoredPaths).toEqual([]);
    await hit('/__mokie/health');
    expect(await paths()).toContain('/__mokie/health');
  });

  it('serves ignored requests but does not record nor broadcast them', async () => {
    const s = await api('PUT', '/settings', { ignoredPaths: [' /__mokie/health ', '/ping', '/ping'] });
    expect(s.json().ignoredPaths).toEqual(['/__mokie/health', '/ping']);
    await api('DELETE', '/traffic');

    const events: string[] = [];
    const onTraffic = (t: { path: string }) => events.push(t.path);
    m.bus.on('traffic', onTraffic);
    const health = await hit('/__mokie/health');
    const ping = await hit('/ping');
    await hit('/recorded');
    m.bus.off('traffic', onTraffic);

    expect(health.json()).toEqual({ ok: true });
    expect(ping.body).toBe('pong');
    expect(await paths()).toEqual(['/recorded']);
    expect(events).toEqual(['/recorded']);
  });

  it('ignores the query string', async () => {
    await api('DELETE', '/traffic');
    await hit('/ping?x=1');
    expect(await paths()).toEqual([]);
  });

  it('rejects invalid patterns', async () => {
    const r = await api('PUT', '/settings', { ignoredPaths: ['health', '^/('] });
    expect(r.statusCode).toBe(400);
    expect(JSON.stringify(r.json().details)).toMatch(/health: deve iniziare/);
    expect((await api('GET', '/settings')).json().ignoredPaths).toEqual(['/__mokie/health', '/ping']);
    expect((await api('PUT', '/settings', { ignoredPaths: [] })).json().ignoredPaths).toEqual([]);
  });
});
