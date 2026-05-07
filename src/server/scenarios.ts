import { readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import chokidar, { type FSWatcher } from 'chokidar';
import { matches, type ScenarioDef } from '../dsl/scenario';
import type { RunAgentInputFrame } from '../types';
import { logger } from './logger';

interface Loaded {
  def: ScenarioDef | null;
  loadedAt: number;
}

export class ScenarioRegistry {
  private dir: string;
  private files: string[] = [];
  private cache = new Map<string, Loaded>();
  private watcher?: FSWatcher;
  /** Updated whenever the file list or any cache entry changes. Exposed via /__inspect for tests + ops. */
  lastRefreshAt = 0;

  constructor(dir: string) {
    this.dir = resolve(dir);
  }

  async start(): Promise<void> {
    try {
      await stat(this.dir);
    } catch {
      logger.warn({ dir: this.dir }, 'scenarios dir does not exist');
      this.files = [];
      return;
    }
    await this.refreshFileList();
    const watcher = chokidar.watch(this.dir, { ignoreInitial: true, depth: 0 });
    watcher.on('add', () => this.refreshFileList());
    watcher.on('unlink', (file) => {
      this.cache.delete(basename(file));
      this.refreshFileList();
    });
    watcher.on('change', (file) => {
      const f = basename(file);
      this.cache.delete(f);
      this.lastRefreshAt = Date.now();
      logger.info({ file: f }, 'scenario invalidated');
    });
    // Wait for chokidar's initial scan to complete, otherwise files added
    // immediately after start() can race with the watcher startup and
    // never fire 'add'.
    await new Promise<void>((resolve) => watcher.once('ready', () => resolve()));
    this.watcher = watcher;
  }

  async stop(): Promise<void> {
    await this.watcher?.close();
  }

  list(): string[] {
    return [...this.files];
  }

  async pick(input: RunAgentInputFrame): Promise<ScenarioDef | null> {
    for (const file of this.orderedFiles()) {
      const def = await this.load(file);
      if (!def) continue;
      if (matches(def.match, input)) return def;
    }
    return null;
  }

  private async refreshFileList(): Promise<void> {
    try {
      const entries = await readdir(this.dir);
      this.files = entries.filter((f) => /\.(ts|js|mjs)$/.test(f)).sort();
      this.lastRefreshAt = Date.now();
      logger.debug({ count: this.files.length }, 'scenarios listed');
    } catch (err) {
      logger.warn({ err }, 'failed to list scenarios dir');
      this.files = [];
      this.lastRefreshAt = Date.now();
    }
  }

  /** Normal scenarios first, _default last-but-one, _fallback truly last. */
  private orderedFiles(): string[] {
    const isDefault = (f: string) => /^_default\./.test(f);
    const isFallback = (f: string) => /^_fallback\./.test(f);
    const normal = this.files.filter((f) => !isDefault(f) && !isFallback(f));
    const def = this.files.filter(isDefault);
    const fb = this.files.filter(isFallback);
    return [...normal, ...def, ...fb];
  }

  private async load(file: string): Promise<ScenarioDef | null> {
    const cached = this.cache.get(file);
    if (cached) return cached.def;
    try {
      // Cache-bust query so a previously-imported module isn't reused after edit.
      const url = pathToFileURL(join(this.dir, file)).href + `?v=${Date.now()}`;
      const mod = await import(url);
      const def = mod.default as ScenarioDef | undefined;
      if (!def || typeof def.run !== 'function') {
        logger.warn({ file }, 'scenario has no default export with run()');
        this.cache.set(file, { def: null, loadedAt: Date.now() });
        return null;
      }
      def.__filename = file;
      this.cache.set(file, { def, loadedAt: Date.now() });
      return def;
    } catch (err) {
      logger.error({ err, file }, 'failed to load scenario');
      this.cache.set(file, { def: null, loadedAt: Date.now() });
      return null;
    }
  }
}

function basename(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i >= 0 ? p.slice(i + 1) : p;
}
