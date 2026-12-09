import { z } from 'zod';
import { ObjectTypeExportSchema } from './objects.ts';

// In the browser the admin CSP forbids eval (`script-src 'self'`). Without this, Zod probes it once with
// `Function("")`: the probe is caught, but the browser reports a CSP violation. jitless skips the probe; the server
// (no CSP) keeps the JIT-compiled parsers.
if (typeof window !== 'undefined') z.config({ jitless: true });

export const HTTP_METHODS = ['ANY', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

export const OPERATORS = [
  'equals',
  'notEquals',
  'contains',
  'notContains',
  'regex',
  'exists',
  'notExists',
  'gt',
  'lt',
  /** the value is an array (or object of records) with an element matching the JSON criteria, e.g. {"titleid":"123"} */
  'hasItem',
  'notHasItem',
] as const;
export type Operator = (typeof OPERATORS)[number];

export const CONDITION_SOURCES = ['header', 'query', 'cookie', 'param', 'body', 'state', 'script'] as const;
export type ConditionSource = (typeof CONDITION_SOURCES)[number];

/**
 * A single activation condition.
 * - header/query/cookie/param: `key` is the name
 * - body: `key` is a JSONPath (e.g. `$.user.id`) — empty key means the whole raw body
 * - state: `key` is a dotted state path (e.g. `orders.123.status`), templates allowed (`orders.{{params.id}}.status`)
 * - script: `value` is a JS expression returning a boolean (`key` ignored)
 */
export const ConditionSchema = z.object({
  source: z.enum(CONDITION_SOURCES),
  key: z.string().default(''),
  operator: z.enum(OPERATORS).default('equals'),
  value: z.string().default(''),
});
export type Condition = z.infer<typeof ConditionSchema>;

export const EFFECT_OPS = ['set', 'merge', 'incr', 'push', 'remove', 'pull', 'update'] as const;
/**
 * A declarative state mutation. `path`, `value` and `match` support Handlebars templates; `value` is parsed as JSON when possible.
 * - pull:   removes from the array at `path` every element matching `value` (criteria, e.g. {"titleid":"123"})
 * - update: merges `value` into every element of the array at `path` matching `match`
 */
export const EffectSchema = z.object({
  op: z.enum(EFFECT_OPS),
  path: z.string(),
  value: z.string().default(''),
  /** update only: criteria selecting the elements to change */
  match: z.string().optional(),
});
export type Effect = z.infer<typeof EffectSchema>;

export const ResponseSpecSchema = z.object({
  status: z.number().int().min(100).max(599).default(200),
  headers: z.record(z.string(), z.string()).default({ 'content-type': 'application/json' }),
  body: z.string().default(''),
  delayMs: z.number().int().min(0).default(0),
});
export type ResponseSpec = z.infer<typeof ResponseSpecSchema>;

/**
 * `enrich` mode: the request still goes to the backend and the mock changes its response.
 * - bodyMode `merge`: the rendered mock body (JSON) is deep-merged into the backend's JSON body
 *   (objects merged field by field, arrays and values replaced; a field set to "$remove" is deleted)
 * - bodyMode `template`: the rendered mock body replaces the backend body (use {{backend.body…}} to keep parts of it)
 * Mock headers are added/overwritten (an empty value removes the header). Templates see `backend.status/headers/body`.
 */
export const EnrichSpecSchema = z.object({
  bodyMode: z.enum(['merge', 'template']).default('merge'),
  /** keep the backend status (otherwise the mock status is used) */
  keepStatus: z.boolean().default(true),
  /** backend answered 4xx/5xx: return its response untouched, without effects */
  skipOnError: z.boolean().default(true),
});
export type EnrichSpec = z.infer<typeof EnrichSpecSchema>;

export const MockInputSchema = z.object({
  collectionId: z.number().int().nullable().default(null),
  name: z.string().min(1),
  enabled: z.boolean().default(true),
  priority: z.number().int().default(0),
  method: z.enum(HTTP_METHODS).default('GET'),
  pathPattern: z.string().min(1),
  /** `all` = every condition must match (AND), `any` = at least one (OR) */
  conditionMode: z.enum(['all', 'any']).default('all'),
  conditions: z.array(ConditionSchema).default([]),
  /** `replace`: the mock answers instead of the backend; `enrich`: the backend answers and the mock changes its response */
  mode: z.enum(['replace', 'enrich']).default('replace'),
  enrich: EnrichSpecSchema.prefault({}),
  response: ResponseSpecSchema.prefault({}),
  effects: z.array(EffectSchema).default([]),
  /** Optional JS script. When set it takes over response generation. */
  script: z.string().default(''),
  createdFromTrafficId: z.number().int().nullable().default(null),
});
export type MockInput = z.infer<typeof MockInputSchema>;
export type Mock = MockInput & { id: number; createdAt: string; updatedAt: string };

export const CollectionInputSchema = z.object({
  name: z.string().min(1),
  description: z.string().default(''),
  enabled: z.boolean().default(true),
});
export type CollectionInput = z.infer<typeof CollectionInputSchema>;
export type Collection = CollectionInput & { id: number };

export const BackendInputSchema = z.object({
  name: z.string().min(1),
  baseUrl: z.string().url(),
  matchType: z.enum(['prefix', 'host']).default('prefix'),
  /** prefix: path prefix like `/api` (`/` matches everything); host: Host header value */
  matchValue: z.string().default('/'),
  stripPrefix: z.boolean().default(false),
  enabled: z.boolean().default(true),
  priority: z.number().int().default(0),
  headersOverride: z.record(z.string(), z.string()).default({}),
  /** https backends: accept any certificate (self-signed, expired, other host name). Test environments only. */
  insecureTls: z.boolean().default(false),
});
export type BackendInput = z.infer<typeof BackendInputSchema>;
export type Backend = BackendInput & { id: number };

export const CtaSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  /** visual style */
  color: z.enum(['green', 'red', 'orange', 'gray', 'blue']).default('blue'),
  outcome: z.string().default(''),
  /** query params appended to the redirect url; values are templates (`{{ctx.orderId}}`) */
  redirectParams: z.record(z.string(), z.string()).default({}),
  effects: z.array(EffectSchema).default([]),
  delayMs: z.number().int().min(0).default(0),
});
export type Cta = z.infer<typeof CtaSchema>;

