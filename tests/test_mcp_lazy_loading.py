"""Real stdio MCP server test verifying lazy schema loading and tool execution."""

from __future__ import annotations

import asyncio
from pathlib import Path
import sys
from types import SimpleNamespace
import pytest

from backend.llm.base import LLMProvider, LLMStreamEvent
from backend.mcp.manager import MCPManager, MCPToolError, mcp_tool_call_name
from backend.models import MCPServerConfig, ToolCall


class FailingMCPManager:
    def __init__(self) -> None:
        self.calls = 0

    def list_servers(self):
        return []

    def list_tool_summaries(self):
        return []

    def loaded_schema_count(self) -> int:
        return 0

    def loaded_tool_definitions(self) -> list[dict[str, object]]:
        return []

    def resolve_ollama_tool_name(self, call_name: str) -> None:
        return None

    def has_tool(self, server: str, tool_name: str) -> bool:
        return server == "test-server" and tool_name == "do_thing"

    async def call_tool(self, server: str, tool_name: str, arguments: dict[str, object]) -> str:
        self.calls += 1
        raise RuntimeError("MCP_ERROR: tool arguments rejected")


class RepeatingMcpLLM(LLMProvider):
    def __init__(self) -> None:
        self.calls = 0

    async def stream_chat(self, messages, tools=None, model=None, think=True, temperature=None):
        self.calls += 1
        yield LLMStreamEvent(
            kind="tool_call",
            tool_call=ToolCall(
                id=f"call_{self.calls}",
                name="call_mcp_tool",
                arguments={
                    "server": "test-server",
                    "tool_name": "do_thing",
                    "arguments": {"value": f"attempt-{self.calls}"},
                },
            ),
        )
        yield LLMStreamEvent(kind="done")

    async def complete_text(self, messages, model=None, think=False) -> str:
        return ""

    async def list_models(self):
        return []


class ErrorResultSession:
    async def call_tool(self, tool_name: str, arguments: dict[str, object]):
        return SimpleNamespace(
            content=[SimpleNamespace(text="The MCP server rejected these arguments.")],
            isError=True,
        )


_MINI_MCP_SERVER = '''
from mcp.server.mcpserver import MCPServer

mcp = MCPServer("mini-calc")

@mcp.tool()
def add_numbers(a: int, b: int) -> int:
    """Add two integers together."""
    return a + b

if __name__ == "__main__":
    mcp.run(transport="stdio")
'''


@pytest.mark.asyncio
async def test_real_stdio_mcp_lazy_loading_and_execution(tmp_path: Path):
    srv_script = tmp_path / "mini_mcp.py"
    srv_script.write_text(_MINI_MCP_SERVER, encoding="utf-8")

    mgr = MCPManager(config_path=tmp_path / "mcp_servers.json")
    status = await mgr.upsert_server(
        MCPServerConfig(
            name="mini-calc",
            transport="stdio",
            command=sys.executable,
            args=[str(srv_script)],
            enabled=True,
        ),
        connect=True,
    )
    assert status["connected"] is True
    assert status["tool_count"] >= 1
    assert status["loaded_schema_count"] == 0  # Lazy: not loaded into context yet!

    summaries = mgr.list_tool_summaries("mini-calc")
    assert len(summaries) == 1
    assert summaries[0].name == "add_numbers"
    assert summaries[0].eager is False

    # Inspect loads schema lazily
    schema = mgr.inspect_tool_schema("mini-calc", "add_numbers")
    assert "inputSchema" in schema
    assert mgr.loaded_schema_count() == 1

    # Inspect loads the native function schema and enables direct invocation.
    from backend.context.runtime_ctx import RunContext
    from backend.runtime.approvals import ApprovalManager
    from backend.runtime.event_bus import EventBus
    from backend.models import SessionState, ToolCall
    from backend.tools.registry import build_default_registry

    sess = SessionState(workspace_path=str(tmp_path), model="test")
    bus = EventBus(sess.id, tmp_path)
    approvals = ApprovalManager(sess, bus)
    ctx = RunContext(
        session_id=sess.id,
        agent_id="coordinator",
        workspace_path=tmp_path,
        session_dir=tmp_path,
        artifacts_dir=tmp_path / "artifacts",
        scratch_dir=tmp_path / "scratch",
        orchestrator=None,
        event_bus=bus,
        approvals=approvals,
        mcp_manager=mgr,
    )
    reg = build_default_registry()
    schema_name = next(
        tool["function"]["name"]
        for tool in reg.to_ollama_tools(ctx)
        if tool["function"]["name"] == mcp_tool_call_name("mini-calc", "add_numbers")
    )
    native_schema = next(
        tool["function"]
        for tool in reg.to_ollama_tools(ctx)
        if tool["function"]["name"] == schema_name
    )
    assert native_schema["parameters"]["required"] == ["a", "b"]
    assert set(native_schema["parameters"]["properties"]) == {"a", "b"}
    assert "call_mcp_tool" not in {
        tool["function"]["name"] for tool in reg.to_ollama_tools(ctx)
    }

    # The direct tool call still uses the normal approval flow and then reuses approval.
    first_call = asyncio.create_task(
        reg.execute(
            ctx,
            ToolCall(id="tc_native_1", name=schema_name, arguments={"a": 19, "b": 23}),
        )
    )
    for _ in range(100):
        pending = [a for a in sess.pending_approvals if a.status == "pending"]
        if pending:
            approvals.resolve_approval(pending[0].id, True)
            break
        await asyncio.sleep(0.01)
    first_result = await first_call
    assert not first_result.is_error
    assert "42" in first_result.output
    second_result = await reg.execute(
        ctx,
        ToolCall(id="tc_native_2", name=schema_name, arguments={"a": 1, "b": 2}),
    )
    assert not second_result.is_error
    assert "3" in second_result.output
    assert len(sess.pending_approvals) == 1

    result = await reg.execute(
        ctx,
        ToolCall(id="tc_dup", name="inspect_mcp_tool", arguments={"server": "mini-calc", "tool_name": "add_numbers"}),
    )
    assert not result.is_error
    assert "ALREADY loaded" in result.output
    assert schema_name in result.output
    await mgr.shutdown()


