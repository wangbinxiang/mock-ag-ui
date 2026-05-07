import { describe, expect, it, vi } from 'vitest';
import { lastUserText, matches } from '../../src/dsl/scenario';
import type { Message, RunAgentInputFrame } from '../../src/types';

function frame(messages: Message[], opts: Partial<RunAgentInputFrame> = {}): RunAgentInputFrame {
  return {
    type: 'RUN_AGENT_INPUT',
    threadId: 't',
    runId: 'r',
    messages,
    tools: [],
    ...opts,
  };
}

describe('lastUserText', () => {
  it('returns the content of the only user message', () => {
    expect(lastUserText(frame([{ id: 'm', role: 'user', content: 'hi' }]))).toBe('hi');
  });

  it('returns the LAST user message when there are multiple', () => {
    const f = frame([
      { id: 'a', role: 'user', content: 'first' },
      { id: 'b', role: 'assistant', content: 'reply' },
      { id: 'c', role: 'user', content: 'second' },
    ]);
    expect(lastUserText(f)).toBe('second');
  });

  it('returns the last USER (not the literal last message) when later roles follow', () => {
    const f = frame([
      { id: 'a', role: 'user', content: 'hello' },
      { id: 'b', role: 'assistant', content: 'reply' },
      { id: 'c', role: 'system', content: 'sys' },
    ]);
    expect(lastUserText(f)).toBe('hello');
  });

  it('returns "" when no user messages exist', () => {
    const f = frame([{ id: 'b', role: 'assistant', content: 'reply' }]);
    expect(lastUserText(f)).toBe('');
  });

  it('returns "" when the last user message has undefined content', () => {
    const f = frame([{ id: 'a', role: 'user' }]);
    expect(lastUserText(f)).toBe('');
  });

  it('returns "" when messages is empty', () => {
    expect(lastUserText(frame([]))).toBe('');
  });
});

describe('matches — basic forms', () => {
  const f = frame([{ id: 'm', role: 'user', content: 'hello world' }]);

  it('returns true when spec is undefined (matches everything)', () => {
    expect(matches(undefined, f)).toBe(true);
  });

  it('uses the function spec\'s return value directly', () => {
    expect(matches(() => true, f)).toBe(true);
    expect(matches(() => false, f)).toBe(false);
  });

  it('passes the full input to a function spec', () => {
    const fn = vi.fn(() => true);
    matches(fn, f);
    expect(fn).toHaveBeenCalledWith(f);
  });

  // Contract (Q7-D): a function spec is a complete override — MatchSpec
  // fields next to it are ignored. We don't expose a way to set both
  // anyway, but lock behavior: a function-form `match` short-circuits.
  it('function-form match short-circuits — there is no MatchSpec field combination here', () => {
    // The signature `MatchSpec | ((input) => boolean)` enforces this at the
    // type level; runtime behavior is: function returns its own boolean.
    expect(matches((i) => i.threadId === 'wrong', f)).toBe(false);
  });
});

describe('matches — MatchSpec fields', () => {
  const f = frame([{ id: 'm', role: 'user', content: 'hello world' }], {
    threadId: 't1',
    tools: [{ name: 'search' }, { name: 'calculator' }],
  });

  it('threadId match / mismatch', () => {
    expect(matches({ threadId: 't1' }, f)).toBe(true);
    expect(matches({ threadId: 'other' }, f)).toBe(false);
  });

  it('hasTool match / mismatch', () => {
    expect(matches({ hasTool: 'search' }, f)).toBe(true);
    expect(matches({ hasTool: 'missing' }, f)).toBe(false);
  });

  it('hasTool with empty tools always misses', () => {
    const f0 = frame([{ id: 'm', role: 'user', content: 'x' }]);
    expect(matches({ hasTool: 'any' }, f0)).toBe(false);
  });

  it('lastUserMessage as substring (NOT exact)', () => {
    expect(matches({ lastUserMessage: 'hello' }, f)).toBe(true);
    expect(matches({ lastUserMessage: 'world' }, f)).toBe(true);
    expect(matches({ lastUserMessage: 'goodbye' }, f)).toBe(false);
  });

  // Contract (Q7-A): empty string is a wildcard because ''.includes('') === true
  // — locking native JS semantics rather than special-casing.
  it('lastUserMessage = "" matches anything (including no user messages)', () => {
    expect(matches({ lastUserMessage: '' }, f)).toBe(true);
    const fEmpty = frame([{ id: 'a', role: 'assistant', content: 'x' }]);
    expect(matches({ lastUserMessage: '' }, fEmpty)).toBe(true);
  });

  it('lastUserMessage as RegExp', () => {
    expect(matches({ lastUserMessage: /^hello/ }, f)).toBe(true);
    expect(matches({ lastUserMessage: /^world/ }, f)).toBe(false);
  });

  // Contract (Q7-C): function form receives the text string, not the message.
  it('lastUserMessage as function — receives a string', () => {
    const seen: unknown[] = [];
    matches(
      {
        lastUserMessage: (text) => {
          seen.push(text);
          return true;
        },
      },
      f,
    );
    expect(seen).toEqual(['hello world']);
    expect(typeof seen[0]).toBe('string');
  });

  it('where predicate gates the result', () => {
    expect(matches({ where: (i) => i.runId === 'r' }, f)).toBe(true);
    expect(matches({ where: () => false }, f)).toBe(false);
  });
});

describe('matches — AND semantics + short-circuit', () => {
  const f = frame([{ id: 'm', role: 'user', content: 'hello' }], {
    threadId: 't1',
    tools: [{ name: 'search' }],
  });

  it('all criteria pass → true', () => {
    expect(
      matches(
        { threadId: 't1', hasTool: 'search', lastUserMessage: 'hello' },
        f,
      ),
    ).toBe(true);
  });

  it('any single criterion fails → false', () => {
    expect(matches({ threadId: 't1', hasTool: 'missing' }, f)).toBe(false);
    expect(matches({ threadId: 'other', hasTool: 'search' }, f)).toBe(false);
    expect(
      matches({ threadId: 't1', hasTool: 'search', lastUserMessage: 'bye' }, f),
    ).toBe(false);
  });

  // Contract (Q7-B): `where` is the LAST check. If any earlier criterion
  // fails, `where` must NOT be called. This lets `where` host expensive
  // logic without being run unnecessarily.
  it('where is NOT called when an earlier criterion fails', () => {
    const where = vi.fn(() => true);
    matches({ threadId: 'wrong', where }, f);
    expect(where).not.toHaveBeenCalled();
  });

  it('where IS called when all earlier criteria pass', () => {
    const where = vi.fn(() => true);
    matches({ threadId: 't1', hasTool: 'search', where }, f);
    expect(where).toHaveBeenCalledOnce();
  });
});
