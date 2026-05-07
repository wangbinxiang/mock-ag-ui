import { writeFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startServer, type ServerHandle } from '../../src/index';
import type { DownstreamEvent, RunAgentInputFrame } from '../../src/types';
import { customScenario, textScenario, writeScenario } from '../helpers/fixtures';
import { makeTmpDir, rmTmp, waitUntil } from '../helpers/tmp';
import { WSClient } from '../helpers/ws-client';

// E2E uses real timers, real WS, real fs, real chokidar — only chunk delays
// are zeroed so tests don't pay 30ms per chunk.
const E2E_CFG = { text: { chunkBy: 'word' as const, chunkDelayMs: 0 } };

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

async function startWith(dir: string, extra: Partial<Parameters<typeof startServer>[0]> = {}): Promise<ServerHandle> {
  return startServer({
    port: 0,
    host: '127.0.0.1',
    scenariosDir: dir,
    ...E2E_CFG,
    ...extra,
  });
}

describe('E2E: protocol round-trip + scenario fallbacks', () => {
  let dir: string;
  let server: ServerHandle;
  let client: WSClient;

  beforeAll(async () => {
    dir = await makeTmpDir();
    await writeScenario(dir, '01-greet.mjs', textScenario('hi-from-greet', 'hello'));
    await writeScenario(dir, '_default.mjs', textScenario('default-fired'));
    server = await startWith(dir);
  });

  afterAll(async () => {
    await server.close();
    await rmTmp(dir);
  });

  beforeEach(async () => {
    client = await WSClient.connect(server.url);
  });

  afterEach(async () => {
    await client.close();
  });

  it('E1: full RUN_AGENT_INPUT → RUN_FINISHED round-trip with timestamps + matching ids', async () => {
    client.send(input('hello there', { runId: 'rA' }));
    const events = await client.collectUntil((e) => e.type === 'RUN_FINISHED');
    expect(events.map((e) => e.type)).toEqual([
      'RUN_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'RUN_FINISHED',
    ]);
    for (const e of events) {
      expect((e as { timestamp?: number }).timestamp).toBeTypeOf('number');
    }
    expect((events[0] as { runId: string }).runId).toBe('rA');
    expect((events[events.length - 1] as { runId: string }).runId).toBe('rA');
    expect(
      (events.find((e) => e.type === 'TEXT_MESSAGE_CONTENT') as { delta: string }).delta,
    ).toBe('hi-from-greet');
  });

  it('E4: _default fallback when no normal scenario matches', async () => {
    client.send(input('something unknown', { runId: 'rB' }));
    const events = await client.collectUntil((e) => e.type === 'RUN_FINISHED');
    const contents = events.filter((e) => e.type === 'TEXT_MESSAGE_CONTENT');
    expect(contents).toHaveLength(1);
    expect((contents[0] as { delta: string }).delta).toBe('default-fired');
  });
});

describe('E2E: cancellation', () => {
  let dir: string;
  let server: ServerHandle;

  beforeAll(async () => {
    dir = await makeTmpDir();
    // Use emit.textMessage with a non-zero delay so sleep() inside it throws
    // the real CancellationError when cancelled — that's what Connection's
    // catch checks via `instanceof`. Chunk delay is opt-in per-call.
    await writeScenario(
      dir,
      'slow.mjs',
      customScenario(
        `await ctx.emit.textMessage('one two three four five six seven eight', { chunkBy: 'word', delay: 200 });`,
      ),
    );
    server = await startWith(dir);
  });

  afterAll(async () => {
    await server.close();
    await rmTmp(dir);
  });

  // Note: this scenario manually emits its own START/CONTENT/END events
  // (using emit.raw rather than emit.textMessage) because we need to control
  // exactly when START lands vs. when the abortable wait begins. The Q6-C-b
  // try/finally guarantee on emit.textMessage is verified separately in unit tests.
  it('E2: CANCEL_RUN stops the stream; the run ends with RUN_FINISHED, no RUN_ERROR; END is still emitted (Q6-C-b)', async () => {
    const client = await WSClient.connect(server.url);
    try {
      client.send(input('go', { runId: 'cancellable' }));
      // Wait until we've seen at least the first CONTENT, then cancel.
      const seen: DownstreamEvent[] = [];
      seen.push(await client.nextEvent()); // RUN_STARTED
      seen.push(await client.nextEvent()); // TEXT_MESSAGE_START
      seen.push(await client.nextEvent()); // first TEXT_MESSAGE_CONTENT
      client.send({ type: 'CANCEL_RUN', runId: 'cancellable' });
      const remainder = await client.collectUntil((e) => e.type === 'RUN_FINISHED');
      const all = [...seen, ...remainder];
      const types = all.map((e) => e.type);
      expect(types).not.toContain('RUN_ERROR');
      expect(types[types.length - 1]).toBe('RUN_FINISHED');
      expect(types).toContain('TEXT_MESSAGE_END');
      // The CONTENT count is bounded above by the original chunk count (8 words).
      const contentCount = types.filter((t) => t === 'TEXT_MESSAGE_CONTENT').length;
      expect(contentCount).toBeGreaterThanOrEqual(1);
      expect(contentCount).toBeLessThan(8);
    } finally {
      await client.close();
    }
  });
});

