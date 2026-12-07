"""Shell command execution with automatic background promotion and reactive wakeup."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from backend.context.runtime_ctx import RunContext
from backend.tools.registry import ToolDef, ToolRegistry


async def _run_command(ctx: RunContext, args: dict[str, Any]) -> str:
    command = str(args.get("command") or "").strip()
    if not command:
        return "Error: 'command' is required."
    wait_ms = max(500, min(15000, int(args.get("wait_ms") or 5000)))
    is_daemon = bool(args.get("is_daemon", False))

    return await ctx.orchestrator.launch_command(
        session_id=ctx.session_id,
        owner_agent_id=ctx.agent_id,
        command=command,
        cwd=ctx.workspace_path,
        wait_ms=500 if is_daemon else wait_ms,
        is_daemon=is_daemon,
    )


async def _manage_task(ctx: RunContext, args: dict[str, Any]) -> str:
    action = str(args.get("action") or "list").strip()
    task_id = args.get("task_id")
    input_text = args.get("input_text")
    return await ctx.orchestrator.manage_background_task(
        session_id=ctx.session_id,
        action=action,
        task_id=str(task_id) if task_id else None,
        input_text=str(input_text) if input_text is not None else None,
    )


def register_shell_tools(registry: ToolRegistry) -> None:
    registry.register(
        ToolDef(
            name="run_command",
            description=(
                "Execute a shell command in the workspace. Waits up to wait_ms (default 5000ms); "
                "long-running commands continue in the background and wake you when finished."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "command": {"type": "string", "description": "Shell command to execute."},
                    "wait_ms": {"type": "integer", "description": "Milliseconds to wait synchronously (500-15000)."},
                    "is_daemon": {"type": "boolean", "description": "True for long-running servers/watchers."},
                },
                "required": ["command"],
            },
            handler=_run_command,
            is_write=True,
        )
    )
    registry.register(
        ToolDef(
            name="manage_task",
            description="Manage background shell tasks: 'list', 'status', 'send_input', or 'kill'.",
            parameters={
                "type": "object",
                "properties": {
                    "action": {"type": "string", "enum": ["list", "status", "send_input", "kill"]},
                    "task_id": {"type": "string"},
                    "input_text": {"type": "string"},
                },
                "required": ["action"],
            },
            handler=_manage_task,
        )
    )
