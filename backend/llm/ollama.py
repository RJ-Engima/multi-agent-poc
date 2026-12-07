"""Ollama LLM adapter supporting native thinking + tool_calls (e.g., gemma4:12b-mlx)."""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from typing import Any

import httpx

from backend.config import settings
from backend.models import LLMMessage, ToolCall, new_id
from .base import LLMProvider, LLMStreamEvent


_JSON_TOOL_BLOCK_RE = re.compile(
    r"```(?:json)?\s*(\{\s*\"name\"\s*:\s*\"[^\"]+\"[\s\S]*?\})\s*```",
    re.MULTILINE,
)


def _to_ollama_messages(messages: list[LLMMessage]) -> list[dict[str, Any]]:
    """Convert internal LLMMessage objects into Ollama /api/chat payload messages."""
    out: list[dict[str, Any]] = []
    for msg in messages:
        entry: dict[str, Any] = {"role": msg.role, "content": msg.content or ""}
        if msg.role == "assistant" and msg.tool_calls:
            entry["tool_calls"] = [
                {
                    "id": tc.id,
                    "function": {
                        "name": tc.name,
                        "arguments": tc.arguments,
                    },
                }
                for tc in msg.tool_calls
            ]
        if msg.role == "tool":
            if msg.tool_call_id:
                entry["tool_call_id"] = msg.tool_call_id
            if msg.name:
                entry["tool_name"] = msg.name
        out.append(entry)
    return out


def _parse_arguments(raw_args: Any) -> dict[str, Any]:
    if isinstance(raw_args, dict):
        return raw_args
    if isinstance(raw_args, str):
        raw_args = raw_args.strip()
        if not raw_args:
            return {}
        try:
            parsed = json.loads(raw_args)
            return parsed if isinstance(parsed, dict) else {"value": parsed}
        except json.JSONDecodeError:
            return {"_raw": raw_args}
    return {}


def _extract_fallback_tool_calls(text: str, valid_tool_names: set[str]) -> list[ToolCall]:
    """Recover tool calls if a local model emits JSON inside markdown fences instead of native tool_calls."""
    calls: list[ToolCall] = []
    for match in _JSON_TOOL_BLOCK_RE.finditer(text):
        try:
            obj = json.loads(match.group(1))
        except json.JSONDecodeError:
            continue
        name = obj.get("name")
        if isinstance(name, str) and name in valid_tool_names:
            args = _parse_arguments(obj.get("arguments", obj.get("parameters", {})))
            calls.append(ToolCall(id=new_id("call"), name=name, arguments=args))
    return calls


class OllamaProvider(LLMProvider):
    def __init__(
        self,
        base_url: str | None = None,
        default_model: str | None = None,
        timeout_seconds: float = 300.0,
    ) -> None:
        self.base_url = (base_url or settings.ollama_base_url).rstrip("/")
        self.default_model = default_model or settings.default_model
        self.timeout_seconds = timeout_seconds

    async def list_models(self) -> list[dict[str, Any]]:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(f"{self.base_url}/api/tags")
            resp.raise_for_status()
            data = resp.json()
            return data.get("models", [])

    async def stream_chat(
        self,
        messages: list[LLMMessage],
        tools: list[dict[str, Any]] | None = None,
        model: str | None = None,
        think: bool = True,
        temperature: float | None = None,
    ) -> AsyncIterator[LLMStreamEvent]:
        target_model = model or self.default_model
        payload: dict[str, Any] = {
            "model": target_model,
            "messages": _to_ollama_messages(messages),
            "stream": True,
            "think": think,
            "options": {
                "num_predict": 2048,
                "repeat_penalty": 1.08,
                "temperature": 0.3 if temperature is None else temperature,
            },
        }
        if tools:
            payload["tools"] = tools

        valid_tool_names = {
            t["function"]["name"]
            for t in (tools or [])
            if isinstance(t, dict) and isinstance(t.get("function"), dict) and t["function"].get("name")
        }

        emitted_native_tool_calls = False
        collected_text_parts: list[str] = []
        prompt_tokens = 0
        completion_tokens = 0
        cached_tokens = 0
        metrics: dict[str, Any] = {}

        async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
            async with client.stream("POST", f"{self.base_url}/api/chat", json=payload) as resp:
                if resp.status_code >= 400:
                    body = (await resp.aread()).decode("utf-8", errors="replace").strip()
                    raise RuntimeError(f"Ollama HTTP {resp.status_code}: {body[:600]}")
                async for line in resp.aiter_lines():
                    if not line.strip():
                        continue
                    chunk = json.loads(line)
                    msg = chunk.get("message") or {}

                    thinking_delta = msg.get("thinking") or ""
                    if thinking_delta:
                        yield LLMStreamEvent(kind="thinking", text=thinking_delta)

                    content_delta = msg.get("content") or ""
                    if content_delta:
                        collected_text_parts.append(content_delta)
                        yield LLMStreamEvent(kind="text", text=content_delta)

                    raw_tool_calls = msg.get("tool_calls") or []
                    for tc in raw_tool_calls:
                        fn = tc.get("function") or {}
                        name = fn.get("name")
                        if not name:
                            continue
                        emitted_native_tool_calls = True
                        call_id = tc.get("id") or new_id("call")
                        args = _parse_arguments(fn.get("arguments"))
                        yield LLMStreamEvent(
                            kind="tool_call",
                            tool_call=ToolCall(id=call_id, name=name, arguments=args),
                        )

                    if chunk.get("done"):
                        prompt_tokens = int(chunk.get("prompt_eval_count") or 0)
                        completion_tokens = int(chunk.get("eval_count") or 0)
                        cached_tokens = int(chunk.get("prompt_eval_cached_count") or 0)
                        eval_ns = int(chunk.get("eval_duration") or 0)
                        prompt_ns = int(chunk.get("prompt_eval_duration") or 0)
                        load_ns = int(chunk.get("load_duration") or 0)
                        total_ns = int(chunk.get("total_duration") or 0)
                        tps = round(completion_tokens / (eval_ns / 1e9), 2) if eval_ns > 0 and completion_tokens > 0 else 0.0
                        metrics = {
                            "done_reason": chunk.get("done_reason"),
                            "total_duration_ms": round(total_ns / 1e6, 2),
                            "load_duration_ms": round(load_ns / 1e6, 2),
                            "prompt_eval_duration_ms": round(prompt_ns / 1e6, 2),
                            "eval_duration_ms": round(eval_ns / 1e6, 2),
                            "tokens_per_sec": tps,
                            "options": payload.get("options", {}),
                        }

        if not emitted_native_tool_calls and valid_tool_names:
            full_text = "".join(collected_text_parts)
            for recovered in _extract_fallback_tool_calls(full_text, valid_tool_names):
                yield LLMStreamEvent(kind="tool_call", tool_call=recovered)

        yield LLMStreamEvent(
            kind="done",
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            cached_tokens=cached_tokens,
            metrics=metrics,
        )

    async def complete_text(
        self,
        messages: list[LLMMessage],
        model: str | None = None,
        think: bool = False,
    ) -> str:
        target_model = model or self.default_model
        payload: dict[str, Any] = {
            "model": target_model,
            "messages": _to_ollama_messages(messages),
            "stream": False,
            "think": think,
        }
        async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
            resp = await client.post(f"{self.base_url}/api/chat", json=payload)
            if resp.status_code >= 400:
                raise RuntimeError(f"Ollama HTTP {resp.status_code}: {resp.text.strip()[:600]}")
            data = resp.json()
            return (data.get("message") or {}).get("content") or ""
