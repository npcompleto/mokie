import { describe, expect, it } from 'vitest';
import { MockInputSchema, type Mock, type TrafficEntry } from '@mokie/shared';
import { compare, evaluateCondition, evaluateMock, findMock, matchPath } from '../src/engine/matcher.ts';
import { render, renderValue, validateTemplate } from '../src/engine/template.ts';
import { flattenHeaders, isTextual, parseBody, parseCookies, parseQuery, toMokieRequest } from '../src/engine/request.ts';
import { openDb } from '../src/db/index.ts';
import { StateStore } from '../src/state/store.ts';
import { applyEffects } from '../src/engine/effects.ts';
import { checkSyntax } from '../src/engine/sandbox.ts';
import { inferPathPattern, trafficToMock } from '../src/traffic/toMock.ts';
import { renderErrorPage, renderFlowPage, renderResultPage } from '../src/flows/page.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const request = (url: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
  const r = toMokieRequest({ method: o.method ?? 'GET', url, headers: { host: 'h.test', ...o.headers }, rawBody: Buffer.from(o.body ?? '') }, '');
  return r;
};
const mock = (o: Record<string, unknown>): Mock => ({ ...MockInputSchema.parse({ name: 'm', pathPattern: '/', ...o }), id: 1, createdAt: '', updatedAt: '' });

describe('template helpers', () => {
  it('uuid, now, randomInt', () => {
    expect(render('{{uuid}}', {})).toMatch(UUID_RE);
    expect(render('{{now}}', {})).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(render("{{now 'date'}}", {})).toMatch(/^\d{4}-\d\d-\d\d$/);
    const epoch = Number(render("{{now 'epoch'}}", {}));
    expect(Math.abs(epoch - Date.now() / 1000)).toBeLessThan(5);
    expect(Number(render("{{now 'epochMs'}}", {}))).toBeGreaterThan(epoch * 1000 - 1000);
    for (let i = 0; i < 20; i++) {
      const n = Number(render('{{randomInt 3 5}}', {}));
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(5);
    }
    const d = Number(render('{{randomInt}}', {}));
    expect(d).toBeGreaterThanOrEqual(0);
    expect(d).toBeLessThanOrEqual(1000);
  });

  it('comparison, logic and math', () => {
    const c = { a: 2, b: '2', s: '' };
    expect(render('{{ne a 3}} {{ne a b}}', c)).toBe('true false');
    expect(render('{{gt a 1}} {{gt a 2}} {{lt a 3}} {{lt a 2}}', c)).toBe('true false true false');
    expect(render('{{and true a}} {{and true s}} {{or s a}} {{or s 0}}', c)).toBe('true false true false');
    expect(render('{{not s}} {{not a}}', c)).toBe('true false');
    expect(render('{{add a 3}} {{sub a 3}} {{mul a 3}}', c)).toBe('5 -1 6');
  });

  it('strings, encoding, length, json, default', () => {
    expect(render("{{upper 'aB'}} {{lower 'aB'}} {{upper nothing}}", {})).toBe('AB ab ');
    expect(render("{{base64 'hi'}} {{urlencode 'a b&c'}}", {})).toBe('aGk= a%20b%26c');
    expect(render("{{length l}} {{length 'abc'}} {{length o}} {{length n}} {{length missing}}", { l: [1, 2], o: { x: 1 }, n: 5 })).toBe('2 3 1 0 0');
    expect(render('{{json o true}}', { o: { a: 1 } })).toBe('{\n  "a": 1\n}');
    expect(render("{{json o 'pretty'}}", { o: [1] })).toBe('[\n  1\n]');
    expect(render('{{json missing}}', {})).toBe('null');
    expect(render("{{default x 'd'}} {{default e 'd'}} {{default z 'd'}} {{default v 'd'}}", { x: null, e: '', z: 0, v: 'v' })).toBe('d d 0 v');
    expect(render("{{concat 'a' n 'b'}}", { n: null })).toBe('ab');
  });

  it('object, array, get with empty path', () => {
    expect(renderValue('{{json (object a=1 b=x)}}', { x: 'y' })).toEqual({ a: 1, b: 'y' });
    expect(renderValue('{{json (object)}}', {})).toEqual({});
    expect(renderValue('{{json (array 1 "a")}}', {})).toEqual([1, 'a']);
    expect(renderValue("{{json (get o '')}}", { o: { a: 1 } })).toEqual({ a: 1 });
    expect(render('{{sum l}}', { l: [1, '2', 'x'] })).toBe('3');
  });

  it('id is stable within a request (runtime) and random without one', () => {
    const ids = new Map<string, string>();
    const __runtime = { flowUrl: () => 'u', id: (n: string) => ids.get(n) ?? (ids.set(n, `id-${n}`), ids.get(n)!) };
    expect(render("{{id 'order'}} {{id 'order'}} {{id}}", { __runtime })).toBe('id-order id-order id-default');
    const [a, b] = render("{{id 'x'}} {{id 'x'}}", {}).split(' ');
    expect(a).toMatch(UUID_RE);
    expect(a).not.toBe(b);
  });

  it('flowUrl needs the runtime', () => {
    const calls: unknown[] = [];
    const __runtime = { flowUrl: (s: string, c: Record<string, unknown>) => (calls.push([s, c]), `/p/${s}`), id: () => '' };
    expect(render("{{flowUrl 'pay' redirectUrl=u}}", { u: 'http://r', __runtime })).toBe('/p/pay');
    expect(calls).toEqual([['pay', { redirectUrl: 'http://r' }]]);
    expect(() => render("{{flowUrl 'pay'}}", {})).toThrow(/flowUrl non disponibile/);
  });

  it('JSON braces next to expressions are not triple-stash', () => {
    expect(render('{"a":{"b":{{x}}}}', { x: 1 })).toBe('{"a":{"b":1}}');
    expect(render('{{{x}}}', { x: 1 })).toBe('{1}');
    expect(render('no template', {})).toBe('no template');
  });

  it('renderValue / validateTemplate', () => {
    expect(renderValue('   ', {})).toBe('');
    expect(renderValue('{{n}}', { n: 3 })).toBe(3);
    expect(validateTemplate('{{#if a}}x{{/if}}')).toBeNull();
    expect(validateTemplate('{{#if a}}x')).toMatch(/if/);
    expect(checkSyntax('return 1')).toBeNull();
    expect(checkSyntax('return (')).toBeTruthy();
  });
});

