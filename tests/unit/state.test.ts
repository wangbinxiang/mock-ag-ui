import jsonpatch from 'fast-json-patch';
import { describe, expect, it, vi } from 'vitest';
import type { Sender } from '../../src/dsl/emit';
import { StateController } from '../../src/dsl/state';
import type { DownstreamEvent } from '../../src/types';

function recorder() {
  const events: DownstreamEvent[] = [];
  const send: Sender = (e) => events.push(e);
  return { events, send };
}

describe('StateController constructor / value', () => {
  it('clones initial state (mutating the original later does not leak in)', () => {
    const { send } = recorder();
    const init = { count: 1, nested: { a: 1 } };
    const ctrl = new StateController(init, send);
    init.count = 999;
    (init.nested as Record<string, unknown>).a = 999;
    expect(ctrl.value).toEqual({ count: 1, nested: { a: 1 } });
  });

  it('value reflects initial state before any update', () => {
    const { send } = recorder();
    const ctrl = new StateController({ x: 1 }, send);
    expect(ctrl.value).toEqual({ x: 1 });
  });
});

describe('StateController.update', () => {
  it('first update emits STATE_SNAPSHOT containing the post-update value', () => {
    const { events, send } = recorder();
    const ctrl = new StateController({ count: 0 }, send);
    ctrl.update((s) => ({ ...s, count: 5 }));
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: 'STATE_SNAPSHOT', snapshot: { count: 5 } });
    expect(ctrl.value).toEqual({ count: 5 });
  });

  // Contract (Q5-A): first update emits SNAPSHOT even when fn is a no-op,
  // because the client needs an initial baseline.
  it('first update with a no-op fn still emits SNAPSHOT', () => {
    const { events, send } = recorder();
    const ctrl = new StateController({ x: 1 }, send);
    ctrl.update((s) => s);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: 'STATE_SNAPSHOT', snapshot: { x: 1 } });
  });

  it('second update emits STATE_DELTA whose patch reproduces the new state', () => {
    const { events, send } = recorder();
    const ctrl = new StateController({ count: 0, name: 'a' }, send);
    ctrl.update((s) => ({ ...s, count: 1 }));
    const beforeDelta = structuredClone(ctrl.value);
    ctrl.update((s) => ({ ...s, count: 2, name: 'b' }));
    expect(events).toHaveLength(2);
    expect(events[1].type).toBe('STATE_DELTA');
    const patched = jsonpatch.applyPatch(beforeDelta, (events[1] as { delta: unknown }).delta as never[]).newDocument;
    expect(patched).toEqual({ count: 2, name: 'b' });
  });

  it('subsequent no-op update emits NO event', () => {
    const { events, send } = recorder();
    const ctrl = new StateController({ x: 1 }, send);
    ctrl.update((s) => ({ ...s, x: 2 }));
    expect(events).toHaveLength(1);
    ctrl.update((s) => s);
    expect(events).toHaveLength(1);
    ctrl.update(() => ({ x: 2 }));
    expect(events).toHaveLength(1);
  });

  it('fn receives a clone of prev — mutating prev without returning it does not leak', () => {
    const { send } = recorder();
    const ctrl = new StateController({ list: [1, 2, 3] }, send);
    ctrl.update((prev) => {
      (prev.list as number[]).push(99);
      return { list: [1, 2, 3] };
    });
    expect(ctrl.value).toEqual({ list: [1, 2, 3] });
  });

  it('chained updates: value reflects the latest', () => {
    const { send } = recorder();
    const ctrl = new StateController({ n: 0 }, send);
    ctrl.update((s) => ({ ...s, n: 1 }));
    ctrl.update((s) => ({ ...s, n: 2 }));
    ctrl.update((s) => ({ ...s, n: 3 }));
    expect(ctrl.value).toEqual({ n: 3 });
  });

  it('handles nested + array changes via JSON Patch (apply-back invariant)', () => {
    const { events, send } = recorder();
    type S = { user: { name: string }; tags: string[] };
    const ctrl = new StateController<S>(
      { user: { name: 'alice' }, tags: ['x'] },
      send,
    );
    ctrl.update((s) => ({ ...s, user: { name: 'bob' }, tags: [...s.tags, 'y'] }));
    const before = structuredClone({ user: { name: 'alice' }, tags: ['x'] });
    ctrl.update((s) => ({ ...s, tags: ['y', 'z'] }));
    expect(events.map((e) => e.type)).toEqual(['STATE_SNAPSHOT', 'STATE_DELTA']);
    const after1 = jsonpatch.applyPatch(
      structuredClone({ user: { name: 'bob' }, tags: ['x', 'y'] }),
      (events[1] as { delta: unknown }).delta as never[],
    ).newDocument;
    expect(after1).toEqual({ user: { name: 'bob' }, tags: ['y', 'z'] });
    void before;
  });
});

describe('StateController.rawSnapshot', () => {
  it('emits STATE_SNAPSHOT and replaces internal state with a clone', () => {
    const { events, send } = recorder();
    const ctrl = new StateController({ x: 1 }, send);
    const next = { x: 99 };
    ctrl.rawSnapshot(next);
    next.x = 12345;
    expect(events).toEqual([{ type: 'STATE_SNAPSHOT', snapshot: { x: 99 } }]);
    expect(ctrl.value).toEqual({ x: 99 });
  });

  it('keeps snapshotSent=true: subsequent update emits DELTA, not SNAPSHOT', () => {
    const { events, send } = recorder();
    const ctrl = new StateController({ x: 0 }, send);
    ctrl.rawSnapshot({ x: 5 });
    ctrl.update((s) => ({ ...s, x: 6 }));
    expect(events.map((e) => e.type)).toEqual(['STATE_SNAPSHOT', 'STATE_DELTA']);
  });
});

describe('StateController.rawPatch', () => {
  it('emits STATE_DELTA with the provided ops', () => {
    const { events, send } = recorder();
    const ctrl = new StateController({ x: 0 }, send);
    const ops = [{ op: 'replace', path: '/x', value: 42 }];
    ctrl.rawPatch(ops);
    expect(events).toEqual([{ type: 'STATE_DELTA', delta: ops }]);
  });

  it('does NOT mutate internal current — escape hatch is caller-managed', () => {
    const { send } = recorder();
    const ctrl = new StateController({ x: 0 }, send);
    ctrl.rawPatch([{ op: 'replace', path: '/x', value: 42 }]);
    expect(ctrl.value).toEqual({ x: 0 });
  });

  // Contract (Q5-B): rawPatch is intentionally a "raw" hatch — it doesn't
  // touch snapshotSent. So if the next call is the FIRST update, the user
  // still gets a SNAPSHOT. Lock this behavior so future refactors don't
  // silently change it.
  it('does NOT set snapshotSent: a subsequent first-time update still emits SNAPSHOT', () => {
    const { events, send } = recorder();
    const ctrl = new StateController({ x: 0 }, send);
    ctrl.rawPatch([{ op: 'replace', path: '/x', value: 1 }]);
    ctrl.update((s) => ({ ...s, x: 2 }));
    expect(events.map((e) => e.type)).toEqual(['STATE_DELTA', 'STATE_SNAPSHOT']);
  });
});

describe('StateController integration with a spying send', () => {
  it('does not call send for a no-op update after baseline', () => {
    const send = vi.fn();
    const ctrl = new StateController({ x: 1 }, send);
    ctrl.update((s) => ({ ...s, x: 2 }));
    send.mockClear();
    ctrl.update((s) => s);
    expect(send).not.toHaveBeenCalled();
  });
});
