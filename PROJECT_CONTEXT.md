# PROJECT_CONTEXT.md

## Overview
**Hermes Desk Office** (`hermes-desk-office`) is a real-time pixel-art virtual office web application adapted from `marmottajr/habblaud` to monitor and interact with **Hermes Agent** sessions (CLI, TUI, Gateway, Desktop, and subagents), while retaining optional support for Claude Code and OpenAI Codex.

## Architecture & Tech Stack
- **Runtime:** Node.js `>=22.12` (ESM, TypeScript 7, zero external runtime npm dependencies; uses built-in `node:sqlite`, `node:http`, `node:fs`, `node:child_process`).
- **Frontend:** Vanilla TypeScript, HTML5 Canvas 2D pixel-art renderer (`client/src/world/`), custom DOM UI (`client/src/ui/`), Web Audio synthesizer (`client/src/audio/`), bundled with Vite 8.
- **Backend (`server/`):**
  - `server/index.ts` — Main HTTP + SSE server, wires `SourceSet`, `HistorySet`, `Office`, `TerminalStreams`, `MessageRegistry`.
  - `server/sources/hermes/` — Hermes Agent integration:
    - `discover.ts` — Auto-discovers `HERMES_HOME` (`%LOCALAPPDATA%\hermes` on Windows, `~/.hermes` on POSIX, or `HERMES_HOME` / `HABBLAUD_HERMES_DIRS`) and `profiles/*`.
    - `db.ts` — Read-only `node:sqlite` queries on `state.db` (`sessions`, `messages`, `session_turn_leases`) and `processes.json` reader; maps Hermes tool calls to `Activity` and `TerminalEntry`.
    - `source.ts` — `HermesSource` implementing `AgentSource` (1s polling, status inference, subagent hierarchy via `parent_session_id`, token/cost stats).
    - `history.ts` — `HermesHistory` implementing `HistoryProvider` for `/api/sessions/*`.
    - `terminal.ts` — `HermesConversationSource` streaming `state.db` messages to `/api/agents/:id/terminal` and `/api/sessions/:account/:id/terminal`.
  - `server/messages/hermes.ts` — Sends UI composer messages to Hermes sessions via `hermes chat --resume <id> -q <text> -Q` (`execFile`, no shell, sanitized `HERMES_*` child env vars).
- **Shared (`shared/`):** Protocol types (`shared/types.ts`), i18n (`shared/locales/{en,es,fr}.ts`), activity helpers, and demo simulator.

## Ports & Network
- `4747` (default `HABBLAUD_PORT`): Main HTTP + SSE server (binds `127.0.0.1` by default).
- `5173` (default `VITE_PORT`): Standalone Vite dev server (`npm run dev:client`).
- `4748` (default `HABBLAUD_REMOTE_PORT`): Optional HTTPS remote access port.

## Environment Variables (Names Only)
- `HERMES_HOME`
- `HERMES_BIN` / `HABBLAUD_HERMES_BIN`
- `HABBLAUD_HERMES`
- `HABBLAUD_HERMES_DIRS`
- `HABBLAUD_PORT`
- `HABBLAUD_HOST`
- `HABBLAUD_DEMO`
- `HABBLAUD_DATA_DIR`
- `HABBLAUD_CODEX`
- `HABBLAUD_PTY`
- `HABBLAUD_UPDATE_CHECK`

## Key Design Decisions
- **Direct SQLite Read-Only Streaming:** Instead of writing mirror JSONL files, `TerminalStreams` accepts `ConversationSource` directly so `HermesConversationSource` queries `state.db` (`id > lastMessageId`) in read-only mode.
- **Zero-Config Discovery:** Automatically detects Hermes homes and named profiles on Windows (`%LOCALAPPDATA%\hermes`) and POSIX (`~/.hermes`) without requiring Hermes plugins or hooks.
- **Env Sanitization:** Outbound `hermes` CLI calls strip `HERMES_DELEGATED_CHILD_CONTEXT`, `HERMES_SUPERVISED_CHILD`, `HERMES_SESSION_*`, and `HERMES_KANBAN_*`.
