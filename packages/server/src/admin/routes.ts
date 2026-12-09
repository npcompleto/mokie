import {
  BackendInputSchema,
  CollectionInputSchema,
  DatasetInputSchema,
  ExportBundleSchema,
  FlowPageInputSchema,
  MockInputSchema,
  ObjectInstanceInputSchema,
  ObjectTypeInputSchema,
  type ExportBundle,
} from '@mokie/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import { tx } from '../db/index.ts';
import type { Mokie } from '../app.ts';
import { checkSyntax } from '../engine/sandbox.ts';
import { validateTemplate } from '../engine/template.ts';
import { trafficToMock } from '../traffic/toMock.ts';
import { checkIgnoredPath } from '../traffic/ignore.ts';
import { isTextual } from '../engine/request.ts';
import { certificateHosts, DEFAULT_TLS_HOSTS } from '../selfsigned.ts';
import { TestObjectError } from '../testdata/objects.ts';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
const firstHeader = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

function body<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, 'Dati non validi', r.error.issues);
  return r.data;
}
const idParam = (p: unknown) => {
  const id = Number((p as { id: string }).id);
  if (!Number.isInteger(id)) throw new HttpError(400, 'id non valido');
  return id;
};
const found = <T>(v: T | undefined, what = 'Risorsa'): T => {
  if (v === undefined) throw new HttpError(404, `${what} non trovata`);
  return v;
};

