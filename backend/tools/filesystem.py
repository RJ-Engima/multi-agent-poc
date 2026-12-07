"""Filesystem and artifact tools with targeted line-range reading."""

from __future__ import annotations

from pathlib import Path
import re
import shutil
import subprocess
from typing import Any

from backend.context.runtime_ctx import RunContext
from backend.models import ArtifactMeta, utc_now
from backend.tools.registry import ToolDef, ToolRegistry


async def _read_file(ctx: RunContext, args: dict[str, Any]) -> str:
    raw_path = str(args.get("path") or "").strip()
    if not raw_path:
        return "Error: 'path' is required."
    target = ctx.resolve_path(raw_path)
    if not target.exists():
        return f"Error: File not found: {target}"
    if target.is_dir():
        return f"Error: '{target}' is a directory; use list_dir instead."

    start_line = max(1, int(args.get("start_line") or 1))
    end_line_raw = args.get("end_line")
    end_line = int(end_line_raw) if end_line_raw is not None else start_line + 399

    lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
    total = len(lines)
    if total == 0:
        return f"{target} is empty (0 lines)."
    slice_end = min(total, max(start_line, end_line))
    chunk = lines[start_line - 1 : slice_end]
    numbered = "\n".join(f"{i}: {line}" for i, line in enumerate(chunk, start=start_line))
    return f"Showing lines {start_line}-{slice_end} of {total} ({target}):\n{numbered}"


async def _write_file(ctx: RunContext, args: dict[str, Any]) -> str:
    raw_path = str(args.get("path") or "").strip()
    content = str(args.get("content") or "")
    is_artifact = bool(args.get("is_artifact", False))
    overwrite = bool(args.get("overwrite", True))
    append = bool(args.get("append", False))

    if not raw_path:
        return "Error: 'path' is required."

    if is_artifact and not Path(raw_path).is_absolute():
        target = (ctx.artifacts_dir / Path(raw_path).name).resolve()
    else:
        target = ctx.resolve_path(raw_path)

    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists() and not overwrite and not append:
        return f"Error: File already exists at {target} and overwrite=false."

    if append:
        with target.open("a", encoding="utf-8") as f:
            f.write(content)
    else:
        target.write_text(content, encoding="utf-8")

    # Register artifact if flagged or placed in artifacts_dir
    artifacts_root = ctx.artifacts_dir.resolve()
    if is_artifact or target == artifacts_root or artifacts_root in target.parents:
        session = ctx.orchestrator.get_session(ctx.session_id)
        summary = str(args.get("summary") or f"Artifact saved at {target.name}").strip()
        user_facing = bool(args.get("user_facing", True))
        request_feedback = bool(args.get("request_feedback", False))

        existing = next((a for a in session.artifacts if a.path == str(target)), None)
        if existing:
            existing.summary = summary
            existing.user_facing = user_facing
            existing.request_feedback = request_feedback
            existing.updated_at = utc_now()
            art = existing
        else:
            art = ArtifactMeta(
                name=target.name,
                path=str(target),
                summary=summary,
                user_facing=user_facing,
                request_feedback=request_feedback,
            )
            session.artifacts.append(art)
        ctx.orchestrator.save_session(session)
        await ctx.event_bus.emit("artifact_updated", art.model_dump(), agent_id=ctx.agent_id)

    return f"Wrote {len(content)} chars to {target}."


async def _edit_file(ctx: RunContext, args: dict[str, Any]) -> str:
    raw_path = str(args.get("path") or "").strip()
    target_text = str(args.get("target") or "")
    replacement = str(args.get("replacement") or "")
    if not raw_path or not target_text:
        return "Error: 'path' and 'target' are required."
    target = ctx.resolve_path(raw_path)
    if not target.is_file():
        return f"Error: File not found: {target}"

    original = target.read_text(encoding="utf-8", errors="replace")
    count = original.count(target_text)
    if count == 0:
        return f"Error: Exact target text not found in {target}."
    updated = original.replace(target_text, replacement)
    target.write_text(updated, encoding="utf-8")
    return f"Replaced {count} occurrence(s) in {target}."


