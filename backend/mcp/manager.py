"""Multi-server MCP client manager with Antigravity-style lazy schema loading."""

from __future__ import annotations

from contextlib import AsyncExitStack
import hashlib
import json
from pathlib import Path
import re
from typing import Any

import mcp
from mcp.client.streamable_http import streamable_http_client

from backend.config import settings
from backend.models import MCPServerConfig, MCPToolSummary


class MCPToolError(RuntimeError):
    """Raised when an MCP server reports a tool execution error."""


def mcp_tool_call_name(server: str, tool_name: str) -> str:
    """Create a stable, Ollama-safe function name for a server-qualified MCP tool."""
    server_part = re.sub(r"[^a-zA-Z0-9_]", "_", server).strip("_")[:24] or "server"
    tool_part = re.sub(r"[^a-zA-Z0-9_]", "_", tool_name).strip("_")[:24] or "tool"
    digest = hashlib.sha256(f"{server}\0{tool_name}".encode("utf-8")).hexdigest()[:10]
    return f"mcp_{server_part}_{tool_part}_{digest}"


class _ConnectedServer:
    def __init__(self, config: MCPServerConfig) -> None:
        self.config = config
        self.stack: AsyncExitStack | None = None
        self.session: mcp.ClientSession | None = None
        self.tools: dict[str, dict[str, Any]] = {}
        self.loaded_schemas: set[str] = set()
        self.error: str | None = None


