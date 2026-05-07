import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import type { MockConfig } from '../index';
import { Connection } from './connection';
import { logger } from './logger';
import { ScenarioRegistry } from './scenarios';
import { ThreadStore } from './threads';

const DEFAULTS: MockConfig = {
  port: 4000,
  host: '127.0.0.1',
  scenariosDir: './scenarios',
  text: { chunkBy: 'word', chunkDelayMs: 30 },
  toolCall: { defaultAwaitTimeoutMs: 30_000 },
  log: { level: 'info', frames: 'errors', format: 'pretty' },
};

export interface ServerHandle {
  url: string;
  close: () => Promise<void>;
}

export async function startServer(partial: Partial<MockConfig> = {}): Promise<ServerHandle> {
  const cfg: MockConfig = {
    ...DEFAULTS,
    ...partial,
    text: { ...DEFAULTS.text, ...partial.text },
    toolCall: { ...DEFAULTS.toolCall, ...partial.toolCall },
    log: { ...DEFAULTS.log, ...partial.log },
  };

  const threads = new ThreadStore();
  const registry = new ScenarioRegistry(cfg.scenariosDir);
  await registry.start();

  const conns = new Set<Connection>();

  const http = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/__inspect') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          {
            connections: [...conns].map((c) => c.describe()),
            threads: threads.snapshot(),
            scenarios: registry.list(),
            lastRefreshAt: registry.lastRefreshAt,
          },
          null,
          2,
        ),
      );
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });

  const wss = new WebSocketServer({ server: http });
  wss.on('connection', (ws) => {
    const c = new Connection(ws, registry, threads, cfg.text);
    conns.add(c);
    ws.on('close', () => conns.delete(c));
  });

  await new Promise<void>((r) => http.listen(cfg.port, cfg.host, () => r()));
  const addr = http.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
  const url = `ws://${cfg.host}:${actualPort}`;
  logger.info({ url, scenariosDir: cfg.scenariosDir }, 'mock-ag-ui listening');

  return {
    url,
    close: () =>
      new Promise<void>((r) => {
        wss.close();
        http.close(() => r());
        registry.stop();
      }),
  };
}

// CLI entrypoint — load mock.config.ts from cwd if present, else use defaults.
// Wrapped in an async IIFE (not top-level await) because mock.config.ts imports
// from src/index, which re-exports from this file — a top-level await would
// deadlock the module graph.
const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) {
  void (async () => {
    const cfgPath = resolve(process.cwd(), 'mock.config.ts');
    let userCfg: Partial<MockConfig> = {};
    try {
      const mod = await import(pathToFileURL(cfgPath).href);
      userCfg = (mod.default ?? {}) as Partial<MockConfig>;
    } catch (err) {
      logger.warn({ err, cfgPath }, 'mock.config.ts not found or failed to load — using defaults');
    }
    await startServer(userCfg);
  })();
}