export function registerAdminRoutes(app: FastifyInstance, m: Mokie) {
  const { repos, state, engine, bus, testData } = m;
  const changed = (what: string) => bus.emit('config', what);
  /**
   * Host clients use to reach the mock port, derived from the admin request: the same host, but when the admin is
   * on its own port (e.g. localhost:9090 via port-forward) that port is swapped for the mock port.
   */
  const mockHost = (req: FastifyRequest) => {
    const host = req.headers.host;
    if (!host) return `localhost:${m.config.port}`;
    const hp = /^(.*):(\d+)$/.exec(host);
    if (m.config.adminPort !== undefined && hp && Number(hp[2]) === m.config.adminPort) return `${hp[1]}:${m.config.port}`;
    return host;
  };
  /** Scheme of the mock port: the admin request's own, unless the admin is on its separate (plain HTTP) port. */
  const mockProto = (req: FastifyRequest): 'http' | 'https' =>
    m.config.adminPort === undefined ? (req.protocol as 'http' | 'https') : m.config.tls ? 'https' : 'http';

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, details: err.details });
    const msg = (err as Error).message ?? String(err);
    if (/UNIQUE constraint/i.test(msg)) return reply.code(409).send({ error: 'Valore duplicato', details: msg });
    reply.code((err as any).statusCode ?? 500).send({ error: msg });
  });

  // ---------- health / settings ----------
  app.get('/api/health', async () =>
    m.config.adminPort === undefined ? { ok: true, port: m.config.port } : { ok: true, port: m.config.port, adminPort: m.config.adminPort },
  );
  // ---------- HTTPS (certificate: public part only, the private key never leaves the server) ----------
  /** the certificate in use: from MOKIE_TLS_CERT, or the self-signed one when it is turned on in the console */
  const certFile = () => m.config.tls?.certFile ?? (m.selfSigned?.settings.enabled ? m.selfSigned.files.certFile : undefined);
  const currentCert = () => {
    const file = certFile();
    if (!file) throw new HttpError(404, 'HTTPS non attivo: attivalo da Impostazioni → HTTPS');
    // read at each request: the certificate may have been regenerated or rotated
    const pem = readFileSync(file);
    return { pem, x: new X509Certificate(pem) };
  };
  const tlsInfo = () => {
    const mode = m.config.tls ? 'files' : m.selfSigned?.settings.enabled ? 'self-signed' : 'off';
    const info = {
      mode,
      /** extra names of the self-signed certificate (localhost, 127.0.0.1 and ::1 are always in it) */
      hosts: m.selfSigned?.settings.hosts ?? [],
      defaultHosts: DEFAULT_TLS_HOSTS,
    };
    if (mode === 'off') return info;
    const { x } = currentCert();
    return {
      ...info,
      certificate: {
        subject: x.subject.replace(/\n/g, ', '),
        hosts: certificateHosts(x),
        validFrom: new Date(x.validFrom).toISOString(),
        validTo: new Date(x.validTo).toISOString(),
        fingerprint256: x.fingerprint256,
      },
    };
  };
  const selfSigned = () => {
    if (!m.selfSigned) throw new HttpError(409, 'HTTPS è configurato con MOKIE_TLS_CERT e MOKIE_TLS_KEY: si gestisce da lì');
    return m.selfSigned;
  };
  app.get('/api/tls', async () => tlsInfo());
  app.put('/api/tls', async (req) => {
    const r = body(z.object({ enabled: z.boolean(), hosts: z.array(z.string()).default([]) }), req.body);
    try {
      selfSigned().update(r);
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode === 400) throw new HttpError(400, (e as Error).message);
      throw e;
    }
    changed('settings');
    return tlsInfo();
  });
  app.post('/api/tls/regenerate', async () => {
    try {
      selfSigned().regenerate();
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode === 409) throw new HttpError(409, (e as Error).message);
      throw e;
    }
    return tlsInfo();
  });
  app.get('/api/tls/certificate', async (req, reply) => {
    const { pem, x } = currentCert();
    const der = (req.query as { format?: string }).format === 'der';
    return reply
      .header('content-type', der ? 'application/pkix-cert' : 'application/x-pem-file')
      .header('content-disposition', `attachment; filename="${der ? 'mokie.cer' : 'mokie.crt'}"`)
      .header('cache-control', 'no-store')
      .send(der ? x.raw : pem);
  });

  app.get('/api/settings', async () => repos.getSettings());
  app.put('/api/settings', async (req) => {
    const s = body(
      z.object({
        publicUrl: z.string().optional(),
        trafficRetention: z.number().int().min(0).optional(),
        maxBodyBytes: z.number().int().min(1024).optional(),
        noBackendFallback: z.enum(['notFound', 'badGateway']).optional(),
        maskHeaders: z
          .array(z.string().trim().toLowerCase().regex(/^[!#$%&'*+.^_`|~0-9a-z-]+$/, 'nome di header non valido'))
          .max(100)
          .transform((l) => [...new Set(l)])
          .optional(),
        ignoredPaths: z
          .array(
            z
              .string()
              .trim()
              .min(1)
              .superRefine((v, ctx) => {
                const err = checkIgnoredPath(v);
                if (err) ctx.addIssue({ code: 'custom', message: `${v}: ${err}` });
              }),
          )
          .max(100)
          .transform((l) => [...new Set(l)])
          .optional(),
      }),
      req.body,
    );
    const r = repos.updateSettings(s);
    changed('settings');
    return r;
  });

  // ---------- backends ----------
  app.get('/api/backends', async () => repos.listBackends());
  app.post('/api/backends', async (req) => {
    const r = repos.createBackend(body(BackendInputSchema, req.body));
    changed('backends');
    return r;
  });
  app.put('/api/backends/:id', async (req) => {
    const r = found(repos.updateBackend(idParam(req.params), body(BackendInputSchema, req.body)), 'Backend');
    changed('backends');
    return r;
  });
  app.delete('/api/backends/:id', async (req) => {
    repos.deleteBackend(idParam(req.params));
    changed('backends');
    return { ok: true };
  });

  // ---------- collections ----------
  app.get('/api/collections', async () => repos.listCollections());
  app.post('/api/collections', async (req) => {
    const r = repos.createCollection(body(CollectionInputSchema, req.body));
    changed('collections');
    return r;
  });
  app.put('/api/collections/:id', async (req) => {
    const id = idParam(req.params);
    const wasEnabled = found(repos.getCollection(id), 'Collection').enabled;
    const r = found(repos.updateCollection(id, body(CollectionInputSchema, req.body)), 'Collection');
    // turning a scenario on loads its test data
    if (!wasEnabled && r.enabled) testData.loadCollection(id);
    changed('collections');
    return r;
  });
  app.delete('/api/collections/:id', async (req) => {
    repos.deleteCollection(idParam(req.params));
    changed('collections');
    return { ok: true };
  });

  // ---------- mocks ----------
  const validateMock = (mk: z.infer<typeof MockInputSchema>) => {
    const errors: string[] = [];
    const t = validateTemplate(mk.response.body);
    if (t) errors.push(`Template risposta: ${t}`);
    if (mk.script.trim()) {
      const s = checkSyntax(mk.script);
      if (s) errors.push(`Script: ${s}`);
    }
    if (mk.pathPattern.startsWith('^')) {
      try {
        new RegExp(mk.pathPattern);
      } catch (e) {
        errors.push(`Path regex: ${(e as Error).message}`);
      }
    }
    if (errors.length) throw new HttpError(400, errors.join('\n'), errors);
    return mk;
  };
  app.get('/api/mocks', async () => repos.listMocks());
  app.get('/api/mocks/:id', async (req) => found(repos.getMock(idParam(req.params)), 'Mock'));
  app.post('/api/mocks', async (req) => {
    const r = repos.createMock(validateMock(body(MockInputSchema, req.body)));
    changed('mocks');
    return r;
  });
  app.put('/api/mocks/:id', async (req) => {
    const r = found(repos.updateMock(idParam(req.params), validateMock(body(MockInputSchema, req.body))), 'Mock');
    changed('mocks');
    return r;
  });
  app.patch('/api/mocks/:id/enabled', async (req) => {
    const { enabled } = body(z.object({ enabled: z.boolean() }), req.body);
    const r = found(repos.setMockEnabled(idParam(req.params), enabled), 'Mock');
    changed('mocks');
    return r;
  });
  app.post('/api/mocks/:id/duplicate', async (req) => {
    const src = found(repos.getMock(idParam(req.params)), 'Mock');
    const { id, createdAt, updatedAt, ...rest } = src;
    const r = repos.createMock({ ...rest, name: `${src.name} (copia)` });
    changed('mocks');
    return r;
  });
  app.delete('/api/mocks/:id', async (req) => {
    repos.deleteMock(idParam(req.params));
    changed('mocks');
    return { ok: true };
  });
  /** Dry run: which mock would answer this request, and why. */
  app.post('/api/mocks/explain', async (req) => {
    const r = body(
      z.object({
        method: z.string().default('GET'),
        url: z.string().default('/'),
        headers: z.record(z.string(), z.string()).default({}),
        body: z.string().default(''),
      }),
      req.body,
    );
    return engine.explain({ method: r.method, url: r.url, headers: r.headers, rawBody: Buffer.from(r.body) });
  });
  /**
   * Real call: the request goes through the same pipeline as the proxy port
   * (mock or backend, state effects applied, recorded in traffic).
   */
  app.post('/api/mocks/call', async (req) => {
    const r = body(
      z.object({
        method: z.string().default('GET'),
        url: z.string().startsWith('/').default('/'),
        headers: z.record(z.string(), z.string()).default({}),
        body: z.string().default(''),
      }),
      req.body,
    );
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.headers)) headers[k.toLowerCase()] = v;
    // same host the admin is reached on: generated flow URLs are then directly openable
    headers.host ??= mockHost(req);
    // names as typed in the UI go to the backend unchanged (`personId`, not `personid`)
    const rawHeaders = Object.entries(r.headers).flat();
    if (!Object.keys(r.headers).some((k) => k.toLowerCase() === 'host')) rawHeaders.unshift('Host', headers.host);
    const started = performance.now();
    const out = await engine.handle({ method: r.method.toUpperCase(), url: r.url, headers, rawHeaders, rawBody: Buffer.from(r.body), remoteAddress: req.ip, protocol: mockProto(req) });
    // names as they go to the client (raw list when Mokie sends one), repeated headers joined
    const resHeaders: Record<string, string> = {};
    const pairs: [string, string][] = out.rawHeaders
      ? out.rawHeaders.flatMap((n, i, a) => (i % 2 === 0 ? [[n, a[i + 1]] as [string, string]] : []))
      : Object.entries(out.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)]);
    for (const [k, v] of pairs) resHeaders[k] = resHeaders[k] === undefined ? v : `${resHeaders[k]}, ${v}`;
    const buf = out.logBody ?? out.body;
    return {
      status: out.status,
      headers: resHeaders,
      body: isTextual(firstHeader(out.headers['content-type'])) ? buf.toString('utf8') : `[binary ${buf.length} bytes]`,
      source: out.source,
      mockId: out.mockId ?? null,
      note: out.note ?? '',
      durationMs: Math.round(performance.now() - started),
    };
  });

  // ---------- state ----------
  app.get('/api/state', async () => state.all());
  app.put('/api/state', async (req) => {
    const v = req.body;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'Lo stato deve essere un oggetto JSON');
    state.replaceAll(v as Record<string, unknown>);
    return state.all();
  });
  app.put('/api/state/key', async (req) => {
    const { path, value } = body(z.object({ path: z.string().min(1), value: z.unknown() }), req.body);
    state.set(path, value);
    return state.all();
  });
  app.delete('/api/state/key', async (req) => {
    const { path } = body(z.object({ path: z.string().min(1) }), req.query);
    state.remove(path);
    return state.all();
  });
  app.delete('/api/state', async () => {
    state.replaceAll({});
    return {};
  });
  app.get('/api/state/snapshots', async () => state.listSnapshots());
  app.post('/api/state/snapshots', async (req) => {
    const { name } = body(z.object({ name: z.string().min(1) }), req.body);
    return { id: state.saveSnapshot(name) };
  });
  app.post('/api/state/snapshots/:id/restore', async (req) => {
    if (!state.restoreSnapshot(idParam(req.params))) throw new HttpError(404, 'Snapshot non trovato');
    return state.all();
  });
  app.delete('/api/state/snapshots/:id', async (req) => {
    state.deleteSnapshot(idParam(req.params));
    return { ok: true };
  });

  // ---------- test data ----------
  const validateDataset = (d: z.infer<typeof DatasetInputSchema>) => {
    if (d.format === 'table') {
      if (!Array.isArray(d.data)) throw new HttpError(400, 'Una tabella deve contenere un array di righe');
      const names = d.columns.map((c) => c.name);
      if (new Set(names).size !== names.length) throw new HttpError(400, 'Nomi di colonna duplicati');
      if (d.shape !== 'array' && !names.includes(d.keyColumn)) throw new HttpError(400, 'Scegli la colonna chiave');
    }
    return d;
  };
  app.get('/api/datasets', async () => testData.list());
  app.post('/api/datasets', async (req) => {
    const r = repos.createDataset(validateDataset(body(DatasetInputSchema, req.body)));
    changed('datasets');
    return testData.status(r);
  });
  app.put('/api/datasets/:id', async (req) => {
    const r = found(repos.updateDataset(idParam(req.params), validateDataset(body(DatasetInputSchema, req.body))), 'Dataset');
    changed('datasets');
    return testData.status(r);
  });
  app.delete('/api/datasets/:id', async (req) => {
    repos.deleteDataset(idParam(req.params));
    changed('datasets');
    return { ok: true };
  });
  /** Write the dataset into the state (first load, or restore after mocks changed it). */
  app.post('/api/datasets/:id/load', async (req) => {
    const d = found(repos.getDataset(idParam(req.params)), 'Dataset');
    testData.load(d);
    return testData.status(d);
  });
  /** Restore every dataset and object type in use (no collection, or an enabled one). */
  app.post('/api/datasets/load-all', async () => ({ loaded: objectCall(() => testData.loadAllActive()) }));

  // ---------- test objects (types and instances) ----------
  const objects = testData.objects;
  /** errors of the test objects carry their HTTP status */
  function objectCall<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof TestObjectError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }
  const typeOf = (req: FastifyRequest) => found(repos.getObjectType(idParam(req.params)), 'Tipo');
  const instanceOf = (req: FastifyRequest) => found(repos.getObjectInstance(idParam(req.params)), 'Istanza');
  const typeStatus = (id: number) => objects.status(repos.getObjectType(id)!);
  app.get('/api/object-types', async () => objects.list());
  app.post('/api/object-types', async (req) => {
    const t = objectCall(() => objects.createType(body(ObjectTypeInputSchema, req.body)));
    changed('datasets');
    return objects.status(t);
  });
  app.put('/api/object-types/:id', async (req) => {
    const t = objectCall(() => objects.updateType(typeOf(req).id, body(ObjectTypeInputSchema, req.body)));
    changed('datasets');
    return objects.status(t);
  });
  app.delete('/api/object-types/:id', async (req) => {
    objectCall(() => objects.deleteType(idParam(req.params)));
    changed('datasets');
    return { ok: true };
  });
  /** Preview of the JSON of an instance with an unsaved template (the type editor). */
  app.post('/api/object-types/:id/preview', async (req) => {
    const type = typeOf(req);
    const r = body(z.object({ template: z.string(), fields: z.array(z.any()).optional(), instanceId: z.number().int() }), req.body);
    const inst = found(repos.getObjectInstance(r.instanceId), 'Istanza');
    try {
      return { json: objects.render({ ...type, template: r.template, fields: r.fields ?? type.fields }, inst) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  });
  app.post('/api/object-types/:id/load', async (req) => {
    const type = typeOf(req);
    objectCall(() => objects.loadType(type));
    return typeStatus(type.id);
  });
  app.post('/api/object-types/:id/instances', async (req) => {
    const type = typeOf(req);
    const inst = objectCall(() => objects.createInstance(type, body(ObjectInstanceInputSchema, req.body)));
    changed('datasets');
    return { instance: inst, type: typeStatus(type.id) };
  });
  app.put('/api/object-instances/:id', async (req) => {
    const inst = objectCall(() => objects.updateInstance(instanceOf(req), body(ObjectInstanceInputSchema, req.body)));
    changed('datasets');
    return typeStatus(inst.typeId);
  });
  app.delete('/api/object-instances/:id', async (req) => {
    const inst = instanceOf(req);
    objectCall(() => objects.deleteInstance(inst));
    changed('datasets');
    return typeStatus(inst.typeId);
  });
  /** New random values: the fields given, or all the random fields. */
  app.post('/api/object-instances/:id/regenerate', async (req) => {
    const r = body(z.object({ fields: z.array(z.string()).optional() }), req.body ?? {});
    const inst = objectCall(() => objects.regenerate(instanceOf(req), r.fields));
    changed('datasets');
    return typeStatus(inst.typeId);
  });
  app.post('/api/object-instances/:id/load', async (req) => {
    const inst = instanceOf(req);
    objectCall(() => objects.loadInstance(repos.getObjectType(inst.typeId)!, inst));
    return typeStatus(inst.typeId);
  });

  // ---------- flow pages & sessions ----------
  app.get('/api/flow-pages', async () => repos.listFlowPages());
  app.post('/api/flow-pages', async (req) => {
    const r = repos.createFlowPage(body(FlowPageInputSchema, req.body));
    changed('flows');
    return r;
  });
  app.put('/api/flow-pages/:id', async (req) => {
    const r = found(repos.updateFlowPage(idParam(req.params), body(FlowPageInputSchema, req.body)), 'Pagina');
    changed('flows');
    return r;
  });
  app.delete('/api/flow-pages/:id', async (req) => {
    repos.deleteFlowPage(idParam(req.params));
    changed('flows');
    return { ok: true };
  });
  /** Create a test session (e.g. from the UI "Prova" button). */
  app.post('/api/flow-pages/:id/sessions', async (req) => {
    const page = found(repos.getFlowPage(idParam(req.params)), 'Pagina');
    const { context } = body(z.object({ context: z.record(z.string(), z.unknown()).default({}) }), req.body ?? {});
    const base = repos.getSettings().publicUrl || `${mockProto(req)}://${mockHost(req)}`;
    return engine.flows.createSession(page.slug, context, base.replace(/\/+$/, ''));
  });
  app.get('/api/flow-sessions', async () => repos.listSessions());
  app.delete('/api/flow-sessions', async () => {
    repos.clearSessions();
    return { ok: true };
  });

  // ---------- traffic ----------
  app.get('/api/traffic', async (req) => {
    const q = body(
      z.object({
        limit: z.coerce.number().int().min(1).max(1000).default(200),
        beforeId: z.coerce.number().int().optional(),
        q: z.string().optional(),
        source: z.string().optional(),
      }),
      req.query,
    );
    return repos.listTraffic(q);
  });
  app.get('/api/traffic/:id', async (req) => found(repos.getTraffic(idParam(req.params)), 'Richiesta'));
  app.post('/api/traffic/:id/to-mock', async (req) => trafficToMock(found(repos.getTraffic(idParam(req.params)), 'Richiesta')));
  app.delete('/api/traffic', async () => {
    repos.clearTraffic();
    return { ok: true };
  });

  // ---------- live events (SSE) ----------
  app.get('/api/events', (req, reply: FastifyReply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(': connected\n\n');
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const onTraffic = (t: unknown) => send('traffic', t);
    const onState = (keys: string[]) => send('state', keys);
    const onConfig = (what: string) => send('config', what);
    bus.on('traffic', onTraffic);
    bus.on('state', onState);
    bus.on('config', onConfig);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => {
      clearInterval(ping);
      bus.off('traffic', onTraffic);
      bus.off('state', onState);
      bus.off('config', onConfig);
    });
  });

  // ---------- import / export ----------
  app.get('/api/export', async (req) => {
    const withState = (req.query as Record<string, string>).state === '1';
    const collections = repos.listCollections();
    const keyOf = new Map(collections.map((c) => [c.id, c.name]));
    const bundle: ExportBundle = {
      version: 1,
      backends: repos.listBackends().map(({ id, ...b }) => b),
      collections: collections.map(({ id, ...c }) => ({ ...c, key: c.name })),
      mocks: repos.listMocks().map(({ id, createdAt, updatedAt, collectionId, ...mk }) => ({
        ...mk,
        createdFromTrafficId: null,
        collection: collectionId != null ? (keyOf.get(collectionId) ?? null) : null,
      })),
      flowPages: repos.listFlowPages().map(({ id, ...p }) => p),
      datasets: repos.listDatasets().map(({ id, updatedAt, collectionId, ...d }) => ({
        ...d,
        collection: collectionId != null ? (keyOf.get(collectionId) ?? null) : null,
      })),
      objectTypes: testData.objects.exportAll((id) => keyOf.get(id) ?? null),
      ...(withState ? { state: state.all() } : {}),
    };
    return bundle;
  });
  app.post('/api/import', async (req) => {
    const q = req.query as Record<string, string>;
    const replace = q.mode === 'replace';
    const b = body(ExportBundleSchema, req.body);
    const result = tx(repos.db, () => {
      if (replace) {
        for (const x of repos.listMocks()) repos.deleteMock(x.id);
        for (const x of repos.listCollections()) repos.deleteCollection(x.id);
        for (const x of repos.listBackends()) repos.deleteBackend(x.id);
        for (const x of repos.listFlowPages()) repos.deleteFlowPage(x.id);
        for (const x of repos.listDatasets()) repos.deleteDataset(x.id);
        for (const x of repos.listObjectTypes()) repos.deleteObjectType(x.id);
      }
      const colIds = new Map<string, number>();
      for (const c of b.collections) {
        const { key, ...rest } = c;
        const existing = repos.listCollections().find((x) => x.name === rest.name);
        colIds.set(key, existing ? existing.id : repos.createCollection(rest).id);
      }
      for (const be of b.backends) repos.createBackend(be);
      for (const p of b.flowPages) {
        const existing = repos.getFlowPageBySlug(p.slug);
        if (existing) repos.updateFlowPage(existing.id, p);
        else repos.createFlowPage(p);
      }
      for (const { collection, ...mk } of b.mocks) {
        repos.createMock({ ...mk, collectionId: collection ? (colIds.get(collection) ?? null) : null });
      }
      for (const { collection, ...d } of b.datasets) {
        const input = { ...d, collectionId: collection ? (colIds.get(collection) ?? null) : null };
        const existing = repos.getDatasetByName(d.name);
        if (existing) repos.updateDataset(existing.id, input);
        else repos.createDataset(input);
      }
      testData.objects.importAll(
        b.objectTypes.map(({ collection, ...t }) => ({ ...t, collectionId: collection ? (colIds.get(collection) ?? null) : null })),
      );
      if (b.state) state.replaceAll(b.state as Record<string, unknown>);
      return {
        backends: b.backends.length,
        collections: b.collections.length,
        mocks: b.mocks.length,
        flowPages: b.flowPages.length,
        datasets: b.datasets.length,
        objectTypes: b.objectTypes.length,
      };
    });
    changed('import');
    return result;
  });
}
