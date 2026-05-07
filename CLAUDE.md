# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A mock backend for the [AG-UI Protocol](https://github.com/ag-ui-protocol/ag-ui), running over a custom **one-frame-per-event** WebSocket transport (not SSE). It exists to let UI/integration developers exercise streaming, cancellation, and state-delta flows without a real LLM. Scenarios are user-authored TypeScript files in `scenarios/` that hot-reload on edit.

## Commands

```bash
pnpm dev                       # tsx watch on src/, hot-reload on scenarios/
pnpm start                     # one-shot run (no watch)
pnpm typecheck                 # tsc --noEmit
pnpm test                      # vitest run
pnpm test:watch                # vitest
pnpm test:cov                  # with v8 coverage

# Run a single test file or by name:
pnpm test -- tests/unit/emit.test.ts
pnpm test -- -t "cancellation"
```

The dev server reads `mock.config.ts` from cwd (via `defineConfig`); falls back to defaults if missing. Inspect endpoint: `GET http://127.0.0.1:4000/__inspect` (JSON: connections, threads, scenarios, `lastRefreshAt`). Tests use `lastRefreshAt` to synchronize against the chokidar watcher.

## Architecture

### Transport — one frame, one event

`src/server/frames.ts` is the codec: every WS message is a single JSON object with a `type` discriminator. Three upstream frames: `RUN_AGENT_INPUT` (start a run), `CANCEL_RUN`, `TOOL_CALL_RESULT` (parsed but not yet routed — the tool-call DSL is unimplemented). Downstream events are the AG-UI subset in `src/types.ts`.

### Per-connection state machine — `src/server/connection.ts`

Each WebSocket gets a `Connection` that holds **at most one** `currentRun`. Key invariants:

- A new `RUN_AGENT_INPUT` arriving while a run is active **preempts** it: aborts the old `AbortController`, awaits the old run's `finished` promise (5s grace), then starts the new run. The old scenario must cooperate via its `signal` for the preempt to be timely.
- Cancellation throws `CancellationError` (from `src/dsl/runtime.ts`) which is caught and converted to a clean `RUN_FINISHED` — **cancellation is not an error**. Any other thrown error becomes `RUN_ERROR` followed by `RUN_FINISHED`.
- Thread state is read from `ThreadStore` at run start (using `input.state` only on first sight of `threadId`) and written back in `finally`, so partial state changes persist even on cancel/error.

### Scenario registry — `src/server/scenarios.ts`

Loads `*.{ts,js,mjs}` from `scenariosDir` (depth 0). Match order: normal files sorted alphabetically, then `_default.*`, then `_fallback.*`. Hot reload works by:

1. chokidar `change` event → delete the file's entry from the module cache
2. Next `pick()` re-imports with a `?v=Date.now()` query string to bypass Node's ESM cache

`start()` awaits chokidar's `'ready'` event before returning, so files added immediately after startup don't race the watcher.

### DSL — `src/dsl/`

- **`scenario.ts`** — `scenario({ match, run })`. `match` can be a `MatchSpec` (lastUserMessage, threadId, hasTool, where) or a predicate. `run({ emit, input, signal, state })` is async.
- **`emit.ts`** — `Emitter.textMessage()` chunks by `'word' | 'char' | 'whole'` (default from config), emits `TEXT_MESSAGE_START` → N × `TEXT_MESSAGE_CONTENT` → `TEXT_MESSAGE_END`. The `END` is in a `finally` block so clients never see an unclosed `START`. Word chunking keeps trailing whitespace attached so reassembly is exact.
- **`state.ts`** — `StateController.update(fn)` auto-emits `STATE_SNAPSHOT` on first call, then `STATE_DELTA` (JSON Patch via `fast-json-patch`) on subsequent calls. Diffs are computed against `structuredClone`s so user mutation of `state.value` cannot corrupt the controller's reference.
- **`runtime.ts`** — `sleep(ms, signal)` and `checkAbort(signal)` are the cooperative-cancellation primitives. Any DSL helper that delays must use these; raw `setTimeout` won't be cancellable.

### Public API — `src/index.ts`

The single import surface for both `mock.config.ts` and user scenario files: `scenario`, `defineConfig`, `startServer`, `lastUserText`, plus types. Adding new exports here is the right way to expose new DSL features.

### Module-cycle gotcha

`mock.config.ts` imports from `src/index`, which re-exports from `src/server/index.ts`. The CLI entrypoint at the bottom of `src/server/index.ts` therefore uses an async IIFE — **not** top-level await — to load the config. Don't "simplify" this to top-level await; it deadlocks the module graph. There is an explanatory comment at the call site.

## Testing

- **Layout**: `tests/unit/` (DSL + frames + registry internals), `tests/integration/` (registry against tmpdir scenarios), `tests/e2e/` (real WS server + `WSClient`).
- **`tests/setup.ts`** silences the logger by setting `LOG_LEVEL=error`. Override via env if debugging.
- **`tests/helpers/ws-client.ts`** — `WSClient.connect(url)` returns a promise-based client with `nextEvent()` and `collectUntil(predicate)`. Use this for e2e tests rather than raw `ws`.
- **`tests/helpers/fake-socket.ts`** — minimal `WebSocket` stand-in for unit-testing `Connection` without a real server.
- **`tests/helpers/tmp.ts`** — creates a throwaway scenarios dir for registry tests; pair with `lastRefreshAt` polling to synchronize file-watcher tests.
- Default `testTimeout` is 5000ms (set in `vitest.config.ts`).
