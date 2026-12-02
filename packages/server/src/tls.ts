import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server as HttpsServer } from 'node:https';
import { createSecureContext } from 'node:tls';

/** PEM files of the certificate (chain included) and private key served on the main port. */
export type TlsFiles = { certFile: string; keyFile: string };
export type TlsMaterial = { cert: Buffer; key: Buffer };

/** Read and check certificate + key: unreadable files, bad PEM or a key that does not match the certificate throw. */
export function readTls(files: TlsFiles): TlsMaterial {
  let m: TlsMaterial;
  try {
    m = { cert: readFileSync(files.certFile), key: readFileSync(files.keyFile) };
  } catch (e) {
    throw new Error(`TLS: impossibile leggere certificato o chiave: ${(e as Error).message}`);
  }
  try {
    createSecureContext(m);
  } catch (e) {
    throw new Error(`TLS: certificato o chiave non validi (${files.certFile}, ${files.keyFile}): ${(e as Error).message}`);
  }
  return m;
}

const digest = (m: TlsMaterial) => createHash('sha256').update(m.cert).update(m.key).digest('hex');

/**
 * Reload certificate and key into running servers when the files change, without dropping connections.
 * Certificates mounted from a Secret (e.g. OpenShift serving certificates) are rotated in place: the pod is not
 * restarted. Files are polled, because Secret volumes swap a symlink and file watchers miss that. A pair that fails
 * to load (e.g. caught half-written) keeps the current one and is retried at the next check.
 */
export function watchTls(
  files: TlsFiles,
  current: TlsMaterial,
  servers: () => HttpsServer[],
  opts: { intervalMs?: number; log?: (msg: string) => void } = {},
): () => void {
  const log = opts.log ?? ((msg: string) => console.log(msg));
  let last = digest(current);
  let lastError = '';
  const timer = setInterval(() => {
    let next: TlsMaterial;
    try {
      next = readTls(files);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg !== lastError) log(`mokie: ${msg} (resta in uso il certificato precedente)`);
      lastError = msg;
      return;
    }
    lastError = '';
    const d = digest(next);
    if (d === last) return;
    for (const s of servers()) s.setSecureContext(next);
    last = d;
    log('mokie: certificato TLS ricaricato');
  }, opts.intervalMs ?? 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
