import { isIP } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Protection of the admin UI/API, which has no authentication and can run code (mock scripts):
 *
 * - `Host` allowlist, against DNS rebinding: a malicious site re-pointing its own name to 127.0.0.1 makes the
 *   browser send `Host: evil.example`, which is rejected;
 * - `Origin` check on state-changing requests, against cross-site requests;
 * - security headers on every admin response (no framing, no sniffing, no cross-origin embedding, CSP).
 *
 * Always allowed: loopback names (`localhost`, `*.localhost`), IP literals (a page cannot make the browser send an IP
 * as `Host` unless it was itself loaded from that IP) and the host of the public URL. Anything else must be listed in
 * MOKIE_ADMIN_ALLOWED_HOSTS.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const ADMIN_SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    // Mantine and CodeMirror inject <style> elements and style attributes at runtime
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

/** Lower-cased host name of a `Host` header value or of a URL, without port and IPv6 brackets. */
export function hostnameOf(value: string | undefined, isUrl = false): string | undefined {
  if (!value) return undefined;
  try {
    const h = new URL(isUrl ? value : `http://${value}`).hostname.toLowerCase();
    return h.replace(/^\[|\]$/g, '') || undefined;
  } catch {
    return undefined;
  }
}

export function isHostAllowed(hostname: string, allowed: string[]): boolean {
  if (allowed.includes('*')) return true;
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (isIP(hostname)) return true;
  return allowed.some((e) => (e.startsWith('.') ? hostname === e.slice(1) || hostname.endsWith(e) : hostname === e));
}

/** Install the guard on the admin context. `extraHosts` is read per request (the public URL can change from the UI). */
export function installAdminGuard(admin: FastifyInstance, opts: { allowedHosts: string[]; extraHosts: () => string[] }) {
  const allowed = () => [...opts.allowedHosts, ...opts.extraHosts().map((h) => h.toLowerCase())];

  const reject = (req: FastifyRequest, reply: FastifyReply, message: string) => {
    reply.code(403);
    if (req.url.includes('/api/')) return reply.send({ error: message });
    return reply.type('text/plain; charset=utf-8').send(`Mokie: ${message}\n`);
  };

  admin.addHook('onRequest', async (req, reply) => {
    for (const [k, v] of Object.entries(ADMIN_SECURITY_HEADERS)) reply.header(k, v);

    const host = hostnameOf(req.headers.host);
    const list = allowed();
    if (!host || !isHostAllowed(host, list)) {
      return reject(
        req,
        reply,
        `host "${req.headers.host ?? ''}" non ammesso per l'amministrazione. ` +
          'Aggiungilo a MOKIE_ADMIN_ALLOWED_HOSTS (o impostalo come URL pubblico) se è un nome legittimo di questo server.',
      );
    }

    if (!SAFE_METHODS.has(req.method)) {
      const origin = req.headers.origin;
      if (origin !== undefined) {
        const o = origin === 'null' ? undefined : hostnameOf(origin, true);
        if (!o || !isHostAllowed(o, list)) {
          return reject(req, reply, `richiesta da un'origine non ammessa (${origin}).`);
        }
      }
    }
  });
}
