import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Write a hand-rolled .mjs scenario fixture into `dir`. We deliberately
 * avoid importing `scenario()` from src — the registry only checks that
 * `default.run` is a function, so plain-JS fixtures keep tests independent
 * of the project's TS/ESM resolution.
 */
export async function writeScenario(
  dir: string,
  filename: string,
  body: string,
): Promise<string> {
  const path = join(dir, filename);
  await writeFile(path, body);
  return path;
}

/** A fixture that emits a single TEXT_MESSAGE_CONTENT with `delta`. */
export function textScenario(delta: string, match?: string): string {
  const matchExpr =
    match === undefined
      ? ''
      : `match: { lastUserMessage: ${JSON.stringify(match)} },`;
  return `export default {
  ${matchExpr}
  async run({ emit }) {
    emit.raw({ type: 'TEXT_MESSAGE_START', messageId: 'fix', role: 'assistant' });
    emit.raw({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'fix', delta: ${JSON.stringify(delta)} });
    emit.raw({ type: 'TEXT_MESSAGE_END', messageId: 'fix' });
  },
};
`;
}

/** A scenario that always matches and runs the given JS body inside its run(). */
export function customScenario(runBody: string, match?: string): string {
  const matchExpr =
    match === undefined
      ? ''
      : `match: { lastUserMessage: ${JSON.stringify(match)} },`;
  return `export default {
  ${matchExpr}
  async run(ctx) {
    ${runBody}
  },
};
`;
}
