import { type DB, json, now, parse, tx } from '../db/index.ts';
import { itemMatches } from '../engine/items.ts';

/** Split a dotted path: `orders.123.status` → ['orders','123','status']. Supports `a[0].b` too. */
export function splitPath(path: string): string[] {
  return path
    .replace(/\[(\w+)\]/g, '.$1')
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Path segments that would reach `Object.prototype` (or a constructor) instead of a key of the state.
 * State paths are often templates fed with request data (`orders.{{params.id}}.status`): without this guard a
 * request for `/orders/__proto__` would pollute the prototype of every object in the process.
 */
const RESERVED_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export class InvalidStatePathError extends Error {
  readonly statusCode = 400;
  constructor(path: string, segment: string) {
    super(`Percorso di stato non valido "${path}": il segmento "${segment}" è riservato`);
  }
}

/** Split a path that is about to be written: reserved segments are rejected. */
function splitWritePath(path: string): string[] {
  const parts = splitPath(path);
  const bad = parts.find((p) => RESERVED_SEGMENTS.has(p));
  if (bad !== undefined) throw new InvalidStatePathError(path, bad);
  return parts;
}

/** Read a nested value. Only own properties are followed, so `constructor`, `__proto__`, `toString`… are undefined. */
export function getIn(obj: unknown, parts: string[]): unknown {
  let cur: any = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object' || !Object.hasOwn(cur, p)) return undefined;
    cur = cur[p];
  }
  return cur;
}

function setIn(obj: Record<string, any>, parts: string[], value: unknown) {
  let cur: any = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!Object.hasOwn(cur, p) || cur[p] == null || typeof cur[p] !== 'object') cur[p] = {};
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = value;
}

function deleteIn(obj: Record<string, any>, parts: string[]) {
  const parent = getIn(obj, parts.slice(0, -1)) as any;
  if (parent && typeof parent === 'object') {
    const k = parts[parts.length - 1];
    if (Array.isArray(parent) && /^\d+$/.test(k)) parent.splice(Number(k), 1);
    else if (Object.hasOwn(parent, k)) delete parent[k];
  }
}

export type StateListener = (keys: string[]) => void;

/**
 * Shared, persistent state. The whole tree is kept in memory and every top-level key
 * is persisted as a row (write-through), so state survives restarts and is shared by all mocks.
 */
export class StateStore {
  private data: Record<string, any> = {};
  private listeners = new Set<StateListener>();

  constructor(private db: DB) {
    for (const r of db.prepare('SELECT key, value FROM state').all() as { key: string; value: string }[]) {
      this.data[r.key] = parse(r.value, null);
    }
  }

  onChange(l: StateListener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  all(): Record<string, any> {
    return structuredClone(this.data);
  }

  get(path: string): unknown {
    const parts = splitPath(path);
    if (!parts.length) return this.all();
    const v = getIn(this.data, parts);
    return v === undefined ? undefined : structuredClone(v);
  }

  set(path: string, value: unknown) {
    const parts = splitWritePath(path);
    if (!parts.length) {
      this.replaceAll((value ?? {}) as Record<string, any>);
      return;
    }
    setIn(this.data, parts, structuredClone(value));
    this.persist([parts[0]]);
  }

  merge(path: string, value: unknown) {
    const cur = this.get(path);
    if (cur && typeof cur === 'object' && !Array.isArray(cur) && value && typeof value === 'object') {
      this.set(path, { ...(cur as object), ...(value as object) });
    } else this.set(path, value);
  }

  incr(path: string, by = 1): number {
    const n = Number(this.get(path) ?? 0) + by;
    this.set(path, n);
    return n;
  }

  push(path: string, value: unknown): number {
    const cur = this.get(path);
    const arr = Array.isArray(cur) ? cur : [];
    arr.push(value);
    this.set(path, arr);
    return arr.length;
  }

  remove(path: string) {
    const parts = splitWritePath(path);
    if (!parts.length) return this.replaceAll({});
    if (parts.length === 1) {
      if (Object.hasOwn(this.data, parts[0])) delete this.data[parts[0]];
    } else deleteIn(this.data, parts);
    this.persist([parts[0]]);
  }

  /** Remove the elements matching `criteria` from the array (or object of records) at `path`. Returns how many. */
  pull(path: string, criteria: unknown): number {
    const cur = this.get(path);
    if (Array.isArray(cur)) {
      const next = cur.filter((x) => !itemMatches(x, criteria));
      if (next.length !== cur.length) this.set(path, next);
      return cur.length - next.length;
    }
    if (cur && typeof cur === 'object') {
      const entries = Object.entries(cur);
      const next = entries.filter(([, x]) => !itemMatches(x, criteria));
      if (next.length !== entries.length) this.set(path, Object.fromEntries(next));
      return entries.length - next.length;
    }
    return 0;
  }

  /** Merge `patch` into the elements matching `criteria` (objects are merged, anything else is replaced). Returns how many. */
  updateWhere(path: string, criteria: unknown, patch: unknown): number {
    const cur = this.get(path);
    if (!cur || typeof cur !== 'object') return 0;
    let n = 0;
    const apply = (x: unknown) => {
      if (!itemMatches(x, criteria)) return x;
      n++;
      const isObj = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v);
      return isObj(x) && isObj(patch) ? { ...(x as object), ...(patch as object) } : patch;
    };
    const next = Array.isArray(cur) ? cur.map(apply) : Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, apply(v)]));
    if (n) this.set(path, next);
    return n;
  }

  replaceAll(next: Record<string, any>) {
    const keys = new Set([...Object.keys(this.data), ...Object.keys(next)]);
    this.data = structuredClone(next);
    this.persist([...keys]);
  }

  /** Run several mutations atomically in the DB. */
  batch<T>(fn: () => T): T {
    const before = structuredClone(this.data);
    try {
      return tx(this.db, fn);
    } catch (e) {
      this.data = before;
      throw e;
    }
  }

  private persist(keys: string[]) {
    tx(this.db, () => {
      const up = this.db.prepare(
        'INSERT INTO state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
      );
      const del = this.db.prepare('DELETE FROM state WHERE key = ?');
      for (const k of keys) {
        if (k in this.data && this.data[k] !== undefined) up.run(k, json(this.data[k]), now());
        else del.run(k);
      }
    });
    for (const l of this.listeners) l(keys);
  }

  // ---------- snapshots ----------
  listSnapshots() {
    return this.db.prepare('SELECT id, name, created_at AS createdAt FROM state_snapshots ORDER BY id DESC').all();
  }
  saveSnapshot(name: string) {
    const r = this.db
      .prepare('INSERT INTO state_snapshots (name, data, created_at) VALUES (?, ?, ?)')
      .run(name, json(this.data), now());
    return Number(r.lastInsertRowid);
  }
  restoreSnapshot(id: number): boolean {
    const r = this.db.prepare('SELECT data FROM state_snapshots WHERE id = ?').get(id) as { data: string } | undefined;
    if (!r) return false;
    this.replaceAll(parse(r.data, {}));
    return true;
  }
  deleteSnapshot(id: number) {
    this.db.prepare('DELETE FROM state_snapshots WHERE id = ?').run(id);
  }
}
