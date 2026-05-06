import type { RunAgentInputFrame } from '../types';
import type { Emitter } from './emit';
import type { StateController } from './state';

export interface MatchSpec {
  lastUserMessage?: string | RegExp | ((text: string) => boolean);
  threadId?: string;
  hasTool?: string;
  where?: (input: RunAgentInputFrame) => boolean;
}

export interface RunCtx<S extends Record<string, unknown> = Record<string, unknown>> {
  emit: Emitter;
  input: RunAgentInputFrame;
  signal: AbortSignal;
  state: StateController<S>;
}

export interface ScenarioDef<S extends Record<string, unknown> = Record<string, unknown>> {
  match?: MatchSpec | ((input: RunAgentInputFrame) => boolean);
  run: (ctx: RunCtx<S>) => Promise<void>;
  /** Populated by the loader, do not set manually. */
  __filename?: string;
}

export function scenario<S extends Record<string, unknown> = Record<string, unknown>>(
  def: ScenarioDef<S>,
): ScenarioDef<S> {
  return def;
}

export function lastUserText(input: RunAgentInputFrame): string {
  for (let i = input.messages.length - 1; i >= 0; i--) {
    const m = input.messages[i];
    if (m.role === 'user') return m.content ?? '';
  }
  return '';
}

export function matches(
  spec: ScenarioDef['match'] | undefined,
  input: RunAgentInputFrame,
): boolean {
  if (!spec) return true;
  if (typeof spec === 'function') return spec(input);

  if (spec.threadId !== undefined && spec.threadId !== input.threadId) return false;
  if (spec.hasTool !== undefined && !input.tools.some((t) => t.name === spec.hasTool)) return false;
  if (spec.lastUserMessage !== undefined) {
    const text = lastUserText(input);
    const m = spec.lastUserMessage;
    if (typeof m === 'string' && !text.includes(m)) return false;
    if (m instanceof RegExp && !m.test(text)) return false;
    if (typeof m === 'function' && !m(text)) return false;
  }
  if (spec.where && !spec.where(input)) return false;
  return true;
}
