import { describe, expect, it } from 'vitest';
import { ExportBundleSchema, MockInputSchema } from '@mokie/shared';

// zod 4: `.default({})` on an object returns `{}` as is; nested defaults need `.prefault({})`.
describe('shared schemas (zod 4)', () => {
  it('fills nested defaults when response / enrich are omitted', () => {
    const m = MockInputSchema.parse({ name: 'x', method: 'GET', pathPattern: '/x' });
    expect(m.response).toEqual({ status: 200, headers: { 'content-type': 'application/json' }, body: '', delayMs: 0 });
    expect(m.enrich).toEqual({ bodyMode: 'merge', keepStatus: true, skipOnError: true });
    expect(m.conditions).toEqual([]);
    expect(m.effects).toEqual([]);
  });

  it('keeps explicit values and still fills the missing ones', () => {
    const m = MockInputSchema.parse({ name: 'x', method: 'GET', pathPattern: '/x', response: { status: 201 } });
    expect(m.response).toMatchObject({ status: 201, headers: { 'content-type': 'application/json' }, body: '' });
  });

  it('accepts string records and rejects non-string header values', () => {
    expect(MockInputSchema.safeParse({ name: 'x', method: 'GET', pathPattern: '/x', response: { headers: { a: 'b' } } }).success).toBe(true);
    expect(MockInputSchema.safeParse({ name: 'x', method: 'GET', pathPattern: '/x', response: { headers: { a: 1 } } }).success).toBe(false);
  });

  it('parses an empty export bundle', () => {
    const b = ExportBundleSchema.parse({ version: 1 });
    expect(b).toMatchObject({ backends: [], collections: [], mocks: [], flowPages: [], datasets: [] });
  });
});
