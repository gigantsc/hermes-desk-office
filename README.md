# Hermes Desk Office

**Hermes Desk Office** is a real-time, animated pixel-art virtual office built for **[Hermes Agent](https://github.com/NousResearch/hermes-agent)**. It turns your local Hermes sessions, profiles, subagents, and background processes into a living workspace where you can see at a glance what every agent is doing, inspect live transcripts, and send follow-up instructions directly from the browser.

<img width="1909" height="955" alt="image" src="https://github.com/user-attachments/assets/5e051603-aa45-4178-b7b3-0480a7062717" />

## What It Does

- **One Room per Project**: Each active project becomes a dedicated office room with its own desks and nameplate. Even if you launch Hermes from a parent workspace folder, Hermes Desk Office inspects tool calls and active processes to place each agent in the exact project folder you are working on.
- **Zero-Config Discovery & Multi-Profile Support**: Automatically detects `HERMES_HOME` (`%LOCALAPPDATA%\hermes` on Windows, `~/.hermes` on Linux/macOS) and all named profiles under `profiles/*`, reading `state.db` in read-only mode with zero external runtime dependencies.
- **Live Agent & Subagent Activity**:
  - Tracks main sessions and delegated subagents (`delegate_task` via `parent_session_id`), showing real-time status (`working`, `waiting`, `shell`, `idle`, `done`).
  - Maps Hermes tools (`terminal`, `read_file`, `write_file`, `patch`, `search_files`, `web_search`, `browser_*`, `clarify`, `mcp_*`, `todo`) to desk animations, speech bubbles, and activity feeds.
  - Displays token usage, cost estimates, and active background shell jobs (`processes.json`).
- **Living Office & Gamification**: While delegated subagents work at their desks, idle agents roam the building—grabbing coffee, watching TV, playing ping-pong or arcade games, and earning coins (`🪙`) for completed `todo` tasks (`+10`), finished turns (`+5`), and subagent deliveries (`+15`).
- **Live Terminal & Session History**: Click any agent or browse past sessions to stream conversations, reasoning blocks, tool inputs, and command outputs directly from `state.db` via Server-Sent Events (SSE).
- **Reply from the UI**: Send messages straight to any active Hermes session from the office composer (`hermes [-p <profile>] chat --resume <sessionId> -q ... -Q`).
- **Day Timelapse & Activity Feed**: Review how your agents spent their day with the built-in timelapse player and real-time activity log.

## Quick Start

See [RUN.md](RUN.md) for prerequisites, installation, and run commands.

```bash
npm install
npm run build
npm start
```

Then open `http://127.0.0.1:4747` in your browser.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `HERMES_HOME` | OS default (`%LOCALAPPDATA%\hermes` or `~/.hermes`) | Primary Hermes Agent home directory |
| `HABBLAUD_HERMES_DIRS` | — | Comma-separated list of Hermes directories to watch |
| `HABBLAUD_HERMES` | `1` | Set to `0` to disable the Hermes Agent source |
| `HABBLAUD_HERMES_BIN` / `HERMES_BIN` | `hermes` in `PATH` | Path to the `hermes` executable for sending messages |
| `HABBLAUD_PORT` | `4747` | HTTP + SSE server port |

## Comunidade Inteligência Agêntica

Quer dominar agentes de IA, Hermes Agent e automações reais em produção junto com outros builders?

👉 **Conheça a comunidade [Inteligência Agêntica](https://inteligenciaagentica.com.br)** (`https://inteligenciaagentica.com.br`)

## License

MIT License — see [LICENSE](LICENSE).
Original Habblaud project Copyright (c) 2026 Márcio Junior (MIT).
Hermes Desk Office adaptations Copyright (c) 2026 Jean Schramm (MIT).
