type Level = 'debug' | 'info' | 'warn' | 'error';

const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const min = order[(process.env.LOG_LEVEL as Level) ?? 'info'] ?? order.info;
const tags: Record<Level, string> = { debug: '·', info: 'i', warn: '!', error: 'x' };

function fmtCtx(ctx: Record<string, unknown>): string {
  return Object.entries(ctx)
    .map(([k, v]) => {
      if (v instanceof Error) return `${k}=${v.message}`;
      try {
        return `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`;
      } catch {
        return `${k}=<unserializable>`;
      }
    })
    .join(' ');
}

function emit(level: Level, a: unknown, b?: string): void {
  if (order[level] < min) return;
  const ts = new Date().toISOString().slice(11, 23);
  const tag = tags[level];
  if (typeof a === 'string') {
    process.stdout.write(`${ts} ${tag} ${a}\n`);
  } else if (b !== undefined) {
    process.stdout.write(`${ts} ${tag} ${b} ${fmtCtx(a as Record<string, unknown>)}\n`);
  } else {
    process.stdout.write(`${ts} ${tag} ${fmtCtx(a as Record<string, unknown>)}\n`);
  }
}

export const logger = {
  debug: (a: unknown, b?: string) => emit('debug', a, b),
  info: (a: unknown, b?: string) => emit('info', a, b),
  warn: (a: unknown, b?: string) => emit('warn', a, b),
  error: (a: unknown, b?: string) => emit('error', a, b),
};
