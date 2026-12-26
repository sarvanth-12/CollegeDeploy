import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { buildApp } from './app.mjs';
import { readConfig } from './config.mjs';

const config = readConfig();
const db = new pg.Pool({ connectionTimeoutMillis: 3000, statement_timeout: 5000, max: 10 });
const app = await buildApp({
  db,
  config,
  webRoot: fileURLToPath(new URL('../../frontend/dist/', import.meta.url)),
  logger: true
});

db.on('error', () => app.log.warn('An idle PostgreSQL connection dropped'));
const sweep = setInterval(async () => {
  try {
    await db.query('DELETE FROM oauth_attempts WHERE expires_at <= now()');
    await db.query('DELETE FROM sessions WHERE expires_at <= now()');
  } catch {
    app.log.warn('Expired authentication records could not be cleared');
  }
}, 60 * 60 * 1000);
sweep.unref();

app.addHook('onClose', async () => {
  clearInterval(sweep);
  await db.end();
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    const deadline = setTimeout(() => app.server.closeAllConnections(), 5000);
    deadline.unref();
    void app.close().catch(() => { process.exitCode = 1; }).finally(() => clearTimeout(deadline));
  });
}
await app.listen({ port: 3000, host: '0.0.0.0' });
