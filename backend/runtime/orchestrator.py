"""Multi-agent Session Orchestrator: subagents, workflows, background tasks, schedules, and persistence."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import subprocess
import time
from typing import Any

from croniter import croniter

from backend.config import settings
from backend.context.builder import ContextBuilder
from backend.context.compaction import Compactor
from backend.context.runtime_ctx import RunContext
from backend.llm.base import LLMProvider
from backend.mcp.manager import MCPManager
from backend.models import (
    BackgroundTaskRecord,
    ContextSnapshot,
    ScheduleRecord,
    SessionState,
    SubagentRecord,
    SubagentTypeDef,
    TraceRecord,
    new_id,
    utc_now,
)
from backend.runtime.agent_runner import AgentActor, InboxMessage
from backend.runtime.approvals import ApprovalManager
from backend.runtime.event_bus import EventBus
from backend.runtime.tracer import TraceStore
from backend.tools.registry import ToolRegistry, build_default_registry


BUILTIN_SUBAGENT_TYPES: dict[str, SubagentTypeDef] = {
    "general": SubagentTypeDef(
        name="general",
        description="General-purpose autonomous subagent with full file, shell, web, and MCP capabilities.",
        system_prompt="You are a general-purpose subagent. Solve your assigned task thoroughly and report verified results.",
        enable_write_tools=True,
        enable_mcp_tools=True,
        enable_subagent_tools=False,
        is_builtin=True,
    ),
    "research": SubagentTypeDef(
        name="research",
        description="Read-only research subagent for exploring files, web search, and synthesis without mutating the workspace.",
        system_prompt="You are a read-only research subagent. Gather verified evidence from files and web sources and return a concise cited summary.",
        enable_write_tools=False,
        enable_mcp_tools=True,
        enable_subagent_tools=False,
        is_builtin=True,
    ),
    "executor": SubagentTypeDef(
        name="executor",
        description="Focused execution subagent for creating deliverables, running scripts/commands, and verifying outputs.",
        system_prompt="You are an execution subagent. Complete your assigned deliverable, verify it with tools, and report exact paths and outputs.",
        enable_write_tools=True,
        enable_mcp_tools=False,
        enable_subagent_tools=False,
        is_builtin=True,
    ),
}


class _ManagedProcess:
    def __init__(self, record: BackgroundTaskRecord, proc: asyncio.subprocess.Process) -> None:
        self.record = record
        self.proc = proc
        self.watcher_task: asyncio.Task[None] | None = None


class _ManagedSchedule:
    def __init__(self, record: ScheduleRecord) -> None:
        self.record = record
        self.task: asyncio.Task[None] | None = None


class AgentOrchestrator:
    """Coordinates sessions, actors, subagents, workflows, background tasks, and schedules."""

    def __init__(
        self,
        llm: LLMProvider,
        mcp_manager: MCPManager | None = None,
        tool_registry: ToolRegistry | None = None,
    ) -> None:
        self.llm = llm
        self.mcp_manager = mcp_manager or MCPManager()
        self.tool_registry = tool_registry or build_default_registry()
        self.context_builder = ContextBuilder()
        self.compactor = Compactor(llm=llm)

        self.sessions_root = settings.runtime_data_dir / "sessions"
        self.sessions_root.mkdir(parents=True, exist_ok=True)

        self._sessions: dict[str, SessionState] = {}
        self._event_buses: dict[str, EventBus] = {}
        self._approvals: dict[str, ApprovalManager] = {}
        self._trace_stores: dict[str, TraceStore] = {}
        self._actors: dict[str, dict[str, AgentActor]] = {}
        self._custom_subagent_types: dict[str, dict[str, SubagentTypeDef]] = {}
        self._processes: dict[str, dict[str, _ManagedProcess]] = {}
        self._schedules: dict[str, dict[str, _ManagedSchedule]] = {}

        self._load_existing_sessions()

    def _session_dir(self, session_id: str) -> Path:
        return self.sessions_root / session_id

    def _load_existing_sessions(self) -> None:
        for sdir in sorted(self.sessions_root.iterdir()):
            if not sdir.is_dir():
                continue
            sfile = sdir / "session.json"
            if not sfile.exists():
                continue
            try:
                state = SessionState.model_validate_json(sfile.read_text(encoding="utf-8"))
                # Normalize transient states across server restarts
                if state.status in {"working", "waiting"}:
                    state.status = "idle"
                for sub in state.subagents:
                    if sub.status in {"working", "waiting"}:
                        sub.status = "done"
                for task in state.background_tasks:
                    if task.status == "running":
                        task.status = "killed"
                for sched in state.schedules:
                    if sched.status == "active":
                        sched.status = "cancelled"
                self._sessions[state.id] = state
            except Exception:
                continue

    def list_sessions(self) -> list[SessionState]:
        return sorted(self._sessions.values(), key=lambda s: s.updated_at, reverse=True)

    def get_session(self, session_id: str) -> SessionState:
        if session_id not in self._sessions:
            raise KeyError(f"Unknown session: {session_id}")
        return self._sessions[session_id]

    def save_session(self, state: SessionState) -> None:
        sdir = self._session_dir(state.id)
        sdir.mkdir(parents=True, exist_ok=True)
        (sdir / "session.json").write_text(state.model_dump_json(indent=2), encoding="utf-8")

    def get_event_bus(self, session_id: str) -> EventBus:
        if session_id not in self._event_buses:
            self._event_buses[session_id] = EventBus(session_id, self._session_dir(session_id))
        return self._event_buses[session_id]

    def get_approvals(self, session_id: str) -> ApprovalManager:
        if session_id not in self._approvals:
            self._approvals[session_id] = ApprovalManager(
                self.get_session(session_id),
                self.get_event_bus(session_id),
            )
        return self._approvals[session_id]

    def get_trace_store(self, session_id: str) -> TraceStore:
        if session_id not in self._trace_stores:
            self._trace_stores[session_id] = TraceStore(session_id, self._session_dir(session_id))
        return self._trace_stores[session_id]

    async def record_trace(self, rec: TraceRecord) -> TraceRecord:
        saved = self.get_trace_store(rec.session_id).append(rec)
        await self.get_event_bus(rec.session_id).emit(
            "trace_recorded",
            saved.model_dump(),
            agent_id=rec.agent_id,
        )
        return saved

    def get_traces(
        self,
        session_id: str,
        category: str | None = None,
        agent_id: str | None = None,
        limit: int = 500,
    ) -> dict[str, Any]:
        self.get_session(session_id)
        store = self.get_trace_store(session_id)
        items = store.query(category=category, agent_id=agent_id, limit=limit)
        return {
            "traces": [t.model_dump() for t in items],
            "summary": store.summary(),
        }

    def get_traces_overview(self, limit_recent: int = 120) -> dict[str, Any]:
        sessions = self.list_sessions()
        session_summaries: list[dict[str, Any]] = []
        recent: list[dict[str, Any]] = []
        total_traces = 0
        llm_calls = 0
        tool_calls = 0
        tool_errors = 0
        subagents = 0
        prompt_tokens = 0
        completion_tokens = 0
        cached_tokens = 0
        total_llm_duration_ms = 0.0
        tps_values: list[float] = []
        by_category: dict[str, int] = {}

        for sess in sessions:
            store = self.get_trace_store(sess.id)
            s_summary = store.summary()
            total_traces += s_summary["total_traces"]
            llm_calls += s_summary["llm_calls"]
            tool_calls += s_summary["tool_calls"]
            tool_errors += s_summary["tool_errors"]
            subagents += s_summary["subagents"]
            prompt_tokens += s_summary["prompt_tokens"]
            completion_tokens += s_summary["completion_tokens"]
            cached_tokens += s_summary["cached_tokens"]
            total_llm_duration_ms += s_summary["total_llm_duration_ms"]
            if s_summary["avg_tokens_per_sec"] > 0:
                tps_values.append(s_summary["avg_tokens_per_sec"])
            for cat, cnt in s_summary["by_category"].items():
                by_category[cat] = by_category.get(cat, 0) + cnt
            session_summaries.append(
                {
                    "session_id": sess.id,
                    "title": sess.title,
                    "status": sess.status,
                    "model": sess.model,
                    "updated_at": sess.updated_at,
                    "summary": s_summary,
                }
            )
            for t in store.query(limit=60):
                recent.append(t.model_dump())

        recent.sort(key=lambda r: r.get("started_at", ""), reverse=True)
        return {
            "totals": {
                "sessions": len(sessions),
                "total_traces": total_traces,
                "llm_calls": llm_calls,
                "tool_calls": tool_calls,
                "tool_errors": tool_errors,
                "subagents": subagents,
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "cached_tokens": cached_tokens,
                "avg_tokens_per_sec": round(sum(tps_values) / len(tps_values), 2) if tps_values else 0.0,
                "total_llm_duration_ms": round(total_llm_duration_ms, 2),
                "by_category": by_category,
            },
            "sessions": session_summaries,
            "recent_traces": recent[:limit_recent],
        }

    def get_subagent_types(self, session_id: str) -> dict[str, SubagentTypeDef]:
        merged = dict(BUILTIN_SUBAGENT_TYPES)
        merged.update(self._custom_subagent_types.get(session_id, {}))
        return merged

    def define_subagent_type(self, session_id: str, spec: SubagentTypeDef) -> None:
        self._custom_subagent_types.setdefault(session_id, {})[spec.name] = spec

    def create_session(
        self,
        title: str = "New Task",
        workspace_path: str | None = None,
        model: str | None = None,
        approval_mode: str | None = None,
        deep_thinking: bool = False,
    ) -> SessionState:
        ws = Path(workspace_path or settings.default_workspace_dir).expanduser().resolve()
        ws.mkdir(parents=True, exist_ok=True)

        state = SessionState(
            title=title,
            workspace_path=str(ws),
            model=model or settings.default_model,
            approval_mode=(approval_mode or settings.default_approval_mode),  # type: ignore[arg-type]
            deep_thinking=deep_thinking,
        )
        sdir = self._session_dir(state.id)
        (sdir / "artifacts").mkdir(parents=True, exist_ok=True)
        (sdir / "scratch").mkdir(parents=True, exist_ok=True)
        self._sessions[state.id] = state
        self.save_session(state)
        self._ensure_coordinator(state.id)
        return state

    async def delete_session(self, session_id: str) -> None:
        # Ensure session exists (raises KeyError if missing)
        self.get_session(session_id)

        for actor in list(self._actors.pop(session_id, {}).values()):
            await actor.stop()
            if actor.completion_future and not actor.completion_future.done():
                actor.completion_future.set_result("Deleted")

        for sched in list(self._schedules.pop(session_id, {}).values()):
            if sched.task and not sched.task.done():
                sched.task.cancel()

        for proc in list(self._processes.pop(session_id, {}).values()):
            if proc.proc.returncode is None:
                proc.proc.kill()
            if proc.watcher_task and not proc.watcher_task.done():
                proc.watcher_task.cancel()

        mgr = self._approvals.pop(session_id, None)
        if mgr:
            mgr.cancel_all()

        self._sessions.pop(session_id, None)
        self._event_buses.pop(session_id, None)
        self._trace_stores.pop(session_id, None)
        self._custom_subagent_types.pop(session_id, None)

        sdir = self._session_dir(session_id)
        if sdir.exists():
            shutil.rmtree(sdir, ignore_errors=True)

    def _ensure_coordinator(self, session_id: str) -> AgentActor:
        actors = self._actors.setdefault(session_id, {})
        if "coordinator" in actors:
            return actors["coordinator"]

        state = self.get_session(session_id)
        sdir = self._session_dir(session_id)
        run_ctx = RunContext(
            session_id=session_id,
            agent_id="coordinator",
            workspace_path=Path(state.workspace_path),
            session_dir=sdir,
            artifacts_dir=sdir / "artifacts",
            scratch_dir=sdir / "scratch",
            orchestrator=self,
            event_bus=self.get_event_bus(session_id),
            approvals=self.get_approvals(session_id),
            mcp_manager=self.mcp_manager,
            enable_write_tools=True,
            enable_mcp_tools=True,
            enable_subagent_tools=True,
            model=state.model,
        )
        actor = AgentActor(
            run_ctx=run_ctx,
            llm=self.llm,
            tools=self.tool_registry,
            context_builder=self.context_builder,
            compactor=self.compactor,
        )
        actor.start()
        actors["coordinator"] = actor
        return actor

    async def submit_user_message(self, session_id: str, text: str) -> None:
        state = self.get_session(session_id)
        if state.title == "New Task" and text.strip():
            state.title = text.strip()[:48] + ("..." if len(text.strip()) > 48 else "")
            self.save_session(state)

        coordinator = self._ensure_coordinator(session_id)
        coordinator.run_ctx.model = state.model
        coordinator.run_ctx.workspace_path = Path(state.workspace_path)
        await self.get_event_bus(session_id).emit("user_message", {"content": text}, agent_id="user")
        await coordinator.enqueue(InboxMessage(source="user", kind="user", content=text))

    async def stop_session(self, session_id: str) -> None:
        state = self.get_session(session_id)
        approvals = self.get_approvals(session_id)
        approvals.cancel_all()

        coordinator = self._actors.get(session_id, {}).get("coordinator")
        if coordinator:
            await coordinator.cancel_turn()

        await self.manage_subagents(session_id, "kill_all", [])

        for task in list(state.background_tasks):
            if task.status == "running":
                await self.manage_background_task(session_id, "kill", task.id)

        for schedule in list(state.schedules):
            if schedule.status == "active":
                await self.cancel_schedule(session_id, schedule.id)

        event_bus = self.get_event_bus(session_id)
        for approval in state.pending_approvals:
            if approval.status == "pending":
                approval.status = "denied"
                await event_bus.emit(
                    "approval_resolved",
                    {"id": approval.id, "approved": False},
                    agent_id=approval.agent_id,
                )
        for question in state.pending_questions:
            if question.status == "pending":
                question.status = "answered"
                question.answers = {"cancelled": True}
                await event_bus.emit(
                    "question_answered",
                    {"id": question.id, "answers": question.answers},
                    agent_id=question.agent_id,
                )

        state.status = "idle"
        state.focus = "Ready"
        steps_changed = False
        for step in state.steps:
            if step.status == "in_progress":
                step.status = "skipped"
                steps_changed = True
        state.updated_at = utc_now()
        self.save_session(state)
        await event_bus.emit("status_changed", {"status": "idle"}, agent_id="coordinator")
        await event_bus.emit("focus_updated", {"focus": state.focus}, agent_id="coordinator")
        if steps_changed:
            await event_bus.emit(
                "steps_updated",
                {"steps": [step.model_dump() for step in state.steps]},
                agent_id="coordinator",
            )

    async def compact_session_now(self, session_id: str) -> dict[str, Any]:
        state = self.get_session(session_id)
        coordinator = self._ensure_coordinator(session_id)
        before_msgs = len(coordinator.messages)
        started_at = utc_now()
        t0 = time.perf_counter()
        new_msgs, summary = await self.compactor.compact(
            coordinator.messages,
            state,
            model=state.model,
            keep_recent=4,
        )
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        coordinator.messages = new_msgs
        self.save_session(state)
        await self.get_event_bus(session_id).emit(
            "context_compacted",
            {"compaction_count": state.compaction_count, "summary": summary},
            agent_id="coordinator",
        )
        await self.record_trace(
            TraceRecord(
                session_id=session_id,
                agent_id="coordinator",
                category="compaction",
                name="manual.compaction",
                started_at=started_at,
                ended_at=utc_now(),
                duration_ms=duration_ms,
                model=state.model,
                request={"message_count_before": before_msgs, "keep_recent": 4},
                response={
                    "message_count_after": len(new_msgs),
                    "compaction_count": state.compaction_count,
                    "summary": summary,
                },
            )
        )
        return {"compaction_count": state.compaction_count, "summary": summary}

    def get_context_snapshot(self, session_id: str, agent_id: str = "coordinator") -> ContextSnapshot:
        state = self.get_session(session_id)
        actor = self._actors.get(session_id, {}).get(agent_id)
        if actor is None and agent_id == "coordinator":
            actor = self._ensure_coordinator(session_id)
        if actor is None:
            raise KeyError(f"Agent '{agent_id}' not active in session '{session_id}'")
        _, snap = self.context_builder.build(
            run_ctx=actor.run_ctx,
            session=state,
            messages=actor.messages,
            agent_role_prompt=actor.role_prompt,
            subagent_types=self.get_subagent_types(session_id),
        )
        return snap

    def get_transcript(self, session_id: str, agent_id: str = "coordinator", tier: str = "compact") -> list[dict[str, Any]]:
        actor = self._actors.get(session_id, {}).get(agent_id)
        if actor is None and agent_id == "coordinator":
            actor = self._ensure_coordinator(session_id)
        if actor is not None:
            return actor.transcript.read_tier(tier=tier, limit=300)
        return []

    def _prepare_subagent_workspace(
        self,
        session_id: str,
        sub_id: str,
        parent_workspace: Path,
        mode: str,
    ) -> Path:
        if mode == "inherit":
            return parent_workspace

        target = self._session_dir(session_id) / "workspaces" / sub_id
        target.parent.mkdir(parents=True, exist_ok=True)
        if mode == "branch" and (parent_workspace / ".git").exists():
            branch_name = f"agent-{sub_id}"
            proc = subprocess.run(
                ["git", "-C", str(parent_workspace), "worktree", "add", "-b", branch_name, str(target)],
                capture_output=True,
                text=True,
            )
            if proc.returncode == 0:
                return target

        ignore = shutil.ignore_patterns(".git", "node_modules", ".venv", "__pycache__", ".runtime_data")
        shutil.copytree(parent_workspace, target, ignore=ignore, dirs_exist_ok=True)
        return target

    async def spawn_subagent(
        self,
        session_id: str,
        parent_id: str,
        type_name: str,
        role: str,
        prompt: str,
        workspace_mode: str = "inherit",
        model: str = "inherit",
        notify_parent: bool = True,
    ) -> SubagentRecord:
        state = self.get_session(session_id)
        types_map = self.get_subagent_types(session_id)
        spec = types_map.get(type_name) or types_map["general"]

        resolved_model = state.model if model in {"", "inherit"} else model
        sub_id = new_id("sub")
        spawn_started = utc_now()
        spawn_t0 = time.perf_counter()
        parent_actor = self._actors.get(session_id, {}).get(parent_id)
        parent_ws = parent_actor.run_ctx.workspace_path if parent_actor else Path(state.workspace_path)
        sub_ws = self._prepare_subagent_workspace(session_id, sub_id, parent_ws, workspace_mode)

        record = SubagentRecord(
            id=sub_id,
            parent_id=parent_id,
            type_name=spec.name,
            role=role,
            model=resolved_model,
            workspace_mode=workspace_mode,  # type: ignore[arg-type]
            workspace_path=str(sub_ws),
            status="working",
            focus=f"Running: {role}",
        )
        state.subagents.append(record)
        self.save_session(state)

        sdir = self._session_dir(session_id)
        run_ctx = RunContext(
            session_id=session_id,
            agent_id=sub_id,
            workspace_path=sub_ws,
            session_dir=sdir,
            artifacts_dir=sdir / "artifacts",
            scratch_dir=sdir / "scratch",
            orchestrator=self,
            event_bus=self.get_event_bus(session_id),
            approvals=self.get_approvals(session_id),
            mcp_manager=self.mcp_manager,
            enable_write_tools=spec.enable_write_tools,
            enable_mcp_tools=spec.enable_mcp_tools,
            enable_subagent_tools=spec.enable_subagent_tools,
            model=resolved_model,
        )
        actor = AgentActor(
            run_ctx=run_ctx,
            llm=self.llm,
            tools=self.tool_registry,
            context_builder=self.context_builder,
            compactor=self.compactor,
            role_prompt=f"Role: {role}\n{spec.system_prompt}",
            parent_id=parent_id,
            notify_parent=notify_parent,
        )
        loop = asyncio.get_running_loop()
        actor.completion_future = loop.create_future()
        actor.start()
        self._actors.setdefault(session_id, {})[sub_id] = actor

        await self.get_event_bus(session_id).emit(
            "subagent_spawned",
            record.model_dump(),
            agent_id=sub_id,
        )
        await self.record_trace(
            TraceRecord(
                session_id=session_id,
                agent_id=sub_id,
                category="subagent",
                name=f"subagent.spawn:{role}",
                status="running",
                started_at=spawn_started,
                ended_at=utc_now(),
                duration_ms=round((time.perf_counter() - spawn_t0) * 1000.0, 2),
                model=resolved_model,
                request={
                    "parent_id": parent_id,
                    "type_name": spec.name,
                    "role": role,
                    "workspace_mode": workspace_mode,
                    "prompt": prompt[:2000],
                },
                metadata={"workspace_path": str(sub_ws), "notify_parent": notify_parent},
            )
        )
        await actor.enqueue(InboxMessage(source=parent_id, kind="user", content=prompt))
        return record

    async def notify_subagent_finished(
        self,
        session_id: str,
        subagent_id: str,
        parent_id: str,
        summary: str,
        failed: bool = False,
        notify_parent: bool = True,
    ) -> None:
        state = self.get_session(session_id)
        sub = next((s for s in state.subagents if s.id == subagent_id), None)
        if sub:
            sub.status = "failed" if failed else "done"
            sub.last_summary = summary
            sub.focus = "Failed" if failed else "Completed"
            sub.updated_at = utc_now()
            self.save_session(state)

        await self.get_event_bus(session_id).emit(
            "subagent_finished",
            {"subagent_id": subagent_id, "status": "failed" if failed else "done", "summary": summary},
            agent_id=subagent_id,
        )
        finished_at = utc_now()
        started_at = sub.created_at if sub else finished_at
        try:
            duration_ms = round(
                max(
                    0.0,
                    (datetime.fromisoformat(finished_at) - datetime.fromisoformat(started_at)).total_seconds()
                    * 1000.0,
                ),
                2,
            )
        except ValueError:
            duration_ms = 0.0

        child_traces = self.get_trace_store(session_id).query(agent_id=subagent_id, limit=500)
        child_llm = [t for t in child_traces if t.category == "llm"]
        child_tools = [t for t in child_traces if t.category == "tool"]

        await self.record_trace(
            TraceRecord(
                session_id=session_id,
                agent_id=subagent_id,
                category="subagent",
                name=f"subagent.finish:{sub.role if sub else subagent_id}",
                status="error" if failed else "ok",
                started_at=started_at,
                ended_at=finished_at,
                duration_ms=duration_ms,
                model=sub.model if sub else None,
                request={
                    "parent_id": parent_id,
                    "role": sub.role if sub else subagent_id,
                    "type_name": sub.type_name if sub else "general",
                    "workspace_mode": sub.workspace_mode if sub else "inherit",
                },
                response={"summary": summary[:4000], "notify_parent": notify_parent},
                metadata={
                    "parent_id": parent_id,
                    "failed": failed,
                    "child_llm_calls": len(child_llm),
                    "child_tool_calls": len(child_tools),
                    "child_prompt_tokens": sum(t.prompt_tokens or 0 for t in child_llm),
                    "child_completion_tokens": sum(t.completion_tokens or 0 for t in child_llm),
                    "child_cached_tokens": sum(t.cached_tokens or 0 for t in child_llm),
                },
            )
        )

        if not notify_parent:
            return

        parent_actor = self._actors.get(session_id, {}).get(parent_id)
        if parent_actor and not parent_actor.stopped:
            siblings_active = sum(
                1
                for s in state.subagents
                if s.parent_id == parent_id
                and s.id != subagent_id
                and s.status in {"working", "waiting"}
            )
            note = (
                f"\n\n[Note: {siblings_active} sibling subagent(s) are still running; wait for their results before writing a final combined answer.]"
                if siblings_active > 0
                else ""
            )
            await parent_actor.enqueue(
                InboxMessage(
                    source=subagent_id,
                    kind="subagent_result",
                    content=(summary or "(subagent completed with empty output)") + note,
                )
            )

    async def deliver_message(
        self,
        session_id: str,
        sender_id: str,
        recipient_id: str,
        content: str,
    ) -> bool:
        actor = self._actors.get(session_id, {}).get(recipient_id)
        if actor is None or actor.stopped:
            return False
        await actor.enqueue(InboxMessage(source=sender_id, kind="agent_message", content=content))
        await self.get_event_bus(session_id).emit(
            "agent_message",
            {"sender": sender_id, "recipient": recipient_id, "content": content},
            agent_id=sender_id,
        )
        return True

    async def manage_subagents(
        self,
        session_id: str,
        action: str,
        subagent_ids: list[str],
    ) -> str:
        state = self.get_session(session_id)
        if action == "list":
            if not state.subagents:
                return "No subagents in this session."
            return json.dumps([s.model_dump() for s in state.subagents], indent=2)

        targets = [s.id for s in state.subagents if s.status in {"working", "waiting"}] if action == "kill_all" else subagent_ids
        killed: list[str] = []
        for sid in targets:
            actor = self._actors.get(session_id, {}).get(sid)
            if actor:
                await actor.stop()
                if actor.completion_future and not actor.completion_future.done():
                    actor.completion_future.set_result("Killed")
            rec = next((s for s in state.subagents if s.id == sid), None)
            if rec and rec.status not in {"done", "failed", "killed"}:
                rec.status = "killed"
                rec.focus = "Killed"
                rec.updated_at = utc_now()
                killed.append(sid)
        self.save_session(state)
        await self.get_event_bus(session_id).emit("subagents_killed", {"ids": killed}, agent_id="coordinator")
        return f"Killed subagent(s): {killed}" if killed else "No active subagents matched."

    async def run_workflow_fanout(
        self,
        session_id: str,
        parent_id: str,
        tasks: list[dict[str, Any]],
        mode: str = "parallel",
    ) -> list[dict[str, Any]]:
        async def _run_one(item: dict[str, Any]) -> dict[str, Any]:
            role = str(item.get("role") or "Workflow Worker")
            type_name = str(item.get("type_name") or "general")
            prompt = str(item.get("prompt") or "")
            sub = await self.spawn_subagent(
                session_id=session_id,
                parent_id=parent_id,
                type_name=type_name,
                role=role,
                prompt=prompt,
                notify_parent=False,
            )
            actor = self._actors[session_id][sub.id]
            output = await actor.completion_future if actor.completion_future else ""
            return {"subagent_id": sub.id, "role": role, "status": sub.status, "output": output}

        if mode == "sequential":
            results = []
            for t in tasks:
                results.append(await _run_one(t))
            return results
        return list(await asyncio.gather(*(_run_one(t) for t in tasks)))

    async def launch_command(
        self,
        session_id: str,
        owner_agent_id: str,
        command: str,
        cwd: Path,
        wait_ms: int = 5000,
        is_daemon: bool = False,
    ) -> str:
        state = self.get_session(session_id)
        task_id = new_id("task")
        log_path = self._session_dir(session_id) / "scratch" / f"{task_id}.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)

        proc = await asyncio.create_subprocess_shell(
            command,
            cwd=str(cwd),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        record = BackgroundTaskRecord(
            id=task_id,
            command=command,
            owner_agent_id=owner_agent_id,
            status="running",
            pid=proc.pid,
            log_path=str(log_path),
        )
        state.background_tasks.append(record)
        self.save_session(state)

        managed = _ManagedProcess(record, proc)
        self._processes.setdefault(session_id, {})[task_id] = managed

        async def _pump_and_watch() -> None:
            try:
                with log_path.open("wb") as lf:
                    while proc.stdout is not None:
                        chunk = await proc.stdout.read(4096)
                        if not chunk:
                            break
                        lf.write(chunk)
                        lf.flush()
                code = await proc.wait()
                record.exit_code = code
                record.status = "completed" if code == 0 else "failed"
                record.finished_at = utc_now()
            except asyncio.CancelledError:
                if proc.returncode is None:
                    proc.kill()
                record.status = "killed"
                record.finished_at = utc_now()
                raise
            finally:
                self.save_session(state)
                await self.get_event_bus(session_id).emit(
                    "background_task_updated",
                    record.model_dump(),
                    agent_id=owner_agent_id,
                )
                proc_ended = record.finished_at or utc_now()
                try:
                    proc_duration_ms = round(
                        max(
                            0.0,
                            (
                                datetime.fromisoformat(proc_ended)
                                - datetime.fromisoformat(record.started_at)
                            ).total_seconds()
                            * 1000.0,
                        ),
                        2,
                    )
                except ValueError:
                    proc_duration_ms = 0.0
                await self.record_trace(
                    TraceRecord(
                        session_id=session_id,
                        agent_id=owner_agent_id,
                        category="tool",
                        name=f"bg.process:{task_id}",
                        status="error" if record.status == "failed" else "ok",
                        started_at=record.started_at,
                        ended_at=proc_ended,
                        duration_ms=proc_duration_ms,
                        request={"command": command, "is_daemon": is_daemon, "pid": proc.pid},
                        response={
                            "exit_code": record.exit_code,
                            "status": record.status,
                            "log_path": str(log_path),
                        },
                    )
                )

            if not is_daemon:
                tail = ""
                if log_path.exists():
                    tail = log_path.read_text(encoding="utf-8", errors="replace")[-3000:]
                owner = self._actors.get(session_id, {}).get(owner_agent_id)
                if owner and not owner.stopped:
                    await owner.enqueue(
                        InboxMessage(
                            source=task_id,
                            kind="task_finished",
                            content=f"Command `{command}` exited with code {record.exit_code}.\nOutput:\n{tail}",
                        )
                    )

        managed.watcher_task = asyncio.create_task(_pump_and_watch())
        await self.get_event_bus(session_id).emit(
            "background_task_updated",
            record.model_dump(),
            agent_id=owner_agent_id,
        )

        if not is_daemon:
            try:
                await asyncio.wait_for(asyncio.shield(managed.watcher_task), timeout=wait_ms / 1000.0)
                output = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""
                return f"Command exited with code {record.exit_code}.\n{output}"
            except asyncio.TimeoutError:
                pass

        return (
            f"Command running in background (task_id={task_id}, pid={proc.pid}, log={log_path}). "
            "You will be notified automatically when it completes."
        )

    async def manage_background_task(
        self,
        session_id: str,
        action: str,
        task_id: str | None = None,
        input_text: str | None = None,
    ) -> str:
        state = self.get_session(session_id)
        if action == "list":
            return json.dumps([t.model_dump() for t in state.background_tasks], indent=2)

        if not task_id:
            return "Error: 'task_id' is required."
        managed = self._processes.get(session_id, {}).get(task_id)
        rec = next((t for t in state.background_tasks if t.id == task_id), None)
        if not rec:
            return f"Task '{task_id}' not found."

        if action == "status":
            tail = ""
            lp = Path(rec.log_path)
            if lp.exists():
                tail = lp.read_text(encoding="utf-8", errors="replace")[-4000:]
            return json.dumps({"task": rec.model_dump(), "recent_output": tail}, indent=2)

        if action == "send_input":
            if not managed or managed.proc.returncode is not None or managed.proc.stdin is None:
                return f"Task '{task_id}' is not running or has no stdin."
            managed.proc.stdin.write((input_text or "").encode("utf-8"))
            await managed.proc.stdin.drain()
            return f"Sent input to {task_id}."

        if action == "kill":
            if managed and managed.proc.returncode is None:
                managed.proc.kill()
            if managed and managed.watcher_task and not managed.watcher_task.done():
                managed.watcher_task.cancel()
            rec.status = "killed"
            rec.finished_at = utc_now()
            self.save_session(state)
            return f"Killed task {task_id}."

        return f"Unknown action '{action}'."

    async def create_schedule(
        self,
        session_id: str,
        owner_agent_id: str,
        prompt: str,
        duration_seconds: int | None = None,
        cron_expression: str | None = None,
        timer_condition: str = "never",
        is_daemon: bool = False,
        max_iterations: int | None = None,
    ) -> str:
        state = self.get_session(session_id)
        kind = "timer" if duration_seconds is not None else "cron"
        if kind == "cron" and cron_expression:
            if not croniter.is_valid(cron_expression):
                return f"Error: Invalid cron expression '{cron_expression}'."

        rec = ScheduleRecord(
            owner_agent_id=owner_agent_id,
            kind=kind,  # type: ignore[arg-type]
            duration_seconds=duration_seconds,
            cron_expression=cron_expression,
            prompt=prompt,
            timer_condition=timer_condition,
            is_daemon=is_daemon,
            max_iterations=max_iterations,
        )
        state.schedules.append(rec)
        self.save_session(state)

        managed = _ManagedSchedule(rec)
        self._schedules.setdefault(session_id, {})[rec.id] = managed

        async def _runner() -> None:
            try:
                if kind == "timer":
                    await asyncio.sleep(max(1, duration_seconds or 1))
                    if rec.status != "active":
                        return
                    rec.iterations += 1
                    rec.status = "triggered"
                    self.save_session(state)
                    await self.get_event_bus(session_id).emit("schedule_updated", rec.model_dump(), agent_id=owner_agent_id)
                    await self.record_trace(
                        TraceRecord(
                            session_id=session_id,
                            agent_id=owner_agent_id,
                            category="schedule",
                            name=f"schedule.trigger:{kind}",
                            request={"schedule_id": rec.id, "prompt": prompt[:1000]},
                            response={"iterations": rec.iterations, "status": rec.status},
                        )
                    )
                    owner = self._actors.get(session_id, {}).get(owner_agent_id)
                    if owner and not owner.stopped:
                        await owner.enqueue(InboxMessage(source=rec.id, kind="schedule", content=prompt))
                else:
                    base = datetime.now(timezone.utc)
                    it = croniter(cron_expression or "* * * * *", base)
                    while rec.status == "active":
                        nxt = it.get_next(datetime)
                        rec.next_run_at = nxt.isoformat()
                        self.save_session(state)
                        delay = max(1.0, (nxt - datetime.now(timezone.utc)).total_seconds())
                        await asyncio.sleep(delay)
                        if rec.status != "active":
                            break
                        rec.iterations += 1
                        owner = self._actors.get(session_id, {}).get(owner_agent_id)
                        if owner and not owner.stopped:
                            await owner.enqueue(InboxMessage(source=rec.id, kind="schedule", content=prompt))
                        if max_iterations and rec.iterations >= max_iterations:
                            rec.status = "completed"
                            break
                        self.save_session(state)
                        await self.get_event_bus(session_id).emit("schedule_updated", rec.model_dump(), agent_id=owner_agent_id)
            except asyncio.CancelledError:
                if rec.status == "active":
                    rec.status = "cancelled"
                    self.save_session(state)
                raise

        managed.task = asyncio.create_task(_runner())
        await self.get_event_bus(session_id).emit("schedule_updated", rec.model_dump(), agent_id=owner_agent_id)
        await self.record_trace(
            TraceRecord(
                session_id=session_id,
                agent_id=owner_agent_id,
                category="schedule",
                name=f"schedule.create:{kind}",
                request={
                    "kind": kind,
                    "duration_seconds": duration_seconds,
                    "cron_expression": cron_expression,
                    "timer_condition": timer_condition,
                    "is_daemon": is_daemon,
                    "prompt": prompt[:1000],
                },
                response={"schedule_id": rec.id},
            )
        )
        return f"Scheduled {kind} '{rec.id}'."

    async def cancel_schedule(self, session_id: str, schedule_id: str) -> bool:
        state = self.get_session(session_id)
        managed = self._schedules.get(session_id, {}).get(schedule_id)
        rec = next((s for s in state.schedules if s.id == schedule_id), None)
        if not rec or rec.status != "active":
            return False
        rec.status = "cancelled"
        if managed and managed.task and not managed.task.done():
            managed.task.cancel()
        self.save_session(state)
        await self.get_event_bus(session_id).emit("schedule_updated", rec.model_dump(), agent_id=rec.owner_agent_id)
        return True

    async def cancel_matching_timers(self, session_id: str, owner_agent_id: str, sender_id: str) -> None:
        state = self.get_session(session_id)
        for rec in state.schedules:
            if rec.kind == "timer" and rec.status == "active" and rec.owner_agent_id == owner_agent_id:
                if rec.timer_condition == "any" or rec.timer_condition == sender_id:
                    await self.cancel_schedule(session_id, rec.id)

    async def refresh_coordinator_status(self, session_id: str, failed: bool = False) -> None:
        state = self.get_session(session_id)
        coordinator = self._actors.get(session_id, {}).get("coordinator")
        if coordinator and coordinator.is_processing:
            return
        active_subs = any(s.status in {"working", "waiting"} for s in state.subagents)
        active_timers = any(sc.status == "active" and sc.kind == "timer" for sc in state.schedules)
        if failed:
            new_status = "error"
        else:
            new_status = "waiting" if (active_subs or active_timers) else "idle"
        if state.status != new_status:
            state.status = new_status  # type: ignore[assignment]
            steps_changed = False
            if new_status == "error":
                state.focus = "Error"
                for step in state.steps:
                    if step.status == "in_progress":
                        step.status = "failed"
                        steps_changed = True
            elif new_status == "idle":
                state.focus = "Ready"
                has_pending_ui = any(
                    a.status == "pending" for a in state.pending_approvals
                ) or any(q.status == "pending" for q in state.pending_questions)
                if not has_pending_ui:
                    for step in state.steps:
                        if step.status == "in_progress":
                            step.status = "done"
                            steps_changed = True
            state.updated_at = utc_now()
            self.save_session(state)
            await self.get_event_bus(session_id).emit("status_changed", {"status": new_status}, agent_id="coordinator")
            if new_status in {"idle", "error"}:
                await self.get_event_bus(session_id).emit("focus_updated", {"focus": state.focus}, agent_id="coordinator")
                if steps_changed:
                    await self.get_event_bus(session_id).emit(
                        "steps_updated",
                        {"steps": [s.model_dump() for s in state.steps]},
                        agent_id="coordinator",
                    )

    async def shutdown(self) -> None:
        for sid in list(self._actors.keys()):
            for actor in list(self._actors[sid].values()):
                await actor.stop()
        for sid in list(self._schedules.keys()):
            for sched in list(self._schedules[sid].values()):
                if sched.task and not sched.task.done():
                    sched.task.cancel()
        for sid in list(self._processes.keys()):
            for proc in list(self._processes[sid].values()):
                if proc.watcher_task and not proc.watcher_task.done():
                    proc.watcher_task.cancel()
        for mgr in self._approvals.values():
            mgr.cancel_all()
        await self.mcp_manager.shutdown()
