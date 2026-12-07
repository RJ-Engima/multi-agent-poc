"""Core runtime configuration for the Antigravity-style agent harness."""

from __future__ import annotations

import os
from pathlib import Path
from pydantic import BaseModel, Field


PROJECT_ROOT = Path(__file__).resolve().parent.parent


class Settings(BaseModel):
    ollama_base_url: str = Field(
        default_factory=lambda: os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
    )
    default_model: str = Field(
        default_factory=lambda: os.getenv("DEFAULT_MODEL", "gemma4:12b-mlx")
    )
    host: str = Field(default_factory=lambda: os.getenv("HOST", "127.0.0.1"))
    port: int = Field(default_factory=lambda: int(os.getenv("PORT", "8765")))

    # Context & compaction tuning
    context_budget_tokens: int = Field(
        default_factory=lambda: int(os.getenv("CONTEXT_BUDGET_TOKENS", "32768"))
    )
    compaction_threshold_ratio: float = Field(
        default_factory=lambda: float(os.getenv("COMPACTION_THRESHOLD_RATIO", "0.72"))
    )
    max_tool_output_chars: int = 16_000
    max_agent_turns: int = 30

    # Approval mode: "auto" | "balanced" | "strict"
    default_approval_mode: str = Field(
        default_factory=lambda: os.getenv("DEFAULT_APPROVAL_MODE", "balanced")
    )

    # Paths
    builtin_skills_dir: Path = PROJECT_ROOT / "skills"
    runtime_data_dir: Path = PROJECT_ROOT / ".runtime_data"
    default_workspace_dir: Path = PROJECT_ROOT / "workspace"


settings = Settings()
settings.runtime_data_dir.mkdir(parents=True, exist_ok=True)
settings.default_workspace_dir.mkdir(parents=True, exist_ok=True)
