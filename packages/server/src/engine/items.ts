/**
 * Matching elements of a collection by criteria — shared by the `pull`/`update` effects, the `hasItem` condition,
 * the `find`/`filter` template helpers and the script API.
 *
 * Criteria:
 *  - an object matches elements that contain all its fields (recursively), e.g. {"titleid":"123"} or {"owner":{"cf":"X"}}
 *  - anything else matches elements equal to it
 * Primitive values are compared as strings, so "123" matches 123 (values coming from templates are strings).
 */
export function itemMatches(item: unknown, criteria: unknown): boolean {
  if (criteria !== null && typeof criteria === 'object' && !Array.isArray(criteria)) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return false;
    return Object.entries(criteria).every(([k, v]) => itemMatches(Object.hasOwn(item, k) ? (item as Record<string, unknown>)[k] : undefined, v));
  }
  if (Array.isArray(criteria)) return JSON.stringify(item) === JSON.stringify(criteria);
  if (item === null || item === undefined || criteria === null || criteria === undefined) return item === criteria;
  if (typeof item === 'object') return false;
  return String(item) === String(criteria);
}

/** Elements of an array, or the values of an object used as a map of records. */
export function itemsOf(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object') return Object.values(v);
  return [];
}

/** Criteria from a string: JSON when it parses, otherwise the string itself. */
export function parseCriteria(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (t === '') return '';
  try {
    return JSON.parse(t);
  } catch {
    return v;
  }
}

/** Criteria for helpers: `field, value` pairs (`find list 'cf' x`) or a single criteria (`find list '{"cf":"x"}'`). */
export function criteriaFromArgs(a: unknown[]): unknown {
  if (a.length >= 2) {
    const c: Record<string, unknown> = {};
    for (let i = 0; i + 1 < a.length; i += 2) setDotted(c, String(a[i]), a[i + 1]);
    return c;
  }
  return parseCriteria(a[0]);
}

function setDotted(obj: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split('.');
  // field names may come from templates: never walk into a prototype (`__proto__.x` would pollute Object.prototype)
  if (parts.some((p) => RESERVED.has(p))) throw new Error(`Campo non valido nel criterio: "${path}"`);
  let cur: Record<string, unknown> = obj;
  for (const p of parts.slice(0, -1)) {
    if (!Object.hasOwn(cur, p) || cur[p] === null || typeof cur[p] !== 'object') cur[p] = {};
    cur = cur[p] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
