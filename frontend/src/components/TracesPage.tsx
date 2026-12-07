import {
  Activity,
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  Bot,
  Check,
  Clock,
  Copy,
  Cpu,
  Download,
  Layers,
  MessageSquare,
  PanelLeftOpen,
  RefreshCw,
  Scissors,
  Search,
  Wrench,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type {
  SessionState,
  TraceCategory,
  TraceRecord,
  TracesOverviewResponse,
  TracesResponse,
} from '../types';

interface TracesPageProps {
  sidebarOpen: boolean;
  mode: 'overview' | 'detail';
  routeSessionId: string | null;
  activeSession: SessionState | null;
  sessions: SessionState[];
  liveTraces: TraceRecord[];
  onSelectSession: (sessionId: string) => void;
  onBackToOverview: () => void;
  onOpenChat: (sessionId: string) => void;
  onOpenSearch: () => void;
  onOpenSidebar: () => void;
}

const CATEGORY_META: Record<
  TraceCategory,
  { label: string; color: string; pill: string; icon: typeof Cpu }
> = {
  llm: {
    label: 'LLM',
    color: '#75A9E6',
    pill: 'border-[#75A9E6]/30 bg-[#75A9E6]/12 text-[#75A9E6]',
    icon: Cpu,
  },
  tool: {
    label: 'Tool',
    color: '#4CC38A',
    pill: 'border-emerald-500/30 bg-[var(--status-ok-soft)] text-[var(--status-ok)]',
    icon: Wrench,
  },
  context: {
    label: 'Context',
    color: '#E38968',
    pill: 'border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)]',
    icon: Layers,
  },
  subagent: {
    label: 'Subagent',
    color: '#A78BFA',
    pill: 'border-violet-500/30 bg-violet-500/12 text-violet-400',
    icon: Bot,
  },
  compaction: {
    label: 'Compaction',
    color: '#E5A445',
    pill: 'border-amber-500/30 bg-[var(--status-warn-soft)] text-[var(--status-warn)]',
    icon: Scissors,
  },
  wakeup: {
    label: 'Wakeup',
    color: '#9E9C94',
    pill: 'border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-[var(--ink-secondary)]',
    icon: Activity,
  },
  schedule: {
    label: 'Schedule',
    color: '#84837D',
    pill: 'border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] text-[var(--ink-muted)]',
    icon: Clock,
  },
  system: {
    label: 'System',
    color: '#6E6D67',
    pill: 'border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] text-[var(--ink-muted)]',
    icon: Activity,
  },
};

function fmtMs(ms?: number | null): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function fmtNum(n?: number | null): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString();
}

