"""Discovery for progressive-disclosure SKILL.md files and workspace rules."""

from __future__ import annotations

from pathlib import Path
import re
import yaml

from backend.config import settings
from backend.models import RuleInfo, SkillInfo


_FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n?(.*)$", re.DOTALL)


def _parse_frontmatter(text: str) -> tuple[dict, str]:
    match = _FRONTMATTER_RE.match(text)
    if not match:
        return {}, text
    try:
        meta = yaml.safe_load(match.group(1)) or {}
        if not isinstance(meta, dict):
            meta = {}
    except yaml.YAMLError:
        meta = {}
    return meta, match.group(2)


def discover_skills(workspace_path: str | Path) -> list[SkillInfo]:
    """Index available SKILL.md entries without loading full instructions into context."""
    ws = Path(workspace_path)
    roots: list[tuple[Path, str]] = [
        (settings.builtin_skills_dir, "builtin"),
        (ws / ".agent" / "skills", "workspace"),
        (ws / ".skills", "workspace"),
    ]
    seen_names: set[str] = set()
    skills: list[SkillInfo] = []

    for root, source in roots:
        if not root.exists() or not root.is_dir():
            continue
        for skill_md in sorted(root.glob("*/SKILL.md")):
            try:
                raw = skill_md.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            meta, _ = _parse_frontmatter(raw)
            name = str(meta.get("name") or skill_md.parent.name).strip()
            description = str(meta.get("description") or "").strip()
            if not name or name in seen_names:
                continue
            seen_names.add(name)
            skills.append(
                SkillInfo(
                    name=name,
                    description=description or f"Skill instructions at {skill_md}",
                    path=str(skill_md.resolve()),
                    source=source,  # type: ignore[arg-type]
                )
            )
    return skills


def discover_rules(workspace_path: str | Path) -> list[RuleInfo]:
    """Load persistent rules from AGENTS.md and .agent/rules/*.md."""
    ws = Path(workspace_path)
    rules: list[RuleInfo] = []

    agents_md = ws / "AGENTS.md"
    if agents_md.is_file():
        content = agents_md.read_text(encoding="utf-8", errors="replace").strip()
        if content:
            rules.append(
                RuleInfo(
                    name="AGENTS.md",
                    path=str(agents_md.resolve()),
                    description="Workspace agent instructions",
                    always_apply=True,
                    content=content[:6000],
                )
            )

    rules_dir = ws / ".agent" / "rules"
    if rules_dir.is_dir():
        for rule_file in sorted(rules_dir.glob("*.md")):
            raw = rule_file.read_text(encoding="utf-8", errors="replace")
            meta, body = _parse_frontmatter(raw)
            always_apply = bool(meta.get("alwaysApply", True))
            if not always_apply:
                continue
            rules.append(
                RuleInfo(
                    name=rule_file.stem,
                    path=str(rule_file.resolve()),
                    description=str(meta.get("description") or ""),
                    globs=list(meta.get("globs") or []),
                    always_apply=always_apply,
                    content=body.strip()[:4000],
                )
            )

    return rules
