import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import type { DownstreamEvent, UpstreamFrame } from '../../src/types';

/**
 * Minimal fake of `ws.WebSocket` covering only what `Connection` uses:
 *  - on('message' | 'close' | 'error', handler)
 *  - send(string)
 *  - readyState compared to WebSocket.OPEN
 *
 * Tests use `.inject(frame)` to push messages from the "client side",
 * `.sent` to read what the connection wrote to the wire, and the
 * `setReadyState` / `triggerClose` helpers for state-machine cases.
 */
export class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  readonly sent: string[] = [];

  send(payload: string | Buffer): void {
    this.sent.push(typeof payload === 'string' ? payload : payload.toString());
  }

  /** Push a frame from the client side, just like a real ws would. */
  inject(frame: UpstreamFrame | string | object): void {
    const raw = typeof frame === 'string' ? frame : JSON.stringify(frame);
    this.emit('message', Buffer.from(raw));
  }

  /** Read all events the server has sent to the client, parsed back to objects. */
  events(): DownstreamEvent[] {
    return this.sent.map((s) => JSON.parse(s) as DownstreamEvent);
  }

  setReadyState(state: number): void {
    this.readyState = state;
  }

  triggerClose(): void {
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }

  triggerError(err: Error): void {
    this.emit('error', err);
  }
}
