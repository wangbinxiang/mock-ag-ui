import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Emitter, type Sender, type TextStreamConfig } from '../../src/dsl/emit';
import { CancellationError } from '../../src/dsl/runtime';
import { serialize } from '../../src/server/frames';
import type { DownstreamEvent } from '../../src/types';

const cfg: TextStreamConfig = { chunkBy: 'word', chunkDelayMs: 30 };

function rec() {
  const events: DownstreamEvent[] = [];
  const send: Sender = (e) => events.push(e);
  return { events, send };
}

// We exercise splitChunks indirectly via Emitter (with chunks override absent).
// Going through Emitter is more honest: splitChunks is private to the module
// and Emitter is the public API.
async function chunksFor(text: string, mode: 'whole' | 'word' | 'char'): Promise<string[]> {
  const { events, send } = rec();
  const emitter = new Emitter(send, new AbortController().signal, {
    chunkBy: mode,
    chunkDelayMs: 0,
  });
  await emitter.textMessage(text);
  return events
    .filter((e): e is DownstreamEvent & { type: 'TEXT_MESSAGE_CONTENT'; delta: string } =>
      e.type === 'TEXT_MESSAGE_CONTENT',
    )
    .map((e) => e.delta);
}

describe('splitChunks (via Emitter)', () => {
  it('empty string -> no CONTENT events for any mode', async () => {
    expect(await chunksFor('', 'whole')).toEqual([]);
    expect(await chunksFor('', 'word')).toEqual([]);
    expect(await chunksFor('', 'char')).toEqual([]);
  });

  it('whole mode -> single chunk', async () => {
    expect(await chunksFor('hello world', 'whole')).toEqual(['hello world']);
    expect(await chunksFor('你好世界', 'whole')).toEqual(['你好世界']);
  });

  it('char mode (ASCII) -> per-codepoint split', async () => {
    expect(await chunksFor('abc', 'char')).toEqual(['a', 'b', 'c']);
  });

  // Contract (Q6-A): char mode splits by code point, not grapheme cluster.
  // ZWJ sequences and flag pairs become >1 chunk. This is a known limitation;
  // fixing requires Intl.Segmenter. Lock the current behavior so a future
  // upgrade is a deliberate change.
  it('char mode splits ZWJ family and regional indicator pairs (known limitation)', async () => {
    const family = await chunksFor('👨‍👩‍👧', 'char');
    expect(family.length).toBeGreaterThan(1);
    const flag = await chunksFor('🇺🇸', 'char');
    expect(flag.length).toBe(2);
  });

  it('word mode: single space split, trailing space attaches to prev word', async () => {
    expect(await chunksFor('hello world', 'word')).toEqual(['hello ', 'world']);
  });

  it('word mode: multi-space attaches to prev word', async () => {
    expect(await chunksFor('hello  world', 'word')).toEqual(['hello  ', 'world']);
  });

  it('word mode: leading whitespace becomes its own chunk', async () => {
    expect(await chunksFor('  hello', 'word')).toEqual(['  ', 'hello']);
  });

  it('word mode: trailing whitespace attaches to last word (single chunk)', async () => {
    expect(await chunksFor('hello ', 'word')).toEqual(['hello ']);
  });

  it('word mode: pure whitespace becomes one chunk', async () => {
    expect(await chunksFor('   ', 'word')).toEqual(['   ']);
  });

  it('word mode: newlines are whitespace and attach', async () => {
    expect(await chunksFor('hello\nworld', 'word')).toEqual(['hello\n', 'world']);
  });

  // Contract (Q6-B): CJK has no whitespace, so word mode treats it as one chunk.
  it('word mode: CJK without whitespace stays as one chunk', async () => {
    expect(await chunksFor('你好世界', 'word')).toEqual(['你好世界']);
    expect(await chunksFor('你好 世界', 'word')).toEqual(['你好 ', '世界']);
  });

  it('reassembling chunks reconstructs the original text exactly', async () => {
    for (const mode of ['word', 'char'] as const) {
      const inputs = [
        'hello world',
        '  spaced  ',
        'multi\nline\ttabs',
        '你好 world',
      ];
      for (const text of inputs) {
        const chunks = await chunksFor(text, mode);
        expect(chunks.join('')).toBe(text);
      }
    }
  });
});