@pytest.mark.asyncio
async def test_mcp_denial_stops_without_execution_or_retry(tmp_path: Path):
    from backend.runtime.orchestrator import AgentOrchestrator

    llm = RepeatingMcpLLM()
    orch = AgentOrchestrator(llm=llm)
    session = orch.create_session(
        title="MCP denial test",
        workspace_path=str(tmp_path),
        approval_mode="balanced",
    )
    actor = orch._ensure_coordinator(session.id)
    mcp_manager = FailingMCPManager()
    actor.run_ctx.mcp_manager = mcp_manager

    invalid = await orch.tool_registry.execute(
        actor.run_ctx,
        ToolCall(
            name="call_mcp_tool",
            arguments={"server": "test-server", "tool_name": "wrong_tool", "arguments": {}},
        ),
    )
    assert invalid.is_error
    assert not session.pending_approvals

    turn = asyncio.create_task(actor._execute_turns())
    for _ in range(100):
        pending = [a for a in session.pending_approvals if a.status == "pending"]
        if pending:
            orch.get_approvals(session.id).resolve_approval(pending[0].id, False)
            break
        await asyncio.sleep(0.01)

    output = await turn
    assert "denied" in output.lower()
    assert llm.calls == 1
    assert mcp_manager.calls == 0
    assert len(session.pending_approvals) == 1
    assert actor.messages[-1].content == output
    await orch.shutdown()


@pytest.mark.asyncio
async def test_mcp_server_errors_are_raised_and_unknown_tools_are_rejected(tmp_path: Path):
    mgr = MCPManager(config_path=tmp_path / "mcp_servers.json")
    await mgr.upsert_server(
        MCPServerConfig(name="test-server", transport="stdio", command=sys.executable, enabled=False),
        connect=False,
    )
    server = mgr._servers["test-server"]
    server.session = ErrorResultSession()
    server.tools = {"known_tool": {"name": "known_tool"}}

    with pytest.raises(KeyError, match="Unknown MCP tool"):
        await mgr.call_tool("test-server", "wrong_tool", {})

    with pytest.raises(MCPToolError, match="rejected these arguments"):
        await mgr.call_tool("test-server", "known_tool", {})


@pytest.mark.asyncio
async def test_mcp_approval_is_cached_and_argument_variants_stop_retrying(tmp_path: Path):
    from backend.runtime.orchestrator import AgentOrchestrator

    llm = RepeatingMcpLLM()
    orch = AgentOrchestrator(llm=llm)
    session = orch.create_session(
        title="MCP retry test",
        workspace_path=str(tmp_path),
        approval_mode="balanced",
    )
    actor = orch._ensure_coordinator(session.id)
    mcp_manager = FailingMCPManager()
    actor.run_ctx.mcp_manager = mcp_manager

    turn = asyncio.create_task(actor._execute_turns())
    for _ in range(100):
        pending = [a for a in session.pending_approvals if a.status == "pending"]
        if pending:
            orch.get_approvals(session.id).resolve_approval(pending[0].id, True)
            break
        await asyncio.sleep(0.01)

    output = await turn
    assert "stopped retrying" in output.lower()
    assert llm.calls == 2
    assert mcp_manager.calls == 2
    assert len(session.pending_approvals) == 1
    needs_approval, _ = actor.run_ctx.approvals.requires_approval(
        "call_mcp_tool",
        {"server": "test-server", "tool_name": "do_thing", "arguments": {"value": "different"}},
        actor.run_ctx.workspace_path,
        actor.run_ctx.artifacts_dir,
        actor.run_ctx.scratch_dir,
    )
    assert not needs_approval
    assert actor.messages[-1].content == output
    await orch.shutdown()
