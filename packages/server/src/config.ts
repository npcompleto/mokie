import { resolve } from 'node:path';

/** Path prefix of the admin UI and API on the single Mokie port. Never forwarded to backends. */
export const ADMIN_PREFIX = '/_admin';

export type MokieConfig = {
  /** the single port: mocks/proxy on every path, admin under /_admin/ */
  port: number;
  host: string;
  /**
   * optional separate port for the admin UI + API (still under /_admin/). When set, /_admin/ answers 404 on the main
   * port, so the admin can be bound to loopback and reached only through an auth proxy (e.g. an oauth-proxy sidecar).
   */
  adminPort?: number;
  /** interface of the admin port (only with adminPort); defaults to loopback */
  adminHost?: string;
  /**
   * extra host names the admin UI/API may be reached on (`Host` and `Origin` checks, against DNS rebinding and
   * cross-site requests). Loopback names, IP literals and the public URL host are always allowed; an entry starting
   * with a dot also matches its subdomains; `*` disables the check.
   */
  adminAllowedHosts?: string[];
  dbPath: string;
  /** directory with the built admin UI (served under /_admin/ when present) */
  uiDir: string;
  /** default public base URL for flow pages (overridable from the UI settings) */
  publicUrl: string;
  /**
   * HTTPS on the main port (mocks, proxy, flows and the admin under /_admin/ when it shares the port). A separate
   * admin port stays plain HTTP: it is meant for loopback, behind an auth proxy or a port-forward.
   */
  tls?: { certFile: string; keyFile: string };
};

function parsePort(name: string, value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`${name} non valida: "${value}"`);
  return n;
}

export function loadConfig(env = process.env): MokieConfig {
  const port = parsePort('MOKIE_PORT', env.MOKIE_PORT ?? env.MOKIE_PROXY_PORT ?? '8080');
  const adminPort = env.MOKIE_ADMIN_PORT ? parsePort('MOKIE_ADMIN_PORT', env.MOKIE_ADMIN_PORT) : undefined;
  if (adminPort !== undefined && adminPort !== 0 && adminPort === port) {
    throw new Error(`MOKIE_ADMIN_PORT (${adminPort}) deve essere diversa da MOKIE_PORT; per usare una sola porta non impostarla`);
  }
  const certFile = env.MOKIE_TLS_CERT?.trim();
  const keyFile = env.MOKIE_TLS_KEY?.trim();
  if (!certFile !== !keyFile) {
    throw new Error('MOKIE_TLS_CERT e MOKIE_TLS_KEY vanno impostate insieme (certificato e chiave privata, in formato PEM)');
  }
  const dbPath = env.MOKIE_DB_PATH ? resolve(env.MOKIE_DB_PATH) : new URL('../../../data/mokie.db', import.meta.url).pathname;
  return {
    port,
    // loopback by default (IPv4 + IPv6); the container image sets MOKIE_HOST=0.0.0.0
    host: env.MOKIE_HOST ?? 'localhost',
    adminPort,
    adminHost: adminPort === undefined ? undefined : (env.MOKIE_ADMIN_HOST ?? '127.0.0.1'),
    adminAllowedHosts: (env.MOKIE_ADMIN_ALLOWED_HOSTS ?? '')
      .split(/[\s,]+/)
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
    dbPath,
    uiDir: resolve(env.MOKIE_UI_DIR ?? new URL('../../ui/dist', import.meta.url).pathname),
    publicUrl: env.MOKIE_PUBLIC_URL ?? '',
    tls: certFile && keyFile ? { certFile: resolve(certFile), keyFile: resolve(keyFile) } : undefined,
  };
}
