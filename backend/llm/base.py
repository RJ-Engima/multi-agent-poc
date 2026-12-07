"""Abstract interface for model-agnostic LLM providers."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from typing import Any, Literal
from pydantic import BaseModel, Field

from backend.models import LLMMessage, ToolCall


class LLMStreamEvent(BaseModel):
    kind: Literal["thinking", "text", "tool_call", "done"]
    text: str = ""
    tool_call: ToolCall | None = None
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cached_tokens: int = 0
    metrics: dict[str, Any] = Field(default_factory=dict)


class LLMResponse(BaseModel):
    content: str = ""
    thinking: str = ""
    tool_calls: list[ToolCall] = Field(default_factory=list)
    prompt_tokens: int = 0
    completion_tokens: int = 0
    done_reason: str | None = None


class LLMProvider(ABC):
    """Provider-agnostic chat + tool-calling interface."""

    @abstractmethod
    async def stream_chat(
        self,
        messages: list[LLMMessage],
        tools: list[dict[str, Any]] | None = None,
        model: str | None = None,
        think: bool = True,
        temperature: float | None = None,
    ) -> AsyncIterator[LLMStreamEvent]:
        """Yield incremental thinking, text, tool calls, and final usage."""
        raise NotImplementedError

    @abstractmethod
    async def complete_text(
        self,
        messages: list[LLMMessage],
        model: str | None = None,
        think: bool = False,
    ) -> str:
        """Non-streaming text completion (used for compaction/summarization)."""
        raise NotImplementedError

    @abstractmethod
    async def list_models(self) -> list[dict[str, Any]]:
        """List available models from the provider."""
        raise NotImplementedError
