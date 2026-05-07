import { WebSocket } from 'ws';
import type { DownstreamEvent, UpstreamFrame } from '../../src/types';

interface PendingResolver {
  resolve: (e: DownstreamEvent) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class WSClient {
  private ws: WebSocket;
  private buffered: DownstreamEvent[] = [];
  private waiters: PendingResolver[] = [];
  private opened: Promise<void>;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.opened = new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', (err) => reject(err));
    });
    this.ws.on('message', (data) => {
      const event = JSON.parse(data.toString()) as DownstreamEvent;
      const w = this.waiters.shift();
      if (w) {
        clearTimeout(w.timer);
        w.resolve(event);
      } else {
        this.buffered.push(event);
      }
    });
  }

  static async connect(url: string): Promise<WSClient> {
    const c = new WSClient(url);
    await c.opened;
    return c;
  }

  send(frame: UpstreamFrame | object): void {
    this.ws.send(JSON.stringify(frame));
  }

  /** Resolve with the next event, or reject after `timeoutMs`. */
  nextEvent(timeoutMs = 5000): Promise<DownstreamEvent> {
    if (this.buffered.length > 0) {
      return Promise.resolve(this.buffered.shift()!);
    }
    return new Promise<DownstreamEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`timed out waiting for next event after ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  /** Collect events until predicate fires (predicate's matching event included). */
  async collectUntil(
    predicate: (e: DownstreamEvent) => boolean,
    opts: { timeout?: number } = {},
  ): Promise<DownstreamEvent[]> {
    const timeout = opts.timeout ?? 10000;
    const collected: DownstreamEvent[] = [];
    const start = Date.now();
    while (true) {
      const remaining = Math.max(0, timeout - (Date.now() - start));
      if (remaining === 0) {
        throw new Error('collectUntil: predicate never fired before timeout');
      }
      const e = await this.nextEvent(remaining);
      collected.push(e);
      if (predicate(e)) return collected;
    }
  }

  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}