describe('path matching', () => {
  it('optional params, encoded segments, cache', () => {
    expect(matchPath('/a/:x?', '/a')).toEqual({ x: '' });
    expect(matchPath('/a/:x?', '/a/1')).toEqual({ x: '1' });
    expect(matchPath('/u/:name', '/u/Mario%20Rossi')).toEqual({ name: 'Mario Rossi' });
    expect(matchPath('/u/:name', '/u/%E0%A4%A')).toEqual({ name: '%E0%A4%A' }); // invalid encoding kept as is
    expect(matchPath('/u/:name', '/u/x')).toEqual({ name: 'x' }); // cached pattern
    expect(matchPath('/a.b', '/aXb')).toBeNull(); // dots are literal
    expect(matchPath('/', '/')).toEqual({});
  });
});

describe('compare operators', () => {
  it('negations, numbers, regex', () => {
    expect(compare('a', 'notEquals', 'b')).toBe(true);
    expect(compare(undefined, 'notEquals', '')).toBe(false);
    expect(compare(undefined, 'equals', '')).toBe(false);
    expect(compare('abc', 'notContains', 'x')).toBe(true);
    expect(compare(['a', 'b'], 'notContains', 'a')).toBe(false);
    expect(compare(undefined, 'notContains', 'a')).toBe(true);
    expect(compare(undefined, 'contains', 'a')).toBe(false);
    expect(compare('x', 'regex', '(')).toBe(false); // invalid regex never matches
    expect(compare(undefined, 'regex', '.*')).toBe(false);
    expect(compare(2, 'lt', '3')).toBe(true);
    expect(compare(undefined, 'gt', '-1')).toBe(false);
    expect(compare(null, 'exists', '')).toBe(false);
  });
});

