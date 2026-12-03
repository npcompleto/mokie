import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import type { Server as HttpsServer } from 'node:https';
import { openDb } from './db/index.ts';
import { Repos } from './db/repos.ts';
import { StateStore } from './state/store.ts';
import { Bus } from './traffic/bus.ts';
import { Engine } from './engine/engine.ts';
import { TestData } from './testdata/datasets.ts';
import { registerAdminRoutes } from './admin/routes.ts';
import { hostnameOf, installAdminGuard } from './admin/guard.ts';
import { ADMIN_PREFIX, type MokieConfig } from './config.ts';
import { acceptTlsToo, readTls, watchTls, type TlsMaterial } from './tls.ts';
import { SelfSignedHttps } from './selfsigned.ts';
import type { Server as HttpServer } from 'node:http';
import { dirname, join } from 'node:path';
import type { OutgoingRes } from './engine/types.ts';
import { rawFromEntries, setRaw } from './engine/proxy.ts';

/** Raw header list for responses built from a plain map (errors, fallback, flow pages), with the body length. */
function plainRaw(out: OutgoingRes): string[] {
  const raw = rawFromEntries(Object.entries(out.headers), ['content-length', 'transfer-encoding', 'connection', 'keep-alive']);
  return setRaw(raw, 'Content-Length', String(out.body.length));
}

export type Mokie = {
  config: MokieConfig;
  repos: Repos;
  state: StateStore;
  bus: Bus;
  engine: Engine;
  testData: TestData;
  /** main HTTP server: proxy/mock on every path, plus the admin UI + API under /_admin/ unless adminPort is set */
  app: FastifyInstance;
  /** server answering /_admin/: the same instance as `app`, or a separate one when config.adminPort is set */
  adminApp: FastifyInstance;
  /** HTTPS with a self-signed certificate managed from the console (absent when MOKIE_TLS_CERT/KEY are set) */
  selfSigned?: SelfSignedHttps;
  close: () => Promise<void>;
};

const ALL_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** A Fastify server, HTTPS when `tls` is given (typed as the HTTP instance: routes and hooks are the same). */
const newServer = (tls?: TlsMaterial) =>
  Fastify({
    logger: false,
    bodyLimit: 50 * 1024 * 1024,
    exposeHeadRoutes: false,
    routerOptions: { maxParamLength: 2048 },
    ...(tls ? { https: { cert: tls.cert, key: tls.key } } : {}),
  }) as unknown as FastifyInstance;

export async function createMokie(config: MokieConfig): Promise<Mokie> {
  const db = openDb(config.dbPath);
  const repos = new Repos(db);
  if (config.publicUrl && !repos.getSettings().publicUrl) repos.updateSettings({ publicUrl: config.publicUrl });
  const state = new StateStore(db);
  const bus = new Bus();
  state.onChange((keys) => bus.emit('state', keys));
  const engine = new Engine(repos, state, bus);
  const testData = new TestData(repos, state);
  testData.loadOnStart();

  // HTTPS from MOKIE_TLS_CERT/KEY: read (and checked) before anything listens, a bad certificate stops the start
  const tls = config.tls ? readTls(config.tls) : undefined;
  const app = newServer(tls);
  const separateAdmin = config.adminPort !== undefined;
  // a separate admin port stays HTTP (loopback, behind an auth proxy or a port-forward)
  const adminApp = separateAdmin ? newServer() : app;
  const stopTlsWatch = config.tls && tls ? watchTls(config.tls, tls, () => [app.server as unknown as HttpsServer]) : () => {};
  // otherwise HTTPS with a self-signed certificate, turned on and off from the admin console without a restart
  const selfSigned = config.tls
    ? undefined
    : new SelfSignedHttps(join(dirname(config.dbPath), 'tls'), acceptTlsToo(app.server as unknown as HttpServer));
  selfSigned?.start();
  const mokie: Mokie = {
    config,
    repos,
    state,
    bus,
    engine,
    testData,
    app,
    adminApp,
    selfSigned,
    close: async () => {
      stopTlsWatch();
      selfSigned?.stop();
      await app.close();
      if (separateAdmin) await adminApp.close();
      db.close();
    },
  };

  await registerAdmin(adminApp, mokie);
  if (separateAdmin) {
    // the admin lives on its own port: on the main port /_admin/ is reserved and answers 404 (never proxied)
    const notFound = async (_req: unknown, reply: FastifyReply) => reply.code(404).send({ error: 'not found' });
    app.route({ method: ALL_METHODS, url: ADMIN_PREFIX, handler: notFound });
    app.route({ method: ALL_METHODS, url: `${ADMIN_PREFIX}/*`, handler: notFound });
    // convenience on the admin port: / → /_admin/ (everything else there is a plain 404)
    adminApp.get('/', async (_req, reply) => reply.redirect(`${ADMIN_PREFIX}/`));
  }

  // ---------- proxy / mock engine: every other path (own context, raw body) ----------
  await app.register(async (proxy) => {
    proxy.removeAllContentTypeParsers();
    proxy.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    proxy.route({
      method: ALL_METHODS,
      url: '/*',
      handler: async (req, reply) => {
        // every response is written on the raw socket: header names exactly as received or written (Fastify would
        // lower-case them), and the head Node actually serialized is known for the traffic log
        reply.hijack();
        const res = reply.raw;
        const send = (out: OutgoingRes) => {
          const raw = out.rawHeaders ?? plainRaw(out);
          res.sendDate = out.rawHeaders ? !!out.sendDate : true;
          res.writeHead(out.status, out.statusMessage || undefined, raw);
          const body = req.method === 'HEAD' ? Buffer.alloc(0) : out.body;
          res.end(body.length ? body : undefined);
          return { head: (res as unknown as { _header?: string })._header ?? '', body };
        };
        try {
          await engine.handle(
            {
              method: req.method,
              url: req.raw.url ?? req.url,
              headers: req.headers,
              rawHeaders: req.raw.rawHeaders,
              rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
              remoteAddress: req.ip,
              protocol: req.protocol as 'http' | 'https',
              httpVersion: req.raw.httpVersion,
            },
            send,
          );
        } catch (e) {
          if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ mokieError: (e as Error).message }));
        }
        return reply;
      },
    });
  });

  return mokie;
}

