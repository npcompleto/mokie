import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMokie, type Mokie } from '../src/app.ts';
import { fiscalCode, fiscalCodeCheck, fromPattern, parseDateSpec, randomDate } from '../src/testdata/generators.ts';

describe('generators', () => {
  it('pattern: # digit, ? letter, * either, \\ literal', () => {
    expect(fromPattern('POL-######')).toMatch(/^POL-\d{6}$/);
    expect(fromPattern('\\#??-***')).toMatch(/^#[A-Z]{2}-[A-Z0-9]{3}$/);
  });

  it('codice fiscale: valid check character, matches the given person', () => {
    expect(fiscalCodeCheck('RSSMRA80A01H501')).toBe('U');
    expect(fiscalCode({ surname: 'Rossi', name: 'Mario', birthDate: '1980-01-01', sex: 'M', birthPlace: 'H501' })).toBe('RSSMRA80A01H501U');
    // women: day + 40
    expect(fiscalCode({ surname: 'Bianchi', name: 'Giulia', birthDate: '1990-07-15', sex: 'F', birthPlace: 'A662' })).toBe('BNCGLI90L55A662B');
    const random = fiscalCode();
    expect(random).toMatch(/^[A-Z]{6}\d{2}[ABCDEHLMPRST]\d{2}[A-Z]\d{3}[A-Z]$/);
    expect(fiscalCodeCheck(random.slice(0, 15))).toBe(random[15]);
  });

  it('dates: absolute, today, relative; random in the range', () => {
    const today = new Date('2026-06-15T10:00:00Z');
    expect(parseDateSpec('oggi', today).toISOString().slice(0, 10)).toBe('2026-06-15');
    expect(parseDateSpec('-30d', today).toISOString().slice(0, 10)).toBe('2026-05-16');
    expect(parseDateSpec('+2m', today).toISOString().slice(0, 10)).toBe('2026-08-15');
    expect(parseDateSpec('-1y', today).toISOString().slice(0, 10)).toBe('2025-06-15');
    expect(() => parseDateSpec('ieri')).toThrow(/data non valida/);
    for (let i = 0; i < 20; i++) {
      const d = randomDate('2024-01-01', '2024-01-10');
      expect(d >= '2024-01-01' && d <= '2024-01-10').toBe(true);
    }
  });
});

describe('test objects', () => {
  let dir: string;
  let m: Mokie;
  const api = async (method: string, url: string, payload?: unknown) => {
    const r = await m.app.inject({ method: method as any, url: `/_admin/api${url}`, payload: payload as any, headers: { host: 'localhost' } });
    return { status: r.statusCode, json: r.body ? r.json() : undefined };
  };
  const ok = async (method: string, url: string, payload?: unknown) => {
    const r = await api(method, url, payload);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    return r.json;
  };
  let polizza: any;
  let sinistro: any;
  let persona: any;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mokie-objects-'));
    m = await createMokie({ port: 0, host: '127.0.0.1', dbPath: join(dir, 'mokie.db'), uiDir: '/nonexistent', publicUrl: '' });
  });
  afterAll(async () => {
    await m.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a type with manual and random fields', async () => {
    polizza = await ok('POST', '/object-types', {
      name: 'Polizza',
      target: 'rinnovi.polizze',
      keyField: 'numero',
      fields: [
        { id: 'f1', name: 'numero', kind: 'pattern', pattern: 'POL-######' },
        { id: 'f2', name: 'prodotto', kind: 'list', values: ['AUTO01', 'CASA02'] },
        { id: 'f3', name: 'premio', kind: 'randomNumber', min: 100, max: 900, decimals: 2 },
        { id: 'f4', name: 'decorrenza', kind: 'randomDate', from: '-1y', to: 'oggi' },
        { id: 'f5', name: 'note', kind: 'text' },
      ],
    });
    expect(polizza).toMatchObject({ name: 'Polizza', status: 'notLoaded', instances: [] });
  });

  it('instances get their random values at creation, different from each other, and keep them', async () => {
    const a = await ok('POST', `/object-types/${polizza.id}/instances`, { name: 'mario', values: { note: 'prima' } });
    expect(a.instance.values).toMatchObject({ numero: expect.stringMatching(/^POL-\d{6}$/), prodotto: expect.stringMatching(/AUTO01|CASA02/), note: 'prima' });
    expect(typeof a.instance.values.premio).toBe('number');
    const b = await ok('POST', `/object-types/${polizza.id}/instances`, { name: 'anna' });
    expect(b.instance.values.numero).not.toBe(a.instance.values.numero);
    expect(b.instance.values.note).toBe('');
    // default JSON: every field, with its type
    const mario = b.type.instances.find((i: any) => i.name === 'mario');
    expect(mario.json).toEqual(a.instance.values);
    // stable
    const again = (await ok('GET', '/object-types')).find((t: any) => t.id === polizza.id);
    expect(again.instances.find((i: any) => i.name === 'mario').values).toEqual(a.instance.values);
    polizza = again;
  });

  it('a reference reads the values of another instance; a codice fiscale from the fields of its instance', async () => {
    persona = await ok('POST', '/object-types', {
      name: 'Persona',
      target: 'persone',
      keyField: 'cf',
      fields: [
        { id: 'p1', name: 'cognome', kind: 'text' },
        { id: 'p2', name: 'nome', kind: 'text' },
        { id: 'p3', name: 'nascita', kind: 'date' },
        { id: 'p4', name: 'sesso', kind: 'text' },
        { id: 'p5', name: 'cf', kind: 'fiscalCode', surnameField: 'cognome', nameField: 'nome', birthDateField: 'nascita', sexField: 'sesso', birthPlace: 'H501' },
      ],
    });
    const p = await ok('POST', `/object-types/${persona.id}/instances`, {
      name: 'mario',
      values: { cognome: 'Rossi', nome: 'Mario', nascita: '1980-01-01', sesso: 'M' },
    });
    expect(p.instance.values.cf).toBe('RSSMRA80A01H501U');

    sinistro = await ok('POST', '/object-types', {
      name: 'Sinistro',
      target: 'sinistri',
      keyField: 'numeroSinistro',
      fields: [
        { id: 's1', name: 'numero', kind: 'pattern', pattern: 'SIN-####' },
        { id: 's2', name: 'polizza', kind: 'reference', refType: 'Polizza' },
        { id: 's3', name: 'contraente', kind: 'reference', refType: 'Persona' },
      ],
      template: '{ "numeroSinistro": {{json numero}}, "numeroPolizza": {{json polizza.numero}}, "cf": {{json contraente.cf}}, "polizza": {{json polizza}} }',
    });
    const mario = polizza.instances.find((i: any) => i.name === 'mario');
    const s = await ok('POST', `/object-types/${sinistro.id}/instances`, {
      name: 'tamponamento',
      values: { polizza: mario.id, contraente: p.instance.id },
    });
    const inst = s.type.instances[0];
    expect(inst.json).toEqual({ numeroSinistro: s.instance.values.numero, numeroPolizza: mario.values.numero, cf: 'RSSMRA80A01H501U', polizza: mario.values });

    // a reference must point to an instance of the right type
    expect((await api('POST', `/object-types/${sinistro.id}/instances`, { name: 'x', values: { polizza: p.instance.id } })).status).toBe(400);
  });

  it('loads a whole type, or one instance (its element, by key)', async () => {
    const loaded = await ok('POST', `/object-types/${polizza.id}/load`);
    expect(loaded.status).toBe('loaded');
    expect(m.state.get('rinnovi.polizze')).toEqual(polizza.instances.map((i: any) => i.json));
    expect(loaded.instances.every((i: any) => i.status === 'loaded')).toBe(true);

    // a mock changes the state...
    const mario = polizza.instances.find((i: any) => i.name === 'mario');
    m.state.updateWhere('rinnovi.polizze', { numero: mario.values.numero }, { stato: 'RINNOVATA' });
    m.state.push('rinnovi.polizze', { numero: 'POL-EXTRA' });
    let t = (await ok('GET', '/object-types')).find((x: any) => x.id === polizza.id);
    expect(t.status).toBe('modified');
    expect(t.instances.find((i: any) => i.name === 'mario').status).toBe('modified');
    expect(t.instances.find((i: any) => i.name === 'anna').status).toBe('loaded');

    // ...loading the instance restores only its element
    t = await ok('POST', `/object-instances/${mario.id}/load`);
    expect(t.instances.find((i: any) => i.name === 'mario').status).toBe('loaded');
    expect(m.state.get('rinnovi.polizze')).toContainEqual({ numero: 'POL-EXTRA' });
    expect(m.state.get('rinnovi.polizze')).toContainEqual(mario.json);
  });

  it('regenerate gives new random values; manual values stay', async () => {
    const anna = polizza.instances.find((i: any) => i.name === 'anna');
    const t = await ok('POST', `/object-instances/${anna.id}/regenerate`, { fields: ['numero'] });
    const after = t.instances.find((i: any) => i.name === 'anna');
    expect(after.values.numero).not.toBe(anna.values.numero);
    expect(after.values.premio).toBe(anna.values.premio);
  });

  it('renaming a field keeps the values, a new random field is filled in every instance', async () => {
    const t = await ok('PUT', `/object-types/${polizza.id}`, {
      ...polizza,
      keyField: 'numeroPolizza',
      fields: [
        { id: 'f1', name: 'numeroPolizza', kind: 'pattern', pattern: 'POL-######' },
        ...polizza.fields.slice(1),
        { id: 'f6', name: 'id', kind: 'uuid' },
      ],
    });
    const mario = t.instances.find((i: any) => i.name === 'mario');
    const before = polizza.instances.find((i: any) => i.name === 'mario');
    expect(mario.values.numeroPolizza).toBe(before.values.numero);
    expect(mario.values.id).toMatch(/^[0-9a-f-]{36}$/);
    polizza = t;
    // the sinistro template still uses polizza.numero: now empty, the user updates it
    const s = (await ok('GET', '/object-types')).find((x: any) => x.name === 'Sinistro');
    expect(s.instances[0].json.numeroPolizza).toBeNull();
  });

  it('an instance or a type used by references cannot be deleted', async () => {
    const mario = polizza.instances.find((i: any) => i.name === 'mario');
    const r = await api('DELETE', `/object-instances/${mario.id}`);
    expect(r.status).toBe(409);
    expect(r.json.error).toContain('Sinistro "tamponamento"');
    expect((await api('DELETE', `/object-types/${polizza.id}`)).status).toBe(409);
  });

  it('an invalid template is reported, not loaded', async () => {
    const r = await ok('PUT', `/object-types/${sinistro.id}`, { ...sinistro, template: '{ "a": {{numero}} }' });
    expect(r.instances[0].error).toMatch(/JSON valido/);
    expect((await api('POST', `/object-types/${sinistro.id}/load`)).status).toBe(400);
    const preview = await ok('POST', `/object-types/${sinistro.id}/preview`, { template: '{ "a": {{json numero}} }', instanceId: r.instances[0].id });
    expect(preview.json).toEqual({ a: r.instances[0].values.numero });
  });

  it('renaming a type updates the references to it', async () => {
    const t = await ok('PUT', `/object-types/${persona.id}`, { ...persona, name: 'Contraente' });
    expect(t.name).toBe('Contraente');
    const s = (await ok('GET', '/object-types')).find((x: any) => x.name === 'Sinistro');
    expect(s.fields.find((f: any) => f.name === 'contraente').refType).toBe('Contraente');
  });

  it('export and import keep instances and references (by name)', async () => {
    const before = await ok('GET', '/object-types');
    const bundle = await ok('GET', '/export');
    const s = bundle.objectTypes.find((t: any) => t.name === 'Sinistro');
    expect(s.instances[0].values).toMatchObject({ polizza: 'mario', contraente: 'mario' });

    const dir2 = mkdtempSync(join(tmpdir(), 'mokie-objects-'));
    const m2 = await createMokie({ port: 0, host: '127.0.0.1', dbPath: join(dir2, 'mokie.db'), uiDir: '/nonexistent', publicUrl: '' });
    const r = await m2.app.inject({ method: 'POST', url: '/_admin/api/import', payload: bundle, headers: { host: 'localhost' } });
    expect(r.statusCode, r.body).toBe(200);
    const after = (await m2.app.inject({ method: 'GET', url: '/_admin/api/object-types', headers: { host: 'localhost' } })).json();
    const json = (list: any[]) => Object.fromEntries(list.map((t) => [t.name, t.instances.map((i: any) => i.json)]));
    expect(json(after)).toEqual(json(before));
    await m2.close();
    rmSync(dir2, { recursive: true, force: true });
  });

  it('"Ripristina tutti" restores the object types too', async () => {
    m.state.set('sinistri', []);
    const current = (await ok('GET', '/object-types')).find((x: any) => x.name === 'Sinistro');
    await ok('PUT', `/object-types/${sinistro.id}`, { ...current, template: '' });
    await ok('POST', '/datasets/load-all');
    expect((m.state.get('sinistri') as unknown[]).length).toBe(1);
  });
});
