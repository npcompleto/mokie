import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { readTls, type TlsFiles, type TlsMaterial } from './tls.ts';

/**
 * Self-signed certificate for HTTPS without a certificate from outside, turned on from the admin console: generated
 * once, stored next to the database (so it survives restarts on a persistent volume) and reused. Built with node:crypto only (the container
 * image has no openssl): EC P-256 key, X.509 v3, ECDSA-SHA256, names in subjectAltName.
 */

/** names always in the certificate; the console adds the others (service name, route host, ...) */
export const DEFAULT_TLS_HOSTS = ['localhost', '127.0.0.1', '::1'];
const VALID_DAYS = 825; // the longest validity Apple platforms accept for a TLS server certificate
const RENEW_DAYS = 30;
const DAY = 86_400_000;

// ---------- minimal DER encoder ----------
function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len =
    n < 0x80
      ? Buffer.from([n])
      : (() => {
          const bytes: number[] = [];
          for (let x = n; x > 0; x >>= 8) bytes.unshift(x & 0xff);
          return Buffer.from([0x80 | bytes.length, ...bytes]);
        })();
  return Buffer.concat([Buffer.from([tag]), len, body]);
}
const seq = (...p: Buffer[]) => tlv(0x30, ...p);
const set = (...p: Buffer[]) => tlv(0x31, ...p);
const explicit = (n: number, ...p: Buffer[]) => tlv(0xa0 + n, ...p);
const octets = (b: Buffer) => tlv(0x04, b);
const bits = (b: Buffer, unused = 0) => tlv(0x03, Buffer.from([unused]), b);
const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
function int(b: Buffer): Buffer {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  b = b.subarray(i);
  return tlv(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
}
function oid(s: string): Buffer {
  const [a, b, ...rest] = s.split('.').map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk: number[] = [n & 0x7f];
    for (let x = n >>> 7; x > 0; x >>>= 7) chunk.unshift((x & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}
/** UTCTime up to 2049, GeneralizedTime after (RFC 5280 §4.1.2.5) */
function time(d: Date): Buffer {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'; // YYYYMMDDHHMMSSZ
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(iso.slice(2))) : tlv(0x18, Buffer.from(iso));
}
function ipBytes(ip: string): Buffer {
  if (isIP(ip) === 4) return Buffer.from(ip.split('.').map(Number));
  let groups = ip.split(':');
  if (ip.includes('::')) {
    const [l, r] = ip.split('::');
    const left = l ? l.split(':') : [];
    const right = r ? r.split(':') : [];
    groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  }
  return Buffer.concat(groups.map((g) => Buffer.from(g.padStart(4, '0'), 'hex')));
}

const OID = {
  ecdsaSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  subjectKeyId: '2.5.29.14',
  keyUsage: '2.5.29.15',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
  extKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1',
};

const ext = (id: string, critical: boolean, value: Buffer) => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));

/** Build a self-signed certificate for `hosts` (DNS names, wildcards or IP addresses). */
export function createSelfSigned(hosts: string[], now = new Date()): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const serial = randomBytes(16);
  serial[0] &= 0x7f;
  serial[0] |= 0x01;
  const name = seq(set(seq(oid(OID.organization), utf8('Mokie'))), set(seq(oid(OID.commonName), utf8(`Mokie (${hosts[0] ?? 'localhost'})`))));
  const alg = seq(oid(OID.ecdsaSha256));
  const san = seq(...hosts.map((h) => (isIP(h) ? tlv(0x87, ipBytes(h)) : tlv(0x82, Buffer.from(h.toLowerCase(), 'ascii')))));
  const tbs = seq(
    explicit(0, int(Buffer.from([2]))),
    int(serial),
    alg,
    name,
    seq(time(new Date(now.getTime() - 5 * 60_000)), time(new Date(now.getTime() + VALID_DAYS * DAY))),
    name,
    spki,
    explicit(
      3,
      seq(
        ext(OID.basicConstraints, true, seq()),
        ext(OID.keyUsage, true, bits(Buffer.from([0x80]), 7)), // digitalSignature
        ext(OID.extKeyUsage, false, seq(oid(OID.serverAuth))),
        ext(OID.subjectAltName, false, san),
        ext(OID.subjectKeyId, false, octets(createHash('sha1').update(spki).digest())),
      ),
    ),
  );
  const signature = sign('sha256', tbs, privateKey as KeyObject); // DER ECDSA-Sig-Value, as X.509 wants
  const der = seq(tbs, alg, bits(signature));
  const pem = (label: string, b: Buffer) => `-----BEGIN ${label}-----\n${b.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`;
  return { cert: pem('CERTIFICATE', der), key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string };
}

/** Names in a certificate's subjectAltName ("DNS:a, IP Address:1.2.3.4"). */
export function certificateHosts(x: X509Certificate): string[] {
  return (x.subjectAltName ?? '')
    .split(/,\s*/)
    .map((e) => e.replace(/^(DNS|IP Address):/, ''))
    .filter(Boolean)
    // IPv6 in its short form (OpenSSL prints 0:0:0:0:0:0:0:1)
    .map((h) => (isIP(h) === 6 ? new URL(`http://[${h}]`).hostname.slice(1, -1) : h));
}

const normHosts = (hosts: string[]) => [...new Set([...DEFAULT_TLS_HOSTS, ...hosts.map((h) => h.trim().toLowerCase()).filter(Boolean)])];

