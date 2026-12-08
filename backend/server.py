"""FastAPI + WebSocket server exposing the Antigravity-style agent & subagent runtime."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend.config import PROJECT_ROOT, settings
from backend.context.skills import discover_rules, discover_skills
from backend.llm.ollama import OllamaProvider
from backend.models import MCPServerConfig, utc_now
from backend.runtime.orchestrator import AgentOrchestrator


llm_provider = OllamaProvider()
orchestrator = AgentOrchestrator(llm=llm_provider)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await orchestrator.mcp_manager.connect_enabled()
    yield
    await orchestrator.shutdown()


app = FastAPI(title="Nexus Agent Runtime", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class CreateSessionReq(BaseModel):
    title: str = "New Task"
    workspace_path: str | None = None
    model: str | None = None
    approval_mode: str | None = None
    deep_thinking: bool = False


class UpdateSessionReq(BaseModel):
    model: str | None = None
    approval_mode: str | None = None
    deep_thinking: bool | None = None
    workspace_path: str | None = None
    title: str | None = None


class UserMessageReq(BaseModel):
    content: str


class UpdateSettingsReq(BaseModel):
    default_model: str | None = None
    default_approval_mode: str | None = None
    default_workspace_dir: str | None = None


class ApprovalDecisionReq(BaseModel):
    approved: bool


class QuestionAnswerReq(BaseModel):
    answers: dict[str, Any]


class InspectMCPToolReq(BaseModel):
    server: str
    tool_name: str


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {
        "ok": True,
        "default_model": settings.default_model,
        "ollama_base_url": settings.ollama_base_url,
    }


@app.get("/api/settings")
async def get_runtime_settings() -> dict[str, Any]:
    return {
        "default_model": settings.default_model,
        "default_approval_mode": settings.default_approval_mode,
        "default_workspace_dir": str(settings.default_workspace_dir),
        "ollama_base_url": settings.ollama_base_url,
        "context_budget_tokens": settings.context_budget_tokens,
    }


@app.patch("/api/settings")
async def update_runtime_settings(req: UpdateSettingsReq) -> dict[str, Any]:
    if req.default_model:
        settings.default_model = req.default_model.strip()
    if req.default_approval_mode in {"auto", "balanced", "strict"}:
        settings.default_approval_mode = req.default_approval_mode
    if req.default_workspace_dir:
        ws = Path(req.default_workspace_dir).expanduser().resolve()
        ws.mkdir(parents=True, exist_ok=True)
        settings.default_workspace_dir = ws
    return await get_runtime_settings()


@app.get("/api/models")
async def list_models() -> dict[str, Any]:
    try:
        models = await llm_provider.list_models()
        return {"models": models, "error": None}
    except Exception as exc:
        return {"models": [], "error": str(exc)}


@app.get("/api/sessions")
async def list_sessions() -> list[dict[str, Any]]:
    return [s.model_dump() for s in orchestrator.list_sessions()]


@app.post("/api/sessions")
async def create_session(req: CreateSessionReq) -> dict[str, Any]:
    state = orchestrator.create_session(
        title=req.title,
        workspace_path=req.workspace_path,
        model=req.model,
        approval_mode=req.approval_mode,
        deep_thinking=req.deep_thinking,
    )
    return state.model_dump()


@app.get("/api/sessions/{session_id}")
async def get_session(session_id: str) -> dict[str, Any]:
    try:
        return orchestrator.get_session(session_id).model_dump()
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.patch("/api/sessions/{session_id}")
async def update_session(session_id: str, req: UpdateSessionReq) -> dict[str, Any]:
    try:
        state = orchestrator.get_session(session_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    if req.model:
        state.model = req.model
    if req.approval_mode in {"auto", "balanced", "strict"}:
        state.approval_mode = req.approval_mode  # type: ignore[assignment]
    if req.deep_thinking is not None:
        state.deep_thinking = req.deep_thinking
    if req.workspace_path:
        ws = Path(req.workspace_path).expanduser().resolve()
        ws.mkdir(parents=True, exist_ok=True)
        state.workspace_path = str(ws)
    if req.title:
        state.title = req.title
    state.updated_at = utc_now()
    orchestrator.save_session(state)
    await orchestrator.get_event_bus(session_id).emit("session_updated", state.model_dump())
    return state.model_dump()


@app.delete("/api/sessions/{session_id}")
async def delete_session(session_id: str) -> dict[str, Any]:
    try:
        await orchestrator.delete_session(session_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"ok": True, "deleted": session_id}


@app.post("/api/sessions/{session_id}/messages")
async def send_user_message(session_id: str, req: UserMessageReq) -> dict[str, Any]:
    try:
        orchestrator.get_session(session_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    text = req.content.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Message content cannot be empty.")

    if text == "/compact":
        res = await orchestrator.compact_session_now(session_id)
        return {"ok": True, "compacted": True, **res}

    await orchestrator.submit_user_message(session_id, text)
    return {"ok": True, "queued": True}


@app.post("/api/sessions/{session_id}/stop")
async def stop_session(session_id: str) -> dict[str, bool]:
    try:
        await orchestrator.stop_session(session_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"ok": True}


@app.post("/api/sessions/{session_id}/compact")
async def compact_session(session_id: str) -> dict[str, Any]:
    try:
        return await orchestrator.compact_session_now(session_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/sessions/{session_id}/approvals/{approval_id}")
async def resolve_approval(session_id: str, approval_id: str, req: ApprovalDecisionReq) -> dict[str, Any]:
    mgr = orchestrator.get_approvals(session_id)
    ok = mgr.resolve_approval(approval_id, req.approved)
    return {"ok": ok}


@app.post("/api/sessions/{session_id}/questions/{question_id}")
async def resolve_question(session_id: str, question_id: str, req: QuestionAnswerReq) -> dict[str, Any]:
    mgr = orchestrator.get_approvals(session_id)
    ok = mgr.resolve_question(question_id, req.answers)
    return {"ok": ok}


@app.post("/api/sessions/{session_id}/subagents/kill_all")
async def kill_all_subagents(session_id: str) -> dict[str, Any]:
    msg = await orchestrator.manage_subagents(session_id, "kill_all", [])
    return {"message": msg}


@app.get("/api/sessions/{session_id}/context")
async def get_context(session_id: str, agent_id: str = "coordinator") -> dict[str, Any]:
    try:
        return orchestrator.get_context_snapshot(session_id, agent_id=agent_id).model_dump()
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/sessions/{session_id}/events")
async def get_session_events(session_id: str, limit: int = 1000) -> dict[str, Any]:
    try:
        state = orchestrator.get_session(session_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    bus = orchestrator.get_event_bus(session_id)
    return {
        "session": state.model_dump(),
        "history": [e.model_dump() for e in bus.history(limit)],
    }


@app.get("/api/sessions/{session_id}/transcript")
async def get_transcript(
    session_id: str,
    agent_id: str = "coordinator",
    tier: str = "compact",
) -> dict[str, Any]:
    try:
        orchestrator.get_session(session_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    items = orchestrator.get_transcript(session_id, agent_id=agent_id, tier=tier)
    return {"tier": tier, "agent_id": agent_id, "items": items}


@app.get("/api/sessions/{session_id}/traces")
async def get_session_traces(
    session_id: str,
    category: str | None = None,
    agent_id: str | None = None,
    limit: int = 500,
) -> dict[str, Any]:
    try:
        return orchestrator.get_traces(
            session_id,
            category=category or None,
            agent_id=agent_id or None,
            limit=limit,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/traces/overview")
async def get_traces_overview(limit_recent: int = 120) -> dict[str, Any]:
    return orchestrator.get_traces_overview(limit_recent=limit_recent)


@app.get("/api/sessions/{session_id}/artifacts/{artifact_id}")
async def read_artifact(session_id: str, artifact_id: str) -> dict[str, Any]:
    state = orchestrator.get_session(session_id)
    art = next((a for a in state.artifacts if a.id == artifact_id), None)
    if not art:
        raise HTTPException(status_code=404, detail="Artifact not found")
    p = Path(art.path)
    content = p.read_text(encoding="utf-8", errors="replace") if p.exists() else ""
    return {"artifact": art.model_dump(), "content": content}


@app.get("/api/sessions/{session_id}/skills")
async def get_skills_and_rules(session_id: str) -> dict[str, Any]:
    state = orchestrator.get_session(session_id)
    skills = discover_skills(state.workspace_path)
    rules = discover_rules(state.workspace_path)
    return {
        "skills": [s.model_dump() for s in skills],
        "rules": [r.model_dump() for r in rules],
    }


@app.get("/api/mcp/servers")
async def mcp_servers() -> dict[str, Any]:
    return {
        "servers": orchestrator.mcp_manager.server_statuses(),
        "tools": [t.model_dump() for t in orchestrator.mcp_manager.list_tool_summaries()],
    }


@app.post("/api/mcp/servers")
async def upsert_mcp_server(cfg: MCPServerConfig) -> dict[str, Any]:
    return await orchestrator.mcp_manager.upsert_server(cfg, connect=True)


@app.post("/api/mcp/servers/{name}/connect")
async def connect_mcp_server(name: str) -> dict[str, Any]:
    try:
        return await orchestrator.mcp_manager.connect_server(name)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.delete("/api/mcp/servers/{name}")
async def delete_mcp_server(name: str) -> dict[str, Any]:
    ok = await orchestrator.mcp_manager.remove_server(name)
    return {"ok": ok}


@app.post("/api/mcp/tools/inspect")
async def inspect_mcp_tool(req: InspectMCPToolReq) -> dict[str, Any]:
    try:
        return orchestrator.mcp_manager.inspect_tool_schema(req.server, req.tool_name)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/sessions/{session_id}/stream")
async def session_sse_stream(session_id: str) -> StreamingResponse:
    import asyncio
    import json

    try:
        state = orchestrator.get_session(session_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    bus = orchestrator.get_event_bus(session_id)

    async def _event_generator():
        q = bus.subscribe()
        try:
            sync_payload = {
                "type": "state_sync",
                "session": state.model_dump(),
                "history": [e.model_dump() for e in bus.history(1000)],
            }
            yield f"data: {json.dumps(sync_payload)}\n\n"
            while True:
                try:
                    evt = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield f"data: {json.dumps({'type': 'event', 'event': evt.model_dump()})}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            bus.unsubscribe(q)

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.websocket("/ws/sessions/{session_id}")
async def session_ws(websocket: WebSocket, session_id: str) -> None:
    await websocket.accept()
    try:
        state = orchestrator.get_session(session_id)
    except KeyError:
        await websocket.close(code=4004)
        return

    bus = orchestrator.get_event_bus(session_id)
    q = bus.subscribe()
    try:
        await websocket.send_json(
            {
                "type": "state_sync",
                "session": state.model_dump(),
                "history": [e.model_dump() for e in bus.history(1000)],
            }
        )
        while True:
            evt = await q.get()
            await websocket.send_json({"type": "event", "event": evt.model_dump()})
    except WebSocketDisconnect:
        pass
    finally:
        bus.unsubscribe(q)


# Serve built Vite frontend if available
_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"
if _DIST_DIR.exists():
    assets_dir = _DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    async def spa_fallback(full_path: str) -> FileResponse:
        if full_path.startswith("api/") or full_path.startswith("ws/"):
            raise HTTPException(status_code=404, detail="Not found")
        candidate = _DIST_DIR / full_path
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(_DIST_DIR / "index.html"))


if __name__ == "__main__":
    import uvicorn
    import websockets.http11

    # Allow large localhost cookie headers on WebSocket upgrades as well as HTTP
    websockets.http11.MAX_LINE_LENGTH = 65536
    uvicorn.run(
        "backend.server:app",
        host=settings.host,
        port=settings.port,
        ws="websockets-sansio",
        h11_max_incomplete_event_size=65536,
    )
