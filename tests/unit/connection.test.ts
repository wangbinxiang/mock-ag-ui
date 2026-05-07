import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { Connection } from '../../src/server/connection';
import { CancellationError, sleep } from '../../src/dsl/runtime';
import type { ScenarioRegistry } from '../../src/server/scenarios';
import { ThreadStore } from '../../src/server/threads';
import type { ScenarioDef } from '../../src/dsl/scenario';
import type { TextStreamConfig } from '../../src/dsl/emit';
import { FakeSocket } from '../helpers/fake-socket';
import type { DownstreamEvent, RunAgentInputFrame } from '../../src/types';

const cfg: TextStreamConfig = { chunkBy: 'word', chunkDelayMs: 0 };

function makeRegistry(def: ScenarioDef | null = null): {
  registry: ScenarioRegistry;
  pick: ReturnType<typeof vi.fn>;
} {
  const pick = vi.fn(async () => def);
  const registry = {
    pick,
    list: () => [],
    start: async () => {},
    stop: async () => {},
  } as unknown as ScenarioRegistry;
  return { registry, pick };
}

function runInput(overrides: Partial<RunAgentInputFrame> = {}): RunAgentInputFrame {
  return {
    type: 'RUN_AGENT_INPUT',
    threadId: 't',
    runId: 'r',
    messages: [{ id: 'm', role: 'user', content: 'hi' }],
    tools: [],
    ...overrides,
  };
}

describe('Connection construction & describe()', () => {
  it('registers message/close/error listeners and generates an 8-char id', () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry();
    const c = new Connection(ws as never, registry, new ThreadStore(), cfg);
    expect(ws.listenerCount('message')).toBe(1);
    expect(ws.listenerCount('close')).toBe(1);
    expect(ws.listenerCount('error')).toBe(1);
    expect(c.describe().id).toMatch(/^.{8}$/);
    expect(c.describe().currentRun).toBeNull();
  });
});

