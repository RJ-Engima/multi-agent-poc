---
name: p6-eppm
description: Query and analyze Oracle Primavera P6 EPPM projects, activities, baselines, calendars, float, DCMA schedule health, EVM cost metrics, and driving-path delay forensics via the p6-mcp server.
---

# Primavera P6 EPPM MCP Workflow

Use this skill whenever the user asks about Primavera P6 EPPM schedules, projects, WBS, activities, resources, baselines, EVM/cost metrics, schedule health/DCMA quality, float, delays, or what-if simulations.

## Strict Rules

1. **Discover and inspect MCP schemas lazily (inspect ONCE, then execute via `call_mcp_tool`):**
   - Call `list_mcp_tools(server="p6-mcp")` if needed.
   - Call `inspect_mcp_tool(server="p6-mcp", tool_name="<name>")` **at most once** per tool. Never repeat `inspect_mcp_tool` on a tool whose schema was already loaded.
   - Invoke the MCP tool using `call_mcp_tool(server="p6-mcp", tool_name="<name>", arguments={...})` (for example: `call_mcp_tool(server="p6-mcp", tool_name="p6_execute_read", arguments={"operation_id": "getProject"})`).
2. **Never guess endpoints, field names, or filter syntax:**
   - First call `p6_discover_operations` (e.g. `query="activities baseline float"`, `http_method="GET"`) to locate the exact registered `operation_id`.
   - Then call `p6_get_operation_schema(operation_id=...)` to read exact query parameters (`Fields`, `Filter`, `OrderBy`) and `learned_fields` before calling `p6_execute_read`.
3. **Always compute math via Python analytics tools — never perform manual CPM or EVM arithmetic:**
   - `p6_execute_read` automatically attaches `computed_analytics` when applicable.
   - For deeper diagnostics, call `p6_compute_analytics`, `p6_schedule_forensics` (e.g. driving paths *"Why is activity X delayed?"*, calendar exceptions, transitive link checks), or `p6_cpm_whatif` (slip shocks and PERT risk percentiles).
   - Cite exact returned numbers, dates, and operation IDs directly; never invent missing fields.
4. **Account Lockout & Auth Safety:**
   - P6 EPPM locks accounts after 5 failed logins (`LOCK_AFTER = 5`). If `p6_execute_read` reports a `401`/`403`/lockout warning or missing session configuration, stop immediately and ask the user to verify `.env` credentials in `primavera-ai-poc` rather than retrying repeatedly.
5. **Multi-Agent P6 Audits:**
   - For broad portfolio or schedule audits, you may spawn parallel subagents focused on (a) Schedule Health & Float Forensics and (b) EVM & Cost Variance, then synthesize their verified `p6-mcp` findings into a Markdown artifact.
