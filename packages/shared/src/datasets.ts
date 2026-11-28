import type { DatasetColumn, DatasetInput } from './index.ts';

/** Convert a table cell to its column type. Empty cells become null for non-string columns. */
export function coerceCell(v: unknown, type: DatasetColumn['type']): unknown {
  if (type === 'string') return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (v === undefined || v === null || v === '') return null;
  if (type === 'number') {
    const n = Number(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  if (type === 'boolean') return v === true || /^(true|1|si|sì|yes|y|x)$/i.test(String(v).trim());
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/** The value a dataset writes into the state. */
export function datasetValue(d: Pick<DatasetInput, 'format' | 'data' | 'columns' | 'shape' | 'keyColumn'>): unknown {
  if (d.format === 'json') return d.data ?? null;
  const rows = Array.isArray(d.data) ? (d.data as Record<string, unknown>[]) : [];
  const records = rows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const c of d.columns) out[c.name] = coerceCell(r?.[c.name], c.type);
    return out;
  });
  if (d.shape === 'array' || !d.keyColumn) return records;
  const out: Record<string, unknown> = {};
  for (const r of records) {
    const k = String(r[d.keyColumn] ?? '');
    if (d.shape === 'byKey') out[k] = r;
    else ((out[k] ??= []) as unknown[]).push(r);
  }
  return out;
}
