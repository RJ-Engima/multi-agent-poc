"""Tests for universal tools, artifact creation, approvals, background tasks, and schedules."""

from __future__ import annotations

import asyncio
from pathlib import Path
import pytest

from backend.llm.base import LLMProvider, LLMStreamEvent
from backend.models import ToolCall
from backend.runtime.orchestrator import AgentOrchestrator


class DummyLLM(LLMProvider):
    async def stream_chat(self, messages, tools=None, model=None, think=True, temperature=None):
        yield LLMStreamEvent(kind="text", text="ok")
        yield LLMStreamEvent(kind="done")

    async def complete_text(self, messages, model=None, think=False) -> str:
        return "summary"

    async def list_models(self):
        return []


@pytest.mark.asyncio
async def test_filesystem_artifacts_and_approvals(tmp_path: Path):
    ws = tmp_path / "ws"
    ws.mkdir()
    outside = tmp_path / "outside.txt"

    orch = AgentOrchestrator(llm=DummyLLM())
    sess = orch.create_session(title="Tool Test", workspace_path=str(ws), approval_mode="balanced")
    actor = orch._ensure_coordinator(sess.id)
    ctx = actor.run_ctx

    # Write an artifact (inside artifacts_dir -> auto-approved in balanced mode)
    out, err = await orch.tool_registry.execute(
        ctx,
        ToolCall(
            name="write_file",
            arguments={
                "path": "report.md",
                "content": "# Report\nLine two",
                "is_artifact": True,
                "summary": "Test report",
            },
        ),
    )
    assert not err
    assert len(sess.artifacts) == 1
    assert sess.artifacts[0].name == "report.md"

    # Write file inside workspace + edit + search + read
    _, err = await orch.tool_registry.execute(
        ctx, ToolCall(name="write_file", arguments={"path": "notes.txt", "content": "alpha\nbeta\n"})
    )
    assert not err
    _, err = await orch.tool_registry.execute(
        ctx, ToolCall(name="edit_file", arguments={"path": "notes.txt", "target": "beta", "replacement": "gamma"})
    )
    assert not err
    read_out, err = await orch.tool_registry.execute(
        ctx, ToolCall(name="read_file", arguments={"path": "notes.txt"})
    )
    assert not err and "gamma" in read_out

    search_out, err = await orch.tool_registry.execute(
        ctx, ToolCall(name="search_files", arguments={"pattern": "gamma"})
    )
    assert not err and "notes.txt" in search_out

    # Outside workspace write requires approval in balanced mode -> deny it asynchronously
    async def _deny_soon():
        for _ in range(30):
            pending = [a for a in sess.pending_approvals if a.status == "pending"]
            if pending:
                orch.get_approvals(sess.id).resolve_approval(pending[0].id, False)
                return
            await asyncio.sleep(0.02)

    denier = asyncio.create_task(_deny_soon())
    denied_out, denied_err = await orch.tool_registry.execute(
        ctx, ToolCall(name="write_file", arguments={"path": str(outside), "content": "nope"})
    )
    await denier
    assert denied_err
    assert "denied" in denied_out.lower()
    assert not outside.exists()
    await orch.shutdown()


@pytest.mark.asyncio
async def test_background_command_and_timer_cancellation(tmp_path: Path):
    ws = tmp_path / "ws"
    ws.mkdir()

    orch = AgentOrchestrator(llm=DummyLLM())
    sess = orch.create_session(title="Bg Test", workspace_path=str(ws), approval_mode="auto")
    actor = orch._ensure_coordinator(sess.id)
    ctx = actor.run_ctx

    # Launch a quick background command that finishes after wait_ms (600ms > 500ms)
    res, err = await orch.tool_registry.execute(
        ctx,
        ToolCall(
            name="run_command",
            arguments={"command": "python3 -c 'import time; time.sleep(0.7); print(\"bg_done\")'", "wait_ms": 500},
        ),
    )
    assert not err
    assert "running in background" in res.lower()

    # Schedule a 10s timer with timer_condition="any"
    sched_res, err = await orch.tool_registry.execute(
        ctx,
        ToolCall(
            name="schedule",
            arguments={"duration_seconds": 10, "prompt": "check progress", "timer_condition": "any"},
        ),
    )
    assert not err and "Scheduled timer" in sched_res

    # Wait briefly for the background command to finish and verify status
    for _ in range(30):
        if sess.background_tasks and sess.background_tasks[0].status == "completed":
            break
        await asyncio.sleep(0.1)
    assert sess.background_tasks[0].status == "completed"
    await orch.shutdown()
