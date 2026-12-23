import 'dotenv/config';
import { createApp } from './app';
import { migrate } from './db';
import { startEventIndexer, registerShutdownHandlers } from './eventIndexer';
import { beginEventStreamDrain } from './services/event-streams';

const PORT = process.env.PORT ?? 3000;

// Export the app instance for use in route tests
export const app = createApp();

// Only start the server and run migrations when this file is executed directly,
// not when imported by tests.
if (require.main === module) {
  migrate()
    .then(() => {
      const server = app.listen(PORT, () => {
        console.log(`Server running on port ${PORT}`);
      });

      startEventIndexer().catch((err) => {
        console.error('Failed to start event indexer', err);
      });

      // Register SIGTERM/SIGINT handlers to complete the current ledger batch,
      // release the Redis leader lock, and close the DB pool cleanly.
      registerShutdownHandlers();

      let shuttingDown = false;
      const shutdown = (signal: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`${signal} received, draining HTTP server`);
        beginEventStreamDrain();

        const configuredTimeout = Number(process.env.SHUTDOWN_TIMEOUT_MS ?? 10000);
        const timeoutMs = Number.isFinite(configuredTimeout)
          ? Math.max(1000, Math.min(configuredTimeout, 30000))
          : 10000;
        const deadline = setTimeout(() => {
          console.error(`HTTP server shutdown exceeded ${timeoutMs}ms; closing remaining connections`);
          server.closeAllConnections();
        }, timeoutMs);
        deadline.unref();
        server.close((error) => {
          clearTimeout(deadline);
          if (error) {
            console.error('Failed to close HTTP server cleanly', error);
            process.exitCode = 1;
          }
        });
      };

      process.on('SIGTERM', () => shutdown('SIGTERM'));
      process.on('SIGINT', () => shutdown('SIGINT'));
    })
    .catch((err) => {
      console.error('Failed to migrate DB', err);
      process.exit(1);
    });
}
