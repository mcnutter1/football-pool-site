import { config } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { startPoller } from './lib/games.js';
import { startSimTicker } from './lib/sim.js';
import { requestAllCerts } from './lib/certs.js';
import { startVerifier } from './lib/verify.js';
import { startPushSweeper } from './lib/push.js';
import { startBackupScheduler } from './lib/backup.js';
import { startNoticeWorker } from './lib/noticequeue.js';
import { seedSandbox } from './lib/sandbox.js';

const db = openDb();
// A fresh sandbox starts with the default sample site so there is always something to test.
if (config.sandbox.enabled && !db.get('SELECT 1 FROM tenants LIMIT 1')) seedSandbox(db);
const app = createApp(db);

const server = app.listen(config.port, config.host, () => {
  console.log(`[teampoolhub] listening on http://${config.host}:${config.port} (${config.env}${config.sandbox.enabled ? ', SANDBOX' : ''}) base=${config.baseDomain} wildcard=${config.wildcard} ses=${config.ses.enabled} data=${config.dataDir}`);
});
server.keepAliveTimeout = 65_000;

if (config.enablePoller) startPoller(db);
if (config.enablePoller) startVerifier(db);
startSimTicker(db);
startPushSweeper(db);
requestAllCerts(db);
// Backups belong to the core instance only.
if (!config.sandbox.enabled) startBackupScheduler(db);
startNoticeWorker(db);

// Purge expired sessions/tokens hourly.
setInterval(() => {
  const now = new Date().toISOString();
  db.run('DELETE FROM sessions WHERE expires_at < ?', now);
  db.run('DELETE FROM auth_tokens WHERE expires_at < ?', new Date(Date.now() - 7 * 864e5).toISOString());
}, 3600e3).unref();

function shutdown(sig) {
  console.log(`[teampoolhub] ${sig} received, shutting down`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
