"""Core AgentActor loop: context building, compaction, streaming LLM, tools, and reactive inbox wakeup."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import time
from typing import Any

from backend.config import settings
from backend.context.builder import ContextBuilder
from backend.context.compaction import Compactor, TranscriptStore
from backend.context.runtime_ctx import RunContext
from backend.llm.base import LLMProvider
from backend.models import ContextSnapshot, LLMMessage, ToolCall, TraceRecord, new_id, utc_now
from backend.tools.registry import ToolRegistry


@dataclass
class InboxMessage:
    source: str
    kind: str  # "user" | "subagent_result" | "agent_message" | "task_finished" | "schedule"
    content: str


class AgentActor:
    """Independent async agent actor (root coordinator or subagent) driven by a reactive inbox."""

    def __init__(
        self,
        run_ctx: RunContext,
        llm: LLMProvider,
        tools: ToolRegistry,
        context_builder: ContextBuilder,
        compactor: Compactor,
        role_prompt: str | None = None,
        parent_id: str | None = None,
        notify_parent: bool = True,
    ) -> None:
        self.run_ctx = run_ctx
        self.llm = llm
        self.tools = tools
        self.context_builder = context_builder
        self.compactor = compactor
        self.role_prompt = role_prompt
        self.parent_id = parent_id
        self.notify_parent = notify_parent

        self.transcript = TranscriptStore(run_ctx.session_dir, run_ctx.agent_id)
        self.messages: list[LLMMessage] = self._restore_messages()
        self.inbox: asyncio.Queue[InboxMessage] = asyncio.Queue()
        self.last_snapshot: ContextSnapshot | None = None
        self.stopped = False
        self._task: asyncio.Task[None] | None = None
        self.completion_future: asyncio.Future[str] | None = None
        self.is_processing = False

    def _restore_messages(self) -> list[LLMMessage]:
        records = self.transcript.read_tier("full", limit=120)
        restored: list[LLMMessage] = []
        for rec in records:
            try:
                restored.append(LLMMessage.model_validate(rec))
            except Exception:
                continue
        return restored

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._run_loop(), name=f"actor-{self.run_ctx.agent_id}")

    async def stop(self) -> None:
        self.stopped = True
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    async def enqueue(self, msg: InboxMessage) -> None:
        await self.inbox.put(msg)

    async def _run_loop(self) -> None:
        while not self.stopped:
            try:
                msg = await self.inbox.get()
            except asyncio.CancelledError:
                break

            self.is_processing = True
            turn_failed = False
            try:
                await self._handle_inbox_message(msg)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                turn_failed = True
                await self.run_ctx.event_bus.emit(
                    "agent_error",
                    {"error": f"{type(exc).__name__}: {exc}"},
                    agent_id=self.run_ctx.agent_id,
                )
                if self.parent_id:
                    await self.run_ctx.orchestrator.notify_subagent_finished(
                        self.run_ctx.session_id,
                        self.run_ctx.agent_id,
                        self.parent_id,
                        f"Subagent failed: {type(exc).__name__}: {exc}",
                        failed=True,
                        notify_parent=self.notify_parent,
                    )
                    if self.completion_future and not self.completion_future.done():
                        self.completion_future.set_result(f"Subagent failed: {type(exc).__name__}: {exc}")
            finally:
                self.is_processing = False
                await self.run_ctx.orchestrator.refresh_coordinator_status(
                    self.run_ctx.session_id,
                    failed=turn_failed and self.parent_id is None,
                )

    async def _handle_inbox_message(self, msg: InboxMessage) -> None:
        session = self.run_ctx.orchestrator.get_session(self.run_ctx.session_id)
        if self.run_ctx.agent_id == "coordinator":
            session.status = "working"
            session.updated_at = utc_now()
            self.run_ctx.orchestrator.save_session(session)
            await self.run_ctx.event_bus.emit("status_changed", {"status": "working"}, agent_id="coordinator")

        # Cancel matching TimerCondition timers when an external message wakes this agent
        if msg.kind in {"subagent_result", "agent_message", "task_finished"}:
            await self.run_ctx.orchestrator.cancel_matching_timers(
                self.run_ctx.session_id,
                self.run_ctx.agent_id,
                msg.source,
            )

        if msg.kind == "user":
            user_content = msg.content
        else:
            user_content = f"[{msg.kind.upper()} from {msg.source}]\n{msg.content}"

        user_msg = LLMMessage(role="user", content=user_content, meta={"source": msg.source, "kind": msg.kind})
        self.messages.append(user_msg)
        self.transcript.append(user_msg)

        if msg.kind != "user":
            await self.run_ctx.event_bus.emit(
                "wakeup_received",
                {"source": msg.source, "kind": msg.kind, "preview": msg.content[:240]},
                agent_id=self.run_ctx.agent_id,
            )

        await self.run_ctx.orchestrator.record_trace(
            TraceRecord(
                session_id=self.run_ctx.session_id,
                agent_id=self.run_ctx.agent_id,
                category="wakeup",
                name=f"inbox.{msg.kind}",
                model=self.run_ctx.model,
                request={"source": msg.source, "kind": msg.kind, "content": msg.content[:2000]},
            )
        )

        final_text = await self._execute_turns()

        if self.parent_id:
            await self.run_ctx.orchestrator.notify_subagent_finished(
                self.run_ctx.session_id,
                self.run_ctx.agent_id,
                self.parent_id,
                final_text,
                failed=False,
                notify_parent=self.notify_parent,
            )
            if self.completion_future and not self.completion_future.done():
                self.completion_future.set_result(final_text)

    async def _execute_turns(self) -> str:
        final_output = ""
        sub_types = self.run_ctx.orchestrator.get_subagent_types(self.run_ctx.session_id)

        for turn in range(1, settings.max_agent_turns + 1):
            session = self.run_ctx.orchestrator.get_session(self.run_ctx.session_id)
            ctx_started = utc_now()
            ctx_t0 = time.perf_counter()
            system_prompt, snapshot = self.context_builder.build(
                run_ctx=self.run_ctx,
                session=session,
                messages=self.messages,
                agent_role_prompt=self.role_prompt,
                subagent_types=sub_types,
            )
            ctx_duration_ms = round((time.perf_counter() - ctx_t0) * 1000.0, 2)

            # Check automatic context compaction before sending to LLM
            comp_started = utc_now()
            comp_t0 = time.perf_counter()
            before_comp_count = len(self.messages)
            self.messages, did_compact, summary = await self.compactor.maybe_compact(
                self.messages,
                system_prompt,
                session,
                model=self.run_ctx.model,
            )
            comp_duration_ms = round((time.perf_counter() - comp_t0) * 1000.0, 2)
            if did_compact:
                self.run_ctx.orchestrator.save_session(session)
                system_prompt, snapshot = self.context_builder.build(
                    run_ctx=self.run_ctx,
                    session=session,
                    messages=self.messages,
                    agent_role_prompt=self.role_prompt,
                    subagent_types=sub_types,
                )
                await self.run_ctx.event_bus.emit(
                    "context_compacted",
                    {"compaction_count": session.compaction_count, "summary": summary},
                    agent_id=self.run_ctx.agent_id,
                )
                await self.run_ctx.orchestrator.record_trace(
                    TraceRecord(
                        session_id=self.run_ctx.session_id,
                        agent_id=self.run_ctx.agent_id,
                        category="compaction",
                        name=f"auto.compaction:t{turn}",
                        started_at=comp_started,
                        ended_at=utc_now(),
                        duration_ms=comp_duration_ms,
                        model=self.run_ctx.model,
                        turn=turn,
                        request={"message_count_before": before_comp_count},
                        response={
                            "message_count_after": len(self.messages),
                            "compaction_count": session.compaction_count,
                            "summary": summary,
                        },
                    )
                )

            await self.run_ctx.orchestrator.record_trace(
                TraceRecord(
                    session_id=self.run_ctx.session_id,
                    agent_id=self.run_ctx.agent_id,
                    category="context",
                    name=f"context.build:t{turn}",
                    started_at=ctx_started,
                    ended_at=utc_now(),
                    duration_ms=ctx_duration_ms,
                    model=self.run_ctx.model,
                    turn=turn,
                    estimated_context_tokens=snapshot.estimated_tokens,
                    budget_tokens=snapshot.budget_tokens,
                    request={
                        "message_count": len(self.messages),
                        "compaction_count": snapshot.compaction_count,
                    },
                    response={
                        "layer_chars": {k: len(v) for k, v in snapshot.layers.items()},
                        "system_prompt_preview": system_prompt[:2500],
                    },
                    metadata={
                        "skills_indexed": snapshot.skills_indexed,
                        "rules_loaded": snapshot.rules_loaded,
                        "mcp_tools_indexed": snapshot.mcp_tools_indexed,
                        "mcp_tools_loaded": snapshot.mcp_tools_loaded,
                    },
                )
            )

            self.last_snapshot = snapshot
            await self.run_ctx.event_bus.emit(
                "context_snapshot",
                {
                    "estimated_tokens": snapshot.estimated_tokens,
                    "budget_tokens": snapshot.budget_tokens,
                    "compaction_count": snapshot.compaction_count,
                    "skills_indexed": snapshot.skills_indexed,
                    "mcp_tools_indexed": snapshot.mcp_tools_indexed,
                    "mcp_tools_loaded": snapshot.mcp_tools_loaded,
                },
                agent_id=self.run_ctx.agent_id,
            )

            turn_msg_id = new_id("msg")
            await self.run_ctx.event_bus.emit(
                "assistant_start",
                {"message_id": turn_msg_id, "turn": turn, "model": self.run_ctx.model},
                agent_id=self.run_ctx.agent_id,
            )

            llm_messages = [LLMMessage(role="system", content=system_prompt), *self.messages]
            if (
                session.steps or session.subagents or session.schedules
            ) and llm_messages[-1].role in {"user", "tool"}:
                live_note = snapshot.layers.get("live_state", "")
                if live_note:
                    last_m = llm_messages[-1]
                    llm_messages[-1] = last_m.model_copy(
                        update={"content": f"{last_m.content}\n\n[Current Execution State]\n{live_note}"}
                    )
            ollama_tools = self.tools.to_ollama_tools(self.run_ctx)

            thinking_parts: list[str] = []
            text_parts: list[str] = []
            tool_calls: list[ToolCall] = []
            prompt_tokens = 0
            completion_tokens = 0
            cached_tokens = 0
            llm_metrics: dict[str, Any] = {}
            retried_without_thinking = False
            llm_started = utc_now()
            llm_t0 = time.perf_counter()

            try:
                async for ev in self.llm.stream_chat(
                    messages=llm_messages,
                    tools=ollama_tools,
                    model=self.run_ctx.model,
                    think=session.deep_thinking,
                ):
                    if ev.kind == "thinking":
                        thinking_parts.append(ev.text)
                        await self.run_ctx.event_bus.emit(
                            "thinking_delta",
                            {"message_id": turn_msg_id, "delta": ev.text},
                            agent_id=self.run_ctx.agent_id,
                        )
                    elif ev.kind == "text":
                        text_parts.append(ev.text)
                        await self.run_ctx.event_bus.emit(
                            "text_delta",
                            {"message_id": turn_msg_id, "delta": ev.text},
                            agent_id=self.run_ctx.agent_id,
                        )
                    elif ev.kind == "tool_call" and ev.tool_call is not None:
                        tool_calls.append(ev.tool_call)
                    elif ev.kind == "done":
                        prompt_tokens = ev.prompt_tokens
                        completion_tokens = ev.completion_tokens
                        cached_tokens = ev.cached_tokens
                        llm_metrics = dict(ev.metrics or {})

                # Fallback: if a local thinking model exhausted tokens inside thought tags without emitting text/tools, retry turn once with think=False
                if not text_parts and not tool_calls and completion_tokens > 0:
                    retried_without_thinking = True
                    async for ev in self.llm.stream_chat(
                        messages=llm_messages,
                        tools=ollama_tools,
                        model=self.run_ctx.model,
                        think=False,
                    ):
                        if ev.kind == "text":
                            text_parts.append(ev.text)
                            await self.run_ctx.event_bus.emit(
                                "text_delta",
                                {"message_id": turn_msg_id, "delta": ev.text},
                                agent_id=self.run_ctx.agent_id,
                            )
                        elif ev.kind == "tool_call" and ev.tool_call is not None:
                            tool_calls.append(ev.tool_call)
                        elif ev.kind == "done":
                            prompt_tokens += ev.prompt_tokens
                            completion_tokens += ev.completion_tokens
                            cached_tokens += ev.cached_tokens
                            if ev.metrics:
                                llm_metrics = dict(ev.metrics)
            except Exception as exc:
                err_duration_ms = round((time.perf_counter() - llm_t0) * 1000.0, 2)
                await self.run_ctx.orchestrator.record_trace(
                    TraceRecord(
                        session_id=self.run_ctx.session_id,
                        agent_id=self.run_ctx.agent_id,
                        category="llm",
                        name=f"llm.chat:t{turn}",
                        status="error",
                        started_at=llm_started,
                        ended_at=utc_now(),
                        duration_ms=err_duration_ms,
                        model=self.run_ctx.model,
                        turn=turn,
                        estimated_context_tokens=snapshot.estimated_tokens,
                        budget_tokens=snapshot.budget_tokens,
                        request={
                            "model": self.run_ctx.model,
                            "think": session.deep_thinking,
                            "message_count": len(llm_messages),
                            "tool_names": [t.get("function", {}).get("name") for t in ollama_tools],
                        },
                        response={"error": f"{type(exc).__name__}: {exc}"},
                    )
                )
                raise

            llm_duration_ms = round((time.perf_counter() - llm_t0) * 1000.0, 2)
            thinking_full = "".join(thinking_parts)
            text_full = "".join(text_parts)
            final_output = text_full

            assistant_msg = LLMMessage(
                role="assistant",
                content=text_full,
                thinking=thinking_full or None,
                tool_calls=tool_calls,
                meta={"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens},
            )
            self.messages.append(assistant_msg)
            self.transcript.append(assistant_msg)

            await self.run_ctx.event_bus.emit(
                "assistant_done",
                {
                    "message_id": turn_msg_id,
                    "content": text_full,
                    "thinking": thinking_full,
                    "tool_calls": [tc.model_dump() for tc in tool_calls],
                    "prompt_tokens": prompt_tokens,
                    "completion_tokens": completion_tokens,
                },
                agent_id=self.run_ctx.agent_id,
            )

            await self.run_ctx.orchestrator.record_trace(
                TraceRecord(
                    session_id=self.run_ctx.session_id,
                    agent_id=self.run_ctx.agent_id,
                    category="llm",
                    name=f"llm.chat:t{turn}",
                    started_at=llm_started,
                    ended_at=utc_now(),
                    duration_ms=llm_duration_ms,
                    model=self.run_ctx.model,
                    turn=turn,
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    cached_tokens=cached_tokens,
                    tokens_per_sec=llm_metrics.get("tokens_per_sec"),
                    load_duration_ms=llm_metrics.get("load_duration_ms"),
                    prompt_eval_duration_ms=llm_metrics.get("prompt_eval_duration_ms"),
                    eval_duration_ms=llm_metrics.get("eval_duration_ms"),
                    estimated_context_tokens=snapshot.estimated_tokens,
                    budget_tokens=snapshot.budget_tokens,
                    request={
                        "model": self.run_ctx.model,
                        "think": session.deep_thinking,
                        "message_count": len(llm_messages),
                        "tool_names": [t.get("function", {}).get("name") for t in ollama_tools],
                        "options": llm_metrics.get("options", {}),
                        "messages": [
                            {
                                "role": m.role,
                                "chars": len(m.content),
                                "name": m.name,
                                "tool_call_id": m.tool_call_id,
                                "content": m.content[:3000],
                            }
                            for m in llm_messages
                        ],
                    },
                    response={
                        "message_id": turn_msg_id,
                        "content": text_full[:6000],
                        "thinking": thinking_full[:4000],
                        "tool_calls": [tc.model_dump() for tc in tool_calls],
                        "done_reason": llm_metrics.get("done_reason"),
                        "retried_without_thinking": retried_without_thinking,
                    },
                )
            )

            if not tool_calls:
                break

            # Execute tool calls sequentially (preserving order & approval flow)
            for tc in tool_calls:
                await self.run_ctx.event_bus.emit(
                    "tool_started",
                    {"call_id": tc.id, "name": tc.name, "arguments": tc.arguments},
                    agent_id=self.run_ctx.agent_id,
                )
                tool_started = utc_now()
                tool_t0 = time.perf_counter()
                result_text, is_error = await self.tools.execute(self.run_ctx, tc)
                tool_duration_ms = round((time.perf_counter() - tool_t0) * 1000.0, 2)
                tool_msg = LLMMessage(
                    role="tool",
                    content=result_text,
                    tool_call_id=tc.id,
                    name=tc.name,
                    meta={"is_error": is_error},
                )
                self.messages.append(tool_msg)
                self.transcript.append(tool_msg)

                await self.run_ctx.event_bus.emit(
                    "tool_finished",
                    {
                        "call_id": tc.id,
                        "name": tc.name,
                        "output": result_text,
                        "is_error": is_error,
                    },
                    agent_id=self.run_ctx.agent_id,
                )
                await self.run_ctx.orchestrator.record_trace(
                    TraceRecord(
                        session_id=self.run_ctx.session_id,
                        agent_id=self.run_ctx.agent_id,
                        category="tool",
                        name=f"tool.{tc.name}",
                        status="error" if is_error else "ok",
                        started_at=tool_started,
                        ended_at=utc_now(),
                        duration_ms=tool_duration_ms,
                        model=self.run_ctx.model,
                        turn=turn,
                        request={
                            "call_id": tc.id,
                            "tool": tc.name,
                            "arguments": tc.arguments,
                        },
                        response={
                            "output": result_text[:8000],
                            "output_chars": len(result_text),
                            "is_error": is_error,
                        },
                    )
                )

        return final_output
