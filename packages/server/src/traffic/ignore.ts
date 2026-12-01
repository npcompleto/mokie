import { compilePath, matchPath } from '../engine/matcher.ts';

/**
 * Paths left out of the traffic log (e.g. health checks polled every few seconds): the requests are still served as
 * usual (mock, backend, flow pages), they are only not recorded nor shown live.
 * Patterns use the mock path syntax: `/__mokie/health`, `/orders/:id`, `/static/*`, `^/metrics`.
 */
export function isIgnoredPath(path: string, patterns: readonly string[]): boolean {
  for (const p of patterns) {
    try {
      if (matchPath(p, path)) return true;
    } catch {
      /* invalid pattern (validated on save): ignore it */
    }
  }
  return false;
}

/** Error message for an invalid pattern, or null. */
export function checkIgnoredPath(pattern: string): string | null {
  if (!pattern.startsWith('/') && !pattern.startsWith('^')) return 'deve iniziare con / (o con ^ per una regex)';
  try {
    compilePath(pattern);
    return null;
  } catch (e) {
    return `regex non valida: ${(e as Error).message}`;
  }
}
