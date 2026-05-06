import { nanoid } from 'nanoid';
import { WebSocket } from 'ws';
import { Emitter, type TextStreamConfig } from '../dsl/emit';
import { CancellationError } from '../dsl/runtime';
import { StateController } from '../dsl/state';
import type { CancelRunFrame, DownstreamEvent, RunAgentInputFrame } from '../types';
import { parse, serialize } from './frames';
import { logger } from './logger';
import type { ScenarioRegistry } from './scenarios';
import type { ThreadStore } from './threads';

interface ActiveRun {
  runId: string;
  threadId: string;
  abort: AbortController;
  finished: Promise<void>;
}

export class Connection {
  readonly id = nanoid(8);
  private currentRun?: ActiveRun;
  private closed = false;

  constructor(
    private ws: WebSocket,
    private registry: ScenarioRegistry,
    private threads: ThreadStore,
    private textCfg: TextStreamConfig,
  ) {
    ws.on('message', (data) => this.onMessage(data.toString()));
    ws.on('close', () => this.onClose());
    ws.on('error', (err) => logger.error({ err, conn: this.id }, 'ws error'));
    logger.info({ conn: this.id }, 'connected');
  }

  /** Public for inspect endpoint. */
  describe() {
    return {
      id: this.id,
      currentRun: this.currentRun
        ? { runId: this.currentRun.runId, threadId: this.currentRun.threadId }
        : null,
    };
  }

  private send(event: DownstreamEvent): void {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(serialize(event));
  }

  private async onMessage(raw: string): Promise<void> {
    let frame;
    try {
      frame = parse(raw);
    } catch (err) {
      logger.warn({ err, conn: this.id, raw: raw.slice(0, 120) }, 'bad frame');
      return;
    }
    if (frame.type === 'RUN_AGENT_INPUT') return this.onRunInput(frame);
    if (frame.type === 'CANCEL_RUN') return this.onCancel(frame);
    if (frame.type === 'TOOL_CALL_RESULT') {
      // Skeleton: tool result routing comes with the tool-call DSL implementation.
      logger.debug({ conn: this.id, frame }, 'tool result received (skeleton: not routed yet)');
      return;
    }
    logger.warn({ type: (frame as { type: string }).type, conn: this.id }, 'unhandled upstream frame');
  }

  private async onRunInput(input: RunAgentInputFrame): Promise<void> {
    if (this.currentRun) {
      const old = this.currentRun;
      logger.info({ conn: this.id, oldRun: old.runId, newRun: input.runId }, 'preempting run');
      old.abort.abort();
      try {
        await Promise.race([
          old.finished,
          new Promise<void>((_, rej) =>
            setTimeout(() => rej(new Error('preempt timeout')), 5000),
          ),
        ]);
      } catch (err) {
        logger.warn({ err, conn: this.id }, 'old run did not yield within 5s');
      }
    }
    this.startRun(input);
  }

  private startRun(input: RunAgentInputFrame): void {
    const abort = new AbortController();
    const finished = this.executeRun(input, abort.signal);
    const ctx: ActiveRun = { runId: input.runId, threadId: input.threadId, abort, finished };
    this.currentRun = ctx;
    finished.finally(() => {
      if (this.currentRun === ctx) this.currentRun = undefined;
    });
  }

  private async executeRun(input: RunAgentInputFrame, signal: AbortSignal): Promise<void> {
    this.send({ type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId });

    const def = await this.registry.pick(input);
    if (!def) {
      this.send({ type: 'RUN_ERROR', message: 'no scenario matched and no _default present' });
      this.send({ type: 'RUN_FINISHED', threadId: input.threadId, runId: input.runId });
      return;
    }

    const initial = this.threads.ensure(input.threadId, input.state);
    const stateCtrl = new StateController(initial, (e) => this.send(e));
    const emitter = new Emitter((e) => this.send(e), signal, this.textCfg);

    try {
      await def.run({ emit: emitter, input, signal, state: stateCtrl });
      this.send({ type: 'RUN_FINISHED', threadId: input.threadId, runId: input.runId });
    } catch (err) {
      if (err instanceof CancellationError) {
        logger.info({ conn: this.id, runId: input.runId }, 'run cancelled');
      } else {
        const e = err as Error;
        logger.error(
          { err: e, conn: this.id, scenario: def.__filename },
          'scenario threw',
        );
        this.send({ type: 'RUN_ERROR', message: e.message ?? String(e) });
      }
      this.send({ type: 'RUN_FINISHED', threadId: input.threadId, runId: input.runId });
    } finally {
      this.threads.set(input.threadId, stateCtrl.value);
    }
  }

  private onCancel(frame: CancelRunFrame): void {
    if (this.currentRun?.runId === frame.runId) {
      logger.info({ conn: this.id, runId: frame.runId }, 'cancel requested');
      this.currentRun.abort.abort();
    } else {
      logger.debug({ conn: this.id, runId: frame.runId }, 'cancel for non-current run, ignored');
    }
  }

  private onClose(): void {
    this.closed = true;
    if (this.currentRun) this.currentRun.abort.abort();
    logger.info({ conn: this.id }, 'disconnected');
  }
}
