"""General-purpose web search and URL text extraction tools."""

from __future__ import annotations

from html.parser import HTMLParser
import re
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

import httpx

from backend.context.runtime_ctx import RunContext
from backend.tools.registry import ToolDef, ToolRegistry


class _TextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"script", "style", "noscript", "svg"}:
            self._skip_depth += 1
        elif tag in {"p", "div", "li", "h1", "h2", "h3", "h4", "br", "tr"}:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style", "noscript", "svg"} and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            text = data.strip()
            if text:
                self.parts.append(text + " ")


class _DDGParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.results: list[dict[str, str]] = []
        self._in_title = False
        self._in_snippet = False
        self._cur: dict[str, str] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        cls = attr_map.get("class") or ""
        if tag == "a" and "result__a" in cls:
            self._in_title = True
            href = attr_map.get("href") or ""
            if "uddg=" in href:
                qs = parse_qs(urlparse(href).query)
                if "uddg" in qs:
                    href = unquote(qs["uddg"][0])
            self._cur = {"title": "", "url": href, "snippet": ""}
        elif "result__snippet" in cls:
            self._in_snippet = True

    def handle_endtag(self, tag: str) -> None:
        if tag == "a" and self._in_title:
            self._in_title = False
        elif self._in_snippet and tag in {"a", "div", "span"}:
            self._in_snippet = False
            if self._cur.get("title"):
                self.results.append(self._cur)
                self._cur = {}

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self._cur["title"] = self._cur.get("title", "") + data
        elif self._in_snippet:
            self._cur["snippet"] = self._cur.get("snippet", "") + data


async def _search_web(ctx: RunContext, args: dict[str, Any]) -> str:
    query = str(args.get("query") or "").strip()
    max_results = min(12, max(1, int(args.get("max_results") or 6)))
    if not query:
        return "Error: 'query' is required."

    headers = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"}
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True, headers=headers) as client:
        resp = await client.post("https://html.duckduckgo.com/html/", data={"q": query})
        resp.raise_for_status()

    parser = _DDGParser()
    parser.feed(resp.text)
    items = parser.results[:max_results]
    if not items:
        return f"No web results parsed for query: {query}"

    lines = [f"Web search results for '{query}':"]
    for idx, item in enumerate(items, start=1):
        title = re.sub(r"\s+", " ", item["title"]).strip()
        snippet = re.sub(r"\s+", " ", item["snippet"]).strip()
        lines.append(f"{idx}. {title}\n   URL: {item['url']}\n   {snippet}")
    return "\n".join(lines)


async def _fetch_url(ctx: RunContext, args: dict[str, Any]) -> str:
    url = str(args.get("url") or "").strip()
    max_chars = min(20000, max(500, int(args.get("max_chars") or 10000)))
    if not url:
        return "Error: 'url' is required."

    headers = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"}
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True, headers=headers) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        ctype = resp.headers.get("content-type", "")
        raw = resp.text

    if "html" in ctype.lower():
        extractor = _TextExtractor()
        extractor.feed(raw)
        cleaned = re.sub(r"\n{3,}", "\n\n", "".join(extractor.parts)).strip()
    else:
        cleaned = raw.strip()

    if len(cleaned) > max_chars:
        cleaned = cleaned[:max_chars] + f"\n... [truncated to {max_chars} chars]"
    return f"URL: {url}\n\n{cleaned}"


def register_web_tools(registry: ToolRegistry) -> None:
    registry.register(
        ToolDef(
            name="search_web",
            description="Search the web for current information, documentation, or facts.",
            parameters={
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "max_results": {"type": "integer"},
                },
                "required": ["query"],
            },
            handler=_search_web,
        )
    )
    registry.register(
        ToolDef(
            name="fetch_url",
            description="Fetch a web page or endpoint and extract readable text.",
            parameters={
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "max_chars": {"type": "integer"},
                },
                "required": ["url"],
            },
            handler=_fetch_url,
        )
    )