class MCPManager:
    """Manages stdio & Streamable-HTTP MCP servers with token-efficient lazy schemas."""

    def __init__(self, config_path: Path | None = None) -> None:
        self.config_path = config_path or (settings.runtime_data_dir / "mcp_servers.json")
        self._servers: dict[str, _ConnectedServer] = {}
        self._load_configs()

    def _load_configs(self) -> None:
        if not self.config_path.exists():
            return
        try:
            raw = json.loads(self.config_path.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                for item in raw:
                    cfg = MCPServerConfig.model_validate(item)
                    self._servers[cfg.name] = _ConnectedServer(cfg)
        except Exception:
            pass

    def _save_configs(self) -> None:
        payload = [srv.config.model_dump() for srv in self._servers.values()]
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        self.config_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    def list_servers(self) -> list[MCPServerConfig]:
        return [s.config for s in self._servers.values()]

    def server_statuses(self) -> list[dict[str, Any]]:
        return [
            {
                "name": name,
                "transport": srv.config.transport,
                "enabled": srv.config.enabled,
                "connected": srv.session is not None,
                "tool_count": len(srv.tools),
                "loaded_schema_count": len(srv.loaded_schemas),
                "error": srv.error,
                "command": srv.config.command,
                "args": srv.config.args,
                "url": srv.config.url,
            }
            for name, srv in self._servers.items()
        ]

    async def upsert_server(self, config: MCPServerConfig, connect: bool = True) -> dict[str, Any]:
        if config.name in self._servers:
            await self.disconnect_server(config.name)
        self._servers[config.name] = _ConnectedServer(config)
        self._save_configs()
        if connect and config.enabled:
            await self.connect_server(config.name)
        return self.get_server_status(config.name)

    async def remove_server(self, name: str) -> bool:
        if name not in self._servers:
            return False
        await self.disconnect_server(name)
        del self._servers[name]
        self._save_configs()
        return True

    def get_server_status(self, name: str) -> dict[str, Any]:
        for st in self.server_statuses():
            if st["name"] == name:
                return st
        raise KeyError(f"Unknown MCP server: {name}")

    async def connect_server(self, name: str) -> dict[str, Any]:
        srv = self._servers.get(name)
        if not srv:
            raise KeyError(f"Unknown MCP server: {name}")
        await self.disconnect_server(name)

        stack = AsyncExitStack()
        try:
            if srv.config.transport == "stdio":
                if not srv.config.command:
                    raise ValueError("stdio MCP server requires 'command'")
                params = mcp.StdioServerParameters(
                    command=srv.config.command,
                    args=srv.config.args,
                    env=srv.config.env or None,
                )
                read_stream, write_stream = await stack.enter_async_context(mcp.stdio_client(params))
            elif srv.config.transport == "http":
                if not srv.config.url:
                    raise ValueError("http MCP server requires 'url'")
                streams = await stack.enter_async_context(streamable_http_client(srv.config.url))
                read_stream, write_stream = streams[0], streams[1]
            else:
                raise ValueError(f"Unsupported MCP transport: {srv.config.transport}")

            session = await stack.enter_async_context(mcp.ClientSession(read_stream, write_stream))
            await session.initialize()
            tools_res = await session.list_tools()

            srv.stack = stack
            srv.session = session
            srv.error = None
            srv.tools = {
                t.name: {
                    "name": t.name,
                    "description": t.description or "",
                    "inputSchema": (
                        getattr(t, "input_schema", None)
                        or getattr(t, "inputSchema", None)
                        or {"type": "object", "properties": {}}
                    ),
                }
                for t in tools_res.tools
            }
        except Exception as exc:
            srv.error = str(exc)
            try:
                await stack.aclose()
            except Exception:
                pass
            srv.stack = None
            srv.session = None
        return self.get_server_status(name)

    async def disconnect_server(self, name: str) -> None:
        srv = self._servers.get(name)
        if not srv:
            return
        if srv.stack is not None:
            try:
                await srv.stack.aclose()
            except Exception:
                pass
        srv.stack = None
        srv.session = None

    async def shutdown(self) -> None:
        for name in list(self._servers.keys()):
            await self.disconnect_server(name)

    async def connect_enabled(self) -> None:
        for name, srv in list(self._servers.items()):
            if srv.config.enabled and srv.session is None:
                try:
                    await self.connect_server(name)
                except Exception:
                    pass

    def list_tool_summaries(self, server: str | None = None) -> list[MCPToolSummary]:
        out: list[MCPToolSummary] = []
        for sname, srv in self._servers.items():
            if server and sname != server:
                continue
            for tname, tinfo in srv.tools.items():
                out.append(
                    MCPToolSummary(
                        server=sname,
                        name=tname,
                        description=tinfo.get("description", ""),
                        eager=tname in srv.loaded_schemas,
                    )
                )
        return out

    def loaded_schema_count(self) -> int:
        return sum(len(s.loaded_schemas) for s in self._servers.values())

    def has_tool(self, server: str, tool_name: str) -> bool:
        srv = self._servers.get(server)
        return srv is not None and tool_name in srv.tools

    def loaded_tool_definitions(self) -> list[dict[str, Any]]:
        definitions: list[dict[str, Any]] = []
        for server, srv in self._servers.items():
            for tool_name in sorted(srv.loaded_schemas):
                tool = srv.tools.get(tool_name)
                if tool is None:
                    continue
                input_schema = tool.get("inputSchema")
                if not isinstance(input_schema, dict):
                    raise ValueError(f"Invalid input schema for MCP tool '{server}.{tool_name}'.")
                definitions.append(
                    {
                        "server": server,
                        "tool_name": tool_name,
                        "call_name": mcp_tool_call_name(server, tool_name),
                        "description": tool.get("description", ""),
                        "parameters": input_schema,
                    }
                )
        return definitions

    def resolve_ollama_tool_name(self, call_name: str) -> dict[str, Any] | None:
        return next(
            (tool for tool in self.loaded_tool_definitions() if tool["call_name"] == call_name),
            None,
        )

    def inspect_tool_schema(self, server: str, tool_name: str) -> dict[str, Any]:
        srv = self._servers.get(server)
        if not srv:
            raise KeyError(f"Unknown MCP server: {server}")
        tool = srv.tools.get(tool_name)
        if not tool:
            raise KeyError(f"Tool '{tool_name}' not found on server '{server}'")
        srv.loaded_schemas.add(tool_name)
        return tool

    async def call_tool(self, server: str, tool_name: str, arguments: dict[str, Any]) -> str:
        srv = self._servers.get(server)
        if not srv:
            raise KeyError(f"Unknown MCP server: {server}")
        if srv.session is None:
            await self.connect_server(server)
        if srv.session is None:
            raise RuntimeError(f"MCP server '{server}' is not connected: {srv.error}")
        if tool_name not in srv.tools:
            available = ", ".join(sorted(srv.tools)) or "(none)"
            raise KeyError(
                f"Unknown MCP tool '{tool_name}' on server '{server}'. Available tools: {available}"
            )

        result = await srv.session.call_tool(tool_name, arguments=arguments)
        parts: list[str] = []
        for item in getattr(result, "content", []) or []:
            text = getattr(item, "text", None)
            if text is not None:
                parts.append(text)
            else:
                parts.append(json.dumps(item.model_dump() if hasattr(item, "model_dump") else str(item)))
        if getattr(result, "is_error", False) or getattr(result, "isError", False):
            raise MCPToolError("\n".join(parts) or "Unknown error")
        return "\n".join(parts) or json.dumps({"ok": True})
