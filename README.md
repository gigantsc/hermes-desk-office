# Hermes Desk Office

An animated pixel-art virtual office that visualizes your **Hermes Agent** sessions, subagents, background shell processes, tool calls, and token/cost metrics in real time.

> Adapted from [marmottajr/habblaud](https://github.com/marmottajr/habblaud) (MIT License) for [Hermes Agent](https://github.com/NousResearch/hermes-agent).

## Features

- **Zero-config Hermes Agent discovery**: Automatically detects `HERMES_HOME` (`%LOCALAPPDATA%\hermes` on Windows, `~/.hermes` on Linux/macOS) and all named profiles under `profiles/*`.
- **Real-time pixel-art office**: Shows main Hermes sessions, subagents (`parent_session_id`), active tool animations (`terminal`, `read_file`, `write_file`, `patch`, `search_files`, `web_search`, `browser_*`, `delegate_task`, `clarify`, etc.), and background processes (`processes.json`).
- **Live Terminal & History**: Click any active agent or past session to stream its conversation, reasoning, tool inputs, and outputs directly from `state.db` (read-only).
- **Send Messages from the UI**: Reply to active Hermes sessions directly from the office composer (`hermes chat --resume <id> -q ... -Q`).
- **Zero external runtime dependencies**: Built with Node.js >= 22.12 (`node:sqlite`, `node:http`), TypeScript, and Vite.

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
| `HABBLAUD_DEMO` | `0` | Set to `1` to run with simulated demo agents |

## Comunidade Inteligência Agêntica

Quer dominar agentes de IA, Hermes Agent e automações reais em produção junto com outros builders?

👉 **Conheça a comunidade [Inteligência Agêntica](https://inteligenciaagentica.com.br)** (`https://inteligenciaagentica.com.br`)

## License

MIT License — see [LICENSE](LICENSE).
Original Habblaud project Copyright (c) 2026 Márcio Junior (MIT).
Hermes Desk Office adaptations Copyright (c) 2026 Jean Schramm (MIT).