describe('Emitter.textMessage event sequence', () => {
  it('emits START → N x CONTENT → END', async () => {
    const { events, send } = rec();
    const e = new Emitter(send, new AbortController().signal, {
      chunkBy: 'word',
      chunkDelayMs: 0,
    });
    await e.textMessage('hi there');
    expect(events.map((x) => x.type)).toEqual([
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
    ]);
  });

  it('uses opts.messageId when provided, else generates one', async () => {
    const { events, send } = rec();
    const e = new Emitter(send, new AbortController().signal, {
      chunkBy: 'whole',
      chunkDelayMs: 0,
    });
    await e.textMessage('a', { messageId: 'fixed-id' });
    expect((events[0] as { messageId: string }).messageId).toBe('fixed-id');
    await e.textMessage('b');
    expect((events[3] as { messageId: string }).messageId).not.toBe('fixed-id');
    expect(typeof (events[3] as { messageId: string }).messageId).toBe('string');
  });

  it('START role is hardcoded to "assistant"', async () => {
    const { events, send } = rec();
    const e = new Emitter(send, new AbortController().signal, {
      chunkBy: 'whole',
      chunkDelayMs: 0,
    });
    await e.textMessage('x');
    expect(events[0]).toMatchObject({ type: 'TEXT_MESSAGE_START', role: 'assistant' });
  });

  it('each CONTENT delta equals its corresponding chunk', async () => {
    const { events, send } = rec();
    const e = new Emitter(send, new AbortController().signal, {
      chunkBy: 'word',
      chunkDelayMs: 0,
    });
    await e.textMessage('one two');
    const deltas = events
      .filter((x) => x.type === 'TEXT_MESSAGE_CONTENT')
      .map((x) => (x as { delta: string }).delta);
    expect(deltas).toEqual(['one ', 'two']);
  });

  it('opts.chunkBy and opts.delay override config', async () => {
    const { events, send } = rec();
    const e = new Emitter(send, new AbortController().signal, {
      chunkBy: 'whole',
      chunkDelayMs: 1000,
    });
    await e.textMessage('ab', { chunkBy: 'char', delay: 0 });
    const types = events.map((x) => x.type);
    expect(types.filter((t) => t === 'TEXT_MESSAGE_CONTENT')).toHaveLength(2);
  });

  it('opts.chunks bypasses splitChunks entirely', async () => {
    const { events, send } = rec();
    const e = new Emitter(send, new AbortController().signal, cfg);
    await e.textMessage('ignored', { chunks: ['x', 'yy', 'zzz'], delay: 0 });
    const deltas = events
      .filter((x) => x.type === 'TEXT_MESSAGE_CONTENT')
      .map((x) => (x as { delta: string }).delta);
    expect(deltas).toEqual(['x', 'yy', 'zzz']);
  });

  // Contract (Q6-D): delay=0 => no sleep call. The whole stream resolves
  // synchronously enough that we don't need to advance fake timers.
  it('delay=0 sends all CONTENT without needing timer advance', async () => {
    vi.useFakeTimers();
    try {
      const { events, send } = rec();
      const e = new Emitter(send, new AbortController().signal, {
        chunkBy: 'char',
        chunkDelayMs: 0,
      });
      await e.textMessage('abc');
      // No advanceTimersByTime needed — assert all events present.
      expect(events.map((x) => x.type)).toEqual([
        'TEXT_MESSAGE_START',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_END',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('delay>0 actually waits between chunks', async () => {
    vi.useFakeTimers();
    try {
      const { events, send } = rec();
      const e = new Emitter(send, new AbortController().signal, {
        chunkBy: 'char',
        chunkDelayMs: 50,
      });
      const p = e.textMessage('ab');
      await Promise.resolve(); // let START emit
      // Should have START + first CONTENT, but NOT yet second CONTENT.
      expect(events.map((x) => x.type)).toEqual([
        'TEXT_MESSAGE_START',
        'TEXT_MESSAGE_CONTENT',
      ]);
      await vi.advanceTimersByTimeAsync(49);
      expect(events.map((x) => x.type)).toEqual([
        'TEXT_MESSAGE_START',
        'TEXT_MESSAGE_CONTENT',
      ]);
      await vi.advanceTimersByTimeAsync(1);
      await p;
      expect(events.map((x) => x.type)).toEqual([
        'TEXT_MESSAGE_START',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_END',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('chunks.length<=1 does NOT call sleep (no extra wait)', async () => {
    vi.useFakeTimers();
    try {
      const { events, send } = rec();
      const e = new Emitter(send, new AbortController().signal, {
        chunkBy: 'whole',
        chunkDelayMs: 1000,
      });
      await e.textMessage('hello'); // single chunk in 'whole' mode
      expect(events.map((x) => x.type)).toEqual([
        'TEXT_MESSAGE_START',
        'TEXT_MESSAGE_CONTENT',
        'TEXT_MESSAGE_END',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('empty text: emits START + END, no CONTENT', async () => {
    const { events, send } = rec();
    const e = new Emitter(send, new AbortController().signal, cfg);
    await e.textMessage('');
    expect(events.map((x) => x.type)).toEqual(['TEXT_MESSAGE_START', 'TEXT_MESSAGE_END']);
  });
});

describe('Emitter.textMessage abort behavior (Q6-C: try/finally always emits END)', () => {
  it('abort during sleep: throws CancellationError, but END is still emitted', async () => {
    vi.useFakeTimers();
    try {
      const { events, send } = rec();
      const ac = new AbortController();
      const e = new Emitter(send, ac.signal, { chunkBy: 'char', chunkDelayMs: 100 });
      const p = e.textMessage('abcd');
      await Promise.resolve();
      ac.abort();
      await expect(p).rejects.toBeInstanceOf(CancellationError);
      const types = events.map((x) => x.type);
      expect(types[0]).toBe('TEXT_MESSAGE_START');
      expect(types[types.length - 1]).toBe('TEXT_MESSAGE_END');
    } finally {
      vi.useRealTimers();
    }
  });

  it('signal already aborted: throws on first checkAbort, END still emitted', async () => {
    const { events, send } = rec();
    const ac = new AbortController();
    ac.abort();
    const e = new Emitter(send, ac.signal, { chunkBy: 'char', chunkDelayMs: 0 });
    await expect(e.textMessage('abc')).rejects.toBeInstanceOf(CancellationError);
    expect(events.map((x) => x.type)).toEqual(['TEXT_MESSAGE_START', 'TEXT_MESSAGE_END']);
    // No CONTENT in between — the very first iteration's checkAbort threw.
  });

  it('abort during CONTENT loop: same messageId on START and END', async () => {
    const { events, send } = rec();
    const ac = new AbortController();
    ac.abort();
    const e = new Emitter(send, ac.signal, { chunkBy: 'char', chunkDelayMs: 0 });
    try {
      await e.textMessage('xy', { messageId: 'mid' });
    } catch {
      /* ignore */
    }
    const start = events[0] as { messageId: string };
    const end = events[events.length - 1] as { messageId: string };
    expect(start.messageId).toBe('mid');
    expect(end.messageId).toBe('mid');
  });
});

describe('Emitter.raw / runError', () => {
  it('raw passes events through unchanged', () => {
    const { events, send } = rec();
    const e = new Emitter(send, new AbortController().signal, cfg);
    e.raw({ type: 'CUSTOM', x: 1 } as DownstreamEvent);
    expect(events).toEqual([{ type: 'CUSTOM', x: 1 }]);
  });

  it('runError(message, code) emits RUN_ERROR with both', () => {
    const { events, send } = rec();
    const e = new Emitter(send, new AbortController().signal, cfg);
    e.runError('boom', 'X');
    expect(events).toEqual([{ type: 'RUN_ERROR', message: 'boom', code: 'X' }]);
  });

  // Contract (Q6-E): when code is undefined, the serialized JSON must NOT
  // include a 'code' field — JSON.stringify drops undefined values.
  it('runError(message) without code: serialized event has no code field', () => {
    const { events, send } = rec();
    const e = new Emitter(send, new AbortController().signal, cfg);
    e.runError('boom');
    const wire = JSON.parse(serialize(events[0]));
    expect('code' in wire).toBe(false);
    expect(wire.message).toBe('boom');
  });
});
