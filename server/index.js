import { createApp } from './app.js';
import { cleanupStaleTempFiles } from './extract.js';

const app = createApp();
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';

const server = app.listen(port, host, () => {
  console.log(`SideNote running on http://localhost:${port}`);
});

function shutdown() {
  cleanupStaleTempFiles(0);
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
