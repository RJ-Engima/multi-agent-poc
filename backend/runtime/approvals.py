"""Tool execution approval gating and interactive user question futures."""

from __future__ import annotations

import asyncio
from pathlib import Path
import re
from typing import Any

from backend.models import ApprovalRequest, QuestionOption, QuestionRequest, SessionState
from backend.runtime.event_bus import EventBus


_SAFE_READ_COMMANDS = re.compile(
    r"^\s*(ls|pwd|echo|cat|head|tail|wc|rg|grep|find|which|python3?\s+-c|uv\s+run\s+pytest|git\s+(status|log|diff|branch))\b"
)
_RISKY_SHELL_PATTERNS = re.compile(
    r"(\brm\s+-|\bsudo\b|\bchmod\b|\bchown\b|\bmkfs\b|\bdd\b|\bkill\b|\bpkill\b|\bcurl\b|\bwget\b|>\s*/|>>\s*/|\|\s*(sh|bash|zsh))"
)


class ApprovalManager:
    """Manages approval requests and ask_question blocking interactions per session."""

    def __init__(self, session: SessionState, event_bus: EventBus) -> None:
        self.session = session
        self.event_bus = event_bus
        self._approval_futures: dict[str, asyncio.Future[bool]] = {}
        self._question_futures: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._approved_mcp_tools: set[tuple[str, str]] = set()

    def requires_approval(
        self,
        tool_name: str,
        arguments: dict[str, Any],
        workspace_path: Path,
        artifacts_dir: Path,
        scratch_dir: Path,
    ) -> tuple[bool, str]:
        if tool_name == "call_mcp_tool":
            key = (
                str(arguments.get("server") or "").strip(),
                str(arguments.get("tool_name") or "").strip(),
            )
            if key in self._approved_mcp_tools:
                return False, ""

        mode = self.session.approval_mode
        if mode == "auto":
            return False, ""

        read_only_tools = {
            "read_file",
            "list_dir",
            "search_files",
            "search_web",
            "fetch_url",
            "update_focus",
            "update_steps",
            "ask_question",
            "list_mcp_tools",
            "inspect_mcp_tool",
            "define_subagent",
            "invoke_subagent",
            "send_message",
            "manage_subagents",
            "manage_task",
            "schedule",
            "run_workflow",
        }
        if tool_name in read_only_tools:
            return False, ""

        if mode == "strict":
            return True, f"Strict approval mode requires confirmation for `{tool_name}`."

        # Balanced mode:
        if tool_name in {"write_file", "edit_file"}:
            raw_path = str(arguments.get("path", ""))
            try:
                resolved = Path(raw_path).expanduser()
                if not resolved.is_absolute():
                    resolved = (workspace_path / resolved).resolve()
                else:
                    resolved = resolved.resolve()
                allowed_roots = [
                    workspace_path.resolve(),
                    artifacts_dir.resolve(),
                    scratch_dir.resolve(),
                ]
                in_allowed = any(
                    resolved == root or root in resolved.parents
                    for root in allowed_roots
                )
                if in_allowed:
                    return False, ""
                return True, f"Target path `{resolved}` is outside the workspace."
            except Exception:
                return True, "Could not verify target path safety."

        if tool_name == "run_command":
            cmd = str(arguments.get("command", ""))
            if _RISKY_SHELL_PATTERNS.search(cmd):
                return True, f"Command matches gated shell pattern: `{cmd[:120]}`"
            if _SAFE_READ_COMMANDS.match(cmd):
                return False, ""
            return True, f"Shell command execution requested: `{cmd[:120]}`"

        if tool_name == "call_mcp_tool":
            return True, f"External MCP tool execution: `{arguments.get('server')}.{arguments.get('tool_name')}`"

        return False, ""

    async def request_approval(
        self,
        agent_id: str,
        tool_name: str,
        arguments: dict[str, Any],
        reason: str,
    ) -> bool:
        req = ApprovalRequest(
            agent_id=agent_id,
            tool_name=tool_name,
            arguments=arguments,
            reason=reason,
        )
        self.session.pending_approvals.append(req)
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[bool] = loop.create_future()
        self._approval_futures[req.id] = fut

        await self.event_bus.emit(
            "approval_requested",
            req.model_dump(),
            agent_id=agent_id,
        )
        try:
            approved = await fut
        finally:
            self._approval_futures.pop(req.id, None)
        req.status = "approved" if approved else "denied"
        if approved and tool_name == "call_mcp_tool":
            server = str(arguments.get("server") or "").strip()
            mcp_tool_name = str(arguments.get("tool_name") or "").strip()
            if server and mcp_tool_name:
                self._approved_mcp_tools.add((server, mcp_tool_name))
        await self.event_bus.emit(
            "approval_resolved",
            {"id": req.id, "approved": approved},
            agent_id=agent_id,
        )
        return approved

    def resolve_approval(self, approval_id: str, approved: bool) -> bool:
        fut = self._approval_futures.get(approval_id)
        if fut and not fut.done():
            fut.set_result(approved)
            return True
        return False

    async def ask_user(
        self,
        agent_id: str,
        questions: list[QuestionOption],
    ) -> dict[str, Any]:
        qreq = QuestionRequest(agent_id=agent_id, questions=questions)
        self.session.pending_questions.append(qreq)
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._question_futures[qreq.id] = fut

        await self.event_bus.emit(
            "question_requested",
            qreq.model_dump(),
            agent_id=agent_id,
        )
        try:
            answers = await fut
        finally:
            self._question_futures.pop(qreq.id, None)
        qreq.status = "answered"
        qreq.answers = answers
        await self.event_bus.emit(
            "question_answered",
            {"id": qreq.id, "answers": answers},
            agent_id=agent_id,
        )
        return answers

    def resolve_question(self, question_id: str, answers: dict[str, Any]) -> bool:
        fut = self._question_futures.get(question_id)
        if fut and not fut.done():
            fut.set_result(answers)
            return True
        return False

    def cancel_all(self) -> None:
        for fut in list(self._approval_futures.values()):
            if not fut.done():
                fut.set_result(False)
        for fut in list(self._question_futures.values()):
            if not fut.done():
                fut.set_result({"cancelled": True})
