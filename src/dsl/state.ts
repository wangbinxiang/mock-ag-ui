import jsonpatch from 'fast-json-patch';
import type { Sender } from './emit';

export class StateController<S extends Record<string, unknown> = Record<string, unknown>> {
  private current: S;
  private snapshotSent = false;

  constructor(initial: S, private send: Sender) {
    this.current = structuredClone(initial);
  }

  get value(): Readonly<S> {
    return this.current;
  }

  /** Functional update — framework auto-emits SNAPSHOT (first time) or DELTA. */
  update(fn: (prev: S) => S): void {
    const next = fn(structuredClone(this.current));
    if (!this.snapshotSent) {
      this.current = next;
      this.snapshotSent = true;
      this.send({ type: 'STATE_SNAPSHOT', snapshot: this.current });
      return;
    }
    const ops = jsonpatch.compare(this.current, next);
    this.current = next;
    if (ops.length > 0) {
      this.send({ type: 'STATE_DELTA', delta: ops });
    }
  }

  /** Escape hatch: replace state and force a SNAPSHOT event. */
  rawSnapshot(snapshot: S): void {
    this.current = structuredClone(snapshot);
    this.snapshotSent = true;
    this.send({ type: 'STATE_SNAPSHOT', snapshot: this.current });
  }

  /** Escape hatch: emit a hand-crafted JSON Patch without diffing. */
  rawPatch(ops: unknown): void {
    this.send({ type: 'STATE_DELTA', delta: ops });
  }
}