/** Why the stored certificate cannot be used as is ('' when it can): close to expiry, or not exactly these names. */
function staleReason(x: X509Certificate, hosts: string[], now: Date): string {
  if (new Date(x.validTo).getTime() - now.getTime() < RENEW_DAYS * DAY) return `scade il ${new Date(x.validTo).toISOString().slice(0, 10)}`;
  const have = certificateHosts(x).map((h) => h.toLowerCase());
  const missing = hosts.filter((h) => !have.includes(h));
  const extra = have.filter((h) => !hosts.includes(h));
  if (missing.length) return `nomi aggiunti: ${missing.join(', ')}`;
  return extra.length ? `nomi rimossi: ${extra.join(', ')}` : '';
}

/**
 * Certificate and key in `dir` (mokie.crt / mokie.key), generated when missing, close to expiry, for other names
 * than `hosts` (plus the defaults), or when `force`d. Returns the files and what happened.
 */
export function ensureSelfSigned(
  dir: string,
  extraHosts: string[],
  opts: { now?: Date; force?: boolean } = {},
): TlsFiles & { generated: boolean; reason: string } {
  const now = opts.now ?? new Date();
  const files = { certFile: join(dir, 'mokie.crt'), keyFile: join(dir, 'mokie.key') };
  const hosts = normHosts(extraHosts);
  let reason = opts.force ? 'rigenerato dalla console' : 'primo avvio';
  if (!opts.force && existsSync(files.certFile) && existsSync(files.keyFile)) {
    try {
      reason = staleReason(new X509Certificate(readFileSync(files.certFile)), hosts, now);
      if (!reason) return { ...files, generated: false, reason: '' };
    } catch (e) {
      reason = `certificato illeggibile: ${(e as Error).message}`;
    }
  }
  // most specific name first: it goes in the common name
  const ordered = [...hosts.filter((h) => !DEFAULT_TLS_HOSTS.includes(h)), ...DEFAULT_TLS_HOSTS];
  const { cert, key } = createSelfSigned(ordered, now);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // written aside and renamed: a reader never sees a half-written file
  writeFileSync(files.keyFile + '.tmp', key, { mode: 0o600 });
  chmodSync(files.keyFile + '.tmp', 0o600);
  writeFileSync(files.certFile + '.tmp', cert, { mode: 0o644 });
  renameSync(files.keyFile + '.tmp', files.keyFile);
  renameSync(files.certFile + '.tmp', files.certFile);
  return { ...files, generated: true, reason };
}

/** What the console saves: HTTPS on/off and the extra names of the certificate. */
export type SelfSignedSettings = { enabled: boolean; hosts: string[] };

/**
 * HTTPS with a self-signed certificate, managed from the admin console: settings, certificate and key live in `dir`
 * (next to the database, so a persistent volume keeps them). Changes apply at once, without a restart: `onChange`
 * gets the new certificate and key, or undefined when HTTPS is turned off.
 */
export class SelfSignedHttps {
  private settingsFile: string;
  private timer?: NodeJS.Timeout;

  constructor(
    readonly dir: string,
    private onChange: (m: TlsMaterial | undefined) => void,
    private log: (msg: string) => void = (msg) => console.log(msg),
  ) {
    this.settingsFile = join(dir, 'https.json');
  }

  get settings(): SelfSignedSettings {
    try {
      const s = JSON.parse(readFileSync(this.settingsFile, 'utf8')) as Partial<SelfSignedSettings>;
      return { enabled: !!s.enabled, hosts: Array.isArray(s.hosts) ? s.hosts.map(String) : [] };
    } catch {
      return { enabled: false, hosts: [] };
    }
  }

  get files(): TlsFiles {
    return { certFile: join(this.dir, 'mokie.crt'), keyFile: join(this.dir, 'mokie.key') };
  }

  /** Apply the saved settings (start-up), then check once a day that the certificate is not close to expiry. */
  start() {
    this.apply(false);
    this.timer = setInterval(() => this.settings.enabled && this.apply(false), DAY);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Save and apply: turning on, or changing the names, generates a certificate when needed. */
  update(next: SelfSignedSettings) {
    const hosts = [...new Set(next.hosts.map((h) => h.trim().toLowerCase()).filter((h) => h && !DEFAULT_TLS_HOSTS.includes(h)))];
    const bad = hosts.filter((h) => !isIP(h) && !/^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(h));
    if (bad.length) throw Object.assign(new Error(`Nomi non validi: ${bad.join(', ')}`), { statusCode: 400 });
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.settingsFile, JSON.stringify({ enabled: next.enabled, hosts }, null, 2));
    this.apply(false);
  }

  /** A new key and certificate (e.g. the old key may have leaked): clients have to download it again. */
  regenerate() {
    if (!this.settings.enabled) throw Object.assign(new Error('HTTPS non è attivo'), { statusCode: 409 });
    this.apply(true);
  }

  private apply(force: boolean) {
    const s = this.settings;
    if (!s.enabled) return this.onChange(undefined);
    const r = ensureSelfSigned(this.dir, s.hosts, { force });
    if (r.generated) this.log(`mokie: generato un certificato TLS self-signed (${r.reason}) in ${r.certFile}`);
    this.onChange(readTls(this.files));
  }
}