describe('conditions on a request', () => {
  const req = {
    ...request('/orders/7?tag=a&tag=b&q=1', {
      method: 'POST',
      headers: { 'X-Tenant': 'acme', cookie: 'sid=abc; theme=dark%20blue; broken; bad=%E0%A4%A', 'content-type': 'application/json' },
      body: '{"order":{"id":7,"lines":[{"sku":"A"},{"sku":"B"}]},"type":"card"}',
    }),
    params: { id: '7' },
  };
  const state = { orders: { '7': { status: 'PAID' } } };
  const ev = (c: Record<string, unknown>) => evaluateCondition({ operator: 'equals', value: '', key: '', ...c } as any, req, state, { params: req.params });

  it('reads every source', () => {
    expect(ev({ source: 'header', key: 'x-TENANT', value: 'acme' }).passed).toBe(true);
    expect(ev({ source: 'query', key: 'tag', operator: 'contains', value: 'b' }).passed).toBe(true);
    expect(ev({ source: 'cookie', key: 'theme', value: 'dark blue' }).passed).toBe(true);
    expect(ev({ source: 'cookie', key: 'bad', value: '%E0%A4%A' }).passed).toBe(true);
    expect(ev({ source: 'cookie', key: 'broken', operator: 'notExists' }).passed).toBe(true);
    expect(ev({ source: 'param', key: 'id', value: '7' }).passed).toBe(true);
    expect(ev({ source: 'body', key: 'type', value: 'card' }).passed).toBe(true);
    expect(ev({ source: 'body', key: '$.order.id', value: '7' }).passed).toBe(true);
    expect(ev({ source: 'body', key: '$.order.lines[*].sku', operator: 'contains', value: 'B' }).actual).toEqual(['A', 'B']);
    expect(ev({ source: 'body', key: '$.nope', operator: 'notExists' }).passed).toBe(true);
    expect(ev({ source: 'body', key: '$', operator: 'contains', value: '"type":"card"' }).passed).toBe(true);
    expect(ev({ source: 'state', key: 'orders.{{params.id}}.status', value: 'PAID' }).passed).toBe(true);
  });

  it('script conditions and errors', () => {
    expect(ev({ source: 'script', value: 'req.body.order.lines.length === 2 && state.orders["7"].status === "PAID"' }).passed).toBe(true);
    const bad = ev({ source: 'script', value: 'nope.x' });
    expect(bad.passed).toBe(false);
    expect(bad.error).toMatch(/nope/);
    expect(ev({ source: 'header', key: '{{#if}}' }).error).toBeTruthy();
  });

  it('body conditions on a non-JSON body', () => {
    const r = { ...request('/', { body: 'plain', headers: { 'content-type': 'text/plain' } }), params: {} };
    expect(evaluateCondition({ source: 'body', key: '$.a', operator: 'notExists', value: '' }, r, {}, {}).passed).toBe(true);
  });

  it('evaluateMock: method, ANY, AND / OR, findMock', () => {
    const conds = [
      { source: 'query', key: 'q', operator: 'equals', value: '1' },
      { source: 'query', key: 'q', operator: 'equals', value: '2' },
    ];
    const ctx = () => ({});
    expect(evaluateMock(mock({ method: 'GET', pathPattern: '/orders/:id' }), req, state, ctx)).toMatchObject({ methodOk: false, matched: false });
    expect(evaluateMock(mock({ method: 'ANY', pathPattern: '/orders/:id' }), req, state, ctx)).toMatchObject({ matched: true, params: { id: '7' } });
    expect(evaluateMock(mock({ method: 'POST', pathPattern: '/x' }), req, state, ctx)).toMatchObject({ pathOk: false, matched: false });
    expect(evaluateMock(mock({ method: 'POST', pathPattern: '/orders/:id', conditions: conds }), req, state, ctx).matched).toBe(false);
    expect(evaluateMock(mock({ method: 'POST', pathPattern: '/orders/:id', conditions: conds, conditionMode: 'any' }), req, state, ctx).matched).toBe(true);
    expect(findMock([mock({ pathPattern: '/none' })], req, state, ctx)).toBeNull();
  });
});

