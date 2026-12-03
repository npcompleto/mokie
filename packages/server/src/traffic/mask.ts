/**
 * Masking of sensitive headers in the traffic log (DB, UI, "Crea mock"). Only what is recorded is masked: requests and
 * responses go through Mokie unchanged.
 *
 * The shape is kept where it helps debugging: the auth scheme (`Bearer ***`) and cookie names (`sid=***; theme=***`,
 * `sid=***; Path=/; HttpOnly`).
 */

export const MASK = '***';

export const DEFAULT_MASKED_HEADERS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-access-token',
  'x-amz-security-token',
];

export function isMasked(value: string | undefined): boolean {
  return !!value && value.includes(MASK);
}

export function maskValue(name: string, value: string): string {
  if (!value) return value;
  switch (name) {
    case 'authorization':
    case 'proxy-authorization': {
      const i = value.indexOf(' ');
      return i > 0 ? `${value.slice(0, i)} ${MASK}` : MASK;
    }
    case 'cookie':
      return value
        .split(';')
        .map((c) => {
          const i = c.indexOf('=');
          return i < 0 ? c : `${c.slice(0, i)}=${MASK}`;
        })
        .join(';');
    case 'set-cookie':
      // several cookies may be joined with ", " (and Expires contains commas): mask only each cookie's own value
      return value.replace(/(^|,\s*)([^=;,\s]+)=([^;]*)/g, (_m, sep: string, k: string) => `${sep}${k}=${MASK}`);
    default:
      return MASK;
  }
}

/** Copy of `headers` (lower-case names) with the values of `names` masked. */
export function maskHeaders(headers: Record<string, string>, names: readonly string[]): Record<string, string> {
  if (!names.length) return headers;
  const set = new Set(names.map((n) => n.toLowerCase()));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k] = set.has(k) ? maskValue(k, v) : v;
  return out;
}