export const FlowPageInputSchema = z.object({
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-_]+$/i, 'solo lettere, numeri, - e _'),
  title: z.string().min(1),
  description: z.string().default(''),
  /** template for redirect target; defaults to `{{ctx.redirectUrl}}` */
  redirectTemplate: z.string().default('{{ctx.redirectUrl}}'),
  ctas: z.array(CtaSchema).default([]),
  /** session time-to-live in seconds, 0 = never expire */
  ttlSeconds: z.number().int().min(0).default(3600),
});
export type FlowPageInput = z.infer<typeof FlowPageInputSchema>;
export type FlowPage = FlowPageInput & { id: number };

export const DATASET_COLUMN_TYPES = ['string', 'number', 'boolean', 'json'] as const;
export const DatasetColumnSchema = z.object({
  name: z.string().min(1),
  type: z.enum(DATASET_COLUMN_TYPES).default('string'),
});
export type DatasetColumn = z.infer<typeof DatasetColumnSchema>;

/**
 * Test data: the initial value of a part of the shared state.
 * Loading a dataset writes its value to `state.<target>`; from then on mocks read and change it like any other state,
 * and loading it again restores it.
 * - format `json`: `data` is any JSON value, written as is
 * - format `table`: `data` is an array of records with `columns`; `shape` decides what goes into the state:
 *   `array` (the records), `byKey` (object keyed by `keyColumn`), `groupBy` (object of arrays grouped by `keyColumn`)
 */
