---
name: research-and-synthesis
description: Conduct deep multi-source research across local files, web search, and URLs, then synthesize cited findings into a structured report artifact.
---

# Research & Synthesis

1. Clarify the exact questions to answer before searching.
2. Use `search_web` for broad discovery and `fetch_url` to inspect primary sources directly.
3. For 3+ independent topics, fan out parallel `research` subagents (`invoke_subagent` or `run_workflow`).
4. Cross-check claims against observed tool outputs; clearly mark uncertainties or missing sources.
5. Write a clean Markdown report artifact (`is_artifact: true`) with section headings, bullet summaries, and source links.
