"""Per-session structured trace recorder for LLM, context, tool, compaction, and subagent telemetry."""

from __future__ import annotations

from datetime import datetime
import json
from pathlib import Path
from typing import Any

from backend.models import TraceRecord


def _elapsed_ms(started_at: str, ended_at: str) -> float:
    if not started_at or not ended_at or started_at == ended_at:
        return 0.0
    try:
        start_dt = datetime.fromisoformat(started_at)
        end_dt = datetime.fromisoformat(ended_at)
        return round(max(0.0, (end_dt - start_dt).total_seconds() * 1000.0), 2)
    except ValueError:
        return 0.0


class TraceStore:
    """Persists TraceRecord spans to traces.jsonl and computes aggregate session metrics."""

    def __init__(self, session_id: str, session_dir: Path) -> None:
        self.session_id = session_id
        self.traces_path = session_dir / "traces.jsonl"
        self.traces_path.parent.mkdir(parents=True, exist_ok=True)
        self._records: list[TraceRecord] = []
        self._load_existing()

    def _load_existing(self) -> None:
        if not self.traces_path.exists():
            return
        for line in self.traces_path.read_text(encoding="utf-8").splitlines()[-2000:]:
            if not line.strip():
                continue
            try:
                rec = TraceRecord.model_validate_json(line)
                if rec.duration_ms == 0.0 and rec.started_at != rec.ended_at:
                    rec.duration_ms = _elapsed_ms(rec.started_at, rec.ended_at)
                self._records.append(rec)
            except Exception:
                continue

    def append(self, rec: TraceRecord) -> TraceRecord:
        if rec.duration_ms == 0.0 and rec.started_at != rec.ended_at:
            rec.duration_ms = _elapsed_ms(rec.started_at, rec.ended_at)
        self._records.append(rec)
        if len(self._records) > 2500:
            self._records = self._records[-2000:]
        with self.traces_path.open("a", encoding="utf-8") as f:
            f.write(rec.model_dump_json() + "\n")
        return rec

    def query(
        self,
        category: str | None = None,
        agent_id: str | None = None,
        limit: int = 500,
    ) -> list[TraceRecord]:
        items = self._records
        if category and category != "all":
            items = [r for r in items if r.category == category]
        if agent_id and agent_id != "all":
            items = [r for r in items if r.agent_id == agent_id]
        return items[-limit:]

    def summary(self) -> dict[str, Any]:
        llm = [r for r in self._records if r.category == "llm"]
        tools = [r for r in self._records if r.category == "tool"]
        subs = [r for r in self._records if r.category == "subagent"]
        ctx = [r for r in self._records if r.category == "context"]
        compactions = [r for r in self._records if r.category == "compaction"]
        errors = [r for r in self._records if r.status == "error"]
        tool_errors = [r for r in tools if r.status == "error"]
        by_category: dict[str, int] = {}
        for r in self._records:
            by_category[r.category] = by_category.get(r.category, 0) + 1

        prompt_tok = sum(r.prompt_tokens or 0 for r in llm)
        comp_tok = sum(r.completion_tokens or 0 for r in llm)
        cached_tok = sum(r.cached_tokens or 0 for r in llm)
        tps_vals = [r.tokens_per_sec for r in llm if r.tokens_per_sec and r.tokens_per_sec > 0]
        avg_tps = round(sum(tps_vals) / len(tps_vals), 2) if tps_vals else 0.0
        llm_ms = round(sum(r.duration_ms for r in llm), 1)
        avg_llm_ms = round(llm_ms / len(llm), 1) if llm else 0.0
        cache_hit_pct = round((cached_tok / prompt_tok) * 100, 1) if prompt_tok > 0 else 0.0

        return {
            "total_traces": len(self._records),
            "llm_calls": len(llm),
            "tool_calls": len(tools),
            "tool_errors": len(tool_errors),
            "subagents": len({r.agent_id for r in subs}) if subs else 0,
            "context_builds": len(ctx),
            "compactions": len(compactions),
            "errors": len(errors),
            "prompt_tokens": prompt_tok,
            "completion_tokens": comp_tok,
            "cached_tokens": cached_tok,
            "cache_hit_pct": cache_hit_pct,
            "avg_tokens_per_sec": avg_tps,
            "total_llm_duration_ms": llm_ms,
            "avg_llm_duration_ms": avg_llm_ms,
            "by_category": by_category,
        }
