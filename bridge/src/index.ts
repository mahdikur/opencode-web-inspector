import { loadBridgeConfig } from './config.js';
import { BridgeError } from './errors.js';
import { OpenCodeHost } from './opencodeHost.js';
import { startBridgeServer } from './wsServer.js';

async function main(): Promise<void> {
  const config = loadBridgeConfig();
  const host = new OpenCodeHost();

  let server;
  try {
    server = await startBridgeServer({
      backend: host,
      token: config.token,
      hostname: config.host,
      port: config.port,
      version: '0.1.0',
      log: (message) => console.log(`[bridge] ${message}`),
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
      console.error(
        `\nPort ${config.port} sudah dipakai. Hentikan bridge lain atau set INSPECTOR_BRIDGE_PORT ke port lain.\n`,
      );
      process.exit(1);
    }
    throw err;
  }

  host.start();

  console.log('');
  console.log('  OpenCode Inspector — Local Bridge');
  console.log('  ────────────────────────────────────────────────');
  console.log(`  WebSocket : ${server.wsUrl}`);
  console.log(`  Health    : ${server.httpUrl}/health`);
  console.log(`  Token     : ${config.token}`);
  console.log(`  Config    : ${config.configPath}`);
  console.log('');
  console.log('  Salin WebSocket URL dan Token di atas ke Side Panel → Settings.');
  console.log('  Biarkan proses ini berjalan selama memakai extension.');
  console.log('');

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    console.log('\n[bridge] Menutup…');
    host.stop();
    await server.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err: unknown) => {
  if (err instanceof BridgeError) {
    console.error(`[bridge] ${err.code}: ${err.message}`);
  } else {
    console.error('[bridge] Gagal memulai:', err);
  }
  process.exit(1);
});
