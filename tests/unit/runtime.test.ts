import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CancellationError, checkAbort, sleep } from '../../src/dsl/runtime';

describe('checkAbort', () => {
  it('is a no-op when the signal is not aborted', () => {
    const ac = new AbortController();
    expect(() => checkAbort(ac.signal)).not.toThrow();
  });

  it('is a no-op when no signal is given', () => {
    expect(() => checkAbort(undefined)).not.toThrow();
  });

  it('throws CancellationError when the signal is aborted', () => {
    const ac = new AbortController();
    ac.abort();
    let caught: unknown;
    try {
      checkAbort(ac.signal);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CancellationError);
    expect((caught as Error).name).toBe('CancellationError');
  });
});

describe('sleep', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves after the given ms', async () => {
    const p = sleep(100);
    let resolved = false;
    p.then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(99);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);
  });

  it('rejects immediately if the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(sleep(100, ac.signal)).rejects.toBeInstanceOf(CancellationError);
  });

  it('rejects with CancellationError when aborted mid-sleep, and clears the timer', async () => {
    const ac = new AbortController();
    const p = sleep(1000, ac.signal);
    let outcome: 'pending' | 'resolved' | string = 'pending';
    p.then(
      () => {
        outcome = 'resolved';
      },
      (err) => {
        outcome = (err as Error).name;
      },
    );
    await vi.advanceTimersByTimeAsync(100);
    ac.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toBe('CancellationError');
    // Advancing past the original deadline must NOT trigger any further effect.
    await vi.advanceTimersByTimeAsync(2000);
    expect(outcome).toBe('CancellationError');
  });

  it('removes the abort listener on normal resolve (no leak)', async () => {
    const ac = new AbortController();
    const removeSpy = vi.spyOn(ac.signal, 'removeEventListener');
    const p = sleep(50, ac.signal);
    await vi.advanceTimersByTimeAsync(50);
    await p;
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('works without a signal (pure timeout)', async () => {
    const p = sleep(10);
    await vi.advanceTimersByTimeAsync(10);
    await expect(p).resolves.toBeUndefined();
  });
});