async def _list_dir(ctx: RunContext, args: dict[str, Any]) -> str:
    raw_path = str(args.get("path") or ".")
    target = ctx.resolve_path(raw_path)
    if not target.exists():
        return f"Error: Directory not found: {target}"
    if not target.is_dir():
        return f"Error: '{target}' is not a directory."

    entries: list[str] = []
    for item in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))[:200]:
        kind = "dir " if item.is_dir() else "file"
        size = item.stat().st_size if item.is_file() else 0
        entries.append(f"[{kind}] {item.name}" + (f" ({size} B)" if item.is_file() else "/"))
    return f"Contents of {target}:\n" + ("\n".join(entries) or "(empty directory)")


async def _search_files(ctx: RunContext, args: dict[str, Any]) -> str:
    pattern = str(args.get("pattern") or "").strip()
    raw_path = str(args.get("path") or ".")
    max_results = min(200, max(1, int(args.get("max_results") or 50)))
    if not pattern:
        return "Error: 'pattern' is required."
    target = ctx.resolve_path(raw_path)
    if not target.exists():
        return f"Error: Path not found: {target}"

    rg_bin = shutil.which("rg")
    if rg_bin:
        proc = subprocess.run(
            [rg_bin, "-n", "--no-heading", "--max-count", "10", pattern, str(target)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        lines = [line for line in proc.stdout.splitlines() if line.strip()][:max_results]
        if not lines:
            return f"No matches for '{pattern}' in {target}."
        return "\n".join(lines)

    compiled = re.compile(pattern)
    matches: list[str] = []
    files = [target] if target.is_file() else target.rglob("*")
    for f in files:
        if not f.is_file():
            continue
        if any(part.startswith(".") or part in {"node_modules", ".venv", "__pycache__"} for part in f.parts):
            continue
        try:
            for idx, line in enumerate(f.read_text(encoding="utf-8", errors="ignore").splitlines(), start=1):
                if compiled.search(line):
                    matches.append(f"{f}:{idx}:{line[:200]}")
                    if len(matches) >= max_results:
                        return "\n".join(matches)
        except OSError:
            continue
    return "\n".join(matches) if matches else f"No matches for '{pattern}' in {target}."


def register_filesystem_tools(registry: ToolRegistry) -> None:
    registry.register(
        ToolDef(
            name="read_file",
            description="Read a text file by line range (defaults to lines 1-400).",
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Absolute or workspace-relative file path."},
                    "start_line": {"type": "integer", "description": "1-based start line."},
                    "end_line": {"type": "integer", "description": "1-based inclusive end line."},
                },
                "required": ["path"],
            },
            handler=_read_file,
        )
    )
    registry.register(
        ToolDef(
            name="write_file",
            description="Create or update a file. Set is_artifact=true for user-facing reports, plans, or deliverables.",
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "File path (or filename if is_artifact=true)."},
                    "content": {"type": "string", "description": "Full text content to write."},
                    "overwrite": {"type": "boolean"},
                    "append": {"type": "boolean"},
                    "is_artifact": {"type": "boolean", "description": "Save into session artifacts and display in Artifacts panel."},
                    "summary": {"type": "string", "description": "Short summary when is_artifact=true."},
                    "user_facing": {"type": "boolean"},
                    "request_feedback": {"type": "boolean"},
                },
                "required": ["path", "content"],
            },
            handler=_write_file,
            is_write=True,
        )
    )
    registry.register(
        ToolDef(
            name="edit_file",
            description="Replace exact target text inside an existing file.",
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "target": {"type": "string", "description": "Exact existing text to replace."},
                    "replacement": {"type": "string", "description": "Replacement text."},
                },
                "required": ["path", "target", "replacement"],
            },
            handler=_edit_file,
            is_write=True,
        )
    )
    registry.register(
        ToolDef(
            name="list_dir",
            description="List files and subdirectories in a directory.",
            parameters={
                "type": "object",
                "properties": {"path": {"type": "string", "description": "Directory path (default '.')."}},
            },
            handler=_list_dir,
        )
    )
    registry.register(
        ToolDef(
            name="search_files",
            description="Search files using regex/substring matching across a file or directory.",
            parameters={
                "type": "object",
                "properties": {
                    "pattern": {"type": "string"},
                    "path": {"type": "string"},
                    "max_results": {"type": "integer"},
                },
                "required": ["pattern"],
            },
            handler=_search_files,
        )
    )
