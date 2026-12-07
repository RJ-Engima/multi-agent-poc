"""Subagent definition, asynchronous spawning, reactive messaging, and workflow fan-out."""

from __future__ import annotations

import json
from typing import Any

from backend.context.runtime_ctx import RunContext
from backend.models import SubagentTypeDef
from backend.tools.registry import ToolDef, ToolRegistry


async def _define_subagent(ctx: RunContext, args: dict[str, Any]) -> str:
    name = str(args.get("name") or "").strip()
    description = str(args.get("description") or "").strip()
    system_prompt = str(args.get("system_prompt") or "").strip()
    if not name or not description or not system_prompt:
        return "Error: 'name', 'description', and 'system_prompt' are required."

    spec = SubagentTypeDef(
        name=name,
        description=description,
        system_prompt=system_prompt,
        enable_write_tools=bool(args.get("enable_write_tools", False)),
        enable_mcp_tools=bool(args.get("enable_mcp_tools", False)),
        enable_subagent_tools=bool(args.get("enable_subagent_tools", False)),
    )
    ctx.orchestrator.define_subagent_type(ctx.session_id, spec)
    return f"Defined subagent type '{name}'."


async def _invoke_subagent(ctx: RunContext, args: dict[str, Any]) -> str:
    type_name = str(args.get("type_name") or "general").strip()
    role = str(args.get("role") or "Specialist Agent").strip()
    prompt = str(args.get("prompt") or "").strip()
    workspace = str(args.get("workspace") or "inherit").strip()
    model = str(args.get("model") or "inherit").strip()
    if not prompt:
        return "Error: 'prompt' is required."
    if workspace not in {"inherit", "branch", "share"}:
        workspace = "inherit"

    sub = await ctx.orchestrator.spawn_subagent(
        session_id=ctx.session_id,
        parent_id=ctx.agent_id,
        type_name=type_name,
        role=role,
        prompt=prompt,
        workspace_mode=workspace,  # type: ignore[arg-type]
        model=model,
    )
    return json.dumps(
        {
            "subagent_id": sub.id,
            "role": sub.role,
            "type_name": sub.type_name,
            "status": sub.status,
            "workspace_mode": sub.workspace_mode,
            "note": "Subagent launched asynchronously; it will send you a message when done. Do not poll.",
        },
        indent=2,
    )


async def _send_message(ctx: RunContext, args: dict[str, Any]) -> str:
    recipient = str(args.get("recipient") or "").strip()
    message = str(args.get("message") or "").strip()
    if not recipient or not message:
        return "Error: 'recipient' and 'message' are required."
    ok = await ctx.orchestrator.deliver_message(
        session_id=ctx.session_id,
        sender_id=ctx.agent_id,
        recipient_id=recipient,
        content=message,
    )
    return f"Delivered message to '{recipient}'." if ok else f"Error: Recipient '{recipient}' not found or inactive."


async def _manage_subagents(ctx: RunContext, args: dict[str, Any]) -> str:
    action = str(args.get("action") or "list").strip()
    sub_ids = args.get("subagent_ids") or []
    return await ctx.orchestrator.manage_subagents(
        session_id=ctx.session_id,
        action=action,
        subagent_ids=[str(i) for i in sub_ids] if isinstance(sub_ids, list) else [],
    )


async def _run_workflow(ctx: RunContext, args: dict[str, Any]) -> str:
    tasks = args.get("tasks")
    mode = str(args.get("mode") or "parallel").strip()
    if not isinstance(tasks, list) or not tasks:
        return "Error: 'tasks' must be a non-empty list of {role, type_name, prompt}."

    results = await ctx.orchestrator.run_workflow_fanout(
        session_id=ctx.session_id,
        parent_id=ctx.agent_id,
        tasks=tasks,
        mode="sequential" if mode == "sequential" else "parallel",
    )
    return json.dumps({"mode": mode, "results": results}, indent=2)


def register_orchestration_tools(registry: ToolRegistry) -> None:
    registry.register(
        ToolDef(
            name="define_subagent",
            description="Define a reusable subagent type with custom system prompt and tool permissions.",
            parameters={
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "description": {"type": "string"},
                    "system_prompt": {"type": "string"},
                    "enable_write_tools": {"type": "boolean"},
                    "enable_mcp_tools": {"type": "boolean"},
                    "enable_subagent_tools": {"type": "boolean"},
                },
                "required": ["name", "description", "system_prompt"],
            },
            handler=_define_subagent,
            is_subagent=True,
        )
    )
    registry.register(
        ToolDef(
            name="invoke_subagent",
            description=(
                "Spawn a background subagent asynchronously. Built-in types: 'general' (full tools), "
                "'research' (read-only + web), 'executor' (write + shell). Returns subagent_id and notifies you when done."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "type_name": {"type": "string"},
                    "role": {"type": "string", "description": "Distinct 2-5 word role title."},
                    "prompt": {"type": "string", "description": "Clear task & expected return."},
                    "workspace": {"type": "string", "enum": ["inherit", "branch", "share"]},
                    "model": {"type": "string", "description": "'inherit' or an Ollama model name."},
                },
                "required": ["type_name", "role", "prompt"],
            },
            handler=_invoke_subagent,
            is_subagent=True,
        )
    )
    registry.register(
        ToolDef(
            name="send_message",
            description="Send an async message to another agent ('coordinator' or a subagent_id).",
            parameters={
                "type": "object",
                "properties": {
                    "recipient": {"type": "string"},
                    "message": {"type": "string"},
                },
                "required": ["recipient", "message"],
            },
            handler=_send_message,
        )
    )
    registry.register(
        ToolDef(
            name="manage_subagents",
            description="List or kill subagents: action 'list', 'kill', or 'kill_all'.",
            parameters={
                "type": "object",
                "properties": {
                    "action": {"type": "string", "enum": ["list", "kill", "kill_all"]},
                    "subagent_ids": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["action"],
            },
            handler=_manage_subagents,
            is_subagent=True,
        )
    )
    registry.register(
        ToolDef(
            name="run_workflow",
            description="Orchestrate multiple independent or staged subagent tasks in parallel or sequentially and collect all results.",
            parameters={
                "type": "object",
                "properties": {
                    "mode": {"type": "string", "enum": ["parallel", "sequential"]},
                    "tasks": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "role": {"type": "string"},
                                "type_name": {"type": "string"},
                                "prompt": {"type": "string"},
                            },
                            "required": ["role", "prompt"],
                        },
                    },
                },
                "required": ["tasks"],
            },
            handler=_run_workflow,
            is_subagent=True,
        )
    )
