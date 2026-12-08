"""Lazy-loaded MCP discovery, schema inspection, and invocation tools."""

from __future__ import annotations

import json
from typing import Any

from backend.context.runtime_ctx import RunContext
from backend.mcp.manager import mcp_tool_call_name
from backend.tools.registry import ToolDef, ToolRegistry


async def _list_mcp_tools(ctx: RunContext, args: dict[str, Any]) -> str:
    server = args.get("server")
    summaries = ctx.mcp_manager.list_tool_summaries(str(server) if server else None)
    if not summaries:
        return "No MCP tools available. Configure/connect an MCP server in Settings first."
    lines = [
        f"- {s.server}.{s.name} (schema_loaded={s.eager}): {s.description}"
        for s in summaries
    ]
    return "MCP Tools:\n" + "\n".join(lines)


async def _inspect_mcp_tool(ctx: RunContext, args: dict[str, Any]) -> str:
    server = str(args.get("server") or "").strip()
    tool_name = str(args.get("tool_name") or "").strip()
    if not server or not tool_name:
        return "Error: 'server' and 'tool_name' are required."
    already_loaded = any(
        s.server == server and s.name == tool_name and s.eager
        for s in ctx.mcp_manager.list_tool_summaries(server)
    )
    if already_loaded:
        call_name = mcp_tool_call_name(server, tool_name)
        return (
            f"Schema for '{server}.{tool_name}' is ALREADY loaded. "
            f"Do NOT call inspect_mcp_tool again for '{tool_name}'. "
            f"Call the exposed native MCP function `{call_name}` using the MCP schema arguments directly."
        )
    schema = ctx.mcp_manager.inspect_tool_schema(server, tool_name)
    await ctx.event_bus.emit(
        "mcp_schema_loaded",
        {"server": server, "tool_name": tool_name},
        agent_id=ctx.agent_id,
    )
    call_name = mcp_tool_call_name(server, tool_name)
    return (
        json.dumps(schema, indent=2)
        + f"\n\n[Next step: call the exposed native MCP function `{call_name}`. "
        "Pass its input arguments directly according to the schema above.]"
    )


async def _call_mcp_tool(ctx: RunContext, args: dict[str, Any]) -> str:
    server = str(args.get("server") or "").strip()
    tool_name = str(args.get("tool_name") or "").strip()
    tool_args = args.get("arguments") or {}
    if not server or not tool_name:
        return "Error: 'server' and 'tool_name' are required."
    if not isinstance(tool_args, dict):
        return "Error: 'arguments' must be a JSON object."
    return await ctx.mcp_manager.call_tool(server, tool_name, tool_args)


def register_mcp_tools(registry: ToolRegistry) -> None:
    registry.register(
        ToolDef(
            name="list_mcp_tools",
            description="List available MCP tools across connected servers.",
            parameters={
                "type": "object",
                "properties": {"server": {"type": "string", "description": "Optional server filter."}},
            },
            handler=_list_mcp_tools,
            is_mcp=True,
        )
    )
    registry.register(
        ToolDef(
            name="inspect_mcp_tool",
            description="Lazy-load the full JSON input schema for an MCP tool before calling it.",
            parameters={
                "type": "object",
                "properties": {
                    "server": {"type": "string"},
                    "tool_name": {"type": "string"},
                },
                "required": ["server", "tool_name"],
            },
            handler=_inspect_mcp_tool,
            is_mcp=True,
        )
    )
    registry.register(
        ToolDef(
            name="call_mcp_tool",
            description="Execute an MCP tool on a connected MCP server.",
            parameters={
                "type": "object",
                "properties": {
                    "server": {"type": "string"},
                    "tool_name": {"type": "string"},
                    "arguments": {"type": "object"},
                },
                "required": ["server", "tool_name", "arguments"],
            },
            handler=_call_mcp_tool,
            is_mcp=True,
        )
    )
