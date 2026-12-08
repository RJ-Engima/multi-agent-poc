# Nexus — Local Agent Runtime and Mission-Control UI

Nexus is a local-first, model-agnostic agent harness with a React mission-control interface. It runs a coordinator agent against Ollama, gives it a capability-filtered tool set, and can manage subagents, approvals, background commands, schedules, artifacts, and durable session history.

The default model name is `gemma4:12b-mlx`; change `DEFAULT_MODEL` or choose another model in the UI if that model is not installed. The LLM adapter currently speaks Ollama's `/api/chat` and `/api/tags` APIs.

This README is intended to give both developers and coding agents an end-to-end map: how to start the application, how a prompt becomes a tool call, where state lives, how to add capabilities, and how to verify changes.

## Table of contents

- [Architecture at a glance](#architecture-at-a-glance)
- [End-to-end request lifecycle](#end-to-end-request-lifecycle)
- [Repository map](#repository-map)
- [Agent tools and capabilities](#agent-tools-and-capabilities)
- [Approvals, stop, and cancellation](#approvals-stop-and-cancellation)
- [Context, skills, rules, and transcripts](#context-skills-rules-and-transcripts)
- [Persistence and runtime data](#persistence-and-runtime-data)
- [Requirements and installation](#requirements-and-installation)
- [Configuration](#configuration)
- [Run the application](#run-the-application)
- [HTTP and streaming API](#http-and-streaming-api)
- [Configure an MCP server](#configure-an-mcp-server)
- [Add workspace instructions and skills](#add-workspace-instructions-and-skills)
- [Tests and quality checks](#tests-and-quality-checks)
- [Troubleshooting](#troubleshooting)
- [Guidance for AI coding agents](#guidance-for-ai-coding-agents)

## Architecture at a glance

```text
Browser (React + TypeScript)
  ├─ Chat, session list, settings, traces, context/artifact inspectors
  ├─ REST requests ──────────────────────────────────────┐
  └─ Server-Sent Events (SSE) for live session updates ──┤
                                                         v
FastAPI server (backend/server.py)
  ├─ AgentOrchestrator: sessions, actors, tools, processes, schedules
  ├─ AgentActor: inbox-driven loop for coordinator and subagents
  ├─ ContextBuilder + Compactor + TranscriptStore
  ├─ ToolRegistry + ApprovalManager
  ├─ MCPManager ───────────────> stdio / Streamable-HTTP MCP servers
  └─ OllamaProvider ───────────> Ollama /api/chat and /api/tags
                                                         |
                                                         v
             .runtime_data/sessions/<session-id>/
             session.json, events.jsonl, transcripts/, traces, artifacts/, scratch/
```

The frontend is a client of the backend; the backend owns execution state. The browser does not call the model or tools directly. In the normal production-style flow FastAPI also serves the built Vite application from `frontend/dist` when that directory exists. In development, Vite serves the UI and proxies `/api` and `/ws` to FastAPI.

The active runtime is in-memory and is persisted to files. Restarting the backend reloads session records, but it does not resume interrupted model turns, subprocesses, or schedules. Transient session statuses are normalized during startup.

The model layer is replaceable through `LLMProvider` (`backend/llm/base.py`), whose contract is streamed chat/tool calls, non-streaming text completion, and model listing. `OllamaProvider` is the current concrete adapter; adding another provider requires implementing that contract and selecting it in server construction.

## End-to-end request lifecycle

1. **The user submits a prompt.** The UI calls `POST /api/sessions/{id}/messages`. For a new chat, `App.tsx` first creates a session with the selected model, workspace, approval mode, and thinking preference.
2. **The orchestrator enqueues the prompt.** `AgentOrchestrator.submit_user_message` ensures a coordinator actor exists, updates its model/workspace, records a user event, and puts an inbox message on its async queue. The API acknowledges the enqueue; it does not wait for the full agent run.
3. **The actor builds the request context.** `ContextBuilder` composes general behavior, agent role/capabilities, environment, applicable workspace rules, the skill index, MCP catalog, and a live execution-state snapshot. Runtime handles (filesystem roots, approval manager, event bus, and orchestrator) are passed to tool handlers, not serialized into the system prompt.
4. **The model streams a response.** `OllamaProvider` sends the messages and currently available function schemas to Ollama. Thinking and text deltas become session events as they arrive. Native tool calls are normalized into internal `ToolCall` objects. For models that print a recognized tool-call JSON block instead, the adapter can recover calls only when the name matches an available function.
5. **The registry enforces capabilities and approval policy.** `ToolRegistry` checks whether the actor may use the requested capability, optionally asks the user to approve, invokes the handler, limits oversized output, and records the result. Tool calls in one response are executed sequentially.
6. **Tool results go back to the model.** Results are appended as tool messages; the coordinator requests another model turn. This repeats until the model produces a response without tool calls, the turn limit is reached, a tool call is denied, or the run is cancelled.
7. **The browser receives events.** `App.tsx` subscribes to the session SSE endpoint, applies the initial state/history snapshot, then updates the timeline, approvals, steps, tool cards, subagents, and session status from events. Important event types include `status_changed`, `assistant_start`, `thinking_delta`, `text_delta`, `assistant_done`, `tool_started`, `tool_finished`, `approval_requested`, `approval_resolved`, `question_requested`, `question_answered`, `steps_updated`, `subagent_*`, `background_task_updated`, and `artifact_updated`. A WebSocket endpoint provides the same state-sync/event shape for clients that need it.
8. **The run is persisted and presented.** Conversation messages are written to per-agent transcripts, session state to `session.json`, durable events to `events.jsonl`, traces to the session trace store, and user-facing deliverables to the artifacts directory. The UI renders the final response and links to artifacts.

## Repository map

| Path | Responsibility |
|---|---|
| `backend/server.py` | FastAPI application, request models, REST routes, SSE/WebSocket streams, static UI hosting |
| `backend/config.py` | Environment-based settings and default workspace/runtime directories |
| `backend/models.py` | Pydantic data contracts for sessions, messages, approvals, tools, events, and traces |
| `backend/llm/base.py` | Provider interface and normalized streaming event types |
| `backend/llm/ollama.py` | Ollama HTTP adapter, streaming parsing, tool-call normalization, model listing |
| `backend/runtime/orchestrator.py` | Session lifecycle, actors, subagents, command processes, schedules, traces, cancellation |
| `backend/runtime/agent_runner.py` | Inbox-driven actor loop, context/model/tool cycle, retry and continuation behavior |
| `backend/runtime/approvals.py` | Approval/question futures and approval policy |
| `backend/runtime/event_bus.py` | Per-session event fan-out and durable event history |
| `backend/runtime/tracer.py` | Trace persistence and trace queries |
| `backend/context/builder.py` | Layered model context and context snapshots |
| `backend/context/compaction.py` | Transcript storage, token estimates, and task-preserving compaction |
| `backend/context/skills.py` | Workspace rule and skill discovery |
| `backend/context/runtime_ctx.py` | Runtime-only capabilities and scoped path resolution for tools |
| `backend/tools/` | Built-in filesystem, shell, web, planning, schedule, MCP, and orchestration tool handlers |
| `backend/mcp/manager.py` | MCP server connections, discovery, schema inspection, and invocation |
| `frontend/src/App.tsx` | UI state, routing, API calls, event subscription, timeline updates |
| `frontend/src/api.ts` | Typed browser-side REST client |
| `frontend/src/components/ChatPane.tsx` | Chat timeline, approval/question cards, and message composer |
| `frontend/src/components/AgentActivity.tsx` | Work/step/tool/subagent activity presentation |
| `frontend/src/components/InspectorPane.tsx` | Context, skills, artifacts, and runtime inspection UI |
| `frontend/src/components/TracesPage.tsx` | Trace browsing and diagnostics UI |
| `tests/` | Backend unit, integration, and API tests |
| `skills/` | Built-in progressive-disclosure skills |
| `workspace/` | Default workspace for new sessions |

## Agent tools and capabilities

The registry is assembled in `backend/tools/registry.py`. Actor capabilities filter tools before their schemas are presented to the model; the registry also checks capability flags again when executing a tool.

| Category | Tools | Purpose |
|---|---|---|
| Filesystem | `read_file`, `write_file`, `edit_file`, `list_dir`, `search_files` | Read and inspect the actor's workspace, make edits, or save user-facing artifacts |
| Shell | `run_command`, `manage_task` | Execute a command with a bounded foreground wait, inspect background task output, send stdin, or kill a tracked task |
| Web | `search_web`, `fetch_url` | Search for and retrieve web content (availability depends on configured implementation and network access) |
| Planning | `update_focus`, `update_steps`, `ask_question` | Keep current work/status visible and request structured user input |
| Schedules | `schedule`, `cancel_schedule` | Set timers or recurring cron work |
| MCP | `list_mcp_tools`, `inspect_mcp_tool`, loaded server functions | Discover tools and call external MCP capabilities |
| Orchestration | `define_subagent`, `invoke_subagent`, `send_message`, `manage_subagents`, `run_workflow` | Define and coordinate specialized actors and workflow fan-outs |

`write_file` can register a file as an artifact (`is_artifact: true`); artifacts are tracked in session state and shown in the UI. Tool output longer than the configured maximum is written to the session scratch directory and replaced in context with a preview and path.

Subagents are separate `AgentActor` instances with their own transcripts and configured capabilities. Built-in roles include a general worker, read-only researcher, and executor. Workspace modes include:

- `inherit`: use the parent's workspace.
- `share`: use the shared workspace.
- `branch`: use an isolated branch/worktree-style workspace where supported by the orchestration implementation.

Subagents can report back reactively through the parent actor's inbox. `run_workflow` supports parallel and sequential fan-out. The coordinator can track spawned work in session state and the UI.

## Approvals, stop, and cancellation

Each session has an approval mode:

- **`auto`**: bypasses user confirmation.
- **`balanced`** (default): prompts for shell commands that are not recognized as safe reads, writes outside allowed roots, and external MCP calls. Some non-mutating tools are allowed without prompting.
- **`strict`**: prompts for every tool not explicitly exempted by the approval policy.

Approval is enforced by the backend, not merely by hiding UI controls. An approval request suspends the actor until the user approves or denies. A denial prevents the remaining tool calls from that model response from running and returns an explicit denial result to the user. An approved MCP server/tool pair is remembered for that session.

While a session is `working` or `waiting`, the composer shows **Stop agent** beside the model picker. `POST /api/sessions/{id}/stop` cancels the current coordinator turn, resolves outstanding approvals as denied and questions as cancelled, kills active subagents and tracked background commands, cancels active schedules, clears queued prompts, and marks the session idle. The coordinator actor remains available for a later prompt. Cancellation does not roll back side effects completed before the stop request.

## Context, skills, rules, and transcripts

### Context assembly

`ContextBuilder` returns both a system prompt and a `ContextSnapshot`. Its layers are:

1. Universal identity and behavior policy.
2. Coordinator or subagent role and capability declaration.
3. Environment details, workspace path, directories, and approval mode.
4. Persistent workspace rules.
5. A compact index of available skills (skill instructions are loaded only when needed).
6. MCP server and tool catalog (full input schemas are loaded on demand).
7. Live state, including focus, checklist, active subagents, background jobs, schedules, and artifacts. Live state is available to the current turn/context inspector without making the static prompt unstable.

Token use is estimated from text size; it is an estimate, not the tokenizer's exact count. `CONTEXT_BUDGET_TOKENS` configures the budget. The compaction threshold is controlled by `COMPACTION_THRESHOLD_RATIO`.

### Skills and rules

Skill discovery indexes `SKILL.md` files without loading their full bodies. It searches:

- Built-in skills: `skills/<skill-name>/SKILL.md`
- Workspace skills: `<workspace>/.agent/skills/<skill-name>/SKILL.md`
- Workspace skills: `<workspace>/.skills/<skill-name>/SKILL.md`

The model is instructed to read a matching `SKILL.md` before applying that skill. Skill frontmatter can provide `name` and `description`; otherwise the containing directory name is used.

Rules are loaded from `<workspace>/AGENTS.md` and `<workspace>/.agent/rules/*.md`. Rule files can use YAML frontmatter; `alwaysApply: false` excludes a rule from automatic context. Keep project-specific operating instructions in the workspace so they are scoped to that workspace.

### Transcript and compaction behavior

Each agent writes under `transcripts/<agent-id>/`:

- `transcript_full.jsonl`: full persisted messages.
- `transcript.jsonl`: compact viewer-oriented records; long content and thinking are truncated with pointers to the full transcript.

Context compaction summarizes older conversation while preserving the recent messages and avoiding a split between a model tool call and its corresponding tool result. It prefers a model-generated handoff summary and falls back to a deterministic summary if summarization fails. Full transcripts remain available for inspection.

## Persistence and runtime data

By default, ignored local state is stored in `.runtime_data/`:

```text
.runtime_data/
├── mcp_servers.json
└── sessions/
    └── <session-id>/
        ├── session.json
        ├── events.jsonl
        ├── traces.jsonl
        ├── transcripts/
        │   ├── coordinator/
        │   └── <subagent-id>/
        ├── artifacts/
        └── scratch/
```

`session.json` stores serializable session state and UI-visible records. `events.jsonl` stores durable events; high-volume streaming deltas are transient and are not appended to that file. Traces record model/tool/context timing and request/response metadata. Artifacts are user-facing deliverables; scratch files are temporary tool output or working data. MCP connection configuration is persisted separately in `.runtime_data/mcp_servers.json`.

Do not commit `.env`, `.runtime_data/`, generated logs, `frontend/node_modules/`, or build output. The repository `.gitignore` already excludes these local files.

## Requirements and installation

- Python **3.11+** and [uv](https://docs.astral.sh/uv/)
- Node.js and npm for the frontend
- [Ollama](https://ollama.com/) running and reachable at `OLLAMA_BASE_URL`
- The selected model installed in Ollama (the default configured name is `gemma4:12b-mlx`)

Install backend dependencies and frontend packages:

```bash
uv sync
cd frontend
npm install
cd ..
```

If the default Ollama model is not present in your local Ollama installation, install a compatible model and set `DEFAULT_MODEL` to its exact Ollama model name.

## Configuration

Copy `.env.example` to `.env` and adjust values for the local environment:

```dotenv
OLLAMA_BASE_URL=http://localhost:11434
DEFAULT_MODEL=gemma4:12b-mlx
HOST=127.0.0.1
PORT=8765
CONTEXT_BUDGET_TOKENS=32768
COMPACTION_THRESHOLD_RATIO=0.72
DEFAULT_APPROVAL_MODE=balanced
```

| Variable | Default | Description |
|---|---|---|
| `OLLAMA_BASE_URL` | `http://localhost:11434` | Base URL for the Ollama HTTP API |
| `DEFAULT_MODEL` | `gemma4:12b-mlx` | Model used for new sessions |
| `HOST` | `127.0.0.1` | FastAPI bind address |
| `PORT` | `8765` | FastAPI port |
| `CONTEXT_BUDGET_TOKENS` | `32768` | Estimated per-request context budget |
| `COMPACTION_THRESHOLD_RATIO` | `0.72` | Context usage ratio that triggers automatic compaction |
| `DEFAULT_APPROVAL_MODE` | `balanced` | Approval policy for newly created sessions (`auto`, `balanced`, or `strict`) |

Some runtime limits, such as maximum tool-output size and maximum agent turns, are currently code defaults in `backend/config.py`, not environment variables.

### Network exposure

The backend defaults to binding on loopback (`127.0.0.1`). The current API has no authentication middleware and enables permissive CORS; changing `HOST` to a public or LAN interface can expose session data and powerful shell/filesystem/MCP tools. Run it only on a trusted machine/network, or add appropriate authentication and network controls before exposing it.

## Run the application

### Single backend serving the built UI

```bash
uv sync
uv run python -m backend.server
```

Open [http://127.0.0.1:8765](http://127.0.0.1:8765). The Python entry point binds using `HOST` and `PORT`. Build the frontend first if `frontend/dist` does not exist:

```bash
cd frontend
npm run build
cd ..
```

### Development mode

Start the backend with reload in one terminal:

```bash
uv run uvicorn backend.server:app \
  --host 127.0.0.1 \
  --port 8765 \
  --h11-max-incomplete-event-size 65536 \
  --reload
```

Start Vite in another terminal:

```bash
cd frontend
npm run dev
```

Open the Vite URL printed in the terminal (default port `5174`). The Vite configuration proxies `/api` and `/ws` to `http://127.0.0.1:8765` and `ws://127.0.0.1:8765`.

The frontend can also be built and previewed with `npm run build` and `npm run preview` from `frontend/`.

## HTTP and streaming API

The API is defined in `backend/server.py`. The most frequently used endpoints are:

| Method and path | Purpose |
|---|---|
| `GET /api/health` | Liveness and configured default model/base URL |
| `GET /api/settings`, `PATCH /api/settings` | Read or update runtime defaults |
| `GET /api/models` | List models reported by Ollama |
| `GET /api/sessions` | List sessions |
| `POST /api/sessions` | Create a session |
| `GET /api/sessions/{id}` | Get a session state snapshot |
| `PATCH /api/sessions/{id}` | Update model, approval mode, thinking, workspace, or title |
| `DELETE /api/sessions/{id}` | Delete session state and its runtime directory |
| `POST /api/sessions/{id}/messages` | Enqueue a user message (or compact with `/compact`) |
| `POST /api/sessions/{id}/stop` | Cancel active work for the session |
| `POST /api/sessions/{id}/compact` | Compact the session transcript immediately |
| `POST /api/sessions/{id}/approvals/{approval_id}` | Resolve an approval with `{ "approved": true|false }` |
| `POST /api/sessions/{id}/questions/{question_id}` | Resolve an agent question with `{ "answers": { ... } }` |
| `POST /api/sessions/{id}/subagents/kill_all` | Stop active subagents |
| `GET /api/sessions/{id}/context?agent_id=coordinator` | Get a context snapshot |
| `GET /api/sessions/{id}/events` | Get state plus recent durable events |
| `GET /api/sessions/{id}/transcript?agent_id=coordinator&tier=compact` | Read an agent transcript |
| `GET /api/sessions/{id}/traces` | Read session traces (supports category/agent filters) |
| `GET /api/traces/overview` | Read cross-session trace overview |
| `GET /api/sessions/{id}/artifacts/{artifact_id}` | Read artifact metadata and content |
| `GET /api/sessions/{id}/skills` | List discovered skills and rules |
| `GET /api/mcp/servers` | List MCP server states and discovered tools |
| `POST /api/mcp/servers` | Add or update an MCP server configuration |
| `POST /api/mcp/servers/{name}/connect` | Connect or reconnect an MCP server |
| `DELETE /api/mcp/servers/{name}` | Remove an MCP server |
| `POST /api/mcp/tools/inspect` | Load/inspect one tool schema |
| `GET /api/sessions/{id}/stream` | SSE stream with initial state/history, then live events |
| `WS /ws/sessions/{id}` | WebSocket stream with initial state/history, then live events |

Unknown sessions generally return HTTP 404. Invalid or empty messages return HTTP 400. Session event streams begin with a `state_sync` payload and then deliver event payloads as they occur.

Minimal API-driven chat example (replace the workspace with a directory that exists on the server):

```bash
curl -sS -X POST http://127.0.0.1:8765/api/sessions \
  -H 'Content-Type: application/json' \
  -d '{"title":"API example","workspace_path":"/absolute/path/to/workspace","approval_mode":"balanced"}'

# Copy the id from the create response into this variable.
SESSION_ID='sess_replace_with_created_id'
curl -sS -X POST "http://127.0.0.1:8765/api/sessions/${SESSION_ID}/messages" \
  -H 'Content-Type: application/json' \
  -d '{"content":"Inspect this workspace and summarize its architecture."}'

# Follow live updates; the first SSE event synchronizes session state/history.
curl -N "http://127.0.0.1:8765/api/sessions/${SESSION_ID}/stream"
```

The message endpoint returns after queueing the prompt. The model/tool lifecycle continues asynchronously and is observed through SSE/WebSocket events or a subsequent state/events request.

## Configure an MCP server

MCP server configuration is managed through the UI or the API. The Pydantic configuration fields are:

- `name`: unique server name.
- `transport`: `stdio` (default) or `http` (Streamable HTTP).
- For `stdio`: `command`, optional `args`, and optional `env`.
- For `http`: `url`.
- `enabled`: whether the server should be connected on startup.

Example stdio configuration body:

```json
{
  "name": "example",
  "transport": "stdio",
  "command": "node",
  "args": ["./path/to/server.js"],
  "env": {},
  "enabled": true
}
```

Example HTTP configuration body:

```json
{
  "name": "example-http",
  "transport": "http",
  "url": "http://127.0.0.1:9000/mcp",
  "enabled": true
}
```

On startup, enabled servers are connected. Tool summaries are indexed first; a full input schema is loaded by inspecting a tool. Once loaded, that MCP tool is exposed to the model as a native function with the server's schema. MCP calls are subject to approval policy. Never place secrets directly in committed config or documentation; keep credentials in local environment values.

## Add workspace instructions and skills

For a workspace-specific always-on instruction, add `AGENTS.md` at the workspace root. Additional rules go in `.agent/rules/*.md`. To add a progressive-disclosure skill, add `.agent/skills/<name>/SKILL.md` (or `.skills/<name>/SKILL.md`) with clear YAML frontmatter and task instructions. Built-in skills live in `skills/`.

Example skill header:

```markdown
---
name: data-audit
description: Analyze tabular data and validate calculations before reporting.
---

# Data audit

Describe the workflow, required evidence, and output format here.
```

Skills are indexed by name and description and should only be read into model context when relevant. Avoid putting credentials or unrelated workspace content in instructions.

## Tests and quality checks

Run the backend test suite:

```bash
uv run pytest tests/ -v
```

Build the frontend (TypeScript project check followed by Vite production build):

```bash
cd frontend
npm run build
```

Focused examples:

```bash
uv run pytest tests/test_server_api.py -q
uv run pytest tests/test_subagent_orchestration.py -q
```

Tests use scripted/dummy LLM providers where possible; live Ollama end-to-end tests may require a running Ollama service and an installed model.

## Troubleshooting

### The UI cannot connect to the backend

- Check `GET http://127.0.0.1:8765/api/health`.
- Confirm FastAPI is using the configured `HOST` and `PORT`.
- In dev mode, confirm Vite is using the proxy in `frontend/vite.config.ts`.

### No models appear or prompts fail

- Verify Ollama is running and reachable at `OLLAMA_BASE_URL`.
- Check the model name in session settings against the output of `ollama list`.
- Confirm `GET /api/models` succeeds.

### A session waits for approval

Resolve or deny the pending approval card in the conversation. To end the overall run instead, use **Stop agent** beside the model picker. Stop cancels queued/active work but does not undo actions already completed.

### Inspect a stalled or failed run

- Check the session's current status and pending approvals/questions.
- Use the Traces view or `GET /api/sessions/{id}/traces` for model and tool timing/errors.
- Inspect `.runtime_data/sessions/<id>/events.jsonl`, `transcripts/`, `traces.jsonl`, and `scratch/` as appropriate.
- Background command stdout/stderr is captured to the associated scratch log; inspect its background-task record and status.

### MCP server is unavailable

Use the MCP settings/status view or `GET /api/mcp/servers` to inspect connection state and errors. Verify the stdio command/arguments or HTTP URL independently, then reconnect the server. Inspect a tool's schema before expecting it to be callable.

## Guidance for AI coding agents

When modifying this project:

1. Read the relevant source module and tests before editing; treat this README as an architectural map, not a substitute for source-of-truth behavior.
2. Preserve the separation between UI state, API/orchestration, actor execution, model provider, and tool handlers.
3. Put new tools in the relevant `backend/tools/` module, register them in `build_default_registry`, define their schema/capabilities, and cover approval/error behavior with tests.
4. Keep side effects behind backend handlers and preserve approval enforcement. Do not treat UI-only disablement as a security boundary.
5. Emit session events for state transitions that the UI must reflect; update `SessionState`/API types when changing the persisted contract.
6. Do not persist transient execution handles such as `asyncio.Task`, futures, subprocess objects, or MCP sessions in Pydantic session state.
7. Update tests and this README when behavior, endpoints, configuration, or data layout changes.
8. Do not commit `.env`, local MCP credentials, `.runtime_data/`, transcripts, user workspace contents, or generated artifacts unless the task explicitly asks for a sanitized fixture.

## Core subsystems

- **Layered context builder (`backend/context/builder.py`)**: Dynamically assembles behavior policy, role permissions, environment snapshot, persistent rules, progressive-disclosure skills index, lazy MCP catalog, and live execution state.
- **Runtime-only context (`backend/context/runtime_ctx.py`)**: Keeps workspace roots, approval queues, event bus, and orchestrator handles local to tools without leaking them into model prompts.
- **Two-tier transcripts and compaction (`backend/context/compaction.py`)**: Persists lossless `transcript_full.jsonl` plus truncated `transcript.jsonl`, spills oversized tool outputs to scratch files, and compacts history safely across tool-call boundaries while preserving active goals, steps, subagents, and artifacts.
- **Universal tools (`backend/tools/`)**: Filesystem, shell, web, planning, schedule, MCP, and agent orchestration tool handlers.
- **Subagent orchestration and reactive wakeup (`backend/runtime/orchestrator.py`, `backend/runtime/agent_runner.py`)**: Event-driven `AgentActor` inbox loop with `define_subagent`, `invoke_subagent`, `send_message`, `manage_subagents`, and parallel/sequential `run_workflow`. Responses cut off by the model output limit receive up to four concise continuation attempts before an explicit incomplete-response notice.
- **Lazy-loaded MCP client (`backend/mcp/manager.py`)**: Connects to stdio and Streamable-HTTP MCP servers using the official Python SDK; exposes tool summaries first and loads full JSON schemas on demand. Loaded tools are exposed as native functions. In approval modes, an MCP server/tool pair is approved once per session; a denial stops the current action, and repeated failures from the same tool stop the retry loop even when arguments change.
- **Mission-control UI (`frontend/`)**: Streaming thinking and responses, live checklist, tool cards, interactive approvals/questions, subagent tree, artifact viewer, context inspector, transcript viewer, trace browser, MCP server manager, and a stop control for active sessions.
