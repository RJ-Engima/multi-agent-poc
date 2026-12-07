"""Isolate test session storage from the user's live .runtime_data directory."""

from __future__ import annotations

from pathlib import Path
import pytest

from backend.config import settings
from backend.server import orchestrator as server_orchestrator


@pytest.fixture(autouse=True)
def _isolate_runtime_data(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    test_runtime = tmp_path / ".runtime_data"
    test_runtime.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(settings, "runtime_data_dir", test_runtime)

    old_root = server_orchestrator.sessions_root
    server_orchestrator.sessions_root = test_runtime / "sessions"
    server_orchestrator.sessions_root.mkdir(parents=True, exist_ok=True)
    yield
    for sid in list(server_orchestrator._sessions.keys()):
        if not (old_root / sid).exists():
            server_orchestrator._sessions.pop(sid, None)
            server_orchestrator._event_buses.pop(sid, None)
            server_orchestrator._approvals.pop(sid, None)
            server_orchestrator._trace_stores.pop(sid, None)
            server_orchestrator._actors.pop(sid, None)
    server_orchestrator.sessions_root = old_root