export const DatasetInputSchema = z.object({
  name: z.string().min(1),
  description: z.string().default(''),
  target: z.string().min(1, 'indica il percorso nello stato'),
  format: z.enum(['json', 'table']).default('json'),
  data: z.unknown().default({}),
  columns: z.array(DatasetColumnSchema).default([]),
  shape: z.enum(['array', 'byKey', 'groupBy']).default('array'),
  keyColumn: z.string().default(''),
  collectionId: z.number().int().nullable().default(null),
  /** load at server start (otherwise the state persisted from the previous run is kept) */
  loadOnStart: z.boolean().default(false),
});
export type DatasetInput = z.infer<typeof DatasetInputSchema>;
export type Dataset = DatasetInput & { id: number; updatedAt: string };
/** dataset with its comparison against the current state */
export type DatasetStatus = Dataset & { status: 'loaded' | 'modified' | 'notLoaded' };

export type FlowSession = {
  token: string;
  pageSlug: string;
  context: Record<string, unknown>;
  status: 'pending' | 'completed' | 'expired';
  chosenCta: string | null;
  createdAt: string;
  completedAt: string | null;
};

export type TrafficSource = 'mock' | 'proxy' | 'flow' | 'fallback' | 'error';
export type TrafficEntry = {
  id: number;
  ts: string;
  method: string;
  url: string;
  path: string;
  reqHeaders: Record<string, string>;
  reqBody: string;
  status: number;
  resHeaders: Record<string, string>;
  resBody: string;
  durationMs: number;
  source: TrafficSource;
  mockId: number | null;
  backendId: number | null;
  note: string;
  /** messages exactly as they went over the wire (null for entries recorded before it existed) */
  wire: TrafficWire | null;
};
export type TrafficSummary = Omit<TrafficEntry, 'reqHeaders' | 'reqBody' | 'resHeaders' | 'resBody' | 'wire'>;

/**
 * One HTTP message as sent or received: start line and header lines exactly as on the wire (names, order, duplicates),
 * values of the masked headers replaced. The body is the bytes as they were (not decoded), or a note when it is
 * binary/compressed; `bodyRef` means "same text as the request (req) / response (res) body of the entry".
 */
export type WireMessage = { head: string; bytes: number; body?: string; bodyRef?: 'req' | 'res'; note?: string };
/** What Mokie changed between two messages (values of masked headers stay masked). */
export type HeaderChange = { kind: 'added' | 'removed' | 'changed' | 'renamed'; name: string; from?: string; to?: string };
export type WireExchange = {
  /** backend URL the request went to */
  url: string;
  request: WireMessage;
  /** client request → this backend request */
  requestChanges: HeaderChange[];
  requestBodyChanged: boolean;
  response?: WireMessage;
  error?: string;
};
export type TrafficWire = {
  /** the request as Mokie received it */
  clientRequest: WireMessage;
  /** requests Mokie sent to backends (passthrough, enrich, script forward()) */
  exchanges: WireExchange[];
  /** the response as Mokie sent it (absent for requests sent from the admin UI) */
  clientResponse?: WireMessage;
  /** last backend response → response sent to the client */
  responseChanges?: HeaderChange[];
  responseBodyChanged?: boolean;
};

export type Settings = {
  publicUrl: string;
  trafficRetention: number;
  maxBodyBytes: number;
  /** what to do when no mock matches and no backend matches */
  noBackendFallback: 'notFound' | 'badGateway';
  /** headers whose values are masked in the traffic log (lower-case names); requests are forwarded unchanged */
  maskHeaders: string[];
  /** requests on these paths (mock path syntax) are served normally but not recorded in the traffic log */
  ignoredPaths: string[];
};

export const ExportBundleSchema = z.object({
  version: z.literal(1),
  backends: z.array(BackendInputSchema).default([]),
  collections: z.array(CollectionInputSchema.extend({ key: z.string() })).default([]),
  mocks: z.array(MockInputSchema.omit({ collectionId: true }).extend({ collection: z.string().nullable().default(null) })).default([]),
  flowPages: z.array(FlowPageInputSchema).default([]),
  datasets: z.array(DatasetInputSchema.omit({ collectionId: true }).extend({ collection: z.string().nullable().default(null) })).default([]),
  objectTypes: z.array(ObjectTypeExportSchema).default([]),
  state: z.record(z.string(), z.unknown()).optional(),
});
export type ExportBundle = z.infer<typeof ExportBundleSchema>;

export { coerceCell, datasetValue } from './datasets.ts';
export * from './objects.ts';