function fmtTime(ts?: string): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function fmtRelative(ts?: string): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const sec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function OverviewView({
  sidebarOpen,
  sessions,
  onSelectSession,
  onOpenChat,
  onOpenSearch,
  onOpenSidebar,
}: {
  sidebarOpen: boolean;
  sessions: SessionState[];
  onSelectSession: (sid: string) => void;
  onOpenChat: (sid: string) => void;
  onOpenSearch: () => void;
  onOpenSidebar: () => void;
}) {
  const [overview, setOverview] = useState<TracesOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [modelFilter, setModelFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'ok' | 'error'>('all');
  const [query, setQuery] = useState('');
  const [subTab, setSubTab] = useState<'sessions' | 'recent'>('sessions');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getTracesOverview(120);
      setOverview(res);
    } catch {
      setOverview(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, sessions.length]);

  const distinctModels = useMemo(() => {
    const set = new Set<string>();
    for (const s of overview?.sessions || []) {
      if (s.model) set.add(s.model);
    }
    return Array.from(set);
  }, [overview]);

  const filteredSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (overview?.sessions || []).filter((s) => {
      if (modelFilter !== 'all' && s.model !== modelFilter) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.session_id.toLowerCase().includes(q) ||
        s.model.toLowerCase().includes(q)
      );
    });
  }, [modelFilter, overview, query]);

  const filteredRecent = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (overview?.recent_traces || []).filter((t) => {
      if (modelFilter !== 'all' && (t.model || '') !== modelFilter) return false;
      if (categoryFilter !== 'all' && t.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.agent_id.toLowerCase().includes(q) ||
        t.session_id.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q)
      );
    });
  }, [categoryFilter, modelFilter, overview, query, statusFilter]);

  const totals = overview?.totals;
  const cacheHitPct = totals?.cache_hit_pct
    ? Math.round(totals.cache_hit_pct)
    : totals && totals.prompt_tokens > 0
      ? Math.round((totals.cached_tokens / totals.prompt_tokens) * 100)
      : 0;

  const byCategoryEntries = Object.entries(totals?.by_category || {}).sort(
    (a, b) => b[1] - a[1],
  );
  const categorySum = byCategoryEntries.reduce((acc, [, v]) => acc + v, 0) || 1;

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* TopBar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 sm:px-4">
        <div className="flex items-center gap-2">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              title="Show sidebar"
              className="cursor-pointer rounded-lg p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}
          <span className="text-[14px] font-medium text-[var(--ink-primary)]">
            Usage &amp; Traces
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenSearch}
          className="hidden w-64 cursor-pointer items-center justify-between gap-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1 text-[14px] text-[var(--ink-muted)] transition-colors hover:border-[var(--border-strong)] md:flex lg:w-80"
        >
          <span className="inline-flex items-center gap-2 truncate">
            <Search className="h-3.5 w-3.5 shrink-0" />
            Search workspace…
          </span>
          <kbd className="font-mono-code rounded bg-[var(--bg-surface-muted)] px-1 text-[10px]">
            ⌘K
          </kbd>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {overview && (
            <button
              type="button"
              onClick={() => downloadJson('traces-overview.json', overview)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <Download className="h-3.5 w-3.5" />
              Export
            </button>
          )}
        </div>
      </header>

      {/* Main Content (Horizontal Tabs instead of secondary sidebar) */}
      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
        <div className="mx-auto max-w-6xl space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="font-serif-editorial text-[28px] font-normal text-[var(--ink-primary)]">
                Traces &amp; Execution Usage
              </h1>
              <p className="mt-1 text-[14px] text-[var(--ink-muted)]">
                Real runtime spans across {totals?.sessions || 0} sessions: model calls, KV cache
                reuse, context layer builds, tool executions, and subagent runs.
              </p>
            </div>
          </div>

          {/* Horizontal Tab Bar */}
          <div className="flex items-center gap-6 border-b border-[var(--border-hairline)]">
            <button
              type="button"
              onClick={() => setSubTab('sessions')}
              className={`inline-flex cursor-pointer items-center gap-2 border-b-2 pb-2.5 text-[14px] font-medium transition-colors ${
                subTab === 'sessions'
                  ? 'border-[var(--accent)] text-[var(--ink-primary)]'
                  : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <span>Overview &amp; Sessions</span>
              <span className="font-mono-code rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)] tabular-nums">
                {overview?.sessions.length || 0}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('recent')}
              className={`inline-flex cursor-pointer items-center gap-2 border-b-2 pb-2.5 text-[14px] font-medium transition-colors ${
                subTab === 'recent'
                  ? 'border-[var(--accent)] text-[var(--ink-primary)]'
                  : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <span>Recent Spans</span>
              <span className="font-mono-code rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)] tabular-nums">
                {overview?.recent_traces.length || 0}
              </span>
            </button>
          </div>

          {/* Filter Chip Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search session, model, span..."
                className="w-56 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-1.5 pr-3 pl-8 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
            </div>

            <select
              aria-label="Filter by model"
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[14px] text-[var(--ink-secondary)]"
            >
              <option value="all">Model: All</option>
              {distinctModels.map((m) => (
                <option key={m} value={m}>
                  Model: {m}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by category"
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                if (e.target.value !== 'all') setSubTab('recent');
              }}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[14px] text-[var(--ink-secondary)]"
            >
              <option value="all">Category: All</option>
              {Object.entries(CATEGORY_META).map(([k, v]) => (
                <option key={k} value={k}>
                  Category: {v.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as 'all' | 'ok' | 'error');
                if (e.target.value !== 'all') setSubTab('recent');
              }}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[14px] text-[var(--ink-secondary)]"
            >
              <option value="all">Status: All</option>
              <option value="ok">Status: OK</option>
              <option value="error">Status: Error</option>
            </select>
          </div>

          {/* 3 Top KPI Cards */}
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
              <div className="flex items-center justify-between">
                <span className="text-[14px] text-[var(--ink-secondary)]">Total prompt tokens</span>
                <span className="font-mono-code rounded-full bg-[var(--status-ok-soft)] px-2 py-0.5 text-[10px] text-[var(--status-ok)]">
                  {cacheHitPct}% KV cached
                </span>
              </div>
              <div className="font-mono-code mt-2 text-[28px] font-medium tracking-tight text-[var(--ink-primary)] tabular-nums">
                {fmtNum(totals?.prompt_tokens)}
              </div>
              <div className="font-mono-code mt-2 text-[12px] text-[var(--ink-muted)] tabular-nums">
                {fmtNum(totals?.cached_tokens)} cached tokens reused
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
              <div className="flex items-center justify-between">
                <span className="text-[14px] text-[var(--ink-secondary)]">
                  Total completion tokens
                </span>
                <span className="font-mono-code text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {totals?.avg_tokens_per_sec
                    ? `${totals.avg_tokens_per_sec.toFixed(1)} tok/s`
                    : '—'}
                </span>
              </div>
              <div className="font-mono-code mt-2 text-[28px] font-medium tracking-tight text-[var(--ink-primary)] tabular-nums">
                {fmtNum(totals?.completion_tokens)}
              </div>
              <div className="font-mono-code mt-2 text-[12px] text-[var(--ink-muted)] tabular-nums">
                {fmtMs(totals?.total_llm_duration_ms)} total LLM compute
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
              <div className="flex items-center justify-between">
                <span className="text-[14px] text-[var(--ink-secondary)]">Recorded spans</span>
                {(totals?.tool_errors || 0) > 0 && (
                  <span className="font-mono-code rounded-full bg-[var(--status-err-soft)] px-2 py-0.5 text-[10px] text-[var(--status-err)]">
                    {totals?.tool_errors} tool errors
                  </span>
                )}
              </div>
              <div className="font-mono-code mt-2 text-[28px] font-medium tracking-tight text-[var(--ink-primary)] tabular-nums">
                {fmtNum(totals?.total_traces)}
              </div>
              <div className="font-mono-code mt-2 flex flex-wrap gap-3 text-[12px] text-[var(--ink-muted)] tabular-nums">
                <span>{totals?.llm_calls || 0} LLM</span>
                <span>{totals?.tool_calls || 0} tools</span>
                <span>{totals?.subagents || 0} subagents</span>
              </div>
            </div>
          </div>

          {/* Span Category Distribution Card */}
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-medium text-[var(--ink-primary)]">
                  Span Distribution
                </h2>
                <p className="text-[14px] text-[var(--ink-muted)]">
                  Proportional breakdown of recorded trace categories across local runs
                </p>
              </div>
              <span className="font-mono-code text-[12px] text-[var(--ink-muted)] tabular-nums">
                {totals?.total_traces || 0} total events
              </span>
            </div>

            {byCategoryEntries.length === 0 ? (
              <div className="flex h-20 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[14px] text-[var(--ink-muted)]">
                No recorded traces yet. Start a conversation to capture spans.
              </div>
            ) : (
              <>
                <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-muted)]">
                  {byCategoryEntries.map(([cat, count]) => {
                    const meta = CATEGORY_META[cat as TraceCategory] || CATEGORY_META.system;
                    const pct = Math.max(1, (count / categorySum) * 100);
                    return (
                      <div
                        key={cat}
                        title={`${meta.label}: ${count}`}
                        style={{ width: `${pct}%`, backgroundColor: meta.color }}
                      />
                    );
                  })}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {byCategoryEntries.map(([cat, count]) => {
                    const meta = CATEGORY_META[cat as TraceCategory] || CATEGORY_META.system;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          setCategoryFilter(cat);
                          setSubTab('recent');
                        }}
                        className="font-mono-code inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]"
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: meta.color }}
                        />
                        <span>{meta.label}</span>
                        <span className="text-[var(--ink-muted)] tabular-nums">{count}</span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {subTab === 'sessions' ? (
            <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
              <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
                <div>
                  <h2 className="text-[14px] font-medium text-[var(--ink-primary)]">
                    Session Traces
                  </h2>
                  <p className="text-[14px] text-[var(--ink-muted)]">
                    Click any session to inspect its full waterfall timeline, prompt layers, and
                    JSON payloads
                  </p>
                </div>
                <span className="font-mono-code text-[14px] text-[var(--ink-muted)]">
                  {filteredSessions.length} sessions
                </span>
              </div>

              {filteredSessions.length === 0 ? (
                <div className="px-4 py-12 text-center text-[14px] text-[var(--ink-muted)]">
                  No session trace summaries match the current filter.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[14px]">
                    <thead>
                      <tr className="border-b border-[var(--border-hairline)] text-[14px] text-[var(--ink-muted)]">
                        <th className="px-4 py-2.5 font-medium">Session</th>
                        <th className="px-3 py-2.5 font-medium">Model</th>
                        <th className="px-3 py-2.5 font-medium">Spans</th>
                        <th className="px-3 py-2.5 font-medium">Prompt / Comp</th>
                        <th className="px-3 py-2.5 font-medium">KV Cache</th>
                        <th className="px-3 py-2.5 font-medium">Avg tok/s</th>
                        <th className="px-3 py-2.5 font-medium">Updated</th>
                        <th className="px-4 py-2.5 text-right font-medium">Inspect</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)]">
                      {filteredSessions.map((item) => {
                        const s = item.summary;
                        const hit = s.cache_hit_pct
                          ? Math.round(s.cache_hit_pct)
                          : s.prompt_tokens > 0
                            ? Math.round((s.cached_tokens / s.prompt_tokens) * 100)
                            : 0;
                        return (
                          <tr
                            key={item.session_id}
                            onClick={() => onSelectSession(item.session_id)}
                            className="group cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                          >
                            <td className="px-4 py-3">
                              <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                                {item.title || 'New Task'}
                              </div>
                              <div className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                                {item.session_id}
                              </div>
                            </td>
                            <td className="font-mono-code px-3 py-3 text-[14px] text-[var(--ink-secondary)]">
                              {item.model}
                            </td>
                            <td className="font-mono-code px-3 py-3 text-[14px] text-[var(--ink-secondary)] tabular-nums">
                              {s.total_traces}{' '}
                              <span className="text-[var(--ink-muted)]">
                                ({s.llm_calls} llm · {s.tool_calls} tool)
                              </span>
                            </td>
                            <td className="font-mono-code px-3 py-3 text-[14px] text-[var(--ink-primary)] tabular-nums">
                              {fmtNum(s.prompt_tokens)} / {fmtNum(s.completion_tokens)}
                            </td>
                            <td className="font-mono-code px-3 py-3 text-[14px] tabular-nums">
                              <span
                                className={
                                  hit > 0 ? 'text-[var(--status-ok)]' : 'text-[var(--ink-muted)]'
                                }
                              >
                                {hit}%
                              </span>
                            </td>
                            <td className="font-mono-code px-3 py-3 text-[14px] text-[var(--ink-secondary)] tabular-nums">
                              {s.avg_tokens_per_sec ? s.avg_tokens_per_sec.toFixed(1) : '—'}
                            </td>
                            <td className="font-mono-code px-3 py-3 text-[14px] text-[var(--ink-muted)]">
                              {fmtRelative(item.updated_at)}
                            </td>
                            <td
                              className="px-4 py-3 text-right"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => onOpenChat(item.session_id)}
                                  className="cursor-pointer rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                                >
                                  Chat
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onSelectSession(item.session_id)}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] px-2.5 py-1 text-[14px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                                >
                                  Trace
                                  <ArrowUpRight className="h-3 w-3" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
              <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
                <h2 className="text-[14px] font-medium text-[var(--ink-primary)]">Recent Spans</h2>
                <span className="font-mono-code text-[14px] text-[var(--ink-muted)]">
                  {filteredRecent.length} matching spans
                </span>
              </div>
              {filteredRecent.length === 0 ? (
                <div className="px-4 py-12 text-center text-[14px] text-[var(--ink-muted)]">
                  No recent spans match your filters.
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)]">
                  {filteredRecent.map((tr) => {
                    const meta = CATEGORY_META[tr.category] || CATEGORY_META.system;
                    return (
                      <button
                        key={tr.id}
                        type="button"
                        onClick={() => onSelectSession(tr.session_id)}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={`font-mono-code shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] ${meta.pill}`}
                          >
                            {meta.label}
                          </span>
                          <div className="min-w-0">
                            <div className="font-mono-code truncate text-[14px] text-[var(--ink-primary)]">
                              {tr.name}
                            </div>
                            <div className="font-mono-code truncate text-[10px] text-[var(--ink-muted)]">
                              {tr.session_id} · {tr.agent_id}
                              {tr.model ? ` · ${tr.model}` : ''}
                            </div>
                          </div>
                        </div>

                        <div className="font-mono-code flex shrink-0 items-center gap-3 text-[12px] tabular-nums">
                          {tr.prompt_tokens ? (
                            <span className="hidden text-[var(--ink-muted)] sm:inline">
                              {tr.prompt_tokens}+{tr.completion_tokens || 0} tok
                            </span>
                          ) : null}
                          <span className="text-[var(--ink-secondary)]">
                            {fmtMs(tr.duration_ms)}
                          </span>
                          {tr.status === 'error' && (
                            <AlertCircle className="h-3.5 w-3.5 text-[var(--status-err)]" />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function TracesPage({
  sidebarOpen,
  mode,
  routeSessionId,
  activeSession,
  sessions,
  liveTraces,
  onSelectSession,
  onBackToOverview,
  onOpenChat,
  onOpenSearch,
  onOpenSidebar,
}: TracesPageProps) {
  const targetSessionId = routeSessionId || activeSession?.id || sessions[0]?.id || null;

  const [detailData, setDetailData] = useState<TracesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'error'>('all');
  const [query, setQuery] = useState('');
  const [inspectorTab, setInspectorTab] = useState<'formatted' | 'request' | 'response' | 'raw'>(
    'formatted',
  );
  const [copiedId, setCopiedId] = useState(false);

  const loadSessionTraces = useCallback(async () => {
    if (mode !== 'detail' || !targetSessionId) return;
    setLoading(true);
    try {
      const res = await api.getTraces(targetSessionId, { limit: 600 });
      setDetailData(res);
    } catch {
      setDetailData(null);
    } finally {
      setLoading(false);
    }
  }, [mode, targetSessionId]);

  useEffect(() => {
    setSelectedTraceId(null);
    void loadSessionTraces();
  }, [loadSessionTraces]);

  const mergedTraces = useMemo(() => {
    const base = detailData?.traces || [];
    if (!targetSessionId || targetSessionId !== activeSession?.id || liveTraces.length === 0) {
      return base;
    }
    const map = new Map<string, TraceRecord>();
    for (const t of base) map.set(t.id, t);
    for (const lt of liveTraces) {
      if (lt.session_id === targetSessionId) map.set(lt.id, lt);
    }
    return Array.from(map.values()).sort((a, b) => a.started_at.localeCompare(b.started_at));
  }, [activeSession?.id, detailData, liveTraces, targetSessionId]);

  const distinctAgents = useMemo(() => {
    const s = new Set<string>();
    for (const t of mergedTraces) {
      if (t.agent_id) s.add(t.agent_id);
    }
    return Array.from(s);
  }, [mergedTraces]);

  const filteredTraces = useMemo(() => {
    const q = query.trim().toLowerCase();
    return mergedTraces.filter((t) => {
      if (categoryFilter !== 'all' && t.category !== categoryFilter) return false;
      if (agentFilter !== 'all' && t.agent_id !== agentFilter) return false;
      if (statusFilter === 'error' && t.status !== 'error') return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.agent_id.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q) ||
        JSON.stringify(t.metadata || {}).toLowerCase().includes(q)
      );
    });
  }, [agentFilter, categoryFilter, mergedTraces, query, statusFilter]);

  const selectedTrace = useMemo(() => {
    if (!filteredTraces.length) return null;
    if (selectedTraceId) {
      const found = filteredTraces.find((t) => t.id === selectedTraceId);
      if (found) return found;
    }
    return filteredTraces[filteredTraces.length - 1];
  }, [filteredTraces, selectedTraceId]);

  const latestContextTrace = useMemo(() => {
    const ctxTraces = mergedTraces.filter((t) => t.category === 'context');
    return ctxTraces.length ? ctxTraces[ctxTraces.length - 1] : null;
  }, [mergedTraces]);

  const maxSpanDuration = useMemo(
    () => Math.max(1, ...filteredTraces.map((t) => t.duration_ms || 0)),
    [filteredTraces],
  );

  if (mode === 'overview' || !targetSessionId) {
    return (
      <OverviewView
        sidebarOpen={sidebarOpen}
        sessions={sessions}
        onSelectSession={onSelectSession}
        onOpenChat={onOpenChat}
        onOpenSearch={onOpenSearch}
        onOpenSidebar={onOpenSidebar}
      />
    );
  }

  const targetSession = sessions.find((s) => s.id === targetSessionId) || activeSession;
  const summary = detailData?.summary;
  const cacheHitPct = summary?.cache_hit_pct
    ? Math.round(summary.cache_hit_pct)
    : summary && summary.prompt_tokens > 0
      ? Math.round((summary.cached_tokens / summary.prompt_tokens) * 100)
      : 0;

  const layerChars = (latestContextTrace?.metadata?.layer_chars || {}) as Record<string, number>;

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* TopBar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              title="Show sidebar"
              className="cursor-pointer rounded-lg p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={onBackToOverview}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[14px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Traces
          </button>

          <span className="text-[var(--ink-muted)]">/</span>

          <select
            aria-label="Select session trace"
            value={targetSessionId}
            onChange={(e) => onSelectSession(e.target.value)}
            className="max-w-[240px] truncate rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[14px] font-medium text-[var(--ink-primary)]"
          >
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title || s.id}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenChat(targetSessionId)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <MessageSquare className="h-3.5 w-3.5 text-[var(--accent)]" />
            Open chat
          </button>
          <button
            type="button"
            onClick={() => void loadSessionTraces()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] p-1.5 text-[14px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() =>
              downloadJson(`traces-${targetSessionId}.json`, {
                session: targetSession,
                summary,
                traces: mergedTraces,
              })
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <Download className="h-3.5 w-3.5" />
            Export
          </button>
        </div>
      </header>

      {/* Session KPI Strip + Filters */}
      <div className="shrink-0 space-y-3 border-b border-[var(--border-hairline)] px-4 py-4 md:px-6">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3">
            <div className="flex items-center justify-between text-[14px] text-[var(--ink-secondary)]">
              <span>Prompt &amp; KV Cache</span>
              <span className="font-mono-code text-[10px] text-[var(--status-ok)]">
                {cacheHitPct}% hit
              </span>
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono-code text-[20px] font-medium text-[var(--ink-primary)] tabular-nums">
                {fmtNum(summary?.prompt_tokens)}
              </span>
              <span className="font-mono-code text-[14px] text-[var(--ink-muted)]">
                ({fmtNum(summary?.cached_tokens)} cached)
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3">
            <div className="flex items-center justify-between text-[14px] text-[var(--ink-secondary)]">
              <span>Completion &amp; Speed</span>
              <span className="font-mono-code text-[14px] text-[var(--ink-muted)]">
                {fmtMs(summary?.total_llm_duration_ms)}
              </span>
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono-code text-[20px] font-medium text-[var(--ink-primary)] tabular-nums">
                {fmtNum(summary?.completion_tokens)}
              </span>
              <span className="font-mono-code text-[14px] text-[var(--ink-muted)]">
                {summary?.avg_tokens_per_sec ? `${summary.avg_tokens_per_sec.toFixed(1)} tok/s` : '—'}
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3">
            <div className="flex items-center justify-between text-[14px] text-[var(--ink-secondary)]">
              <span>Spans &amp; Latest Context</span>
              {latestContextTrace?.estimated_context_tokens ? (
                <span className="font-mono-code text-[14px] text-[var(--accent)]">
                  {latestContextTrace.estimated_context_tokens.toLocaleString()} /{' '}
                  {(latestContextTrace.budget_tokens || 32000).toLocaleString()} tok
                </span>
              ) : null}
            </div>
            <div className="font-mono-code mt-1 flex items-baseline gap-3 text-[14px] text-[var(--ink-primary)] tabular-nums">
              <span>{mergedTraces.length} spans</span>
              <span className="text-[var(--ink-muted)]">{summary?.llm_calls || 0} llm</span>
              <span className="text-[var(--ink-muted)]">{summary?.tool_calls || 0} tool</span>
              {(summary?.tool_errors || 0) > 0 && (
                <span className="text-[var(--status-err)]">{summary?.tool_errors} err</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter spans by name or agent…"
              className="w-52 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-1 pr-2.5 pl-8 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {(['all', 'llm', 'tool', 'context', 'subagent', 'compaction', 'wakeup'] as const).map(
              (cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`cursor-pointer rounded-lg border px-2 py-1 text-[14px] capitalize transition-colors ${
                    categoryFilter === cat
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {cat}
                </button>
              ),
            )}
          </div>

          {distinctAgents.length > 1 && (
            <select
              aria-label="Filter by agent"
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[14px] text-[var(--ink-secondary)]"
            >
              <option value="all">Agent: All</option>
              {distinctAgents.map((aid) => (
                <option key={aid} value={aid}>
                  {aid}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setStatusFilter((s) => (s === 'all' ? 'error' : 'all'))}
            className={`cursor-pointer rounded-lg border px-2 py-1 text-[14px] transition-colors ${
              statusFilter === 'error'
                ? 'border-[var(--status-err)] bg-[var(--status-err-soft)] text-[var(--status-err)]'
                : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            Errors only
          </button>
        </div>
      </div>

      {/* Split Waterfall List + Span Detail Inspector */}
      <div className="flex flex-1 flex-col overflow-hidden lg:flex-row">
        <div className="flex-1 overflow-y-auto border-b border-[var(--border-hairline)] p-3 lg:max-w-[46%] lg:border-r lg:border-b-0">
          {filteredTraces.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center text-center text-[14px] text-[var(--ink-muted)]">
              <Activity className="mb-2 h-5 w-5 opacity-60" />
              No spans match your filters in this session.
            </div>
          ) : (
            <div className="space-y-1">
              {filteredTraces.map((tr) => {
                const selected = selectedTrace?.id === tr.id;
                const meta = CATEGORY_META[tr.category] || CATEGORY_META.system;
                const widthPct = Math.max(
                  4,
                  Math.min(100, Math.round(((tr.duration_ms || 0) / maxSpanDuration) * 100)),
                );
                return (
                  <button
                    key={tr.id}
                    type="button"
                    onClick={() => setSelectedTraceId(tr.id)}
                    className={`w-full cursor-pointer rounded-xl border p-2.5 text-left transition-colors ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--bg-active)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`font-mono-code shrink-0 rounded border px-1.5 py-0.5 text-[10px] ${meta.pill}`}
                        >
                          {meta.label}
                        </span>
                        <span className="font-mono-code truncate text-[14px] font-medium text-[var(--ink-primary)]">
                          {tr.name}
                        </span>
                      </div>
                      <div className="font-mono-code flex shrink-0 items-center gap-2 text-[12px] text-[var(--ink-secondary)] tabular-nums">
                        {tr.status === 'error' && (
                          <AlertCircle className="h-3.5 w-3.5 text-[var(--status-err)]" />
                        )}
                        <span>{fmtMs(tr.duration_ms)}</span>
                      </div>
                    </div>

                    <div className="font-mono-code mt-1.5 flex items-center justify-between gap-2 text-[10px] text-[var(--ink-muted)]">
                      <span className="truncate">
                        {tr.agent_id}
                        {tr.turn !== null && tr.turn !== undefined ? ` · turn ${tr.turn}` : ''}
                        {tr.prompt_tokens
                          ? ` · ${tr.prompt_tokens} in / ${tr.completion_tokens || 0} out`
                          : ''}
                        {tr.tokens_per_sec ? ` · ${tr.tokens_per_sec.toFixed(1)} tok/s` : ''}
                      </span>
                      <span className="shrink-0">{fmtTime(tr.started_at)}</span>
                    </div>

                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--bg-surface-muted)]">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${widthPct}%`,
                          backgroundColor:
                            tr.status === 'error' ? 'var(--status-err)' : meta.color,
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
          {!selectedTrace ? (
            <div className="flex flex-1 items-center justify-center p-6 text-[14px] text-[var(--ink-muted)]">
              Select a span on the left to inspect its telemetry and payloads.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono-code truncate text-[14px] font-medium text-[var(--ink-primary)]">
                      {selectedTrace.name}
                    </span>
                    <span
                      className={`font-mono-code rounded px-1.5 py-0.5 text-[10px] ${
                        selectedTrace.status === 'error'
                          ? 'bg-[var(--status-err-soft)] text-[var(--status-err)]'
                          : 'bg-[var(--status-ok-soft)] text-[var(--status-ok)]'
                      }`}
                    >
                      {selectedTrace.status}
                    </span>
                  </div>
                  <div className="font-mono-code mt-0.5 text-[10px] text-[var(--ink-muted)]">
                    {selectedTrace.id} · agent={selectedTrace.agent_id}
                    {selectedTrace.model ? ` · ${selectedTrace.model}` : ''}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5 text-[14px]">
                    {(['formatted', 'request', 'response', 'raw'] as const).map((tb) => (
                      <button
                        key={tb}
                        type="button"
                        onClick={() => setInspectorTab(tb)}
                        className={`cursor-pointer rounded-md px-2 py-1 capitalize transition-colors ${
                          inspectorTab === tb
                            ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        {tb}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard
                        .writeText(JSON.stringify(selectedTrace, null, 2))
                        .catch(() => {});
                      setCopiedId(true);
                      window.setTimeout(() => setCopiedId(false), 1400);
                    }}
                    className="cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    title="Copy trace JSON"
                  >
                    {copiedId ? (
                      <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 text-[14px]">
                {inspectorTab === 'formatted' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
                        <div className="text-[14px] text-[var(--ink-muted)]">Duration</div>
                        <div className="font-mono-code mt-1 text-[14px] font-medium text-[var(--ink-primary)]">
                          {fmtMs(selectedTrace.duration_ms)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
                        <div className="text-[14px] text-[var(--ink-muted)]">Model Load</div>
                        <div className="font-mono-code mt-1 text-[14px] font-medium text-[var(--ink-primary)]">
                          {fmtMs(selectedTrace.load_duration_ms)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
                        <div className="text-[14px] text-[var(--ink-muted)]">Prompt Eval</div>
                        <div className="font-mono-code mt-1 text-[14px] font-medium text-[#75A9E6]">
                          {fmtMs(selectedTrace.prompt_eval_duration_ms)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
                        <div className="text-[14px] text-[var(--ink-muted)]">Decode Eval</div>
                        <div className="font-mono-code mt-1 text-[14px] font-medium text-[var(--status-ok)]">
                          {fmtMs(selectedTrace.eval_duration_ms)}
                        </div>
                      </div>
                    </div>

                    {selectedTrace.category === 'llm' && (
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
                          <div className="text-[14px] text-[var(--ink-muted)]">Prompt Tokens</div>
                          <div className="font-mono-code mt-1 text-[14px] text-[var(--ink-primary)]">
                            {fmtNum(selectedTrace.prompt_tokens)}
                          </div>
                        </div>
                        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
                          <div className="text-[14px] text-[var(--ink-muted)]">
                            Completion Tokens
                          </div>
                          <div className="font-mono-code mt-1 text-[14px] text-[var(--ink-primary)]">
                            {fmtNum(selectedTrace.completion_tokens)}
                          </div>
                        </div>
                        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
                          <div className="text-[14px] text-[var(--ink-muted)]">KV Cached</div>
                          <div className="font-mono-code mt-1 text-[14px] text-[var(--status-ok)]">
                            {fmtNum(selectedTrace.cached_tokens)}
                          </div>
                        </div>
                        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
                          <div className="text-[14px] text-[var(--ink-muted)]">Speed</div>
                          <div className="font-mono-code mt-1 text-[14px] text-[var(--accent)]">
                            {selectedTrace.tokens_per_sec
                              ? `${selectedTrace.tokens_per_sec.toFixed(1)} tok/s`
                              : '—'}
                          </div>
                        </div>
                      </div>
                    )}

                    {selectedTrace.category === 'context' && Object.keys(layerChars).length > 0 && (
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5">
                        <div className="mb-2 flex items-center justify-between text-[14px] font-medium text-[var(--ink-primary)]">
                          <span>Prompt Layer Character Counts</span>
                          <span className="font-mono-code text-[14px] text-[var(--ink-muted)]">
                            {selectedTrace.estimated_context_tokens?.toLocaleString() || 0} /{' '}
                            {selectedTrace.budget_tokens?.toLocaleString() || 32000} tok
                          </span>
                        </div>
                        <div className="font-mono-code space-y-1.5 text-[14px]">
                          {Object.entries(layerChars).map(([k, chars]) => (
                            <div
                              key={k}
                              className="flex items-center justify-between rounded-lg bg-[var(--bg-surface-muted)] px-2.5 py-1.5"
                            >
                              <span className="text-[var(--ink-primary)]">{k}</span>
                              <span className="text-[var(--ink-muted)]">
                                {chars.toLocaleString()} chars
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {Object.keys(selectedTrace.request || {}).length > 0 && (
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5">
                        <div className="mb-2 text-[14px] font-medium text-[var(--ink-secondary)]">
                          Request
                        </div>
                        <pre className="font-mono-code max-h-60 overflow-auto whitespace-pre-wrap break-all text-[14px] text-[var(--ink-primary)]">
                          {JSON.stringify(selectedTrace.request, null, 2)}
                        </pre>
                      </div>
                    )}

                    {Object.keys(selectedTrace.response || {}).length > 0 && (
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5">
                        <div className="mb-2 text-[14px] font-medium text-[var(--ink-secondary)]">
                          Response
                        </div>
                        <pre className="font-mono-code max-h-60 overflow-auto whitespace-pre-wrap break-all text-[14px] text-[var(--ink-primary)]">
                          {JSON.stringify(selectedTrace.response, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                )}

                {inspectorTab === 'request' && (
                  <pre className="font-mono-code overflow-auto whitespace-pre-wrap break-all rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 text-[14px] text-[var(--ink-primary)]">
                    {JSON.stringify(selectedTrace.request, null, 2)}
                  </pre>
                )}

                {inspectorTab === 'response' && (
                  <pre className="font-mono-code overflow-auto whitespace-pre-wrap break-all rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 text-[14px] text-[var(--ink-primary)]">
                    {JSON.stringify(selectedTrace.response, null, 2)}
                  </pre>
                )}

                {inspectorTab === 'raw' && (
                  <pre className="font-mono-code overflow-auto whitespace-pre-wrap break-all rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 text-[14px] text-[var(--ink-primary)]">
                    {JSON.stringify(selectedTrace, null, 2)}
                  </pre>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
