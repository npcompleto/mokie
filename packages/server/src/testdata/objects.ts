import {
  defaultObjectTemplate,
  isRandomKind,
  type LoadStatus,
  type ObjectField,
  type ObjectInstance,
  type ObjectInstanceInput,
  type ObjectInstanceStatus,
  type ObjectType,
  type ObjectTypeInput,
  type ObjectTypeStatus,
} from '@mokie/shared';
import type { Repos } from '../db/repos.ts';
import { tx } from '../db/index.ts';
import { getIn, splitPath, type StateStore } from '../state/store.ts';
import { render, type TemplateContext } from '../engine/template.ts';
import { fiscalCode, fromPattern, parseDateSpec, randomDate, randomNumber, uuid } from './generators.ts';

/** An error caused by what the user sent (shown as is, with this HTTP status). */
export class TestObjectError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const MAX_REF_DEPTH = 5;

/**
 * Test objects: types (fields + JSON template + where they go in the state) and their instances. Values of random
 * fields are generated when an instance is created and stored with it, so loading an instance always writes the same
 * JSON and references from other instances always see the same values.
 */
export class TestObjects {
  constructor(
    private repos: Repos,
    private state: StateStore,
  ) {}

  // ---------------------------------------------------------------- values

  /** A new random value for `f`; `values` are the other fields of the instance (codice fiscale reads them). */
  generate(f: ObjectField, values: Record<string, unknown>): unknown {
    const str = (name: string) => (name && values[name] != null ? String(values[name]) : undefined);
    switch (f.kind) {
      case 'pattern':
        return fromPattern(f.pattern);
      case 'list':
        return f.values.length ? f.values[Math.floor(Math.random() * f.values.length)] : '';
      case 'randomNumber':
        return randomNumber(f.min, f.max, f.decimals);
      case 'randomDate':
        return randomDate(f.from, f.to, f.withTime);
      case 'uuid':
        return uuid();
      case 'fiscalCode':
        return fiscalCode({
          surname: str(f.surnameField),
          name: str(f.nameField),
          birthDate: str(f.birthDateField),
          sex: str(f.sexField),
          birthPlace: f.birthPlace,
        });
      default:
        return undefined;
    }
  }

