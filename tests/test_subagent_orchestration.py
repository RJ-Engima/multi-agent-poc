"""Tests for asynchronous subagent spawning, reactive wakeup, workspace isolation, and parallel workflows."""

from __future__ import annotations

import asyncio
from pathlib import Path
import pytest

from backend.llm.base import LLMProvider, LLMStreamEvent
from backend.models import ToolCall
from backend.runtime.orchestrator import AgentOrchestrator


class ScriptedOrchLLM(LLMProvider):
    """Scripted provider that simulates coordinator spawning a subagent and waking up on its result."""

    async def stream_chat(self, messages, tools=None, model=None, think=True, temperature=None):
        sys_text = messages[0].content if messages else ""
        last_user = next((m.content for m in reversed(messages) if m.role == "user"), "")
        has_tool_result = messages[-1].role == "tool"

        # Subagent execution path
        if "Agent Role (sub_" in sys_text:
            yield LLMStreamEvent(kind="thinking", text="Working on delegated subtask...")
            yield LLMStreamEvent(kind="text", text=f"Subagent completed: {last_user[:80]}")
            yield LLMStreamEvent(kind="done", prompt_tokens=20, completion_tokens=10)
            return

        # Coordinator execution path
        if "SUBAGENT_RESULT from" in last_user:
            yield LLMStreamEvent(kind="text", text=f"Coordinator woke up and received -> {last_user}")
            yield LLMStreamEvent(kind="done", prompt_tokens=30, completion_tokens=15)
            return

        if not has_tool_result and "delegate" in last_user.lower():
            yield LLMStreamEvent(
                kind="tool_call",
                tool_call=ToolCall(
                    id="call_sub_1",
                    name="invoke_subagent",
                    arguments={
                        "type_name": "research",
                        "role": "Topic Researcher",
                        "prompt": "Find 3 facts about autonomous agents",
                        "workspace": "share",
                    },
                ),
            )
            yield LLMStreamEvent(kind="done", prompt_tokens=20, completion_tokens=10)
            return

        yield LLMStreamEvent(kind="text", text="Coordinator launched subagent and is waiting.")
        yield LLMStreamEvent(kind="done", prompt_tokens=20, completion_tokens=10)

    async def complete_text(self, messages, model=None, think=False) -> str:
        return "summary"

    async def list_models(self):
        return []


@pytest.mark.asyncio
async def test_subagent_spawn_wakeup_and_workflow(tmp_path: Path):
    ws = tmp_path / "ws"
    ws.mkdir()
    (ws / "seed.txt").write_text("hello", encoding="utf-8")

    orch = AgentOrchestrator(llm=ScriptedOrchLLM())
    sess = orch.create_session(title="Subagent Test", workspace_path=str(ws), approval_mode="auto")

    await orch.submit_user_message(sess.id, "Please delegate this task")

    # Wait for subagent completion + reactive wakeup back to coordinator
    for _ in range(60):
        coord = orch._actors[sess.id]["coordinator"]
        if any(
            m.role == "assistant" and "Coordinator woke up" in m.content
            for m in coord.messages
        ):
            break
        await asyncio.sleep(0.05)

    assert len(sess.subagents) == 1
    sub = sess.subagents[0]
    assert sub.status == "done"
    assert sub.workspace_mode == "share"
    assert Path(sub.workspace_path, "seed.txt").exists()
    assert Path(sub.workspace_path) != ws.resolve()

    coord = orch._actors[sess.id]["coordinator"]
    assert any("Coordinator woke up" in m.content for m in coord.messages)

    # Also test parallel run_workflow fan-out (must NOT enqueue duplicate wakeups into coordinator)
    msgs_before = len(coord.messages)
    wf_res = await orch.run_workflow_fanout(
        session_id=sess.id,
        parent_id="coordinator",
        tasks=[
            {"role": "Worker A", "type_name": "research", "prompt": "Slice A"},
            {"role": "Worker B", "type_name": "research", "prompt": "Slice B"},
        ],
        mode="parallel",
    )
    await asyncio.sleep(0.1)
    assert len(wf_res) == 2
    assert all(r["status"] == "done" for r in wf_res)
    assert len(coord.messages) == msgs_before

    # Subagents must not expose or execute coordinator_only update_steps
    sub_actor = orch._actors[sess.id][sub.id]
    sub_tool_names = {t["function"]["name"] for t in orch.tool_registry.to_ollama_tools(sub_actor.run_ctx)}
    assert "update_steps" not in sub_tool_names
    _, blocked = await orch.tool_registry.execute(
        sub_actor.run_ctx,
        ToolCall(name="update_steps", arguments={"steps": [{"title": "hijack", "status": "in_progress"}]}),
    )
    assert blocked is True
    await orch.shutdown()
