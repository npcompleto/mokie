import { z } from 'zod';

/**
 * Test objects: a type (e.g. Polizza) declares its fields and the JSON an instance becomes in the shared state;
 * instances hold the values. Random fields are generated when an instance is created and then stay fixed, so loading
 * an instance always writes the same data; reference fields point to an instance of another type, whose values the
 * JSON template reads (`{{polizza.numero}}`).
 */

/** manual values: what is typed in the instance */
export const MANUAL_FIELD_KINDS = ['text', 'number', 'boolean', 'date'] as const;
/** generated once at instance creation (or on "Rigenera") */
export const RANDOM_FIELD_KINDS = ['pattern', 'list', 'randomNumber', 'randomDate', 'uuid', 'fiscalCode'] as const;
export const OBJECT_FIELD_KINDS = [...MANUAL_FIELD_KINDS, ...RANDOM_FIELD_KINDS, 'reference'] as const;
export type ObjectFieldKind = (typeof OBJECT_FIELD_KINDS)[number];
export const isRandomKind = (k: ObjectFieldKind) => (RANDOM_FIELD_KINDS as readonly string[]).includes(k);
/** kinds whose value is a number or a boolean (unquoted in the default JSON) */
export const isNumericKind = (k: ObjectFieldKind) => k === 'number' || k === 'randomNumber' || k === 'boolean';

export const ObjectFieldSchema = z.object({
  /** stable id: renaming a field keeps the values of the instances */
  id: z.string().min(1),
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'nome del campo: lettere, numeri e _, senza spazi'),
  kind: z.enum(OBJECT_FIELD_KINDS).default('text'),
  /** pattern: # cifra, ? lettera, * lettera o cifra, \ rende letterale il carattere seguente */
  pattern: z.string().default(''),
  /** list: one is picked */
  values: z.array(z.string()).default([]),
  /** randomNumber */
  min: z.number().default(0),
  max: z.number().default(1000),
  decimals: z.number().int().min(0).max(6).default(0),
  /** randomDate: AAAA-MM-GG, oggi, -30d, +2m, -1y */
  from: z.string().default('-1y'),
  to: z.string().default('oggi'),
  withTime: z.boolean().default(false),
  /** fiscalCode: fields of the same instance it is computed from (empty = random) */
  surnameField: z.string().default(''),
  nameField: z.string().default(''),
  birthDateField: z.string().default(''),
  sexField: z.string().default(''),
  /** codice catastale of the birth place (e.g. H501), empty = random */
  birthPlace: z.string().default(''),
  /** reference: name of the referenced type */
  refType: z.string().default(''),
});
export type ObjectField = z.infer<typeof ObjectFieldSchema>;

export const ObjectTypeInputSchema = z.object({
  name: z.string().min(1, 'indica il nome del tipo'),
  description: z.string().default(''),
  fields: z.array(ObjectFieldSchema).default([]),
  /** Handlebars template of the JSON of one instance; empty = every field */
  template: z.string().default(''),
  /** state path of the array with the instances */
  target: z.string().min(1, 'indica il percorso nello stato'),
  /** field that identifies an instance in the array (to load one instance alone) */
  keyField: z.string().default(''),
  collectionId: z.number().int().nullable().default(null),
  loadOnStart: z.boolean().default(false),
});
export type ObjectTypeInput = z.infer<typeof ObjectTypeInputSchema>;
export type ObjectType = ObjectTypeInput & { id: number; updatedAt: string };

export const ObjectInstanceInputSchema = z.object({
  name: z.string().min(1, "indica il nome dell'istanza"),
  /** field name → value; a reference holds the id of the referenced instance */
  values: z.record(z.string(), z.unknown()).default({}),
});
export type ObjectInstanceInput = z.infer<typeof ObjectInstanceInputSchema>;
export type ObjectInstance = ObjectInstanceInput & { id: number; typeId: number; position: number };

export type LoadStatus = 'loaded' | 'modified' | 'notLoaded';
/** instance with its JSON (or the error rendering it) and its comparison against the state */
export type ObjectInstanceStatus = ObjectInstance & { json?: unknown; error?: string; status: LoadStatus };
export type ObjectTypeStatus = ObjectType & { status: LoadStatus; instances: ObjectInstanceStatus[] };

/** Default template: every field, references as the values of the referenced instance. */
export function defaultObjectTemplate(fields: Pick<ObjectField, 'name'>[]): string {
  if (!fields.length) return '{}';
  return `{\n${fields.map((f) => `  "${f.name}": {{json ${f.name}}}`).join(',\n')}\n}`;
}

/** Export form: references by instance name instead of id. */
export const ObjectTypeExportSchema = ObjectTypeInputSchema.omit({ collectionId: true }).extend({
  collection: z.string().nullable().default(null),
  instances: z.array(ObjectInstanceInputSchema).default([]),
});
