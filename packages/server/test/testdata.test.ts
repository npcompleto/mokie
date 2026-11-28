import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { datasetValue } from '@mokie/shared';
import { createMokie, type Mokie } from '../src/app.ts';
import { openDb } from '../src/db/index.ts';
import { StateStore } from '../src/state/store.ts';
import { applyEffects } from '../src/engine/effects.ts';
import { render } from '../src/engine/template.ts';
import { compare } from '../src/engine/matcher.ts';
import { itemMatches } from '../src/engine/items.ts';

const PAYMENTS = {
  CODICE_FISCALE_1: {
    payments: [
      { titleid: '12313212', amount: '123.3' },
      { titleid: '222332', amount: '1223.3' },
    ],
  },
};

describe('dataset value', () => {
  const table = {
    format: 'table' as const,
    columns: [
      { name: 'cf', type: 'string' as const },
      { name: 'titleid', type: 'string' as const },
      { name: 'amount', type: 'number' as const },
      { name: 'paid', type: 'boolean' as const },
      { name: 'meta', type: 'json' as const },
    ],
    data: [
      { cf: 'A', titleid: '1', amount: '10,5', paid: 'false', meta: '{"x":1}' },
      { cf: 'A', titleid: '2', amount: 20, paid: true, meta: '' },
      { cf: 'B', titleid: '3', amount: '', paid: 'si', extra: 'ignored' },
    ],
    keyColumn: 'cf',
  };

  it('json is written as is', () => {
    expect(datasetValue({ format: 'json', data: PAYMENTS, columns: [], shape: 'array', keyColumn: '' })).toEqual(PAYMENTS);
  });

  it('table → list of typed records (only declared columns)', () => {
    expect(datasetValue({ ...table, shape: 'array' })).toEqual([
      { cf: 'A', titleid: '1', amount: 10.5, paid: false, meta: { x: 1 } },
      { cf: 'A', titleid: '2', amount: 20, paid: true, meta: null },
      { cf: 'B', titleid: '3', amount: null, paid: true, meta: null },
    ]);
  });

  it('table → object by key / grouped by key', () => {
    const byKey = datasetValue({ ...table, shape: 'byKey' }) as Record<string, any>;
    expect(Object.keys(byKey)).toEqual(['A', 'B']);
    expect(byKey.A.titleid).toBe('2'); // last one wins
    const grouped = datasetValue({ ...table, shape: 'groupBy' }) as Record<string, any[]>;
    expect(grouped.A.map((r) => r.titleid)).toEqual(['1', '2']);
    expect(grouped.B).toHaveLength(1);
  });
});

describe('matching elements', () => {
  it('criteria objects match a subset of fields, values compared as strings', () => {
    expect(itemMatches({ titleid: '1', amount: 2 }, { titleid: 1 })).toBe(true);
    expect(itemMatches({ titleid: '1' }, { titleid: '2' })).toBe(false);
    expect(itemMatches({ a: { b: 'x', c: 1 } }, { a: { b: 'x' } })).toBe(true);
    expect(itemMatches('x', 'x')).toBe(true);
    expect(itemMatches({ a: 1 }, 'x')).toBe(false);
    expect(itemMatches({ a: undefined }, { a: undefined })).toBe(true);
  });

  it('hasItem / notHasItem conditions', () => {
    const list = PAYMENTS.CODICE_FISCALE_1.payments;
    expect(compare(list, 'hasItem', '{"titleid":"222332"}')).toBe(true);
    expect(compare(list, 'hasItem', '{"titleid":"999"}')).toBe(false);
    expect(compare(list, 'notHasItem', '{"titleid":"999"}')).toBe(true);
    expect(compare(undefined, 'hasItem', '{"titleid":"1"}')).toBe(false);
    expect(compare(['a', 'b'], 'hasItem', 'b')).toBe(true);
    // objects used as maps of records
    expect(compare({ x: { id: 1 }, y: { id: 2 } }, 'hasItem', '{"id":2}')).toBe(true);
  });

  it('find / filter / pluck / sum / array helpers', () => {
    const ctx = { state: PAYMENTS, h: { cf: 'CODICE_FISCALE_1' }, list: [{ cf: 'A', n: 1 }, { cf: 'B', n: 2 }, { cf: 'A', n: 3 }] };
    expect(render(`{{json (find list 'cf' 'A')}}`, ctx)).toBe('{"cf":"A","n":1}');
    expect(render(`{{json (filter list 'cf' 'A')}}`, ctx)).toBe('[{"cf":"A","n":1},{"cf":"A","n":3}]');
    expect(render(`{{json (filter list '{"cf":"B"}')}}`, ctx)).toBe('[{"cf":"B","n":2}]');
    expect(render(`{{json (filter list 'cf' 'Z')}}`, ctx)).toBe('[]');
    expect(render(`{{json (find list 'cf' 'Z')}}`, ctx)).toBe('null');
    expect(render(`{{json (pluck list 'n')}}`, ctx)).toBe('[1,2,3]');
    expect(render(`{{sum list 'n'}}`, ctx)).toBe('6');
    expect(render(`{{json (default (get state (concat 'NOPE' '.payments')) (array))}}`, ctx)).toBe('[]');
    expect(render(`{{json (find (get state (concat h.cf '.payments')) 'titleid' '222332')}}`, ctx)).toBe(
      '{"titleid":"222332","amount":"1223.3"}',
    );
  });
});

