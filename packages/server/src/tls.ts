import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server as HttpsServer } from 'node:https';
import type { Server as HttpServer } from 'node:http';
import type { Socket } from 'node:net';
import { createSecureContext, TLSSocket, type SecureContext } from 'node:tls';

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

/**
 * HTTP and HTTPS on the same port, HTTPS switchable at run time (self-signed certificate from the admin console).
 * The first byte of a connection tells them apart: a TLS connection starts with a handshake record (0x16), an HTTP
 * request with a method name. TLS connections are decrypted and handed to the same HTTP server, so routes, hooks and
 * `request.protocol` ('https') work as with an https server. Returns the function that sets (or, with undefined,
 * removes) the certificate: without one, every connection is plain HTTP.
 */
export function acceptTlsToo(server: HttpServer): (m: TlsMaterial | undefined) => void {
  const httpListeners = server.listeners('connection') as ((socket: Socket) => void)[];
  server.removeAllListeners('connection');
  const toHttp = (socket: Socket) => {
    for (const l of httpListeners) l.call(server, socket);
  };
  let context: SecureContext | undefined;
  const toTls = (socket: Socket, secureContext: SecureContext) => {
    // our own TLSSocket (not a tls.Server): its lifetime is tied to the TCP socket, which the HTTP server counts
    const t = new TLSSocket(socket, { isServer: true, secureContext });
    let secure = false;
    t.setTimeout(HANDSHAKE_TIMEOUT_MS, () => t.destroy());
    t.once('secure', () => {
      secure = true;
      t.setTimeout(0);
      toHttp(t);
    });
    // a client that refuses the certificate just closes: without this the connection would stay half-open
    t.once('end', () => !secure && t.destroy());
    t.on('error', () => t.destroy());
    t.once('close', () => socket.destroy());
  };
  server.on('connection', (socket: Socket) => {
    socket.once('data', (chunk: Buffer) => {
      // put the bytes back: whoever handles the connection reads them again
      socket.pause();
      socket.unshift(chunk);
      if (context && chunk[0] === 0x16) toTls(socket, context);
      else toHttp(socket);
      process.nextTick(() => socket.resume());
    });
  });
  return (m) => {
    context = m ? createSecureContext({ cert: m.cert, key: m.key }) : undefined;
  };
}

const HANDSHAKE_TIMEOUT_MS = 10_000;
