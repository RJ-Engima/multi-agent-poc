"""Per-session event bus for streaming real-time agent/subagent updates over WebSockets."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from backend.models import SessionEvent


_TRANSIENT_EVENTS = {"text_delta", "thinking_delta"}


class EventBus:
    def __init__(self, session_id: str, session_dir: Path) -> None:
        self.session_id = session_id
        self.events_path = session_dir / "events.jsonl"
        self.events_path.parent.mkdir(parents=True, exist_ok=True)
        self._subscribers: set[asyncio.Queue[SessionEvent]] = set()
        self._history: list[SessionEvent] = []
        self._inflight: dict[str, dict[str, Any]] = {}
        self._load_existing()

    def _load_existing(self) -> None:
        if not self.events_path.exists():
            return
        for line in self.events_path.read_text(encoding="utf-8").splitlines()[-2000:]:
            if not line.strip():
                continue
            try:
                evt = SessionEvent.model_validate_json(line)
                if evt.type not in _TRANSIENT_EVENTS:
                    self._history.append(evt)
            except Exception:
                continue

    def subscribe(self) -> asyncio.Queue[SessionEvent]:
        q: asyncio.Queue[SessionEvent] = asyncio.Queue(maxsize=500)
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[SessionEvent]) -> None:
        self._subscribers.discard(q)

    def history(self, limit: int = 1000) -> list[SessionEvent]:
        items = list(self._history[-limit:])
        for msg_id, buf in self._inflight.items():
            th = "".join(buf["thinking"])
            txt = "".join(buf["content"])
            if th:
                items.append(
                    SessionEvent(
                        id=f"inflight_th_{msg_id}_{len(th)}",
                        session_id=self.session_id,
                        agent_id=buf["agent_id"],
                        type="thinking_delta",
                        payload={"message_id": msg_id, "delta": th},
                    )
                )
            if txt:
                items.append(
                    SessionEvent(
                        id=f"inflight_txt_{msg_id}_{len(txt)}",
                        session_id=self.session_id,
                        agent_id=buf["agent_id"],
                        type="text_delta",
                        payload={"message_id": msg_id, "delta": txt},
                    )
                )
        return items

    async def emit(
        self,
        event_type: str,
        payload: dict[str, Any] | None = None,
        agent_id: str = "coordinator",
    ) -> SessionEvent:
        payload = payload or {}
        evt = SessionEvent(
            session_id=self.session_id,
            agent_id=agent_id,
            type=event_type,
            payload=payload,
        )
        msg_id = str(payload.get("message_id") or "")
        if event_type == "assistant_start" and msg_id:
            self._inflight[msg_id] = {"agent_id": agent_id, "content": [], "thinking": []}
        elif event_type == "text_delta" and msg_id and msg_id in self._inflight:
            self._inflight[msg_id]["content"].append(str(payload.get("delta") or ""))
        elif event_type == "thinking_delta" and msg_id and msg_id in self._inflight:
            self._inflight[msg_id]["thinking"].append(str(payload.get("delta") or ""))
        elif event_type == "assistant_done" and msg_id:
            self._inflight.pop(msg_id, None)

        if event_type not in _TRANSIENT_EVENTS:
            self._history.append(evt)
            if len(self._history) > 2000:
                self._history = self._history[-1500:]
            with self.events_path.open("a", encoding="utf-8") as f:
                f.write(evt.model_dump_json() + "\n")

        for q in list(self._subscribers):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(evt)
            except asyncio.QueueFull:
                pass
        return evt
