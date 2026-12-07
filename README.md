# Nexus — Autonomous General-Purpose Agent & Subagent Runtime

An Antigravity-style, model-agnostic agent harness running locally on **Ollama (`gemma4:12b-mlx`)** with a React + Tailwind mission-control UI.

## Core Subsystems Implemented

- **Layered Context Builder (`backend/context/builder.py`)**: Dynamically assembles behavioral policy, role permissions, environment snapshot, persistent rules (`AGENTS.md`, `.agent/rules/*.md`), progressive-disclosure `SKILL.md` index, lazy MCP catalog, and live execution state.
- **Runtime-Only Context (`backend/context/runtime_ctx.py`)**: Keeps workspace roots, approval queues, event bus, and orchestrator handles local to tools without leaking them into LLM prompts.
- **Two-Tier Transcripts & Compaction (`backend/context/compaction.py`)**: Persists lossless `transcript_full.jsonl` + truncated `transcript.jsonl`, spills oversized tool outputs to scratch files, and compacts history safely across tool-call boundaries while preserving active goals, steps, subagents, and artifacts.
- **Universal Tools (`backend/tools/`)**: Filesystem (`read_file`, `write_file` with artifacts, `edit_file`, `list_dir`, `search_files`), Shell (`run_command` with sync wait + background promotion + `manage_task`), Web (`search_web`, `fetch_url`), Planning (`update_focus`, `update_steps`, `ask_question`), and Schedules (`schedule` one-shot timers with `timer_condition` + recurring cron jobs).
- **Subagent Orchestration & Reactive Wakeup (`backend/runtime/orchestrator.py`, `agent_runner.py`)**: Event-driven `AgentActor` inbox loop with `define_subagent`, `invoke_subagent` (`inherit` / `share` / `branch` workspace isolation), `send_message`, `manage_subagents`, and parallel/sequential `run_workflow`.
- **Lazy-Loaded MCP Client (`backend/mcp/manager.py`)**: Connects to stdio and Streamable-HTTP MCP servers using the official `mcp` Python SDK; exposes tool summaries first and loads full JSON schemas on demand via `inspect_mcp_tool`.
- **Mission Control UI (`frontend/`)**: Streaming thinking + responses, live checklist, tool cards, interactive approval & `ask_question` prompts, subagent tree, artifact viewer, context layer inspector, two-tier transcript viewer, and MCP server manager.

## Quick Start

### 1. Start the Backend (serves API, WebSocket, and built UI)
```bash
uv sync
uv run python -m backend.server
```
Then open `http://127.0.0.1:8765`.

### 2. Development Mode (Hot-reload Vite UI + FastAPI)
```bash
# Terminal 1
uv run uvicorn backend.server:app --host 127.0.0.1 --port 8765 --h11-max-incomplete-event-size 65536 --reload

# Terminal 2
cd frontend && npm run dev
```

### 3. Run Tests
```bash
uv run pytest tests/ -v
```
