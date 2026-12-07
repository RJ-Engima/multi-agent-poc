"""Live end-to-end test against local Ollama gemma4:12b-mlx."""

from __future__ import annotations

import asyncio
from pathlib import Path
import pytest

from backend.llm.ollama import OllamaProvider
from backend.runtime.orchestrator import AgentOrchestrator


@pytest.mark.asyncio
async def test_live_ollama_gemma4_tool_use_and_artifact(tmp_path: Path):
    ws = tmp_path / "ws"
    ws.mkdir()
    (ws / "metrics.csv").write_text(
        "region,revenue,orders\nNorth,12000,40\nSouth,18500,55\nEast,9500,30\n",
        encoding="utf-8",
    )

    llm = OllamaProvider(default_model="gemma4:12b-mlx")
    orch = AgentOrchestrator(llm=llm)
    sess = orch.create_session(
        title="Live Ollama E2E",
        workspace_path=str(ws),
        model="gemma4:12b-mlx",
        approval_mode="auto",
    )

    await orch.submit_user_message(
        sess.id,
        "Read metrics.csv in the workspace, calculate total revenue across all regions, "
        "save a short summary report as an artifact named sales_summary.md (with is_artifact=true), "
        "and tell me the total revenue.",
    )

    final_msg = ""
    for _ in range(240):
        coord = orch._actors[sess.id]["coordinator"]
        if not coord.is_processing and coord.messages:
            last = coord.messages[-1]
            if last.role == "assistant" and not last.tool_calls:
                final_msg = last.content
                break
        await asyncio.sleep(0.5)

    assert final_msg, "Coordinator did not finish within timeout"
    assert "40000" in final_msg.replace(",", "") or "40,000" in final_msg
    assert len(sess.artifacts) >= 1
    await orch.shutdown()
