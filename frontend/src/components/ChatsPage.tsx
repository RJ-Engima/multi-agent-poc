import {
  Activity,
  ArrowRight,
  Cpu,
  Folder,
  MessageSquare,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { SessionState, TracesOverviewResponse } from '../types';
import { ClaudeMark } from './ClaudeMark';

interface ChatsPageProps {
  sidebarOpen: boolean;
  sessions: SessionState[];
  activeSessionId: string | null;
  onOpenChat: (sessionId: string) => void;
  onOpenTraces: (sessionId?: string) => void;
  onOpenSettings: () => void;
  onOpenSearch: () => void;
  onNewChat: () => void;
  onRequestDeleteChat: (session: SessionState) => void;
  onOpenSidebar: () => void;
}

function formatRelative(ts: string): string {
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

function compactNum(n: number): string {
  if (!n) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function getGreeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

const STATUS_STYLE: Record<string, string> = {
  working: 'bg-[var(--accent-soft)] text-[var(--accent)]',
  waiting: 'bg-[var(--status-warn-soft)] text-[var(--status-warn)]',
  idle: 'bg-[var(--bg-surface-muted)] text-[var(--ink-muted)]',
  error: 'bg-[var(--status-err-soft)] text-[var(--status-err)]',
};

const MODEL_CARD_PALETTE = [
  { bg: 'bg-[#75A9E6]', stroke: '#10243C' },
  { bg: 'bg-[#F49D76]', stroke: '#2F150B' },
  { bg: 'bg-[#EBEAE3]', stroke: '#1B1B19' },
  { bg: 'bg-[#BCD1C9]', stroke: '#142620' },
];

export function ChatsPage({
  sidebarOpen,
  sessions,
  activeSessionId,
  onOpenChat,
  onOpenTraces,
  onOpenSettings,
  onOpenSearch,
  onNewChat,
  onRequestDeleteChat,
  onOpenSidebar,
}: ChatsPageProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'working' | 'waiting' | 'idle'>('all');
  const [overview, setOverview] = useState<TracesOverviewResponse | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [defaultModel, setDefaultModel] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.getTracesOverview(40).catch(() => null),
      api.listModels().catch(() => null),
      api.getSettings().catch(() => null),
    ]).then(([ov, mRes, sRes]) => {
      if (cancelled) return;
      if (ov) setOverview(ov);
      if (mRes) setModels((mRes.models || []).map((m) => m.name));
      if (sRes) setDefaultModel(sRes.default_model || '');
    });
    return () => {
      cancelled = true;
    };
  }, [sessions.length]);

  const sessionStatsMap = useMemo(() => {
    const map = new Map<string, TracesOverviewResponse['sessions'][number]['summary']>();
    for (const s of overview?.sessions || []) {
      map.set(s.session_id, s.summary);
    }
    return map;
  }, [overview]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.model.toLowerCase().includes(q) ||
        (s.workspace_path || '').toLowerCase().includes(q)
      );
    });
  }, [query, sessions, statusFilter]);

  const activeWorkers = sessions.filter(
    (s) => s.status === 'working' || s.status === 'waiting',
  ).length;
  const totals = overview?.totals;
  const totalTokens = (totals?.prompt_tokens || 0) + (totals?.completion_tokens || 0);
  const cacheHitPct = totals?.cache_hit_pct
    ? Math.round(totals.cache_hit_pct)
    : totals && totals.prompt_tokens > 0
      ? Math.round((totals.cached_tokens / totals.prompt_tokens) * 100)
      : 0;

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* TopBar matching port 5179 TopBar.tsx */}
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
          <span className="text-[14px] font-medium text-[var(--ink-primary)]">Dashboard</span>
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

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onOpenTraces()}
            className="hidden cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] sm:inline-flex"
          >
            <Activity className="h-3.5 w-3.5" />
            Traces
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="hidden cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] sm:inline-flex"
          >
            <Settings className="h-3.5 w-3.5" />
            Settings
          </button>
          <button
            type="button"
            onClick={onNewChat}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--ink-primary)] px-3 py-1 text-[14px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" />
            New chat
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
        <div className="mx-auto max-w-6xl space-y-7">
          {/* Editorial Anthropic Serif Greeting */}
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="font-serif-editorial text-[30px] leading-tight font-normal text-[var(--ink-primary)]">
                {getGreeting()}
              </h1>
              <p className="mt-1 text-[14px] text-[var(--ink-muted)]">
                Local autonomous agent workspace, live runtime telemetry, and conversation history.
              </p>
            </div>
            <div className="font-mono-code flex items-center gap-2 text-[14px] text-[var(--ink-muted)]">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1">
                <ClaudeMark size={12} />
                {defaultModel || sessions[0]?.model || 'Local model'}
              </span>
            </div>
          </div>

          {/* 3 Real KPI Cards */}
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
              <div className="flex items-center justify-between">
                <span className="text-[14px] text-[var(--ink-secondary)]">Sessions</span>
                <button
                  type="button"
                  onClick={() => onOpenTraces()}
                  className="cursor-pointer text-[14px] text-[var(--ink-muted)] underline-offset-2 hover:text-[var(--ink-primary)] hover:underline"
                >
                  View traces
                </button>
              </div>
              <div className="mt-2.5 flex items-baseline gap-2.5">
                <span className="font-mono-code text-[26px] font-medium tracking-tight text-[var(--ink-primary)] tabular-nums">
                  {sessions.length}
                </span>
                <span className="text-[14px] text-[var(--ink-muted)]">
                  {activeWorkers > 0 ? `${activeWorkers} active now` : 'all idle'}
                </span>
              </div>
              <div className="mt-3 text-[14px] text-[var(--ink-muted)]">
                {totals ? `${totals.subagents} subagents spawned across runs` : 'Session store'}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
              <div className="flex items-center justify-between">
                <span className="text-[14px] text-[var(--ink-secondary)]">Tokens &amp; KV cache</span>
                <span
                  className={`font-mono-code rounded-full px-2 py-0.5 text-[10px] ${
                    cacheHitPct > 0
                      ? 'bg-[var(--status-ok-soft)] text-[var(--status-ok)]'
                      : 'bg-[var(--bg-surface-muted)] text-[var(--ink-muted)]'
                  }`}
                >
                  {cacheHitPct}% cache hit
                </span>
              </div>
              <div className="mt-2.5 flex items-baseline gap-2.5">
                <span className="font-mono-code text-[26px] font-medium tracking-tight text-[var(--ink-primary)] tabular-nums">
                  {compactNum(totalTokens)}
                </span>
                <span className="font-mono-code text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {compactNum(totals?.prompt_tokens || 0)} in / {compactNum(totals?.completion_tokens || 0)} out
                </span>
              </div>
              <div className="mt-3 text-[12px] text-[var(--ink-muted)] tabular-nums">
                {compactNum(totals?.cached_tokens || 0)} cached prompt tokens reused
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
              <div className="flex items-center justify-between">
                <span className="text-[14px] text-[var(--ink-secondary)]">Execution telemetry</span>
                <span className="font-mono-code text-[12px] text-[var(--ink-muted)] tabular-nums">
                  {totals?.llm_calls || 0} LLM calls
                </span>
              </div>
              <div className="mt-2.5 flex items-baseline gap-2.5">
                <span className="font-mono-code text-[26px] font-medium tracking-tight text-[var(--ink-primary)] tabular-nums">
                  {totals?.avg_tokens_per_sec ? `${totals.avg_tokens_per_sec.toFixed(1)}` : '—'}
                </span>
                <span className="text-[14px] text-[var(--ink-muted)]">avg tok/s</span>
              </div>
              <div className="font-mono-code mt-3 flex items-center gap-3 text-[12px] text-[var(--ink-muted)] tabular-nums">
                <span>{totals?.tool_calls || 0} tool calls</span>
                {(totals?.tool_errors || 0) > 0 && (
                  <span className="text-[var(--status-err)]">{totals?.tool_errors} errors</span>
                )}
              </div>
            </div>
          </div>

          {/* Local Models Strip (Claude Console pastel tiles) */}
          {models.length > 0 && (
            <section>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-[14px] font-medium text-[var(--ink-primary)]">Available models</h2>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="cursor-pointer text-[14px] text-[var(--accent)] hover:underline"
                >
                  Configure defaults
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {models.slice(0, 4).map((modelName, idx) => {
                  const palette = MODEL_CARD_PALETTE[idx % MODEL_CARD_PALETTE.length];
                  const isDefault = modelName === defaultModel;
                  const usedCount = sessions.filter((s) => s.model === modelName).length;
                  return (
                    <button
                      key={modelName}
                      type="button"
                      onClick={() => setQuery(modelName)}
                      className="group cursor-pointer overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-left transition-colors hover:border-[var(--border-strong)]"
                    >
                      <div
                        className={`flex h-16 items-center justify-center ${palette.bg} transition group-hover:brightness-105`}
                      >
                        <Cpu className="h-6 w-6 opacity-80" style={{ color: palette.stroke }} />
                      </div>
                      <div className="p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono-code truncate text-[14px] font-medium text-[var(--ink-primary)]">
                            {modelName}
                          </span>
                          {isDefault && (
                            <span className="shrink-0 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--ink-secondary)]">
                              Default
                            </span>
                          )}
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] text-[var(--ink-muted)]">
                          <span className="rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5">
                            {usedCount} {usedCount === 1 ? 'chat' : 'chats'}
                          </span>
                          <span className="rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5">
                            Tool calling
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Conversations Ledger Table */}
          <section className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-[var(--accent)]" />
                <h2 className="text-[14px] font-medium text-[var(--ink-primary)]">
                  Conversations
                </h2>
                <span className="font-mono-code rounded-full bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[10px] text-[var(--ink-muted)] tabular-nums">
                  {filtered.length}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter chats or model..."
                    className="w-56 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-1.5 pr-3 pl-8 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                </div>

                <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[14px]">
                  {(['all', 'working', 'waiting', 'idle'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setStatusFilter(st)}
                      className={`cursor-pointer rounded-md px-2 py-1 capitalize transition-colors ${
                        statusFilter === st
                          ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
                          : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)]">
                  <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                </div>
                <p className="mt-3 text-[14px] font-medium text-[var(--ink-primary)]">
                  {sessions.length === 0 ? 'Start your first conversation' : 'No matching conversations'}
                </p>
                <p className="mt-1 max-w-sm text-[14px] text-[var(--ink-muted)]">
                  {sessions.length === 0
                    ? 'Create a chat to inspect tool calls, context layers, subagents, and live span traces.'
                    : 'Clear the filter or start a new chat.'}
                </p>
                <button
                  type="button"
                  onClick={onNewChat}
                  className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--ink-primary)] px-3.5 py-1.5 text-[14px] font-medium text-[var(--bg-canvas)] hover:opacity-90"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New chat
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[14px]">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)] text-[14px] font-medium text-[var(--ink-muted)]">
                      <th className="px-4 py-2.5 font-medium">Title</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-3 py-2.5 font-medium">Model</th>
                      <th className="px-3 py-2.5 font-medium">Tokens / Spans</th>
                      <th className="px-3 py-2.5 font-medium">Workspace</th>
                      <th className="px-3 py-2.5 font-medium">Updated</th>
                      <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {filtered.map((s) => {
                      const isCurrent = s.id === activeSessionId;
                      const sum = sessionStatsMap.get(s.id);
                      const tokens = sum ? sum.prompt_tokens + sum.completion_tokens : 0;
                      const workspaceBase = s.workspace_path
                        ? s.workspace_path.split('/').filter(Boolean).pop() || s.workspace_path
                        : '—';

                      return (
                        <tr
                          key={s.id}
                          onClick={() => onOpenChat(s.id)}
                          className={`group cursor-pointer transition-colors hover:bg-[var(--bg-hover)] ${
                            isCurrent ? 'bg-[var(--bg-active)]/40' : ''
                          }`}
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-[var(--ink-primary)]">
                                {s.title || 'New Task'}
                              </span>
                              {s.subagents.length > 0 && (
                                <span className="font-mono-code rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--ink-secondary)]">
                                  {s.subagents.length} sub
                                </span>
                              )}
                            </div>
                            <div className="font-mono-code mt-0.5 text-[10px] text-[var(--ink-muted)]">
                              {s.id}
                            </div>
                          </td>
                          <td className="px-3 py-3">
                            <span
                              className={`font-mono-code inline-flex items-center rounded-full px-2 py-0.5 text-[10px] ${
                                STATUS_STYLE[s.status] || STATUS_STYLE.idle
                              }`}
                            >
                              {s.status}
                            </span>
                          </td>
                          <td className="font-mono-code px-3 py-3 text-[14px] text-[var(--ink-secondary)]">
                            {s.model}
                          </td>
                          <td className="font-mono-code px-3 py-3 text-[14px] text-[var(--ink-muted)] tabular-nums">
                            {sum ? (
                              <span>
                                {compactNum(tokens)} tok · {sum.total_traces} spans
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <span className="font-mono-code inline-flex max-w-[160px] items-center gap-1 truncate text-[14px] text-[var(--ink-muted)]">
                              <Folder className="h-3 w-3 shrink-0" />
                              <span className="truncate">{workspaceBase}</span>
                            </span>
                          </td>
                          <td className="font-mono-code px-3 py-3 text-[14px] text-[var(--ink-muted)] tabular-nums">
                            {formatRelative(s.updated_at)}
                          </td>
                          <td
                            className="px-4 py-3 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => onOpenTraces(s.id)}
                                className="cursor-pointer rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-1 text-[14px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                              >
                                Trace
                              </button>
                              <button
                                type="button"
                                onClick={() => onOpenChat(s.id)}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] px-2 py-1 text-[14px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                              >
                                Open
                                <ArrowRight className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Delete ${s.title}`}
                                onClick={() => onRequestDeleteChat(s)}
                                className="cursor-pointer rounded-md p-1.5 text-[var(--ink-muted)] hover:bg-[var(--status-err-soft)] hover:text-[var(--status-err)]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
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
          </section>
        </div>
      </div>
    </div>
  );
}
