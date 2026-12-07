"""Live progress tracking (focus, steps) and interactive user clarification (ask_question)."""

from __future__ import annotations

import json
from typing import Any

from backend.context.runtime_ctx import RunContext
from backend.models import QuestionOption, StepItem, utc_now
from backend.tools.registry import ToolDef, ToolRegistry


async def _update_focus(ctx: RunContext, args: dict[str, Any]) -> str:
    focus = str(args.get("focus") or "").strip()
    if not focus:
        return "Error: 'focus' is required."
    session = ctx.orchestrator.get_session(ctx.session_id)
    if ctx.agent_id == "coordinator":
        session.focus = focus
        session.updated_at = utc_now()
        ctx.orchestrator.save_session(session)
    else:
        sub = next((s for s in session.subagents if s.id == ctx.agent_id), None)
        if sub:
            sub.focus = focus
            sub.updated_at = utc_now()
            ctx.orchestrator.save_session(session)

    await ctx.event_bus.emit("focus_updated", {"focus": focus}, agent_id=ctx.agent_id)
    return f"Focus updated to: {focus}"


async def _update_steps(ctx: RunContext, args: dict[str, Any]) -> str:
    if ctx.agent_id != "coordinator":
        return "Subagents should use update_focus rather than modifying the coordinator's checklist."
    raw_steps = args.get("steps")
    if not isinstance(raw_steps, list):
        return "Error: 'steps' must be a list of {title, status}."
    parsed: list[StepItem] = []
    for item in raw_steps[:12]:
        if isinstance(item, dict) and item.get("title"):
            status = str(item.get("status") or "pending")
            if status not in {"pending", "in_progress", "done", "skipped", "failed"}:
                status = "pending"
            parsed.append(StepItem(title=str(item["title"]), status=status))  # type: ignore[arg-type]

    session = ctx.orchestrator.get_session(ctx.session_id)
    session.steps = parsed
    session.updated_at = utc_now()
    ctx.orchestrator.save_session(session)
    await ctx.event_bus.emit(
        "steps_updated",
        {"steps": [s.model_dump() for s in parsed]},
        agent_id=ctx.agent_id,
    )
    return f"Updated {len(parsed)} checklist steps."


async def _ask_question(ctx: RunContext, args: dict[str, Any]) -> str:
    raw_questions = args.get("questions")
    if not isinstance(raw_questions, list) or not raw_questions:
        return "Error: 'questions' must be a non-empty list."

    parsed: list[QuestionOption] = []
    for q in raw_questions:
        if isinstance(q, dict) and q.get("question"):
            opts = [str(o) for o in (q.get("options") or [])]
            parsed.append(
                QuestionOption(
                    question=str(q["question"]),
                    options=opts,
                    is_multi_select=bool(q.get("is_multi_select", False)),
                )
            )
    if not parsed:
        return "Error: No valid questions provided."

    answers = await ctx.approvals.ask_user(ctx.agent_id, parsed)
    return "User answers:\n" + json.dumps(answers, indent=2)


def register_planning_tools(registry: ToolRegistry) -> None:
    registry.register(
        ToolDef(
            name="update_focus",
            description="Update the concise 3-8 word live status shown to the user.",
            parameters={
                "type": "object",
                "properties": {"focus": {"type": "string"}},
                "required": ["focus"],
            },
            handler=_update_focus,
        )
    )
    registry.register(
        ToolDef(
            name="update_steps",
            description="Update the ordered task checklist (3-12 steps) shown to the user.",
            parameters={
                "type": "object",
                "properties": {
                    "steps": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "title": {"type": "string"},
                                "status": {
                                    "type": "string",
                                    "enum": ["pending", "in_progress", "done", "skipped", "failed"],
                                },
                            },
                            "required": ["title", "status"],
                        },
                    }
                },
                "required": ["steps"],
            },
            handler=_update_steps,
            coordinator_only=True,
        )
    )
    registry.register(
        ToolDef(
            name="ask_question",
            description="Ask the user one or more structured multiple-choice questions and wait for their answer.",
            parameters={
                "type": "object",
                "properties": {
                    "questions": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "question": {"type": "string"},
                                "options": {"type": "array", "items": {"type": "string"}},
                                "is_multi_select": {"type": "boolean"},
                            },
                            "required": ["question", "options"],
                        },
                    }
                },
                "required": ["questions"],
            },
            handler=_ask_question,
        )
    )
