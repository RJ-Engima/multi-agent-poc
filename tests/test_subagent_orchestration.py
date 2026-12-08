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


class LengthLimitedLLM(LLMProvider):
    def __init__(self) -> None:
        self.calls = 0
        self.continuation_messages = []

    async def stream_chat(self, messages, tools=None, model=None, think=True, temperature=None):
        self.calls += 1
        if self.calls == 1:
            yield LLMStreamEvent(kind="text", text="Partial answer.")
            yield LLMStreamEvent(
                kind="done",
                completion_tokens=2048,
                metrics={"done_reason": "length"},
            )
            return

        self.continuation_messages = messages
        yield LLMStreamEvent(kind="text", text=" Complete answer.")
        yield LLMStreamEvent(
            kind="done",
            completion_tokens=12,
            metrics={"done_reason": "stop"},
        )

    async def complete_text(self, messages, model=None, think=False) -> str:
        return ""

    async def list_models(self):
        return []


class DelayedCompletionLLM(LLMProvider):
    def __init__(self) -> None:
        self.calls = 0

    async def stream_chat(self, messages, tools=None, model=None, think=True, temperature=None):
        self.calls += 1
        if self.calls < 4:
            yield LLMStreamEvent(kind="thinking", text="I will calculate the result.")
            yield LLMStreamEvent(
                kind="done",
                completion_tokens=2048,
                metrics={"done_reason": "length"},
            )
            return

        assert "Return the concise final answer" in messages[-1].content
        yield LLMStreamEvent(kind="text", text="Projects over the requested duration: Alpha.")
        yield LLMStreamEvent(
            kind="done",
            completion_tokens=12,
            metrics={"done_reason": "stop"},
        )

    async def complete_text(self, messages, model=None, think=False) -> str:
        return ""

    async def list_models(self):
        return []


class CancellableLLM(LLMProvider):
    def __init__(self) -> None:
        self.calls = 0
        self.started = asyncio.Event()
        self.cancelled = asyncio.Event()

    async def stream_chat(self, messages, tools=None, model=None, think=True, temperature=None):
        self.calls += 1
        if self.calls == 1:
            self.started.set()
            try:
                await asyncio.Event().wait()
            finally:
                self.cancelled.set()
        yield LLMStreamEvent(kind="text", text="Finished after restart.")
        yield LLMStreamEvent(kind="done", prompt_tokens=10, completion_tokens=5)

    async def complete_text(self, messages, model=None, think=False) -> str:
        return ""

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
    result = await orch.tool_registry.execute(
        sub_actor.run_ctx,
        ToolCall(name="update_steps", arguments={"steps": [{"title": "hijack", "status": "in_progress"}]}),
    )
    assert result.is_error is True
    await orch.shutdown()


@pytest.mark.asyncio
async def test_length_limited_response_continues_before_session_finishes(tmp_path: Path):
    llm = LengthLimitedLLM()
    orch = AgentOrchestrator(llm=llm)
    session = orch.create_session(
        title="Length limited response",
        workspace_path=str(tmp_path),
        approval_mode="auto",
    )

    await orch.submit_user_message(session.id, "Provide a detailed result.")
    actor = orch._ensure_coordinator(session.id)
    for _ in range(100):
        if session.status == "idle" and llm.calls >= 2:
            break
        await asyncio.sleep(0.01)

    assistant_messages = [
        message for message in actor.messages if message.role == "assistant"
    ]
    assert llm.calls == 2
    assert assistant_messages[-1].content == "Partial answer. Complete answer."
    assert any(
        message.role == "user" and "Return the concise final answer" in message.content
        for message in llm.continuation_messages
    )
    assert session.status == "idle"
    await orch.shutdown()


@pytest.mark.asyncio
async def test_length_limited_response_continues_until_concise_result(tmp_path: Path):
    llm = DelayedCompletionLLM()
    orch = AgentOrchestrator(llm=llm)
    session = orch.create_session(
        title="Delayed completion",
        workspace_path=str(tmp_path),
        approval_mode="auto",
    )

    await orch.submit_user_message(session.id, "List projects over 500 days.")
    actor = orch._ensure_coordinator(session.id)
    for _ in range(100):
        if session.status == "idle" and llm.calls >= 4:
            break
        await asyncio.sleep(0.01)

    assistant_messages = [
        message for message in actor.messages if message.role == "assistant"
    ]
    assert llm.calls == 4
    assert assistant_messages[-1].content == "Projects over the requested duration: Alpha."
    assert "response may be incomplete" not in assistant_messages[-1].content.lower()
    await orch.shutdown()


@pytest.mark.asyncio
async def test_stop_session_cancels_active_turn_and_keeps_coordinator_available(tmp_path: Path):
    llm = CancellableLLM()
    orch = AgentOrchestrator(llm=llm)
    session = orch.create_session(
        title="Cancelable session",
        workspace_path=str(tmp_path),
        approval_mode="auto",
    )

    await orch.submit_user_message(session.id, "Start a long response.")
    actor = orch._ensure_coordinator(session.id)
    await asyncio.wait_for(llm.started.wait(), timeout=1)

    await orch.stop_session(session.id)

    assert llm.cancelled.is_set()
    assert session.status == "idle"
    assert not actor.stopped
    assert not actor.is_processing

    await orch.submit_user_message(session.id, "Start a fresh response.")
    for _ in range(100):
        if session.status == "idle" and llm.calls == 2:
            break
        await asyncio.sleep(0.01)

    assert llm.calls == 2
    assert session.status == "idle"
    await orch.shutdown()
