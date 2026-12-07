"""Shared Pydantic data models for agents, tools, context, events, and persistence."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal
import uuid

from pydantic import BaseModel, Field


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


class ToolCall(BaseModel):
    id: str = Field(default_factory=lambda: new_id("call"))
    name: str
    arguments: dict[str, Any] = Field(default_factory=dict)


class LLMMessage(BaseModel):
    role: Literal["system", "user", "assistant", "tool"]
    content: str = ""
    thinking: str | None = None
    tool_calls: list[ToolCall] = Field(default_factory=list)
    tool_call_id: str | None = None
    name: str | None = None
    timestamp: str = Field(default_factory=utc_now)
    pinned: bool = False
    meta: dict[str, Any] = Field(default_factory=dict)


class StepItem(BaseModel):
    title: str
    status: Literal["pending", "in_progress", "done", "skipped", "failed"] = "pending"


class ArtifactMeta(BaseModel):
    id: str = Field(default_factory=lambda: new_id("art"))
    name: str
    path: str
    summary: str
    user_facing: bool = True
    request_feedback: bool = False
    updated_at: str = Field(default_factory=utc_now)


class SubagentTypeDef(BaseModel):
    name: str
    description: str
    system_prompt: str
    enable_write_tools: bool = False
    enable_mcp_tools: bool = False
    enable_subagent_tools: bool = False
    is_builtin: bool = False


class SubagentRecord(BaseModel):
    id: str = Field(default_factory=lambda: new_id("sub"))
    parent_id: str = "coordinator"
    type_name: str
    role: str
    model: str
    workspace_mode: Literal["inherit", "branch", "share"] = "inherit"
    workspace_path: str
    status: Literal["working", "waiting", "done", "failed", "killed"] = "working"
    focus: str = "Starting task"
    created_at: str = Field(default_factory=utc_now)
    updated_at: str = Field(default_factory=utc_now)
    last_summary: str | None = None


class BackgroundTaskRecord(BaseModel):
    id: str = Field(default_factory=lambda: new_id("task"))
    command: str
    owner_agent_id: str = "coordinator"
    status: Literal["running", "completed", "failed", "killed"] = "running"
    exit_code: int | None = None
    pid: int | None = None
    log_path: str
    started_at: str = Field(default_factory=utc_now)
    finished_at: str | None = None


class ScheduleRecord(BaseModel):
    id: str = Field(default_factory=lambda: new_id("sched"))
    owner_agent_id: str = "coordinator"
    kind: Literal["timer", "cron"]
    duration_seconds: int | None = None
    cron_expression: str | None = None
    prompt: str
    timer_condition: str = "never"
    is_daemon: bool = False
    max_iterations: int | None = None
    iterations: int = 0
    status: Literal["active", "triggered", "cancelled", "completed"] = "active"
    next_run_at: str | None = None
    created_at: str = Field(default_factory=utc_now)


class ApprovalRequest(BaseModel):
    id: str = Field(default_factory=lambda: new_id("appr"))
    agent_id: str
    tool_name: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    reason: str
    status: Literal["pending", "approved", "denied"] = "pending"
    created_at: str = Field(default_factory=utc_now)


class QuestionOption(BaseModel):
    question: str
    options: list[str]
    is_multi_select: bool = False


class QuestionRequest(BaseModel):
    id: str = Field(default_factory=lambda: new_id("q"))
    agent_id: str
    questions: list[QuestionOption]
    status: Literal["pending", "answered"] = "pending"
    answers: dict[str, Any] | None = None
    created_at: str = Field(default_factory=utc_now)


class SkillInfo(BaseModel):
    name: str
    description: str
    path: str
    source: Literal["builtin", "workspace", "user"] = "builtin"


class RuleInfo(BaseModel):
    name: str
    path: str
    description: str = ""
    globs: list[str] = Field(default_factory=list)
    always_apply: bool = True
    content: str = ""


class MCPServerConfig(BaseModel):
    name: str
    transport: Literal["stdio", "http"] = "stdio"
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    url: str | None = None
    enabled: bool = True


class MCPToolSummary(BaseModel):
    server: str
    name: str
    description: str = ""
    eager: bool = False


class ContextSnapshot(BaseModel):
    agent_id: str
    model: str
    system_prompt: str
    layers: dict[str, str] = Field(default_factory=dict)
    estimated_tokens: int
    budget_tokens: int
    compaction_count: int = 0
    last_compaction_summary: str | None = None
    skills_indexed: int = 0
    rules_loaded: int = 0
    mcp_tools_indexed: int = 0
    mcp_tools_loaded: int = 0
    timestamp: str = Field(default_factory=utc_now)


class TraceRecord(BaseModel):
    id: str = Field(default_factory=lambda: new_id("trc"))
    session_id: str
    agent_id: str = "coordinator"
    category: Literal["llm", "context", "tool", "subagent", "compaction", "wakeup", "schedule", "system"]
    name: str
    status: Literal["ok", "error", "running"] = "ok"
    started_at: str = Field(default_factory=utc_now)
    ended_at: str = Field(default_factory=utc_now)
    duration_ms: float = 0.0
    model: str | None = None
    turn: int | None = None
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    cached_tokens: int | None = None
    tokens_per_sec: float | None = None
    load_duration_ms: float | None = None
    prompt_eval_duration_ms: float | None = None
    eval_duration_ms: float | None = None
    estimated_context_tokens: int | None = None
    budget_tokens: int | None = None
    request: dict[str, Any] = Field(default_factory=dict)
    response: dict[str, Any] = Field(default_factory=dict)
    metadata: dict[str, Any] = Field(default_factory=dict)


class SessionEvent(BaseModel):
    id: str = Field(default_factory=lambda: new_id("evt"))
    session_id: str
    agent_id: str = "coordinator"
    type: str
    payload: dict[str, Any] = Field(default_factory=dict)
    timestamp: str = Field(default_factory=utc_now)


class SessionState(BaseModel):
    id: str = Field(default_factory=lambda: new_id("sess"))
    title: str = "New Task"
    workspace_path: str
    model: str
    approval_mode: Literal["auto", "balanced", "strict"] = "balanced"
    deep_thinking: bool = False
    focus: str = "Ready"
    steps: list[StepItem] = Field(default_factory=list)
    status: Literal["idle", "working", "waiting", "error"] = "idle"
    artifacts: list[ArtifactMeta] = Field(default_factory=list)
    subagents: list[SubagentRecord] = Field(default_factory=list)
    background_tasks: list[BackgroundTaskRecord] = Field(default_factory=list)
    schedules: list[ScheduleRecord] = Field(default_factory=list)
    pending_approvals: list[ApprovalRequest] = Field(default_factory=list)
    pending_questions: list[QuestionRequest] = Field(default_factory=list)
    compaction_count: int = 0
    last_compaction_summary: str | None = None
    created_at: str = Field(default_factory=utc_now)
    updated_at: str = Field(default_factory=utc_now)
