# mock-ag-ui

Walking-skeleton mock backend for the [AG-UI Protocol](https://github.com/ag-ui-protocol/ag-ui), running over a custom WebSocket transport.

## Run

```bash
pnpm install        # or npm / yarn
pnpm dev            # tsx watch on src/, hot-reload on scenarios/
```

Server listens on `ws://127.0.0.1:4000`. Inspect endpoint at `http://127.0.0.1:4000/__inspect`.

## Frame protocol (custom WebSocket)

One frame = one JSON event.

**Upstream (client → server)**

```jsonc
// Trigger a run
{ "type": "RUN_AGENT_INPUT", "threadId": "t-1", "runId": "r-1",
  "messages": [{ "id": "m-1", "role": "user", "content": "hello" }],
  "tools": [], "state": {} }

// Cancel current run
{ "type": "CANCEL_RUN", "runId": "r-1" }
```

**Downstream (server → client)**

Standard ag-ui events: `RUN_STARTED`, `TEXT_MESSAGE_START/CONTENT/END`, `STATE_SNAPSHOT/DELTA`, `RUN_FINISHED`, `RUN_ERROR`.

## Acceptance test (the three things this skeleton must prove)

Use `wscat` (`npm i -g wscat`) in one terminal:

```bash
wscat -c ws://127.0.0.1:4000
```

### 1. Frame protocol round-trip

Paste:
```
{"type":"RUN_AGENT_INPUT","threadId":"t-1","runId":"r-1","messages":[{"id":"m-1","role":"user","content":"hello there"}],"tools":[]}
```

Expected: stream of `RUN_STARTED` → `TEXT_MESSAGE_START` → several `TEXT_MESSAGE_CONTENT` (one per word) → `TEXT_MESSAGE_END` → repeat for the second sentence → `RUN_FINISHED`.

### 2. Cancellation

Send the same `RUN_AGENT_INPUT`, then immediately:
```
{"type":"CANCEL_RUN","runId":"r-1"}
```

Expected: stream stops mid-flight, `RUN_FINISHED` is emitted (not `RUN_ERROR` — cancel is not an error).

### 3. Hot reload

Keep the wscat session open. Edit `scenarios/01-greeting.ts`, change the text, save. Re-send the `RUN_AGENT_INPUT`. New text appears with **no reconnect required**.

(Verify the WS connection is still the same one — wscat won't show a reconnect event.)

## Project layout

```
src/
  server/    WS server, connection state machine, frame codec, scenarios loader
  dsl/       scenario(), emit.*, state.*, AbortSignal-aware runtime
  types.ts   ag-ui event shapes (subset for skeleton)
  index.ts   public API (scenario, defineConfig, startServer)
scenarios/   user content; sorted by filename, _default.ts is the no-match handler
mock.config.ts
```

## Status

This is a **walking skeleton**. Implemented:

- [x] WebSocket transport (custom, one frame = one event)
- [x] Long-lived connection, multi-run, preempt-on-new-run
- [x] `RUN_AGENT_INPUT` / `CANCEL_RUN` upstream
- [x] AbortSignal-based cooperative cancel
- [x] Text streaming (word/char/whole, configurable delay)
- [x] State (auto SNAPSHOT first then DELTA via fast-json-patch)
- [x] Scenario hot-reload (chokidar + dynamic import cache-bust)
- [x] `_default` fallback, `_fallback` last-resort
- [x] `/__inspect` GET endpoint

Not yet (next iteration):

- [ ] Tool calls (`emit.toolCall` / `emit.toolCallAndAwait`)
- [ ] `MESSAGES_SNAPSHOT`
- [ ] Failure helpers (`emit.stall`, `emit.abruptDisconnect`, `emit.malformedFrame`)
- [ ] Tier-3 events (`STEP_*`, `THINKING_*`, `CUSTOM`, `RAW`)
