export class ThreadStore {
  private map = new Map<string, Record<string, unknown>>();

  /** Initialize from `init` only the first time we see this threadId. */
  ensure(threadId: string, init?: Record<string, unknown>): Record<string, unknown> {
    let s = this.map.get(threadId);
    if (!s) {
      s = structuredClone(init ?? {});
      this.map.set(threadId, s);
    }
    return s;
  }

  get(threadId: string): Record<string, unknown> | undefined {
    return this.map.get(threadId);
  }

  set(threadId: string, state: Record<string, unknown>): void {
    this.map.set(threadId, state);
  }

  snapshot(): Record<string, Record<string, unknown>> {
    return Object.fromEntries(this.map.entries());
  }
}
