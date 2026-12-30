import { buildApp } from './app.js';

const app = buildApp();

try {
  await app.listen({ host: '127.0.0.1', port: 3000 });
  async function shutdown() {
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
    try {
      await app.close();
    } catch (error) {
      app.log.error(error);
      process.exitCode = 1;
    }
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
