---
name: mcp-usage
description: Discover, lazy-load JSON schemas, and invoke external MCP server tools and resources safely without bloating the context window.
---

# Lazy-Loaded MCP Tool Usage

1. Check the Lazy MCP Catalog in your context or call `list_mcp_tools`.
2. Before calling an unfamiliar MCP tool, call `inspect_mcp_tool(server, tool_name)` to load its exact JSON input schema.
3. Invoke the tool via `call_mcp_tool(server, tool_name, arguments)`.
4. If an MCP call fails with a validation error, inspect the error and adjust arguments rather than retrying identical inputs.