describe('E2E: preempt', () => {
  let dir: string;
  let server: ServerHandle;

  beforeAll(async () => {
    dir = await makeTmpDir();
    // Long stream with per-chunk delay: A is preemptible because emit.textMessage
    // awaits sleep() between chunks, which throws the real CancellationError.
    // B sends a short stream that finishes naturally.
    await writeScenario(
      dir,
      '01.mjs',
      customScenario(
        `if (ctx.input.runId === 'A') {
           await ctx.emit.textMessage('a a a a a a a a a a', { chunkBy: 'word', delay: 200 });
         } else {
           await ctx.emit.textMessage('b', { chunkBy: 'whole', delay: 0 });
         }`,
      ),
    );
    server = await startWith(dir);
  });

  afterAll(async () => {
    await server.close();
    await rmTmp(dir);
  });

  it('E3: same-connection preempt — A.RUN_FINISHED appears before B.RUN_STARTED', { timeout: 15000 }, async () => {
    const client = await WSClient.connect(server.url);
    try {
      client.send(input('go', { runId: 'A' }));
      // Wait for at least A's RUN_STARTED + first CONTENT, then send B to preempt.
      await client.nextEvent(); // A: RUN_STARTED
      await client.nextEvent(); // A: TEXT_MESSAGE_START
      await client.nextEvent(); // A: first TEXT_MESSAGE_CONTENT
      client.send(input('go', { runId: 'B' }));
      const remainder = await client.collectUntil(
        (e) => e.type === 'RUN_FINISHED' && (e as { runId: string }).runId === 'B',
      );
      const aFinishedAt = remainder.findIndex(
        (e) => e.type === 'RUN_FINISHED' && (e as { runId: string }).runId === 'A',
      );
      const bStartedAt = remainder.findIndex(
        (e) => e.type === 'RUN_STARTED' && (e as { runId: string }).runId === 'B',
      );
      expect(aFinishedAt).toBeGreaterThanOrEqual(0);
      expect(bStartedAt).toBeGreaterThanOrEqual(0);
      expect(aFinishedAt).toBeLessThan(bStartedAt);
      // No RUN_ERROR — A was cleanly cancelled, not errored.
      expect(remainder.map((e) => e.type)).not.toContain('RUN_ERROR');
    } finally {
      await client.close();
    }
  });
});

describe('E2E: no scenario, no _default', () => {
  let dir: string;
  let server: ServerHandle;

  beforeAll(async () => {
    dir = await makeTmpDir();
    server = await startWith(dir);
  });

  afterAll(async () => {
    await server.close();
    await rmTmp(dir);
  });

  it('E5: emits RUN_ERROR + RUN_FINISHED', async () => {
    const client = await WSClient.connect(server.url);
    try {
      client.send(input('hello', { runId: 'r1' }));
      const events = await client.collectUntil((e) => e.type === 'RUN_FINISHED');
      const types = events.map((e) => e.type);
      expect(types).toEqual(['RUN_STARTED', 'RUN_ERROR', 'RUN_FINISHED']);
      expect((events[1] as { message: string }).message).toMatch(/no scenario matched/);
    } finally {
      await client.close();
    }
  });
});

describe('E2E: /__inspect endpoint', () => {
  let dir: string;
  let server: ServerHandle;

  beforeAll(async () => {
    dir = await makeTmpDir();
    await writeScenario(dir, '01.mjs', textScenario('x'));
    server = await startWith(dir);
  });

  afterAll(async () => {
    await server.close();
    await rmTmp(dir);
  });

  it('E6: GET /__inspect returns JSON with connections, threads, scenarios, lastRefreshAt', async () => {
    const client = await WSClient.connect(server.url);
    try {
      const httpUrl = server.url.replace(/^ws:/, 'http:') + '/__inspect';
      const res = await fetch(httpUrl);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/json/);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toHaveProperty('connections');
      expect(body).toHaveProperty('threads');
      expect(body).toHaveProperty('scenarios');
      expect(body).toHaveProperty('lastRefreshAt');
      expect(Array.isArray(body.connections)).toBe(true);
      expect((body.connections as unknown[]).length).toBeGreaterThanOrEqual(1);
      expect(body.scenarios).toEqual(['01.mjs']);
    } finally {
      await client.close();
    }
  });

  it('GET on an unknown path returns 404', async () => {
    const httpUrl = server.url.replace(/^ws:/, 'http:') + '/nope';
    const res = await fetch(httpUrl);
    expect(res.status).toBe(404);
  });
});

