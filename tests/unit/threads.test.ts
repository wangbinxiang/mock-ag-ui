import { describe, expect, it } from 'vitest';
import { ThreadStore } from '../../src/server/threads';

describe('ThreadStore', () => {
  it('ensure with no init seeds {}', () => {
    const s = new ThreadStore();
    expect(s.ensure('t1')).toEqual({});
  });

  it('ensure deep-clones the init payload (caller mutating later does not leak in)', () => {
    const s = new ThreadStore();
    const init = { count: 1, nested: { a: 1 } };
    const stored = s.ensure('t1', init);
    init.count = 999;
    (init.nested as Record<string, unknown>).a = 999;
    expect(stored).toEqual({ count: 1, nested: { a: 1 } });
  });

  it('ensure on a known threadId returns the existing object and ignores new init', () => {
    const s = new ThreadStore();
    const first = s.ensure('t1', { count: 1 });
    const second = s.ensure('t1', { count: 99 });
    expect(second).toBe(first);
    expect(second).toEqual({ count: 1 });
  });

  it('get returns the stored state, or undefined when not present', () => {
    const s = new ThreadStore();
    expect(s.get('nope')).toBeUndefined();
    s.ensure('t1', { x: 1 });
    expect(s.get('t1')).toEqual({ x: 1 });
  });

  it('set overwrites the stored state', () => {
    const s = new ThreadStore();
    s.ensure('t1', { x: 1 });
    s.set('t1', { y: 2 });
    expect(s.get('t1')).toEqual({ y: 2 });
  });

  it('snapshot returns all threads as a plain object', () => {
    const s = new ThreadStore();
    s.ensure('t1', { a: 1 });
    s.ensure('t2', { b: 2 });
    expect(s.snapshot()).toEqual({ t1: { a: 1 }, t2: { b: 2 } });
  });
});
