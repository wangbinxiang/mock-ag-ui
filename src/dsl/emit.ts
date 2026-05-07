import { nanoid } from 'nanoid';
import type { DownstreamEvent } from '../types';
import { checkAbort, sleep } from './runtime';

export type ChunkBy = 'whole' | 'word' | 'char';

export interface TextStreamConfig {
  chunkBy: ChunkBy;
  chunkDelayMs: number;
}

export interface TextMessageOptions {
  messageId?: string;
  chunkBy?: ChunkBy;
  delay?: number;
  chunks?: string[]; // explicit override — bypass chunkBy
}

export type Sender = (event: DownstreamEvent) => void;

export class Emitter {
  constructor(
    private send: Sender,
    private signal: AbortSignal,
    private cfg: TextStreamConfig,
  ) {}

  async textMessage(text: string, opts: TextMessageOptions = {}): Promise<void> {
    const messageId = opts.messageId ?? nanoid();
    const chunkBy = opts.chunkBy ?? this.cfg.chunkBy;
    const delay = opts.delay ?? this.cfg.chunkDelayMs;
    const chunks = opts.chunks ?? splitChunks(text, chunkBy);

    this.send({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' });
    try {
      for (let i = 0; i < chunks.length; i++) {
        checkAbort(this.signal);
        this.send({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta: chunks[i] });
        if (i < chunks.length - 1 && delay > 0) {
          await sleep(delay, this.signal);
        }
      }
    } finally {
      // Always close the message — clients should never see an unclosed START.
      this.send({ type: 'TEXT_MESSAGE_END', messageId });
    }
  }

  raw(event: DownstreamEvent): void {
    this.send(event);
  }

  runError(message: string, code?: string): void {
    this.send({ type: 'RUN_ERROR', message, code });
  }
}

function splitChunks(text: string, by: ChunkBy): string[] {
  if (text.length === 0) return [];
  if (by === 'whole') return [text];
  if (by === 'char') return Array.from(text);
  // word: keep trailing whitespace attached so reassembly is exact;
  // pure whitespace runs become their own chunk.
  const out: string[] = [];
  const re = /\S+\s*|\s+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(m[0]);
  return out;
}
