"""Local runtime context (RunContextWrapper equivalent) invisible to the LLM."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from backend.mcp.manager import MCPManager
    from backend.runtime.approvals import ApprovalManager
    from backend.runtime.event_bus import EventBus
    from backend.runtime.orchestrator import AgentOrchestrator


@dataclass
class RunContext:
    """Carries local runtime handles and permissions without leaking them into LLM prompts."""

    session_id: str
    agent_id: str
    workspace_path: Path
    session_dir: Path
    artifacts_dir: Path
    scratch_dir: Path
    orchestrator: AgentOrchestrator
    event_bus: EventBus
    approvals: ApprovalManager
    mcp_manager: MCPManager
    enable_write_tools: bool = True
    enable_mcp_tools: bool = True
    enable_subagent_tools: bool = True
    model: str = "gemma4:12b-mlx"
    metadata: dict[str, Any] = field(default_factory=dict)

    def resolve_path(self, raw_path: str) -> Path:
        p = Path(raw_path).expanduser()
        if not p.is_absolute():
            p = self.workspace_path / p
        return p.resolve()
