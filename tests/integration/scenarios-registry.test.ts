import { writeFile, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScenarioRegistry } from '../../src/server/scenarios';
import type { RunAgentInputFrame } from '../../src/types';
import { customScenario, textScenario, writeScenario } from '../helpers/fixtures';
import { makeTmpDir, rmTmp, waitUntil } from '../helpers/tmp';

let dir: string;
let registry: ScenarioRegistry;

function input(text: string, overrides: Partial<RunAgentInputFrame> = {}): RunAgentInputFrame {
  return {
    type: 'RUN_AGENT_INPUT',
    threadId: 't',
    runId: 'r',
    messages: [{ id: 'm', role: 'user', content: text }],
    tools: [],
    ...overrides,
  };
}

beforeEach(async () => {
  dir = await makeTmpDir();
});

afterEach(async () => {
  // CRITICAL ORDER: stop watcher BEFORE removing the directory, else macOS
  // can return EBUSY for an in-use directory handle.
  if (registry) {
    await registry.stop();
  }
  await rmTmp(dir);
});

describe('start() resilience', () => {
  it('non-existent dir: start does not throw, list/pick are empty', async () => {
    const missing = join(dir, 'nope');
    registry = new ScenarioRegistry(missing);
    await registry.start();
    expect(registry.list()).toEqual([]);
    expect(await registry.pick(input('hi'))).toBeNull();
  });

  it('empty dir: list is empty, pick is null', async () => {
    registry = new ScenarioRegistry(dir);
    await registry.start();
    expect(registry.list()).toEqual([]);
    expect(await registry.pick(input('hi'))).toBeNull();
  });
});

