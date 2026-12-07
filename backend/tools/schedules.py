"""One-shot timers (with early condition cancellation) and recurring cron schedules."""

from __future__ import annotations

from typing import Any

from backend.context.runtime_ctx import RunContext
from backend.tools.registry import ToolDef, ToolRegistry


async def _schedule(ctx: RunContext, args: dict[str, Any]) -> str:
    prompt = str(args.get("prompt") or "").strip()
    if not prompt:
        return "Error: 'prompt' is required."
    duration_seconds = args.get("duration_seconds")
    cron_expression = args.get("cron_expression")
    timer_condition = str(args.get("timer_condition") or "never")
    is_daemon = bool(args.get("is_daemon", False))
    max_iterations = args.get("max_iterations")

    if duration_seconds is not None and cron_expression is not None:
        return "Error: Specify either duration_seconds or cron_expression, not both."
    if duration_seconds is None and cron_expression is None:
        return "Error: One of duration_seconds or cron_expression is required."

    return await ctx.orchestrator.create_schedule(
        session_id=ctx.session_id,
        owner_agent_id=ctx.agent_id,
        prompt=prompt,
        duration_seconds=int(duration_seconds) if duration_seconds is not None else None,
        cron_expression=str(cron_expression) if cron_expression is not None else None,
        timer_condition=timer_condition,
        is_daemon=is_daemon,
        max_iterations=int(max_iterations) if max_iterations is not None else None,
    )


async def _cancel_schedule(ctx: RunContext, args: dict[str, Any]) -> str:
    sched_id = str(args.get("schedule_id") or "").strip()
    if not sched_id:
        return "Error: 'schedule_id' is required."
    ok = await ctx.orchestrator.cancel_schedule(ctx.session_id, sched_id)
    return f"Schedule {sched_id} cancelled." if ok else f"Schedule {sched_id} not found or already inactive."


def register_schedule_tools(registry: ToolRegistry) -> None:
    registry.register(
        ToolDef(
            name="schedule",
            description="Schedule a one-shot timer (duration_seconds) or recurring cron job (cron_expression) that wakes you with 'prompt'.",
            parameters={
                "type": "object",
                "properties": {
                    "prompt": {"type": "string"},
                    "duration_seconds": {"type": "integer"},
                    "cron_expression": {"type": "string"},
                    "timer_condition": {"type": "string", "description": "'never', 'any', or sender agent id."},
                    "is_daemon": {"type": "boolean"},
                    "max_iterations": {"type": "integer"},
                },
                "required": ["prompt"],
            },
            handler=_schedule,
        )
    )
    registry.register(
        ToolDef(
            name="cancel_schedule",
            description="Cancel an active timer or cron schedule by schedule_id.",
            parameters={
                "type": "object",
                "properties": {"schedule_id": {"type": "string"}},
                "required": ["schedule_id"],
            },
            handler=_cancel_schedule,
        )
    )