describe('request parsing', () => {
  it('headers, query, cookies', () => {
    expect(flattenHeaders({ A: 'x', b: ['1', '2'], c: undefined })).toEqual({ a: 'x', b: '1, 2' });
    expect(parseQuery('a=1&a=2&a=3&b=')).toEqual({ a: ['1', '2', '3'], b: '' });
    expect(parseCookies(undefined)).toEqual({});
    expect(parseCookies('a=1; =x; b = 2 ')).toEqual({ a: '1', '': 'x', b: '2' });
  });

  it('textual content types', () => {
    expect(isTextual(undefined)).toBe(true);
    expect(isTextual('application/vnd.api+json')).toBe(true);
    expect(isTextual('text/csv')).toBe(true);
    expect(isTextual('image/png')).toBe(false);
    expect(isTextual('application/octet-stream')).toBe(false);
  });

  it('bodies', () => {
    const b = (s: string, ct?: string) => parseBody(Buffer.from(s), ct);
    expect(b('')).toBeUndefined();
    expect(b('{"a":1}', 'application/json')).toEqual({ a: 1 });
    expect(b('{bad', 'application/json')).toBe('{bad');
    expect(b('a=1&b=2', 'application/x-www-form-urlencoded')).toEqual({ a: '1', b: '2' });
    expect(b('  [1,2]')).toEqual([1, 2]);
    expect(b('{nope')).toBe('{nope');
    expect(b('hello', 'text/plain')).toBe('hello');
  });

  it('builds the request (url without leading slash, base url)', () => {
    const r = toMokieRequest({ method: 'GET', url: 'x/y?a=1', headers: { host: 'h:1' }, rawBody: Buffer.alloc(0) }, '');
    expect(r).toMatchObject({ path: '/x/y', query: { a: '1' } });
    expect(toMokieRequest({ method: 'GET', url: '/', headers: {}, rawBody: Buffer.alloc(0) }, 'https://pub.test/').baseUrl).toMatch(/^https:\/\/pub\.test/);
  });
});