describe('file listing', () => {
  it('only .ts/.js/.mjs files are listed, alphabetically', async () => {
    await writeScenario(dir, 'b.mjs', textScenario('b'));
    await writeScenario(dir, 'a.mjs', textScenario('a'));
    await writeFile(join(dir, 'readme.txt'), 'ignored');
    await writeFile(join(dir, 'config.json'), '{}');
    registry = new ScenarioRegistry(dir);
    await registry.start();
    expect(registry.list()).toEqual(['a.mjs', 'b.mjs']);
  });

  it('files in subdirectories are NOT recursed (depth: 0)', async () => {
    await mkdir(join(dir, 'sub'));
    await writeScenario(dir, join('sub', 'nested.mjs'), textScenario('nested'));
    await writeScenario(dir, 'top.mjs', textScenario('top'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    expect(registry.list()).toEqual(['top.mjs']);
  });
});

describe('pick ordering: normal → _default → _fallback', () => {
  it('multiple matching normal scenarios: alphabetical first wins', async () => {
    await writeScenario(dir, '02-second.mjs', textScenario('second', 'hi'));
    await writeScenario(dir, '01-first.mjs', textScenario('first', 'hi'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const def = await registry.pick(input('hi'));
    expect(def?.__filename).toBe('01-first.mjs');
  });

  it('_default fires after all normal scenarios fail to match', async () => {
    await writeScenario(dir, '01-strict.mjs', textScenario('strict', 'XYZNOMATCH'));
    await writeScenario(dir, '_default.mjs', textScenario('fallback'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const def = await registry.pick(input('something else'));
    expect(def?.__filename).toBe('_default.mjs');
  });

  it('_default with no match clause matches everything (so _fallback is never reached)', async () => {
    await writeScenario(dir, '_default.mjs', textScenario('default-everywhere'));
    await writeScenario(dir, '_fallback.mjs', textScenario('fallback-never'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const def = await registry.pick(input('anything'));
    expect(def?.__filename).toBe('_default.mjs');
  });

  it('_fallback fires when _default has its own match clause that misses', async () => {
    await writeScenario(dir, '_default.mjs', textScenario('default', 'PICKY'));
    await writeScenario(dir, '_fallback.mjs', textScenario('fb'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const def = await registry.pick(input('something else'));
    expect(def?.__filename).toBe('_fallback.mjs');
  });

  it('no _default and no match → null', async () => {
    await writeScenario(dir, '01.mjs', textScenario('strict', 'XYZ'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    expect(await registry.pick(input('hi'))).toBeNull();
  });

  it('matching normal scenario beats _default', async () => {
    await writeScenario(dir, '01-greet.mjs', textScenario('greet', 'hi'));
    await writeScenario(dir, '_default.mjs', textScenario('default'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const def = await registry.pick(input('hi'));
    expect(def?.__filename).toBe('01-greet.mjs');
  });
});

describe('load: caching and broken modules', () => {
  it('__filename is set to basename, not the absolute path', async () => {
    await writeScenario(dir, 'thing.mjs', textScenario('x'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const def = await registry.pick(input('hi'));
    expect(def?.__filename).toBe('thing.mjs');
  });

  it('module without default export is skipped, not crashed on', async () => {
    await writeScenario(dir, 'broken.mjs', `export const x = 1;\n`);
    await writeScenario(dir, 'ok.mjs', textScenario('ok'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const def = await registry.pick(input('hi'));
    expect(def?.__filename).toBe('ok.mjs');
  });

  it('module with default but non-function run is skipped', async () => {
    await writeScenario(dir, 'broken.mjs', `export default { run: 'not a function' };\n`);
    await writeScenario(dir, 'ok.mjs', textScenario('ok'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const def = await registry.pick(input('hi'));
    expect(def?.__filename).toBe('ok.mjs');
  });

  it('module that throws on import is skipped', async () => {
    await writeScenario(dir, 'broken.mjs', `throw new Error('top-level boom');\n`);
    await writeScenario(dir, 'ok.mjs', textScenario('ok'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const def = await registry.pick(input('hi'));
    expect(def?.__filename).toBe('ok.mjs');
  });
});

describe('hot reload', () => {
  it('changing a file makes pick see the new content (cache-bust works)', async () => {
    const fp = await writeScenario(dir, '01.mjs', textScenario('v1'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const before = registry.lastRefreshAt;
    let def = await registry.pick(input('hi'));
    expect(def?.__filename).toBe('01.mjs');
    // Run scenario v1 to capture its delta.
    const v1Events: unknown[] = [];
    await def!.run({
      emit: { raw: (e: unknown) => v1Events.push(e) } as never,
      input: input('hi'),
      signal: new AbortController().signal,
      state: {} as never,
    });
    expect(v1Events.some((e) => (e as { delta?: string }).delta === 'v1')).toBe(true);

    // Edit the file; chokidar fires 'change' which clears the cache entry
    // AND bumps lastRefreshAt — wait until the timestamp advances.
    await writeFile(fp, textScenario('v2'));
    await waitUntil(() => registry.lastRefreshAt > before, {
      message: 'cache invalidation never observed',
    });

    def = await registry.pick(input('hi'));
    const v2Events: unknown[] = [];
    await def!.run({
      emit: { raw: (e: unknown) => v2Events.push(e) } as never,
      input: input('hi'),
      signal: new AbortController().signal,
      state: {} as never,
    });
    expect(v2Events.some((e) => (e as { delta?: string }).delta === 'v2')).toBe(true);
  });

  it('deleting a file removes it from list() and from pick()', async () => {
    const fp = await writeScenario(dir, 'gone.mjs', textScenario('gone', 'hi'));
    await writeScenario(dir, 'stay.mjs', textScenario('stay', 'hi'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    expect(registry.list()).toEqual(['gone.mjs', 'stay.mjs']);
    await rm(fp);
    await waitUntil(() => !registry.list().includes('gone.mjs'), {
      message: 'unlink never observed',
    });
    const def = await registry.pick(input('hi'));
    expect(def?.__filename).toBe('stay.mjs');
  });

  it('adding a new file makes it pickable', async () => {
    registry = new ScenarioRegistry(dir);
    await registry.start();
    expect(registry.list()).toEqual([]);
    await writeScenario(dir, 'new.mjs', textScenario('new'));
    await waitUntil(() => registry.list().includes('new.mjs'), {
      message: 'add never observed',
    });
    const def = await registry.pick(input('hi'));
    expect(def?.__filename).toBe('new.mjs');
  });

  it('fixing a broken scenario makes the next pick succeed', async () => {
    const fp = await writeScenario(dir, '01.mjs', `throw new Error('boom');`);
    registry = new ScenarioRegistry(dir);
    await registry.start();
    expect(await registry.pick(input('hi'))).toBeNull();
    const before = registry.lastRefreshAt;
    await writeFile(fp, textScenario('fixed'));
    await waitUntil(() => registry.lastRefreshAt > before);
    const def = await registry.pick(input('hi'));
    expect(def?.__filename).toBe('01.mjs');
  });
});

describe('stop()', () => {
  it('stops the watcher; later fs changes do not invalidate cache', async () => {
    const fp = await writeScenario(dir, '01.mjs', textScenario('v1'));
    registry = new ScenarioRegistry(dir);
    await registry.start();
    await registry.pick(input('hi')); // prime cache
    const before = registry.lastRefreshAt;
    await registry.stop();
    await writeFile(fp, textScenario('v2'));
    // Give chokidar some time to NOT fire.
    await new Promise((r) => setTimeout(r, 100));
    expect(registry.lastRefreshAt).toBe(before);
  });

  it('repeated stop() does not throw', async () => {
    registry = new ScenarioRegistry(dir);
    await registry.start();
    await registry.stop();
    await expect(registry.stop()).resolves.toBeUndefined();
  });
});

describe('fixtures with custom run bodies (sanity check)', () => {
  it('a scenario can read input via match function form', async () => {
    await writeScenario(
      dir,
      'custom.mjs',
      `export default {
        match: (input) => input.messages.some(m => m.content === 'go'),
        async run({ emit }) {
          emit.raw({ type: 'CUSTOM_HIT' });
        },
      };`,
    );
    registry = new ScenarioRegistry(dir);
    await registry.start();
    const def = await registry.pick(input('go'));
    expect(def).not.toBeNull();
    expect(await registry.pick(input('nope'))).toBeNull();
    void customScenario;
  });
});
