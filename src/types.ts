// Subset of ag-ui protocol events we need for the walking skeleton.
// Extend as we promote tier-2/tier-3 features to first-class helpers.

export type Role = 'user' | 'assistant' | 'system' | 'tool';

export interface Message {
  id: string;
  role: Role;
  content?: string;
  toolCalls?: unknown[];
  toolCallId?: string;
}

export interface ToolDef {
  name: string;
  description?: string;
  parameters?: unknown;
}

// ---------------- downstream events (server → client) ----------------

interface BaseEvent {
  timestamp?: number;
  rawEvent?: unknown;
}

export interface RunStartedEvent extends BaseEvent {
  type: 'RUN_STARTED';
  threadId: string;
  runId: string;
}

export interface RunFinishedEvent extends BaseEvent {
  type: 'RUN_FINISHED';
  threadId: string;
  runId: string;
}

export interface RunErrorEvent extends BaseEvent {
  type: 'RUN_ERROR';
  message: string;
  code?: string;
}

export interface TextMessageStartEvent extends BaseEvent {
  type: 'TEXT_MESSAGE_START';
  messageId: string;
  role: 'assistant';
}

export interface TextMessageContentEvent extends BaseEvent {
  type: 'TEXT_MESSAGE_CONTENT';
  messageId: string;
  delta: string;
}

export interface TextMessageEndEvent extends BaseEvent {
  type: 'TEXT_MESSAGE_END';
  messageId: string;
}

export interface StateSnapshotEvent extends BaseEvent {
  type: 'STATE_SNAPSHOT';
  snapshot: unknown;
}

export interface StateDeltaEvent extends BaseEvent {
  type: 'STATE_DELTA';
  delta: unknown;
}

export type DownstreamEvent =
  | RunStartedEvent
  | RunFinishedEvent
  | RunErrorEvent
  | TextMessageStartEvent
  | TextMessageContentEvent
  | TextMessageEndEvent
  | StateSnapshotEvent
  | StateDeltaEvent
  | (BaseEvent & { type: string; [k: string]: unknown }); // raw escape hatch

// ---------------- upstream frames (client → server) ----------------

export interface RunAgentInputFrame {
  type: 'RUN_AGENT_INPUT';
  threadId: string;
  runId: string;
  messages: Message[];
  tools: ToolDef[];
  context?: unknown[];
  state?: Record<string, unknown>;
  forwardedProps?: Record<string, unknown>;
}

export interface CancelRunFrame {
  type: 'CANCEL_RUN';
  runId: string;
}

export interface ToolCallResultFrame {
  type: 'TOOL_CALL_RESULT';
  toolCallId: string;
  result: unknown;
}

export type UpstreamFrame = RunAgentInputFrame | CancelRunFrame | ToolCallResultFrame;
