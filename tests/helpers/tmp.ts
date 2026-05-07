import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function makeTmpDir(prefix = 'mock-ag-ui-'): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function rmTmp(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

/**
 * Poll a predicate until it returns truthy or the timeout elapses.
 * Used to wait for chokidar events to land without a fixed sleep.
 */
export async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  opts: { timeout?: number; interval?: number; message?: string } = {},
): Promise<void> {
  const timeout = opts.timeout ?? 2000;
  const interval = opts.interval ?? 10;
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`waitUntil timed out after ${timeout}ms${opts.message ? `: ${opts.message}` : ''}`);
}
