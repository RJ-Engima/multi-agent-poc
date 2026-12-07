"""Two-tier transcript persistence and task-preserving context compaction."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from backend.config import settings
from backend.llm.base import LLMProvider
from backend.models import LLMMessage, SessionState, utc_now


def estimate_text_tokens(text: str) -> int:
    if not text:
        return 0
    return max(1, len(text) // 4)


def estimate_messages_tokens(messages: list[LLMMessage], system_prompt: str = "") -> int:
    total = estimate_text_tokens(system_prompt) + 64
    for m in messages:
        total += 12 + estimate_text_tokens(m.content)
        if m.thinking:
            total += estimate_text_tokens(m.thinking)
        for tc in m.tool_calls:
            total += 16 + estimate_text_tokens(tc.name) + estimate_text_tokens(json.dumps(tc.arguments))
    return total


class TranscriptStore:
    """Persists lossless transcript_full.jsonl alongside compact transcript.jsonl."""

    def __init__(self, session_dir: Path, agent_id: str) -> None:
        self.base_dir = session_dir / "transcripts" / agent_id
        self.base_dir.mkdir(parents=True, exist_ok=True)
        self.full_path = self.base_dir / "transcript_full.jsonl"
        self.compact_path = self.base_dir / "transcript.jsonl"
        self._line_count = self._count_existing_lines()

    def _count_existing_lines(self) -> int:
        if not self.full_path.exists():
            return 0
        with self.full_path.open("r", encoding="utf-8") as f:
            return sum(1 for _ in f)

    def append(self, message: LLMMessage) -> int:
        self._line_count += 1
        line_no = self._line_count
        full_rec = message.model_dump()
        full_rec["line"] = line_no

        with self.full_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(full_rec, ensure_ascii=False) + "\n")

        compact_rec = dict(full_rec)
        truncated_fields: list[str] = []
        if len(message.content) > 1200:
            compact_rec["content"] = (
                message.content[:1200]
                + f"\n... [truncated; full content at {self.full_path.name}#L{line_no}]"
            )
            truncated_fields.append("content")
        if message.thinking and len(message.thinking) > 500:
            compact_rec["thinking"] = message.thinking[:500] + "... [truncated]"
            truncated_fields.append("thinking")
        if truncated_fields:
            compact_rec["truncated_fields"] = truncated_fields

        with self.compact_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(compact_rec, ensure_ascii=False) + "\n")

        return line_no

    def read_tier(self, tier: str = "compact", limit: int = 200) -> list[dict[str, Any]]:
        target = self.full_path if tier == "full" else self.compact_path
        if not target.exists():
            return []
        lines = target.read_text(encoding="utf-8").splitlines()
        selected = lines[-limit:] if limit > 0 else lines
        items: list[dict[str, Any]] = []
        for raw in selected:
            if raw.strip():
                try:
                    items.append(json.loads(raw))
                except json.JSONDecodeError:
                    continue
        return items


class Compactor:
    """Summarizes older turns while preserving active goals, steps, artifacts, and open tasks."""

    def __init__(self, llm: LLMProvider | None = None) -> None:
        self.llm = llm

    @staticmethod
    def _find_safe_split_index(messages: list[LLMMessage], keep_recent: int) -> int:
        """Never split between an assistant tool_call and its tool result messages."""
        n = len(messages)
        if n <= keep_recent:
            return 0
        split = n - keep_recent
        while split > 0 and messages[split].role == "tool":
            split -= 1
        # If the message right before split is an assistant with tool_calls, include it in recent
        if split > 0 and messages[split - 1].role == "assistant" and messages[split - 1].tool_calls:
            split -= 1
        return max(0, split)

    @staticmethod
    def _deterministic_summary(older: list[LLMMessage], session: SessionState) -> str:
        user_asks = [m.content.strip()[:240] for m in older if m.role == "user" and m.content.strip()]
        tools_used = []
        for m in older:
            for tc in m.tool_calls:
                tools_used.append(tc.name)
        assistant_notes = [
            m.content.strip()[:260]
            for m in older
            if m.role == "assistant" and m.content.strip()
        ]
        steps_str = (
            "\n".join(f"- [{s.status}] {s.title}" for s in session.steps)
            if session.steps
            else "- (no checklist)"
        )
        artifacts_str = (
            "\n".join(f"- {a.name} ({a.path}): {a.summary[:120]}" for a in session.artifacts)
            if session.artifacts
            else "- (none)"
        )
        active_subs = [
            f"- {s.id} ({s.role}, {s.status}): {s.focus}"
            for s in session.subagents
            if s.status in ("working", "waiting")
        ]
        subs_str = "\n".join(active_subs) if active_subs else "- (none)"

        return (
            "## Compacted Session Memory\n"
            f"Compacted at {utc_now()} ({len(older)} earlier messages).\n\n"
            "### User Requests & Goals\n"
            + ("\n".join(f"- {u}" for u in user_asks[-5:]) or "- (none)")
            + "\n\n### Current Checklist\n"
            + steps_str
            + "\n\n### Artifacts\n"
            + artifacts_str
            + "\n\n### Active Subagents\n"
            + subs_str
            + "\n\n### Tools Invoked\n"
            + (", ".join(dict.fromkeys(tools_used)) or "(none)")
            + "\n\n### Key Earlier Conclusions\n"
            + ("\n".join(f"- {a}" for a in assistant_notes[-4:]) or "- (none)")
        )

    async def compact(
        self,
        messages: list[LLMMessage],
        session: SessionState,
        model: str,
        keep_recent: int = 8,
    ) -> tuple[list[LLMMessage], str]:
        split = self._find_safe_split_index(messages, keep_recent)
        if split <= 1:
            return messages, "Nothing older to compact safely."

        older = messages[:split]
        recent = messages[split:]

        summary_text = ""
        if self.llm is not None:
            digest_lines: list[str] = []
            for m in older:
                if m.role == "tool":
                    digest_lines.append(f"[tool:{m.name}] {m.content[:400]}")
                elif m.tool_calls:
                    calls = ", ".join(tc.name for tc in m.tool_calls)
                    digest_lines.append(f"[assistant tool_calls: {calls}] {m.content[:250]}")
                else:
                    digest_lines.append(f"[{m.role}] {m.content[:600]}")

            prompt = (
                "Compact the conversation history below into a concise, accurate state handoff.\n"
                "Preserve: (1) user goals & constraints, (2) facts/outputs observed, "
                "(3) files/artifacts created, (4) active subagents/tasks, (5) remaining work.\n"
                "Do NOT invent any facts or tool outputs.\n\n"
                + "\n".join(digest_lines[-40:])
            )
            try:
                summary_text = (
                    await self.llm.complete_text(
                        [
                            LLMMessage(role="system", content="You produce lossless task-state summaries."),
                            LLMMessage(role="user", content=prompt),
                        ],
                        model=model,
                        think=False,
                    )
                ).strip()
            except Exception:
                summary_text = ""

        if not summary_text:
            summary_text = self._deterministic_summary(older, session)

        compacted_msg = LLMMessage(
            role="user",
            content=f"[SYSTEM COMPACTION SUMMARY — DO NOT REPEAT AS USER INPUT]\n{summary_text}",
            pinned=True,
            meta={"compacted_count": len(older)},
        )
        session.compaction_count += 1
        session.last_compaction_summary = summary_text

        return [compacted_msg, *recent], summary_text

    async def maybe_compact(
        self,
        messages: list[LLMMessage],
        system_prompt: str,
        session: SessionState,
        model: str,
        budget_tokens: int | None = None,
        threshold_ratio: float | None = None,
    ) -> tuple[list[LLMMessage], bool, str | None]:
        budget = budget_tokens or settings.context_budget_tokens
        ratio = threshold_ratio or settings.compaction_threshold_ratio
        est = estimate_messages_tokens(messages, system_prompt)
        if est < int(budget * ratio):
            return messages, False, None
        new_msgs, summary = await self.compact(messages, session, model=model)
        return new_msgs, len(new_msgs) < len(messages), summary
