"""Tests for ContextBuilder, progressive-disclosure Skills, Rules, Two-Tier Transcripts, and Compaction."""

from __future__ import annotations

from pathlib import Path
import pytest

from backend.context.compaction import Compactor, TranscriptStore
from backend.context.skills import discover_rules, discover_skills
from backend.llm.base import LLMProvider, LLMStreamEvent
from backend.models import LLMMessage, StepItem, ToolCall
from backend.runtime.orchestrator import AgentOrchestrator


class DummyLLM(LLMProvider):
    async def stream_chat(self, messages, tools=None, model=None, think=True, temperature=None):
        yield LLMStreamEvent(kind="text", text="ok")
        yield LLMStreamEvent(kind="done", prompt_tokens=10, completion_tokens=5)

    async def complete_text(self, messages, model=None, think=False) -> str:
        return "## Summary\n- Preserved goal and state."

    async def list_models(self):
        return [{"name": "dummy"}]


@pytest.mark.asyncio
async def test_skills_rules_and_context_layers(tmp_path: Path):
    ws = tmp_path / "ws"
    ws.mkdir()
    (ws / "AGENTS.md").write_text("Always verify deliverables.", encoding="utf-8")
    custom_skill = ws / ".agent" / "skills" / "custom-ops"
    custom_skill.mkdir(parents=True)
    (custom_skill / "SKILL.md").write_text(
        "---\nname: custom-ops\ndescription: Custom operational workflow.\n---\n# Steps\nDo X.",
        encoding="utf-8",
    )

    skills = discover_skills(ws)
    names = {s.name for s in skills}
    assert "task-planning" in names
    assert "custom-ops" in names

    rules = discover_rules(ws)
    assert any(r.name == "AGENTS.md" for r in rules)

    orch = AgentOrchestrator(llm=DummyLLM())
    sess = orch.create_session(title="Context Test", workspace_path=str(ws))
    sess.steps = [StepItem(title="Inspect workspace", status="in_progress")]
    orch.save_session(sess)

    snap = orch.get_context_snapshot(sess.id)
    assert "identity_and_policy" in snap.layers
    assert "rules" in snap.layers
    assert "skills" in snap.layers
    assert "custom-ops" in snap.layers["skills"]
    assert "Inspect workspace" in snap.layers["live_state"]
    await orch.shutdown()


def test_two_tier_transcript_and_safe_compaction_split(tmp_path: Path):
    store = TranscriptStore(tmp_path, "coordinator")
    long_content = "x" * 2500
    store.append(LLMMessage(role="user", content="Analyze large log"))
    store.append(LLMMessage(role="tool", name="read_file", tool_call_id="c1", content=long_content))

    compact = store.read_tier("compact")
    full = store.read_tier("full")
    assert len(compact) == 2
    assert len(full) == 2
    assert "truncated" in compact[1]["content"]
    assert len(full[1]["content"]) == 2500

    # Ensure compaction never splits assistant(tool_calls) from its tool result
    msgs = [
        LLMMessage(role="user", content="1"),
        LLMMessage(role="assistant", content="2"),
        LLMMessage(role="user", content="3"),
        LLMMessage(role="assistant", content="", tool_calls=[ToolCall(id="tc1", name="read_file", arguments={})]),
        LLMMessage(role="tool", name="read_file", tool_call_id="tc1", content="data"),
        LLMMessage(role="assistant", content="done"),
    ]
    split = Compactor._find_safe_split_index(msgs, keep_recent=2)
    # Keeping 2 would land on tool(index 4); safe split backs up before assistant(index 3)
    assert split == 3
    assert msgs[split].role == "assistant" and msgs[split].tool_calls
