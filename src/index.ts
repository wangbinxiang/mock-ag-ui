// Public API surface — what scenarios and the config file import.

import type { TextStreamConfig } from './dsl/emit';

export { scenario, lastUserText } from './dsl/scenario';
export type { ScenarioDef, RunCtx, MatchSpec } from './dsl/scenario';
export type { Emitter, TextStreamConfig, TextMessageOptions, ChunkBy } from './dsl/emit';
export type { StateController } from './dsl/state';
export { startServer } from './server';
export type { ServerHandle } from './server';

export interface MockConfig {
  port: number;
  host: string;
  scenariosDir: string;
  text: TextStreamConfig;
  toolCall: { defaultAwaitTimeoutMs: number };
  log: { level: string; frames: 'all' | 'errors' | 'none'; format: 'pretty' | 'json' };
}

export function defineConfig(cfg: Partial<MockConfig>): Partial<MockConfig> {
  return cfg;
}
