"""Real stdio MCP server test verifying lazy schema loading and tool execution."""

from __future__ import annotations

from pathlib import Path
import sys
import pytest

from backend.mcp.manager import MCPManager
from backend.models import MCPServerConfig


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

    # Invoke real tool over stdio
    result = await mgr.call_tool("mini-calc", "add_numbers", {"a": 19, "b": 23})
    assert "42" in result

    # Repeat inspect_mcp_tool nudges model directly to call_mcp_tool
    from backend.context.runtime_ctx import RunContext
    from backend.runtime.approvals import ApprovalManager
    from backend.runtime.event_bus import EventBus
    from backend.models import SessionState, ToolCall
    from backend.tools.registry import build_default_registry

    sess = SessionState(workspace_path=str(tmp_path), model="test")
    bus = EventBus(sess.id, tmp_path)
    ctx = RunContext(
        session_id=sess.id,
        agent_id="coordinator",
        workspace_path=tmp_path,
        session_dir=tmp_path,
        artifacts_dir=tmp_path / "artifacts",
        scratch_dir=tmp_path / "scratch",
        orchestrator=None,
        event_bus=bus,
        approvals=ApprovalManager(sess, bus),
        mcp_manager=mgr,
    )
    reg = build_default_registry()
    out, is_err = await reg.execute(
        ctx,
        ToolCall(id="tc_dup", name="inspect_mcp_tool", arguments={"server": "mini-calc", "tool_name": "add_numbers"}),
    )
    assert not is_err
    assert "ALREADY loaded" in out
    assert "call_mcp_tool" in out
    await mgr.shutdown()