describe('pull / update effects', () => {
  const fresh = () => {
    const s = new StateStore(openDb(':memory:'));
    s.set('pagamenti', structuredClone(PAYMENTS));
    return s;
  };
  const ctx = (s: StateStore, extra: Record<string, unknown> = {}) => ({ state: s.all(), headers: { personid: 'CODICE_FISCALE_1' }, ...extra });

  it('pull removes the matching elements', () => {
    const s = fresh();
    applyEffects(
      [{ op: 'pull', path: 'pagamenti.{{headers.personid}}.payments', value: '{"titleid":"{{body.titleid}}"}' }],
      s,
      ctx(s, { body: { titleid: '12313212' } }),
    );
    expect(s.get('pagamenti.CODICE_FISCALE_1.payments')).toEqual([{ titleid: '222332', amount: '1223.3' }]);
  });

  it('pull with no match changes nothing', () => {
    const s = fresh();
    applyEffects([{ op: 'pull', path: 'pagamenti.CODICE_FISCALE_1.payments', value: '{"titleid":"nope"}' }], s, ctx(s));
    expect(s.get('pagamenti')).toEqual(PAYMENTS);
    applyEffects([{ op: 'pull', path: 'missing.list', value: '{"a":1}' }], s, ctx(s));
    expect(s.get('missing')).toBeUndefined();
  });

  it('pull works on objects of records too', () => {
    const s = fresh();
    s.set('users', { u1: { role: 'admin' }, u2: { role: 'user' }, u3: { role: 'user' } });
    applyEffects([{ op: 'pull', path: 'users', value: '{"role":"user"}' }], s, ctx(s));
    expect(s.get('users')).toEqual({ u1: { role: 'admin' } });
  });

  it('update merges into the matching elements', () => {
    const s = fresh();
    applyEffects(
      [
        {
          op: 'update',
          path: 'pagamenti.{{headers.personid}}.payments',
          match: '{"titleid":"{{body.titleid}}"}',
          value: '{"status":"PAID","paidAt":"{{body.at}}"}',
        },
      ],
      s,
      ctx(s, { body: { titleid: '222332', at: '2026-01-01' } }),
    );
    expect(s.get('pagamenti.CODICE_FISCALE_1.payments')).toEqual([
      { titleid: '12313212', amount: '123.3' },
      { titleid: '222332', amount: '1223.3', status: 'PAID', paidAt: '2026-01-01' },
    ]);
  });
});

// ---------------------------------------------------------------- API + end to end