describe('Connection.send guards', () => {
  it('skips send when readyState !== OPEN', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry({
      run: async ({ emit }) => {
        await emit.textMessage('hello', { chunkBy: 'whole' });
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.setReadyState(WebSocket.CLOSING);
    ws.inject(runInput());
    await flush();
    expect(ws.sent).toEqual([]);
  });

  it('after close, no further events are written', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry({
      run: async ({ emit, signal }) => {
        await emit.textMessage('a', { chunkBy: 'whole' });
        // Pretend scenario keeps trying to send after close
        await new Promise((res) => signal.addEventListener('abort', () => res(undefined)));
        emit.raw({ type: 'POST_CLOSE' } as DownstreamEvent);
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput());
    await flush();
    ws.triggerClose();
    await flush();
    const types = ws.events().map((e) => e.type);
    expect(types).not.toContain('POST_CLOSE');
  });
});

describe('Connection.onMessage routing', () => {
  it('garbage JSON: warned, no run started', async () => {
    const ws = new FakeSocket();
    const { registry, pick } = makeRegistry({
      run: async () => {
        /* never */
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject('not json');
    await flush();
    expect(pick).not.toHaveBeenCalled();
    expect(ws.sent).toEqual([]);
  });

  it('frame missing type: ignored, no run', async () => {
    const ws = new FakeSocket();
    const { registry, pick } = makeRegistry({ run: async () => {} });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject('{"foo": "bar"}');
    await flush();
    expect(pick).not.toHaveBeenCalled();
  });

  it('unknown type: ignored', async () => {
    const ws = new FakeSocket();
    const { registry, pick } = makeRegistry({ run: async () => {} });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject({ type: 'FOOBAR' });
    await flush();
    expect(pick).not.toHaveBeenCalled();
  });

  it('TOOL_CALL_RESULT: skeleton stub — no send, no error', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry();
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject({ type: 'TOOL_CALL_RESULT', toolCallId: 'x', result: 1 });
    await flush();
    expect(ws.sent).toEqual([]);
  });
});

describe('Connection.executeRun happy path', () => {
  it('emits RUN_STARTED → scenario events → RUN_FINISHED', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry({
      run: async ({ emit }) => {
        await emit.textMessage('hello', { chunkBy: 'whole' });
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput());
    await flush();
    const types = ws.events().map((e) => e.type);
    expect(types).toEqual([
      'RUN_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'RUN_FINISHED',
    ]);
  });

  it('passes input to registry.pick and threads.ensure', async () => {
    const ws = new FakeSocket();
    const { registry, pick } = makeRegistry({ run: async () => {} });
    const threads = new ThreadStore();
    const ensureSpy = vi.spyOn(threads, 'ensure');
    new Connection(ws as never, registry, threads, cfg);
    const input = runInput({ threadId: 'tx', state: { foo: 1 } });
    ws.inject(input);
    await flush();
    expect(pick).toHaveBeenCalledWith(input);
    expect(ensureSpy).toHaveBeenCalledWith('tx', { foo: 1 });
  });

  it('scenario receives a run ctx with emit/signal/state/input', async () => {
    const ws = new FakeSocket();
    let received: unknown = null;
    const { registry } = makeRegistry({
      run: async (ctx) => {
        received = ctx;
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput());
    await flush();
    const r = received as Record<string, unknown>;
    expect(r.emit).toBeDefined();
    expect(r.input).toBeDefined();
    expect(r.signal).toBeInstanceOf(AbortSignal);
    expect(r.state).toBeDefined();
  });

  it('persists final state via threads.set after a successful run', async () => {
    const ws = new FakeSocket();
    const threads = new ThreadStore();
    const setSpy = vi.spyOn(threads, 'set');
    const { registry } = makeRegistry({
      run: async ({ state }) => {
        state.update((s) => ({ ...s, count: 7 }));
      },
    });
    new Connection(ws as never, registry, threads, cfg);
    ws.inject(runInput({ threadId: 'tx' }));
    await flush();
    expect(setSpy).toHaveBeenCalledWith('tx', { count: 7 });
  });
});

describe('Connection.executeRun error paths', () => {
  it('no scenario matches: emits RUN_ERROR + RUN_FINISHED', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry(null);
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput());
    await flush();
    const events = ws.events();
    expect(events.map((e) => e.type)).toEqual(['RUN_STARTED', 'RUN_ERROR', 'RUN_FINISHED']);
    expect((events[1] as { message: string }).message).toMatch(/no scenario matched/);
  });

  it('scenario throws Error: RUN_ERROR with err.message + RUN_FINISHED', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry({
      run: async () => {
        throw new Error('boom');
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput());
    await flush();
    const events = ws.events();
    const types = events.map((e) => e.type);
    expect(types).toEqual(['RUN_STARTED', 'RUN_ERROR', 'RUN_FINISHED']);
    expect((events[1] as { message: string }).message).toBe('boom');
  });

  it('scenario throws CancellationError: NO RUN_ERROR, only RUN_FINISHED', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry({
      run: async ({ signal }) => {
        await sleep(10000, signal); // will reject with CancellationError on cancel
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput());
    await flush();
    ws.inject({ type: 'CANCEL_RUN', runId: 'r' });
    await flush();
    const types = ws.events().map((e) => e.type);
    expect(types).toEqual(['RUN_STARTED', 'RUN_FINISHED']);
  });

  it('scenario throws non-Error (string): RUN_ERROR.message is String(err)', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry({
      run: async () => {
        throw 'plain-string-error';
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput());
    await flush();
    const events = ws.events();
    expect((events[1] as { message: string }).message).toBe('plain-string-error');
  });

  it('persists state via finally even when scenario throws', async () => {
    const ws = new FakeSocket();
    const threads = new ThreadStore();
    const setSpy = vi.spyOn(threads, 'set');
    const { registry } = makeRegistry({
      run: async ({ state }) => {
        state.update((s) => ({ ...s, partial: true }));
        throw new Error('boom');
      },
    });
    new Connection(ws as never, registry, threads, cfg);
    ws.inject(runInput({ threadId: 'tx' }));
    await flush();
    expect(setSpy).toHaveBeenCalledWith('tx', { partial: true });
  });
});

describe('Connection.onCancel', () => {
  it('CANCEL_RUN matching currentRun aborts the scenario; sequence ends with RUN_FINISHED, no RUN_ERROR', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry({
      run: async ({ emit, signal }) => {
        await emit.textMessage('hi', { chunkBy: 'whole' });
        await sleep(10000, signal);
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput());
    await flush();
    ws.inject({ type: 'CANCEL_RUN', runId: 'r' });
    await flush();
    const types = ws.events().map((e) => e.type);
    expect(types[0]).toBe('RUN_STARTED');
    expect(types[types.length - 1]).toBe('RUN_FINISHED');
    expect(types).not.toContain('RUN_ERROR');
  });

  it('CANCEL_RUN with non-matching runId is ignored', async () => {
    const ws = new FakeSocket();
    let resolvedScenario = false;
    const { registry } = makeRegistry({
      run: async ({ emit }) => {
        await emit.textMessage('hi', { chunkBy: 'whole' });
        resolvedScenario = true;
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject({ type: 'CANCEL_RUN', runId: 'never-existed' });
    await flush();
    ws.inject(runInput({ runId: 'r1' }));
    await flush();
    ws.inject({ type: 'CANCEL_RUN', runId: 'wrong-id' });
    await flush();
    expect(resolvedScenario).toBe(true);
  });
});

describe('Connection.onClose', () => {
  it('aborts the active run and stops sending events', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry({
      run: async ({ signal }) => {
        await sleep(10000, signal);
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput());
    await flush();
    expect(ws.sent.length).toBeGreaterThan(0);
    const before = ws.sent.length;
    ws.triggerClose();
    await flush();
    // No new events after close. RUN_FINISHED would have been written if we
    // weren't already closed — Connection.send short-circuits on closed=true.
    expect(ws.sent.length).toBe(before);
  });
});

describe('Connection preempt (Q9 #26-#28)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('cooperative preempt: A finishes (via abort) before B starts', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry({
      run: async ({ input, emit, signal }) => {
        await emit.textMessage(`from ${input.runId}`, { chunkBy: 'whole' });
        await sleep(60000, signal); // will reject with CancellationError when preempted
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput({ runId: 'A' }));
    await flush();
    ws.inject(runInput({ runId: 'B' }));
    await flush();
    const events = ws.events();
    const aFinished = events.findIndex(
      (e) => e.type === 'RUN_FINISHED' && (e as { runId: string }).runId === 'A',
    );
    const bStarted = events.findIndex(
      (e) => e.type === 'RUN_STARTED' && (e as { runId: string }).runId === 'B',
    );
    expect(aFinished).toBeGreaterThanOrEqual(0);
    expect(bStarted).toBeGreaterThanOrEqual(0);
    expect(aFinished).toBeLessThan(bStarted);
  });

  it('5s preempt timeout: misbehaving A does not block B forever', async () => {
    const ws = new FakeSocket();
    const { registry } = makeRegistry({
      run: async ({ input }) => {
        if (input.runId === 'A') {
          // Ignores abort entirely.
          await new Promise(() => {});
        }
        // B finishes immediately.
      },
    });
    new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput({ runId: 'A' }));
    await flush();
    ws.inject(runInput({ runId: 'B' }));
    // Now we need to run the 5s preempt timeout via fake timers.
    await vi.advanceTimersByTimeAsync(5001);
    await flush();
    const types = ws
      .events()
      .filter((e) => 'runId' in e && (e as { runId: string }).runId === 'B')
      .map((e) => e.type);
    expect(types).toEqual(['RUN_STARTED', 'RUN_FINISHED']);
  });

  it('identity-check: A finishing AFTER B started does not clear B from currentRun', async () => {
    const ws = new FakeSocket();
    let resolveA: (() => void) | null = null;
    const { registry } = makeRegistry({
      run: async ({ input, signal }) => {
        if (input.runId === 'A') {
          // Hold A until we manually resolve, ignoring abort.
          await new Promise<void>((res) => {
            resolveA = res;
          });
          return;
        }
        // B holds at a cancellable sleep so it stays as currentRun during the test.
        await sleep(60000, signal);
      },
    });
    const c = new Connection(ws as never, registry, new ThreadStore(), cfg);
    ws.inject(runInput({ runId: 'A' }));
    await flush();
    ws.inject(runInput({ runId: 'B' }));
    await vi.advanceTimersByTimeAsync(5001); // skip past preempt timeout
    await flush();
    expect(c.describe().currentRun?.runId).toBe('B');
    // Now let A finally complete — its finally() must NOT null currentRun
    // because identity check `this.currentRun === ctx_for_A` is false.
    resolveA?.();
    await flush();
    expect(c.describe().currentRun?.runId).toBe('B');
  });
});

// Drain microtasks AND any setImmediate-equivalent the runtime queues.
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}