/** Admin UI + API under /_admin/ (own encapsulated context, JSON body parser). */
async function registerAdmin(app: FastifyInstance, mokie: Mokie) {
  const { config } = mokie;
  await app.register(
    async (admin) => {
      installAdminGuard(admin, {
        allowedHosts: config.adminAllowedHosts ?? [],
        extraHosts: () =>
          [config.publicUrl, mokie.repos.getSettings().publicUrl]
            .map((u) => hostnameOf(u, true))
            .filter((h): h is string => !!h),
      });
      registerAdminRoutes(admin, mokie);
      if (existsSync(config.uiDir)) {
        // wildcard (default): files are resolved at request time, so a rebuild of the UI is picked up without a restart
        await admin.register(fastifyStatic, { root: config.uiDir, index: 'index.html', cacheControl: false });
        admin.setNotFoundHandler((req, reply) => {
          if (req.url.startsWith(`${ADMIN_PREFIX}/api/`)) return reply.code(404).send({ error: 'not found' });
          // a missing asset must be a 404, never index.html (which the browser would reject as a module)
          if (/\.[a-z0-9]+(\?.*)?$/i.test(req.url)) return reply.code(404).type('text/plain').send('not found');
          return reply.sendFile('index.html');
        });
      } else {
        admin.route({
          method: 'GET',
          url: '/',
          prefixTrailingSlash: 'slash',
          handler: async (_req, reply) =>
          reply
            .type('text/html; charset=utf-8')
            .send(
              '<!doctype html><meta charset="utf-8"><title>Mokie</title><body style="font:16px system-ui;padding:40px">' +
                '<h2>Mokie: UI non compilata</h2><p>Esegui <code>npm run build</code> e riavvia, oppure in sviluppo apri ' +
                '<a href="http://localhost:5173/_admin/">http://localhost:5173/_admin/</a> (avviato da <code>npm run dev</code>).</p>',
            ),
        });
      }
      // nothing under /_admin/ may fall through to the proxy
      admin.route({
        method: ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        url: '/*',
        handler: async (_req, reply) => reply.code(404).send({ error: 'not found' }),
      });
    },
    { prefix: ADMIN_PREFIX },
  );
  // `/_admin` → `/_admin/` so relative asset URLs resolve (unless a plugin already answers it)
  if (!app.hasRoute({ method: 'GET', url: ADMIN_PREFIX })) {
    app.get(ADMIN_PREFIX, async (_req, reply) => reply.redirect(`${ADMIN_PREFIX}/`));
  }
}
