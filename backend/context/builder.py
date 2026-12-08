"""Layered ContextBuilder mirroring Antigravity's dynamic system prompt assembly."""

from __future__ import annotations

from datetime import datetime
import platform
from typing import Any

from backend.config import settings
from backend.context.compaction import estimate_messages_tokens
from backend.context.runtime_ctx import RunContext
from backend.context.skills import discover_rules, discover_skills
from backend.mcp.manager import mcp_tool_call_name
from backend.models import ContextSnapshot, LLMMessage, SessionState


class ContextBuilder:
    """Assembles the layered system context for root coordinator and subagent actors."""

    def build(
        self,
        run_ctx: RunContext,
        session: SessionState,
        messages: list[LLMMessage],
        agent_role_prompt: str | None = None,
        subagent_types: dict[str, Any] | None = None,
    ) -> tuple[str, ContextSnapshot]:
        skills = discover_skills(run_ctx.workspace_path)
        rules = discover_rules(run_ctx.workspace_path)
        mcp_servers = run_ctx.mcp_manager.list_servers()
        mcp_tools = run_ctx.mcp_manager.list_tool_summaries()
        loaded_mcp_count = run_ctx.mcp_manager.loaded_schema_count()

        layers: dict[str, str] = {}

        # Layer 1: Identity & Universal Task Behavior
        layers["identity_and_policy"] = (
            "You are Nexus, an autonomous general-purpose AI assistant capable of handling any task "
            "(research, analysis, planning, writing, automation, data processing, web lookup, file work, "
            "and software engineering) end to end.\n"
            "Core operating rules:\n"
            "1. Act autonomously when the task is clear; use tools directly to verify facts instead of guessing.\n"
            "2. Never fabricate file paths, command outputs, web search results, or tool results.\n"
            "3. For multi-step tasks (3+ steps), maintain a live checklist with `update_steps` and status with `update_focus`. "
            "Replace old steps when starting a new unrelated user task, and mark completed steps `done` via `update_steps` before giving your final response.\n"
            "4. For substantial reports, plans, or deliverables, save an artifact with `write_file` (setting `is_artifact: true`) "
            "and summarize key conclusions rather than dumping huge raw output.\n"
            "5. If requirements are genuinely ambiguous and materially affect the outcome, use `ask_question` rather than guessing.\n"
            "6. Keep tool calls focused; read files in targeted line ranges when possible."
        )

        # Layer 2: Role & Permissions
        if agent_role_prompt:
            layers["role"] = (
                f"## Agent Role ({run_ctx.agent_id})\n"
                f"{agent_role_prompt}\n"
                f"Capabilities: write_tools={run_ctx.enable_write_tools}, "
                f"mcp_tools={run_ctx.enable_mcp_tools}, subagent_tools={run_ctx.enable_subagent_tools}.\n"
                "When your assigned task finishes, summarize your verified findings and cite file/artifact paths."
            )
        else:
            types_block = ""
            if subagent_types:
                lines = [f"- `{name}`: {t.description}" for name, t in subagent_types.items()]
                types_block = "\nAvailable subagent types:\n" + "\n".join(lines)
            layers["role"] = (
                "## Coordinator Role\n"
                "You are the root coordinator. You can solve tasks directly or delegate independent, parallel, "
                "or specialized subtasks to subagents (`invoke_subagent`) and code-driven fan-outs (`run_workflow`).\n"
                "Subagents run asynchronously in the background and wake you automatically via `send_message` when finished—never poll in a loop."
                + types_block
            )

        # Layer 3: Environment Snapshot (keep date-level stability for LLM KV-cache reuse)
        today_local = datetime.now().astimezone().strftime("%Y-%m-%d %Z")
        layers["environment"] = (
            "## Environment\n"
            f"- OS: {platform.system()} {platform.release()} ({platform.machine()})\n"
            f"- Local Date: {today_local}\n"
            f"- Workspace Root: {run_ctx.workspace_path}\n"
            f"- Artifacts Directory: {run_ctx.artifacts_dir}\n"
            f"- Scratch Directory: {run_ctx.scratch_dir}\n"
            f"- Approval Mode: {session.approval_mode}"
        )

        # Layer 4: Persistent Rules
        if rules:
            rule_parts = [f"### Rule: {r.name}\n{r.content}" for r in rules]
            layers["rules"] = "## Workspace Rules\n" + "\n\n".join(rule_parts)

        # Layer 5: Progressive-Disclosure Skills Index
        if skills:
            skill_lines = [
                f"- **{s.name}** (`{s.path}`): {s.description}"
                for s in skills
            ]
            layers["skills"] = (
                "## Available Skills (Progressive Disclosure)\n"
                "If a skill matches the user's task, call `read_file` on its `SKILL.md` path before executing.\n"
                + "\n".join(skill_lines)
            )

        # Layer 6: Lazy MCP Catalog
        if run_ctx.enable_mcp_tools and (mcp_servers or mcp_tools):
            srv_lines = [
                f"- `{s.name}` ({s.transport}, {'enabled' if s.enabled else 'disabled'})"
                for s in mcp_servers
            ]
            tool_lines = [
                f"- `{t.server}.{t.name}` (schema_loaded={t.eager}"
                + (f", model function=`{mcp_tool_call_name(t.server, t.name)}`" if t.eager else "")
                + f"): {t.description[:120]}"
                for t in mcp_tools[:40]
            ]
            layers["mcp"] = (
                "## MCP Servers & Lazy Tool Catalog\n"
                "Full MCP parameter schemas are lazy-loaded to save context. "
                "Call `inspect_mcp_tool(server, tool_name)` to load a tool's actual input schema. "
                "Loaded tools appear as native model functions with their exact MCP input schema; "
                "call that function directly with the schema's top-level arguments. "
                "Do not wrap arguments in `call_mcp_tool` or invent parameter wrappers.\n"
                "Servers:\n" + ("\n".join(srv_lines) or "- (none)") + "\n"
                "Discovered Tools:\n" + ("\n".join(tool_lines) or "- (none connected yet)")
            )

        # Layer 7: Live Execution State
        state_lines: list[str] = [f"- Current Focus: {session.focus}"]
        if session.steps:
            state_lines.append("- Steps Checklist:")
            for s in session.steps:
                state_lines.append(f"  - [{s.status}] {s.title}")
        if session.subagents:
            state_lines.append("- Subagents:")
            for sub in session.subagents[-12:]:
                state_lines.append(f"  - `{sub.id}` ({sub.role}, {sub.status}): {sub.focus}")
        if session.background_tasks:
            running_tasks = [t for t in session.background_tasks if t.status == "running"]
            if running_tasks:
                state_lines.append("- Running Background Tasks:")
                for t in running_tasks:
                    state_lines.append(f"  - `{t.id}`: `{t.command}`")
        if session.schedules:
            active_scheds = [s for s in session.schedules if s.status == "active"]
            if active_scheds:
                state_lines.append("- Active Schedules:")
                for sc in active_scheds:
                    state_lines.append(f"  - `{sc.id}` ({sc.kind}): {sc.prompt[:80]}")
        if session.artifacts:
            state_lines.append("- Artifacts:")
            for art in session.artifacts[-10:]:
                state_lines.append(f"  - `{art.name}` ({art.path})")

        layers["live_state"] = "## Live Execution State\n" + "\n".join(state_lines)

        # Keep system_prompt stable across turns (Layers 1-6) for LLM KV-cache reuse;
        # live_state is still captured in ContextSnapshot and appended transiently per turn.
        static_layers = [v for k, v in layers.items() if k != "live_state"]
        system_prompt = "\n\n".join(static_layers)
        est_tokens = estimate_messages_tokens(messages, system_prompt)

        snapshot = ContextSnapshot(
            agent_id=run_ctx.agent_id,
            model=run_ctx.model,
            system_prompt=system_prompt,
            layers=layers,
            estimated_tokens=est_tokens,
            budget_tokens=settings.context_budget_tokens,
            compaction_count=session.compaction_count,
            last_compaction_summary=session.last_compaction_summary,
            skills_indexed=len(skills),
            rules_loaded=len(rules),
            mcp_tools_indexed=len(mcp_tools),
            mcp_tools_loaded=loaded_mcp_count,
        )
        return system_prompt, snapshot
