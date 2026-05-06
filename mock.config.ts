import { defineConfig } from './src/index';

export default defineConfig({
  port: 4000,
  host: '127.0.0.1',
  scenariosDir: './scenarios',
  text: { chunkBy: 'word', chunkDelayMs: 30 },
  toolCall: { defaultAwaitTimeoutMs: 30_000 },
  log: { level: 'info', frames: 'errors', format: 'pretty' },
});