  /**
   * Values of an instance: the given ones, plus a value for every field that has none (random fields generated,
   * manual ones empty) and a new value for the random fields in `regenerate`. Random values differ from the other
   * instances of the type where possible (a list may have fewer values than instances).
   */
  complete(type: ObjectType, given: Record<string, unknown>, siblings: ObjectInstance[], regenerate: string[] = []): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const f of type.fields) if (given[f.name] !== undefined && !regenerate.includes(f.name)) values[f.name] = given[f.name];
    // the codice fiscale last: it can be computed from the other fields
    const order = [...type.fields].sort((a, b) => +(a.kind === 'fiscalCode') - +(b.kind === 'fiscalCode'));
    for (const f of order) {
      if (values[f.name] !== undefined) continue;
      if (isRandomKind(f.kind)) {
        const taken = new Set(siblings.map((s) => JSON.stringify(s.values[f.name])));
        let v = this.generate(f, values);
        for (let i = 0; i < 50 && taken.has(JSON.stringify(v)); i++) v = this.generate(f, values);
        values[f.name] = v;
      } else values[f.name] = f.kind === 'number' ? 0 : f.kind === 'boolean' ? false : f.kind === 'reference' ? null : '';
    }
    return values;
  }

  // ---------------------------------------------------------------- JSON

  /** Values of an instance for templates: references replaced by the values of the referenced instance. */
  private view(inst: ObjectInstance, depth = 0): Record<string, unknown> {
    const type = this.repos.getObjectType(inst.typeId);
    const out: Record<string, unknown> = { ...inst.values };
    for (const f of type?.fields ?? []) {
      if (f.kind !== 'reference') continue;
      const id = inst.values[f.name];
      const ref = typeof id === 'number' ? this.repos.getObjectInstance(id) : undefined;
      out[f.name] = !ref ? null : depth >= MAX_REF_DEPTH ? { _name: ref.name } : this.view(ref, depth + 1);
    }
    Object.defineProperty(out, '_name', { value: inst.name, enumerable: false });
    return out;
  }

  /** The JSON an instance becomes in the state. Throws with a readable message when the template does not give JSON. */
  render(type: Pick<ObjectType, 'fields' | 'template' | 'name'>, inst: ObjectInstance): unknown {
    const template = type.template.trim() || defaultObjectTemplate(type.fields);
    const view = this.view(inst);
    const ctx = { ...view, _name: inst.name, _type: type.name, state: this.state.all() } as unknown as TemplateContext;
    let text: string;
    try {
      text = render(template, ctx);
    } catch (e) {
      throw new TestObjectError(400, `template non valido: ${(e as Error).message}`);
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new TestObjectError(400, `il template non produce JSON valido (${(e as Error).message}): ${text.slice(0, 300)}`);
    }
  }

  // ---------------------------------------------------------------- status

  status(type: ObjectType): ObjectTypeStatus {
    const cur = this.state.get(type.target);
    const instances: ObjectInstanceStatus[] = this.repos.listObjectInstances(type.id).map((inst) => {
      let json: unknown;
      try {
        json = this.render(type, inst);
      } catch (e) {
        return { ...inst, error: (e as Error).message, status: 'notLoaded' as LoadStatus };
      }
      return { ...inst, json, status: this.instanceStatus(type, cur, json) };
    });
    const expected = instances.map((i) => i.json);
    const status: LoadStatus = cur === undefined ? 'notLoaded' : !instances.some((i) => i.error) && same(cur, expected) ? 'loaded' : 'modified';
    return { ...type, status, instances };
  }

  private instanceStatus(type: ObjectType, cur: unknown, json: unknown): LoadStatus {
    if (!Array.isArray(cur)) return 'notLoaded';
    if (!type.keyField) return cur.some((x) => same(x, json)) ? 'loaded' : 'notLoaded';
    const key = getIn(json, splitPath(type.keyField));
    const found = cur.find((x) => key !== undefined && same(getIn(x, splitPath(type.keyField)), key));
    return found === undefined ? 'notLoaded' : same(found, json) ? 'loaded' : 'modified';
  }

  list(): ObjectTypeStatus[] {
    return this.repos.listObjectTypes().map((t) => this.status(t));
  }

  // ---------------------------------------------------------------- load into the state

  /** Write all the instances of a type to its path (replacing what is there). */
  loadType(type: ObjectType) {
    this.state.set(
      type.target,
      this.repos.listObjectInstances(type.id).map((i) => this.render(type, i)),
    );
  }

  /** Write one instance: its element of the array (found by the key field) is replaced, or added. */
  loadInstance(type: ObjectType, inst: ObjectInstance) {
    if (!type.keyField) throw new TestObjectError(400, `Per caricare una sola istanza imposta il campo chiave del tipo "${type.name}"`);
    const json = this.render(type, inst);
    const key = getIn(json, splitPath(type.keyField));
    if (key === undefined) throw new TestObjectError(400, `Nel JSON dell'istanza "${inst.name}" manca il campo chiave "${type.keyField}"`);
    const cur = this.state.get(type.target);
    const list = Array.isArray(cur) ? cur : [];
    const i = list.findIndex((x) => same(getIn(x, splitPath(type.keyField)), key));
    if (i >= 0) list[i] = json;
    else list.push(json);
    this.state.set(type.target, list);
  }

  // ---------------------------------------------------------------- changes

  private validateType(t: ObjectTypeInput, selfId?: number) {
    const names = t.fields.map((f) => f.name);
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) throw new TestObjectError(400, `Campo "${dup}" ripetuto`);
    const other = this.repos.getObjectTypeByName(t.name);
    if (other && other.id !== selfId) throw new TestObjectError(409, `Esiste già un tipo "${t.name}"`);
    for (const f of t.fields) {
      if (f.kind === 'pattern' && !f.pattern) throw new TestObjectError(400, `Campo "${f.name}": indica lo schema (es. POL-######)`);
      if (f.kind === 'list' && !f.values.length) throw new TestObjectError(400, `Campo "${f.name}": indica almeno un valore`);
      if (f.kind === 'randomDate') {
        try {
          parseDateSpec(f.from);
          parseDateSpec(f.to);
        } catch (e) {
          throw new TestObjectError(400, `Campo "${f.name}": ${(e as Error).message}`);
        }
      }
      if (f.kind === 'reference' && f.refType !== t.name && !this.repos.getObjectTypeByName(f.refType)) {
        throw new TestObjectError(400, `Campo "${f.name}": scegli il tipo a cui fa riferimento`);
      }
      if (f.kind === 'fiscalCode') {
        for (const linked of [f.surnameField, f.nameField, f.birthDateField, f.sexField]) {
          if (linked && !names.includes(linked)) throw new TestObjectError(400, `Campo "${f.name}": il campo "${linked}" non esiste`);
        }
      }
    }
  }

  createType(t: ObjectTypeInput): ObjectType {
    this.validateType(t);
    return this.repos.createObjectType(t);
  }

  /**
   * Save a type. Renamed fields keep their values in the instances (fields have a stable id), new random fields get a
   * value in every instance, references from other types follow a renamed type.
   */
  updateType(id: number, t: ObjectTypeInput): ObjectType {
    const old = this.repos.getObjectType(id);
    if (!old) throw new TestObjectError(404, 'Tipo non trovato');
    this.validateType(t, id);
    return tx(this.repos.db, () => {
      const updated = this.repos.updateObjectType(id, t)!;
      const oldName = new Map(old.fields.map((f) => [f.id, f.name]));
      const instances = this.repos.listObjectInstances(id);
      const done: ObjectInstance[] = [];
      for (const inst of instances) {
        const renamed: Record<string, unknown> = {};
        for (const f of t.fields) {
          const from = oldName.get(f.id);
          if (from !== undefined && inst.values[from] !== undefined) renamed[f.name] = inst.values[from];
        }
        const values = this.complete(updated, renamed, done);
        const next = { ...inst, values };
        done.push(next);
        if (!same(values, inst.values)) this.repos.updateObjectInstance(inst.id, { name: inst.name, values });
      }
      if (old.name !== t.name) {
        for (const other of this.repos.listObjectTypes()) {
          if (!other.fields.some((f) => f.kind === 'reference' && f.refType === old.name)) continue;
          const fields = other.fields.map((f) => (f.kind === 'reference' && f.refType === old.name ? { ...f, refType: t.name } : f));
          this.repos.updateObjectType(other.id, { ...other, fields });
        }
      }
      return updated;
    });
  }

  deleteType(id: number) {
    const type = this.repos.getObjectType(id);
    if (!type) return;
    const users = this.repos
      .listObjectTypes()
      .filter((o) => o.id !== id && o.fields.some((f) => f.kind === 'reference' && f.refType === type.name))
      .map((o) => o.name);
    if (users.length) throw new TestObjectError(409, `Il tipo "${type.name}" è usato dai riferimenti di: ${users.join(', ')}`);
    this.repos.deleteObjectType(id);
  }

  private validateValues(type: ObjectType, values: Record<string, unknown>) {
    for (const f of type.fields) {
      if (f.kind !== 'reference' || values[f.name] == null) continue;
      const ref = typeof values[f.name] === 'number' ? this.repos.getObjectInstance(values[f.name] as number) : undefined;
      const refType = ref && this.repos.getObjectType(ref.typeId);
      if (!ref || refType?.name !== f.refType) throw new TestObjectError(400, `Campo "${f.name}": scegli un'istanza di ${f.refType}`);
    }
  }

  createInstance(type: ObjectType, input: ObjectInstanceInput): ObjectInstance {
    const values = this.complete(type, input.values, this.repos.listObjectInstances(type.id));
    this.validateValues(type, values);
    return this.repos.createObjectInstance(type.id, { name: input.name, values });
  }

  updateInstance(inst: ObjectInstance, input: ObjectInstanceInput): ObjectInstance {
    const type = this.repos.getObjectType(inst.typeId)!;
    const siblings = this.repos.listObjectInstances(type.id).filter((i) => i.id !== inst.id);
    const values = this.complete(type, input.values, siblings);
    this.validateValues(type, values);
    return this.repos.updateObjectInstance(inst.id, { name: input.name, values })!;
  }

  /** New values for the given random fields (all of them when none is given). */
  regenerate(inst: ObjectInstance, fields?: string[]): ObjectInstance {
    const type = this.repos.getObjectType(inst.typeId)!;
    const names = fields?.length ? fields : type.fields.filter((f) => isRandomKind(f.kind)).map((f) => f.name);
    const siblings = this.repos.listObjectInstances(type.id).filter((i) => i.id !== inst.id);
    const values = this.complete(type, inst.values, siblings, names);
    return this.repos.updateObjectInstance(inst.id, { name: inst.name, values })!;
  }

  /** Instances whose reference fields point to `inst`. */
  referrers(inst: ObjectInstance): string[] {
    const out: string[] = [];
    for (const type of this.repos.listObjectTypes()) {
      const refFields = type.fields.filter((f) => f.kind === 'reference');
      if (!refFields.length) continue;
      for (const other of this.repos.listObjectInstances(type.id)) {
        if (refFields.some((f) => other.values[f.name] === inst.id)) out.push(`${type.name} "${other.name}"`);
      }
    }
    return out;
  }

  deleteInstance(inst: ObjectInstance) {
    const users = this.referrers(inst);
    if (users.length) throw new TestObjectError(409, `"${inst.name}" è usata da: ${users.join(', ')}`);
    this.repos.deleteObjectInstance(inst.id);
  }

  // ---------------------------------------------------------------- export / import

  /** Types with their instances; references by instance name. */
  exportAll(collectionKey: (id: number) => string | null) {
    const nameOf = new Map(this.repos.listObjectInstances().map((i) => [i.id, i.name]));
    return this.repos.listObjectTypes().map(({ id, updatedAt, collectionId, ...t }) => ({
      ...t,
      collection: collectionId != null ? collectionKey(collectionId) : null,
      instances: this.repos.listObjectInstances(id).map((i) => ({
        name: i.name,
        values: Object.fromEntries(
          Object.entries(i.values).map(([k, v]) => {
            const f = t.fields.find((x) => x.name === k);
            return [k, f?.kind === 'reference' && typeof v === 'number' ? (nameOf.get(v) ?? null) : v];
          }),
        ),
      })),
    }));
  }

  /** Create or update types and instances by name, then turn reference names back into ids. */
  importAll(list: (ObjectTypeInput & { instances: ObjectInstanceInput[] })[]) {
    const created: { type: ObjectType; inst: ObjectInstance }[] = [];
    // types first without checks on references (they may point to types further in the list)
    const types = list.map(({ instances, ...t }) => {
      const existing = this.repos.getObjectTypeByName(t.name);
      return existing ? this.repos.updateObjectType(existing.id, t)! : this.repos.createObjectType(t);
    });
    list.forEach(({ instances }, n) => {
      const type = types[n];
      for (const i of instances) {
        const existing = this.repos.listObjectInstances(type.id).find((x) => x.name === i.name);
        const inst = existing ? this.repos.updateObjectInstance(existing.id, i)! : this.repos.createObjectInstance(type.id, i);
        created.push({ type, inst });
      }
    });
    for (const { type, inst } of created) {
      const values = { ...inst.values };
      for (const f of type.fields.filter((x) => x.kind === 'reference')) {
        const name = values[f.name];
        if (typeof name !== 'string') continue;
        const refType = this.repos.getObjectTypeByName(f.refType);
        const ref = refType && this.repos.listObjectInstances(refType.id).find((x) => x.name === name);
        values[f.name] = ref ? ref.id : null;
      }
      this.repos.updateObjectInstance(inst.id, { name: inst.name, values: this.complete(type, values, []) });
    }
    return types.length;
  }
}