describe('E2E: hot reload', () => {
  let dir: string;
  let server: ServerHandle;

  beforeAll(async () => {
    dir = await makeTmpDir();
    await writeScenario(dir, '01.mjs', textScenario('v1', 'go'));
    server = await startWith(dir);
  });

  afterAll(async () => {
    await server.close();
    await rmTmp(dir);
  });

  it('E7: edit scenario file, next run reflects new content; ws connection is preserved', async () => {
    const client = await WSClient.connect(server.url);
    const httpUrl = server.url.replace(/^ws:/, 'http:') + '/__inspect';
    try {
      // Run 1: get v1.
      client.send(input('go', { runId: 'r1' }));
      const events1 = await client.collectUntil((e) => e.type === 'RUN_FINISHED');
      const v1 = events1.find((e) => e.type === 'TEXT_MESSAGE_CONTENT') as { delta: string };
      expect(v1.delta).toBe('v1');

      const before = ((await (await fetch(httpUrl)).json()) as { lastRefreshAt: number })
        .lastRefreshAt;

      // Edit to v2.
      await writeFile(`${dir}/01.mjs`, textScenario('v2', 'go'));
      await waitUntil(async () => {
        const body = (await (await fetch(httpUrl)).json()) as { lastRefreshAt: number };
        return body.lastRefreshAt > before;
      });

      // Run 2: get v2.
      client.send(input('go', { runId: 'r2' }));
      const events2 = await client.collectUntil((e) => e.type === 'RUN_FINISHED');
      const v2 = events2.find((e) => e.type === 'TEXT_MESSAGE_CONTENT') as { delta: string };
      expect(v2.delta).toBe('v2');

      // Same connection? Inspect should still show 1 connection (ours).
      const inspect = (await (await fetch(httpUrl)).json()) as { connections: unknown[] };
      expect(inspect.connections.length).toBe(1);
    } finally {
      await client.close();
    }
  }, 15000);
});

describe('E2E: state persistence across runs', () => {
  // Contract (clarified during implementation): each run constructs a fresh
  // StateController, so every run's first update emits STATE_SNAPSHOT. What
  // persists across runs is the *state value* (via ThreadStore), not the
  // baseline-sent flag. Verifying via an incrementing scenario: the n-th
  // run on a thread sees count=n in its SNAPSHOT, proving the prior value
  // was carried over and used as the input to the update.
  let dir: string;
  let server: ServerHandle;

  beforeAll(async () => {
    dir = await makeTmpDir();
    await writeScenario(
      dir,
      '01.mjs',
      customScenario(
        `ctx.state.update(s => ({ ...s, count: (s.count ?? 0) + 1 }));`,
      ),
    );
    server = await startWith(dir);
  });

  afterAll(async () => {
    await server.close();
    await rmTmp(dir);
  });

  it('E8: same threadId — count increments across runs (state value persists); each run emits SNAPSHOT', async () => {
    const client = await WSClient.connect(server.url);
    try {
      const snapshotCount = async (runId: string, threadId: string): Promise<number> => {
        client.send(input('go', { runId, threadId }));
        const events = await client.collectUntil((e) => e.type === 'RUN_FINISHED');
        const stateEvents = events.filter(
          (e) => e.type === 'STATE_SNAPSHOT' || e.type === 'STATE_DELTA',
        );
        expect(stateEvents).toHaveLength(1);
        expect(stateEvents[0].type).toBe('STATE_SNAPSHOT');
        return ((stateEvents[0] as { snapshot: { count: number } }).snapshot).count;
      };

      expect(await snapshotCount('r1', 'T1')).toBe(1);
      expect(await snapshotCount('r2', 'T1')).toBe(2);
      expect(await snapshotCount('r3', 'T1')).toBe(3);
      // Independent thread starts fresh.
      expect(await snapshotCount('r4', 'T2')).toBe(1);
    } finally {
      await client.close();
    }
  });
});