describe('state store', () => {
  const store = () => new StateStore(openDb(':memory:'));

  it('get / set / merge / remove', () => {
    const s = store();
    s.set('a.b', 1);
    expect(s.get('')).toEqual({ a: { b: 1 } });
    expect(s.get('a.missing')).toBeUndefined();
    s.merge('a', { c: 2 });
    expect(s.get('a')).toEqual({ b: 1, c: 2 });
    s.merge('a.b', { x: 1 }); // not an object → replaced
    expect(s.get('a.b')).toEqual({ x: 1 });
    s.merge('list', [1]);
    expect(s.get('list')).toEqual([1]);
    s.remove('a.b');
    expect(s.get('a')).toEqual({ c: 2 });
    s.remove('a');
    expect(s.get('a')).toBeUndefined();
    s.set('', { fresh: true });
    expect(s.all()).toEqual({ fresh: true });
    s.remove('');
    expect(s.all()).toEqual({});
    s.set('x', 1);
    s.set('', null);
    expect(s.all()).toEqual({});
  });

  it('returned values are copies', () => {
    const s = store();
    s.set('o', { n: 1 });
    (s.get('o') as { n: number }).n = 2;
    s.all().o.n = 3;
    expect(s.get('o')).toEqual({ n: 1 });
  });

  it('pull / updateWhere edge cases', () => {
    const s = store();
    s.set('n', 5);
    expect(s.pull('n', {})).toBe(0);
    expect(s.pull('missing', {})).toBe(0);
    expect(s.updateWhere('n', {}, {})).toBe(0);
    s.set('m', { a: { k: 1 }, b: { k: 2 } });
    expect(s.updateWhere('m', { k: 2 }, { done: true })).toBe(1);
    expect(s.get('m')).toEqual({ a: { k: 1 }, b: { k: 2, done: true } });
    expect(s.updateWhere('m', { k: 9 }, { done: true })).toBe(0);
    s.set('l', [{ k: 1 }, 'x']);
    expect(s.updateWhere('l', { k: 1 }, 'replaced')).toBe(1);
    expect(s.get('l')).toEqual(['replaced', 'x']);
  });

  it('notifies listeners with the changed top-level keys', () => {
    const s = store();
    const seen: string[][] = [];
    const off = s.onChange((k) => seen.push(k));
    s.set('a.b', 1);
    s.replaceAll({ c: 1 });
    off();
    s.set('z', 1);
    expect(seen).toEqual([['a'], ['a', 'c']]);
  });

  it('batch rolls back memory and DB on error', () => {
    const db = openDb(':memory:');
    const s = new StateStore(db);
    s.set('keep', 1);
    expect(() =>
      s.batch(() => {
        s.set('keep', 2);
        s.set('other', 1);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(s.all()).toEqual({ keep: 1 });
    expect(new StateStore(db).all()).toEqual({ keep: 1 });
  });

  it('persists and reloads from the DB', () => {
    const db = openDb(':memory:');
    const s = new StateStore(db);
    s.set('a', { b: [1] });
    s.set('gone', 1);
    s.remove('gone');
    expect(new StateStore(db).all()).toEqual({ a: { b: [1] } });
  });

  it('snapshots', () => {
    const s = store();
    s.set('v', 1);
    const id = s.saveSnapshot('first');
    s.set('v', 2);
    s.set('w', 1);
    expect(s.listSnapshots()).toEqual([{ id, name: 'first', createdAt: expect.any(String) }]);
    expect(s.restoreSnapshot(id)).toBe(true);
    expect(s.all()).toEqual({ v: 1 });
    expect(s.restoreSnapshot(999)).toBe(false);
    s.deleteSnapshot(id);
    expect(s.listSnapshots()).toEqual([]);
  });
});

describe('effects', () => {
  it('incr with a custom or invalid amount, merge, remove', () => {
    const s = new StateStore(openDb(':memory:'));
    applyEffects(
      [
        { op: 'incr', path: 'n', value: '5' },
        { op: 'incr', path: 'n', value: '{{by}}' },
        { op: 'incr', path: 'n', value: 'abc' },
        { op: 'set', path: 'o', value: '{"a":1}' },
        { op: 'merge', path: 'o', value: '{"b":{{state.n}}}' },
        { op: 'set', path: 'tmp', value: 'x' },
        { op: 'remove', path: 'tmp', value: '' },
      ] as any,
      s,
      { by: -2 },
    );
    expect(s.all()).toEqual({ n: 4, o: { a: 1, b: 4 } });
    applyEffects([], s, {});
  });

  it('a failing effect leaves the state untouched', () => {
    const s = new StateStore(openDb(':memory:'));
    s.set('n', 1);
    expect(() =>
      applyEffects(
        [
          { op: 'incr', path: 'n', value: '' },
          { op: 'set', path: 'x', value: '{{#if}}' },
        ] as any,
        s,
        {},
      ),
    ).toThrow();
    expect(s.all()).toEqual({ n: 1 });
  });
});

describe('traffic → mock', () => {
  const entry = (o: Partial<TrafficEntry>): TrafficEntry => ({
    id: 5,
    ts: '',
    method: 'GET',
    url: '/',
    path: '/',
    reqHeaders: {},
    reqBody: '',
    status: 200,
    resHeaders: {},
    resBody: '',
    durationMs: 1,
    source: 'proxy',
    mockId: null,
    backendId: null,
    note: '',
    wire: null,
    ...o,
  });

  it('infers ids of every kind, with unique names', () => {
    expect(inferPathPattern('/').pattern).toBe('/');
    expect(inferPathPattern('/123').pattern).toBe('/:id');
    expect(inferPathPattern('/categories/0123456789abcdef0').pattern).toBe('/categories/:categoryId');
    expect(inferPathPattern('/tokens/abcdefghij0123456789xyz').pattern).toBe('/tokens/:tokenId');
    expect(inferPathPattern('/items/1/items/2')).toEqual({ pattern: '/items/:itemId/items/:itemId_', params: { itemId: '1', itemId_: '2' } });
    expect(inferPathPattern('/user/settings').pattern).toBe('/user/settings');
  });

  it('builds the draft: headers, pretty JSON, suggested conditions', () => {
    const d = trafficToMock(
      entry({
        method: 'POST',
        url: '/orders/9?lang=it',
        path: '/orders/9',
        status: 201,
        reqHeaders: { authorization: 'Bearer t', 'x-other': 'no', 'content-type': 'application/json' },
        reqBody: '{"amount":10,"note":null,"nested":{"a":1},"flag":true}',
        resHeaders: { 'content-type': 'application/json', 'x-ignored': '1', location: '/orders/9' },
        resBody: '{"id":9}',
      }),
    );
    expect(d.mock).toMatchObject({
      name: 'POST /orders/9',
      method: 'POST',
      pathPattern: '/orders/:orderId',
      response: { status: 201, headers: { 'content-type': 'application/json', location: '/orders/9' }, body: '{\n  "id": 9\n}' },
      createdFromTrafficId: 5,
    });
    expect(d.suggestedConditions).toEqual([
      { source: 'param', key: 'orderId', operator: 'equals', value: '9' },
      { source: 'query', key: 'lang', operator: 'equals', value: 'it' },
      { source: 'header', key: 'authorization', operator: 'equals', value: 'Bearer t' },
      { source: 'header', key: 'content-type', operator: 'equals', value: 'application/json' },
      { source: 'body', key: '$.amount', operator: 'equals', value: '10' },
      { source: 'body', key: '$.note', operator: 'equals', value: 'null' },
      { source: 'body', key: '$.flag', operator: 'equals', value: 'true' },
    ]);
  });

  it('keeps invalid JSON and non-JSON bodies raw; unknown methods become ANY', () => {
    expect(trafficToMock(entry({ resHeaders: { 'content-type': 'application/json' }, resBody: '{bad' })).mock.response.body).toBe('{bad');
    expect(trafficToMock(entry({ resHeaders: { 'content-type': 'text/plain' }, resBody: '{"a":1}' })).mock.response.body).toBe('{"a":1}');
    const d = trafficToMock(entry({ method: 'PROPFIND', reqBody: '[1,2]' }));
    expect(d.mock.method).toBe('ANY');
    expect(d.suggestedConditions).toEqual([]);
  });
});

describe('flow pages', () => {
  const page = { id: 1, slug: 'pay', title: 'Paga <subito>', description: 'desc', redirectTemplate: '', ttlSeconds: 0, ctas: [] };
  const session = { token: 'tok', pageSlug: 'pay', context: { orderId: 1, meta: { a: 1 } }, status: 'pending', chosenCta: null, createdAt: '', completedAt: null };

  it('escapes content and shows the context', () => {
    const html = renderFlowPage(page as any, session as any, '/__mokie/p/tok');
    expect(html).toContain('Paga &lt;subito&gt;');
    expect(html).toContain('Nessuna azione configurata');
    expect(html).toContain('{&quot;a&quot;:1}');
  });

  it('buttons with colors and outcomes', () => {
    const ctas = [
      { id: 'ok', label: 'OK', color: 'green', outcome: 'Pagato', redirectParams: {}, effects: [], delayMs: 0 },
      { id: 'k o', label: 'KO', color: 'nope', outcome: '', redirectParams: {}, effects: [], delayMs: 0 },
    ];
    const html = renderFlowPage({ ...page, ctas } as any, session as any, '/b');
    expect(html).toContain('action="/b/cta/ok"');
    expect(html).toContain('action="/b/cta/k%20o"');
    expect(html).toContain('<small>Pagato</small>');
    expect(html).toContain('background:#3b6fd8'); // unknown color → blue
  });

  it('result and error pages', () => {
    const cta = { id: 'ok', label: 'OK', outcome: 'fatto' } as any;
    expect(renderResultPage(page as any, cta)).toContain('Azione registrata: OK');
    expect(renderResultPage(page as any, cta, 'manca <url>')).toContain('manca &lt;url&gt;');
    expect(renderErrorPage('T', "l'errore")).toContain('l&#39;errore');
  });
});
