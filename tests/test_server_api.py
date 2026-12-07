"""FastAPI REST, WebSocket, and built frontend serving smoke tests."""

from __future__ import annotations

from fastapi.testclient import TestClient
import pytest

from backend.server import app


def test_server_rest_ws_and_frontend():
    with TestClient(app) as client:
        r = client.get("/api/health")
        assert r.status_code == 200
        assert r.json()["ok"] is True

        # Built React UI served at /
        root = client.get("/")
        assert root.status_code == 200
        assert "Nexus" in root.text

        # Create session, check context, skills, transcript, compact
        created = client.post("/api/sessions", json={"title": "API Smoke"}).json()
        sid = created["id"]

        ctx = client.get(f"/api/sessions/{sid}/context")
        assert ctx.status_code == 200
        assert "identity_and_policy" in ctx.json()["layers"]

        evts = client.get(f"/api/sessions/{sid}/events")
        assert evts.status_code == 200
        assert evts.json()["session"]["id"] == sid

        # SSE stream initial state_sync frame
        with client.stream("GET", f"/api/sessions/{sid}/stream") as s_resp:
            assert s_resp.status_code == 200
            first_line = next(line for line in s_resp.iter_lines() if line.startswith("data: "))
            assert '"type": "state_sync"' in first_line

        # SSE stream initial state_sync event
        with client.stream("GET", f"/api/sessions/{sid}/stream") as stream_resp:
            assert stream_resp.status_code == 200
            first_line = next(line for line in stream_resp.iter_lines() if line.startswith("data: "))
            assert '"state_sync"' in first_line

        skills = client.get(f"/api/sessions/{sid}/skills")
        assert skills.status_code == 200
        assert len(skills.json()["skills"]) >= 4

        mcp = client.get("/api/mcp/servers")
        assert mcp.status_code == 200

        # WebSocket initial state_sync
        with client.websocket_connect(f"/ws/sessions/{sid}") as ws:
            msg = ws.receive_json()
            assert msg["type"] == "state_sync"
            assert msg["session"]["id"] == sid


@pytest.mark.asyncio
async def test_inflight_stream_preserved_across_refresh():
    from backend.server import orchestrator

    sess = orchestrator.create_session(title="Refresh Test")
    bus = orchestrator.get_event_bus(sess.id)
    await bus.emit("assistant_start", {"message_id": "msg_live", "turn": 1}, agent_id="coordinator")
    await bus.emit("text_delta", {"message_id": "msg_live", "delta": "Partial "}, agent_id="coordinator")
    await bus.emit("text_delta", {"message_id": "msg_live", "delta": "answer"}, agent_id="coordinator")

    # Simulate page refresh fetching history mid-stream
    hist = bus.history(1000)
    assert any(e.type == "assistant_start" for e in hist)
    assert any(e.type == "text_delta" and e.payload.get("delta") == "Partial answer" for e in hist)

    # Completion clears the inflight buffer
    await bus.emit("assistant_done", {"message_id": "msg_live", "content": "Partial answer complete."}, agent_id="coordinator")
    hist_after = bus.history(1000)
    assert not any(e.type == "text_delta" for e in hist_after)
    assert any(e.type == "assistant_done" for e in hist_after)


