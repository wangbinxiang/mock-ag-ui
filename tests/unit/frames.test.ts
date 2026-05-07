import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, serialize } from '../../src/server/frames';
import type { DownstreamEvent, UpstreamFrame } from '../../src/types';

describe('serialize', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('adds timestamp = Date.now() when missing', () => {
    const out = JSON.parse(serialize({ type: 'RUN_FINISHED', threadId: 't', runId: 'r' }));
    expect(out.timestamp).toBe(new Date('2026-01-01T00:00:00Z').getTime());
  });

  it('preserves an existing timestamp instead of overwriting it', () => {
    const out = JSON.parse(
      serialize({ type: 'RUN_FINISHED', threadId: 't', runId: 'r', timestamp: 12345 }),
    );
    expect(out.timestamp).toBe(12345);
  });

  it('preserves business fields verbatim across event types', () => {
    const text: DownstreamEvent = {
      type: 'TEXT_MESSAGE_CONTENT',
      messageId: 'm-1',
      delta: 'hello ',
    };
    const snap: DownstreamEvent = { type: 'STATE_SNAPSHOT', snapshot: { count: 1 } };
    const err: DownstreamEvent = { type: 'RUN_ERROR', message: 'boom', code: 'X' };

    expect(JSON.parse(serialize(text))).toMatchObject({
      type: 'TEXT_MESSAGE_CONTENT',
      messageId: 'm-1',
      delta: 'hello ',
    });
    expect(JSON.parse(serialize(snap))).toMatchObject({
      type: 'STATE_SNAPSHOT',
      snapshot: { count: 1 },
    });
    expect(JSON.parse(serialize(err))).toMatchObject({
      type: 'RUN_ERROR',
      message: 'boom',
      code: 'X',
    });
  });
});

describe('parse', () => {
  it('parses RUN_AGENT_INPUT, CANCEL_RUN, TOOL_CALL_RESULT', () => {
    const input: UpstreamFrame = {
      type: 'RUN_AGENT_INPUT',
      threadId: 't',
      runId: 'r',
      messages: [{ id: 'm', role: 'user', content: 'hi' }],
      tools: [],
    };
    expect(parse(JSON.stringify(input))).toEqual(input);

    const cancel: UpstreamFrame = { type: 'CANCEL_RUN', runId: 'r' };
    expect(parse(JSON.stringify(cancel))).toEqual(cancel);

    const tool: UpstreamFrame = { type: 'TOOL_CALL_RESULT', toolCallId: 'x', result: 42 };
    expect(parse(JSON.stringify(tool))).toEqual(tool);
  });

  it('throws on non-JSON input', () => {
    expect(() => parse('not json')).toThrow();
  });

  it('throws when JSON is not an object', () => {
    expect(() => parse('null')).toThrow(/missing string `type`/);
    expect(() => parse('"a string"')).toThrow(/missing string `type`/);
    expect(() => parse('42')).toThrow(/missing string `type`/);
    expect(() => parse('[1,2,3]')).toThrow(/missing string `type`/);
  });

  it('throws when type is not a string', () => {
    expect(() => parse('{"type": 5}')).toThrow(/missing string `type`/);
    expect(() => parse('{"foo": "bar"}')).toThrow(/missing string `type`/);
  });

  // Contract: unknown frame types are NOT validated by parse — they bubble up
  // to the connection's onMessage which logs a warning. Locking this lenient
  // behavior so a future stricter parser is a deliberate breaking change.
  it('accepts unknown type (lenient parse, validation happens upstream)', () => {
    expect(parse('{"type":"FOOBAR","x":1}')).toEqual({ type: 'FOOBAR', x: 1 });
  });
});
