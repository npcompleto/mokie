import { createMokie } from './app.ts';
import { ADMIN_PREFIX, loadConfig } from './config.ts';

const config = loadConfig();
const m = await createMokie(config);
await m.app.listen({ port: config.port, host: config.host });
if (config.adminPort !== undefined) await m.adminApp.listen({ port: config.adminPort, host: config.adminHost });

const httpsOn = !!config.tls || !!m.selfSigned?.settings.enabled;
const scheme = config.tls ? 'https' : 'http';
const adminUrl =
  config.adminPort === undefined
    ? `${scheme}://localhost:${config.port}${ADMIN_PREFIX}/`
    : `http://${config.adminHost}:${config.adminPort}${ADMIN_PREFIX}/   (porta separata: /_admin/ sulla ${config.port} risponde 404)`;
console.log(`
  モキ Mokie
  ─────────────────────────────────────────
  Proxy / mock  → ${scheme}://localhost:${config.port}
  Admin UI      → ${adminUrl}
  Database      → ${config.dbPath}${config.tls ? `\n  TLS           → ${config.tls.certFile}` : ''}${!config.tls && httpsOn ? `\n  HTTPS         → https://localhost:${config.port} (anche HTTP; certificato self-signed in Impostazioni → HTTPS)` : ''}
`);

const shutdown = async () => {
  await m.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