@pytest.mark.asyncio
async def test_traces_store_events_and_endpoints():
    from backend.models import TraceRecord
    from backend.server import orchestrator

    sess = orchestrator.create_session(title="Trace Telemetry Test")
    await orchestrator.record_trace(
        TraceRecord(
            session_id=sess.id,
            agent_id="coordinator",
            category="context",
            name="context.build:t1",
            duration_ms=4.5,
            model=sess.model,
            turn=1,
            estimated_context_tokens=1800,
            budget_tokens=32768,
            response={"layer_chars": {"persona": 420, "history": 900}},
        )
    )
    await orchestrator.record_trace(
        TraceRecord(
            session_id=sess.id,
            agent_id="coordinator",
            category="llm",
            name="llm.chat:t1",
            duration_ms=1120.0,
            model=sess.model,
            turn=1,
            prompt_tokens=1800,
            completion_tokens=220,
            cached_tokens=1200,
            tokens_per_sec=44.5,
            load_duration_ms=15.0,
            prompt_eval_duration_ms=180.0,
            eval_duration_ms=925.0,
            estimated_context_tokens=1800,
            budget_tokens=32768,
            request={"message_count": 2, "messages": [{"role": "user", "chars": 20, "content": "hi"}]},
            response={"content": "hello", "done_reason": "stop"},
        )
    )
    await orchestrator.record_trace(
        TraceRecord(
            session_id=sess.id,
            agent_id="sub_worker1",
            category="tool",
            name="tool.run_command",
            status="error",
            duration_ms=52.0,
            model=sess.model,
            turn=1,
            request={"tool": "run_command", "arguments": {"command": "false"}},
            response={"output": "exit 1", "is_error": True},
        )
    )
    await orchestrator.record_trace(
        TraceRecord(
            session_id=sess.id,
            agent_id="sub_worker1",
            category="subagent",
            name="subagent.spawn:Worker",
            status="running",
            started_at="2026-12-07T02:46:45.207000+00:00",
            ended_at="2026-12-07T02:46:45.207500+00:00",
        )
    )
    finished_sub = await orchestrator.record_trace(
        TraceRecord(
            session_id=sess.id,
            agent_id="sub_worker1",
            category="subagent",
            name="subagent.finish:Worker",
            status="ok",
            started_at="2026-12-07T02:46:45.207000+00:00",
            ended_at="2026-12-07T02:49:27.139000+00:00",
        )
    )
    assert finished_sub.duration_ms == 161932.0

    bus_history = orchestrator.get_event_bus(sess.id).history(100)
    trace_events = [e for e in bus_history if e.type == "trace_recorded"]
    assert len(trace_events) == 5

    import httpx

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.get(f"/api/sessions/{sess.id}/traces")
        assert res.status_code == 200
        data = res.json()
        assert len(data["traces"]) == 5
        summary = data["summary"]
        assert summary["llm_calls"] == 1
        assert summary["tool_calls"] == 1
        assert summary["tool_errors"] == 1
        assert summary["subagents"] == 1
        assert summary["prompt_tokens"] == 1800
        assert summary["completion_tokens"] == 220
        assert summary["cached_tokens"] == 1200
        assert summary["avg_tokens_per_sec"] == 44.5

        llm_only = await client.get(f"/api/sessions/{sess.id}/traces", params={"category": "llm"})
        assert llm_only.status_code == 200
        assert len(llm_only.json()["traces"]) == 1
        assert llm_only.json()["traces"][0]["cached_tokens"] == 1200

        sub_only = await client.get(f"/api/sessions/{sess.id}/traces", params={"agent_id": "sub_worker1"})
        assert sub_only.status_code == 200
        assert len(sub_only.json()["traces"]) == 3
        assert sub_only.json()["traces"][0]["status"] == "error"

        ov = await client.get("/api/traces/overview")
        assert ov.status_code == 200
        ov_json = ov.json()
        assert ov_json["totals"]["total_traces"] >= 5
        assert ov_json["totals"]["llm_calls"] >= 1
        assert any(s["session_id"] == sess.id for s in ov_json["sessions"])


def test_delete_session_settings_and_spa_routes():
    with TestClient(app) as client:
        # SPA page routes all return index.html
        for route_path in ["/chats", "/chats/nonexistent", "/traces", "/settings"]:
            r = client.get(route_path)
            assert r.status_code == 200
            assert "Nexus" in r.text

        # Settings read & update
        s_get = client.get("/api/settings")
        assert s_get.status_code == 200
        orig_mode = s_get.json()["default_approval_mode"]
        s_patch = client.patch("/api/settings", json={"default_approval_mode": "strict"})
        assert s_patch.status_code == 200
        assert s_patch.json()["default_approval_mode"] == "strict"
        client.patch("/api/settings", json={"default_approval_mode": orig_mode})

        # Create with deep_thinking & delete session cleanly
        created = client.post("/api/sessions", json={"title": "Delete Me", "deep_thinking": True}).json()
        sid = created["id"]
        assert created["deep_thinking"] is True
        assert client.get(f"/api/sessions/{sid}").status_code == 200

        deleted = client.delete(f"/api/sessions/{sid}")
        assert deleted.status_code == 200
        assert deleted.json()["deleted"] == sid
        assert client.get(f"/api/sessions/{sid}").status_code == 404
        assert client.delete(f"/api/sessions/{sid}").status_code == 404