let m: Mokie;
let dir: string;
const config = (dbPath: string) => ({ port: 8080, host: '127.0.0.1', dbPath, uiDir: '/nonexistent', publicUrl: '' });
const api = async (method: string, url: string, payload?: unknown) => {
  const r = await m.app.inject({ method: method as any, url: `/_admin/api${url}`, payload: payload as any });
  if (r.statusCode >= 400) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
  return r.json();
};
const hit = (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  m.app.inject({ method: method as any, url, payload: payload as any, headers: { host: 'mokie.test', ...headers } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mokie-testdata-'));
  m = await createMokie(config(join(dir, 't.db')));
});
afterAll(async () => {
  await m.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('test data: API and payment scenario', () => {
  let dsId: number;

  it('creates a dataset (not loaded yet) and loads it into the state', async () => {
    const d = await api('POST', '/datasets', { name: 'Pagamenti', target: 'pagamenti', format: 'json', data: PAYMENTS });
    dsId = d.id;
    expect(d.status).toBe('notLoaded');
    expect((await api('GET', '/state')).pagamenti).toBeUndefined();
    expect((await api('POST', `/datasets/${dsId}/load`)).status).toBe('loaded');
    expect((await api('GET', '/state')).pagamenti).toEqual(PAYMENTS);
  });

  it('paying a title removes it; the dataset shows as modified; restore brings it back', async () => {
    await api('POST', '/mocks', {
      name: 'lista pagamenti',
      method: 'GET',
      pathPattern: '/payments',
      response: {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: `{{#with (get state (concat 'pagamenti.' headers.personid '.payments'))}}{{json this}}{{else}}[]{{/with}}`,
      },
    });
    await api('POST', '/mocks', {
      name: 'paga titolo',
      method: 'POST',
      pathPattern: '/payments/pay',
      conditions: [
        { source: 'state', key: 'pagamenti.{{headers.personid}}.payments', operator: 'hasItem', value: '{"titleid":"{{body.titleid}}"}' },
      ],
      effects: [{ op: 'pull', path: 'pagamenti.{{headers.personid}}.payments', value: '{"titleid":"{{body.titleid}}"}' }],
      response: { status: 200, headers: { 'content-type': 'application/json' }, body: '{"paid":"{{body.titleid}}"}' },
    });
    await api('POST', '/mocks', {
      name: 'titolo non trovato',
      method: 'POST',
      pathPattern: '/payments/pay',
      priority: -1,
      response: { status: 404, headers: { 'content-type': 'application/json' }, body: '{"error":"TITLE_NOT_FOUND"}' },
    });
    const who = { personid: 'CODICE_FISCALE_1' };

    expect((await hit('GET', '/payments', undefined, who)).json()).toHaveLength(2);
    expect((await hit('GET', '/payments', undefined, { personid: 'UNKNOWN' })).json()).toEqual([]);

    const paid = await hit('POST', '/payments/pay', { titleid: '12313212' }, who);
    expect(paid.statusCode).toBe(200);
    expect((await hit('GET', '/payments', undefined, who)).json()).toEqual([{ titleid: '222332', amount: '1223.3' }]);

    // paying it again: hasItem fails → the fallback mock answers
    const again = await hit('POST', '/payments/pay', { titleid: '12313212' }, who);
    expect(again.statusCode).toBe(404);

    const [ds] = await api('GET', '/datasets');
    expect(ds.status).toBe('modified');

    await api('POST', `/datasets/${dsId}/load`);
    expect((await hit('GET', '/payments', undefined, who)).json()).toHaveLength(2);
    expect((await api('GET', '/datasets'))[0].status).toBe('loaded');
  });

  it('table datasets: validation, shapes and "restore all"', async () => {
    await expect(
      api('POST', '/datasets', { name: 'Bad', target: 'bad', format: 'table', data: [], columns: [{ name: 'a' }], shape: 'byKey', keyColumn: 'zz' }),
    ).rejects.toThrow(/colonna chiave/);
    const t = await api('POST', '/datasets', {
      name: 'Clienti',
      target: 'anagrafica.clienti',
      format: 'table',
      columns: [
        { name: 'cf', type: 'string' },
        { name: 'nome', type: 'string' },
        { name: 'eta', type: 'number' },
      ],
      data: [
        { cf: 'AAA', nome: 'Mario', eta: '40' },
        { cf: 'BBB', nome: 'Anna', eta: '35' },
      ],
      shape: 'byKey',
      keyColumn: 'cf',
    });
    await api('POST', '/datasets/load-all');
    const s = await api('GET', '/state');
    expect(s.anagrafica.clienti).toEqual({ AAA: { cf: 'AAA', nome: 'Mario', eta: 40 }, BBB: { cf: 'BBB', nome: 'Anna', eta: 35 } });
    expect((await api('GET', '/datasets')).every((d: { status: string }) => d.status === 'loaded')).toBe(true);
    // the rest of the state is untouched by loading
    await api('PUT', '/state/key', { path: 'other', value: 1 });
    await api('POST', `/datasets/${t.id}/load`);
    expect((await api('GET', '/state')).other).toBe(1);
  });

  it('enabling a collection loads its datasets', async () => {
    const col = await api('POST', '/collections', { name: 'Scenario bloccato', enabled: false });
    await api('POST', '/datasets', { name: 'Blocchi', target: 'blocchi', format: 'json', data: { AAA: true }, collectionId: col.id });
    expect((await api('GET', '/state')).blocchi).toBeUndefined();
    // a disabled collection's datasets are not "in use"
    await api('POST', '/datasets/load-all');
    expect((await api('GET', '/state')).blocchi).toBeUndefined();
    await api('PUT', `/collections/${col.id}`, { name: 'Scenario bloccato', enabled: true });
    expect((await api('GET', '/state')).blocchi).toEqual({ AAA: true });
  });

  it('export / import round trip', async () => {
    const bundle = await api('GET', '/export');
    expect(bundle.datasets.map((d: { name: string }) => d.name).sort()).toEqual(['Blocchi', 'Clienti', 'Pagamenti']);
    expect(bundle.datasets.find((d: { name: string }) => d.name === 'Blocchi').collection).toBe('Scenario bloccato');
    const r = await api('POST', '/import?mode=replace', bundle);
    expect(r.datasets).toBe(3);
    const after = await api('GET', '/datasets');
    expect(after).toHaveLength(3);
    expect(after.find((d: { name: string }) => d.name === 'Blocchi').collectionId).not.toBeNull();
  });

  it('loadOnStart datasets are restored when the server starts', async () => {
    const [ds] = (await api('GET', '/datasets')).filter((d: { name: string }) => d.name === 'Pagamenti');
    await api('PUT', `/datasets/${ds.id}`, { ...ds, loadOnStart: true });
    await hit('POST', '/payments/pay', { titleid: '222332' }, { personid: 'CODICE_FISCALE_1' });
    expect((await api('GET', '/state')).pagamenti.CODICE_FISCALE_1.payments).toHaveLength(1);
    await m.close();
    m = await createMokie(config(join(dir, 't.db')));
    expect((await api('GET', '/state')).pagamenti).toEqual(PAYMENTS);
  });

  it('script API: state.find / filter / pull / update', async () => {
    await api('POST', '/mocks', {
      name: 'script',
      method: 'POST',
      pathPattern: '/script-pay',
      script: `const p = 'pagamenti.' + headers.personid + '.payments';
const t = state.find(p, { titleid: body.titleid });
if (!t) return respond(404, { error: 'not found' });
state.update(p, { titleid: body.titleid }, { status: 'PAID' });
const updated = state.find(p, { titleid: body.titleid });
const removed = state.pull(p, { status: 'PAID' });
return respond(200, { updated, removed, left: state.filter(p, {}) });`,
    });
    const r = await hit('POST', '/script-pay', { titleid: '12313212' }, { personid: 'CODICE_FISCALE_1' });
    expect(r.json()).toEqual({
      updated: { titleid: '12313212', amount: '123.3', status: 'PAID' },
      removed: 1,
      left: [{ titleid: '222332', amount: '1223.3' }],
    });
  });
});
