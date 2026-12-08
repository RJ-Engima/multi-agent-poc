"""ToolRegistry with capability filtering, approval gating, and output spill-to-file."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from backend.config import settings
from backend.context.runtime_ctx import RunContext
from backend.models import ToolCall


ToolHandler = Callable[[RunContext, dict[str, Any]], Awaitable[str]]


@dataclass
class ToolExecutionResult:
    output: str
    is_error: bool
    approval_denied: bool = False


@dataclass
class ToolDef:
    name: str
    description: str
    parameters: dict[str, Any]
    handler: ToolHandler
    is_write: bool = False
    is_mcp: bool = False
    is_subagent: bool = False
    coordinator_only: bool = False

    def to_ollama_schema(self) -> dict[str, Any]:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }


class ToolRegistry:
    def __init__(self) -> None:
        self._tools: dict[str, ToolDef] = {}

    def register(self, tool: ToolDef) -> None:
        self._tools[tool.name] = tool

    def get(self, name: str) -> ToolDef | None:
        return self._tools.get(name)

    def to_ollama_tools(self, run_ctx: RunContext) -> list[dict[str, Any]]:
        schemas: list[dict[str, Any]] = []
        for t in self._tools.values():
            if t.is_write and not run_ctx.enable_write_tools:
                continue
            if t.is_mcp and not run_ctx.enable_mcp_tools:
                continue
            if t.is_subagent and not run_ctx.enable_subagent_tools:
                continue
            if t.coordinator_only and run_ctx.agent_id != "coordinator":
                continue
            if t.name == "call_mcp_tool":
                continue
            schemas.append(t.to_ollama_schema())
        if run_ctx.enable_mcp_tools:
            for definition in run_ctx.mcp_manager.loaded_tool_definitions():
                schemas.append(
                    {
                        "type": "function",
                        "function": {
                            "name": definition["call_name"],
                            "description": (
                                f"MCP tool {definition['server']}.{definition['tool_name']}. "
                                f"{definition['description']}"
                            ),
                            "parameters": definition["parameters"],
                        },
                    }
                )
        return schemas

    async def execute(self, run_ctx: RunContext, tool_call: ToolCall) -> ToolExecutionResult:
        """Execute a tool call, enforcing permissions, approvals, and output limits."""
        tool = self._tools.get(tool_call.name)
        mcp_target = None
        if not tool:
            mcp_target = run_ctx.mcp_manager.resolve_ollama_tool_name(tool_call.name)
            if mcp_target is None:
                return ToolExecutionResult(f"Error: Unknown tool '{tool_call.name}'.", True)
            server = str(mcp_target["server"])
            mcp_tool_name = str(mcp_target["tool_name"])

            async def call_loaded_mcp_tool(ctx: RunContext, arguments: dict[str, Any]) -> str:
                return await ctx.mcp_manager.call_tool(
                    server,
                    mcp_tool_name,
                    arguments,
                )

            tool = ToolDef(
                name=tool_call.name,
                description=str(mcp_target["description"]),
                parameters=mcp_target["parameters"],
                handler=call_loaded_mcp_tool,
                is_mcp=True,
            )

        if tool.is_write and not run_ctx.enable_write_tools:
            return ToolExecutionResult(f"Error: Tool '{tool_call.name}' is disabled for this read-only agent.", True)
        if tool.is_mcp and not run_ctx.enable_mcp_tools:
            return ToolExecutionResult("Error: MCP tools are disabled for this agent.", True)
        if tool.is_subagent and not run_ctx.enable_subagent_tools:
            return ToolExecutionResult("Error: Subagent orchestration tools are disabled for this agent.", True)
        if tool.coordinator_only and run_ctx.agent_id != "coordinator":
            return ToolExecutionResult(
                f"Error: '{tool_call.name}' is reserved for the coordinator; use update_focus instead.",
                True,
            )
        if tool_call.name == "call_mcp_tool":
            server = str(tool_call.arguments.get("server") or "").strip()
            mcp_tool_name = str(tool_call.arguments.get("tool_name") or "").strip()
            if not server or not mcp_tool_name or not run_ctx.mcp_manager.has_tool(server, mcp_tool_name):
                return ToolExecutionResult(
                    f"Error: MCP tool '{server}.{mcp_tool_name}' is not available. "
                    "List and inspect the connected server's tools before calling it.",
                    True,
                )

        approval_tool_name = tool_call.name
        approval_arguments = tool_call.arguments
        if mcp_target is not None:
            approval_tool_name = "call_mcp_tool"
            approval_arguments = {
                "server": mcp_target["server"],
                "tool_name": mcp_target["tool_name"],
                "arguments": tool_call.arguments,
            }
        needs_approval, reason = run_ctx.approvals.requires_approval(
            approval_tool_name,
            approval_arguments,
            run_ctx.workspace_path,
            run_ctx.artifacts_dir,
            run_ctx.scratch_dir,
        )
        if needs_approval:
            approved = await run_ctx.approvals.request_approval(
                agent_id=run_ctx.agent_id,
                tool_name=approval_tool_name,
                arguments=approval_arguments,
                reason=reason,
            )
            if not approved:
                return ToolExecutionResult(
                    f"Tool call '{tool_call.name}' was denied by the user.",
                    True,
                    approval_denied=True,
                )

        try:
            output = await tool.handler(run_ctx, tool_call.arguments)
        except Exception as exc:
            return ToolExecutionResult(
                f"Error executing '{tool_call.name}': {type(exc).__name__}: {exc}",
                True,
            )

        if len(output) > settings.max_tool_output_chars:
            spill_path = run_ctx.scratch_dir / f"{tool_call.id}.txt"
            spill_path.parent.mkdir(parents=True, exist_ok=True)
            spill_path.write_text(output, encoding="utf-8")
            preview = output[: settings.max_tool_output_chars]
            output = (
                f"{preview}\n\n... [Output truncated from {len(output)} chars. "
                f"Full output saved to {spill_path}; inspect with read_file.]"
            )
        return ToolExecutionResult(output, False)


def build_default_registry() -> ToolRegistry:
    from .filesystem import register_filesystem_tools
    from .mcp_tools import register_mcp_tools
    from .orchestration import register_orchestration_tools
    from .planning import register_planning_tools
    from .schedules import register_schedule_tools
    from .shell import register_shell_tools
    from .web import register_web_tools

    registry = ToolRegistry()
    register_filesystem_tools(registry)
    register_shell_tools(registry)
    register_web_tools(registry)
    register_planning_tools(registry)
    register_schedule_tools(registry)
    register_mcp_tools(registry)
    register_orchestration_tools(registry)
    return registry
