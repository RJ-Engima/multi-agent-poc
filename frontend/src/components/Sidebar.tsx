import {
  Activity,
  BarChart3,
  Bot,
  Clock,
  Cpu,
  LayoutGrid,
  MessageSquare,
  Moon,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
  Star,
  Sun,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { SessionState } from '../types';
import { ClaudeMark } from './ClaudeMark';

export type NavPage = 'chats' | 'chat' | 'traces' | 'trace' | 'settings';
export type ThemeMode = 'dark' | 'light';

interface SidebarProps {
  open: boolean;
  sessions: SessionState[];
  activeSession: SessionState | null;
  selectedAgentId: string;
  activePage: NavPage;
  theme: ThemeMode;
  traceCount?: number;
  onNavigate: (page: NavPage, sessionId?: string) => void;
  onSelectAgent: (agentId: string) => void;
  onNewSession: () => void;
  onCollapse: () => void;
  onToggleTheme: () => void;
  onRequestDeleteSession: (session: SessionState) => void;
  onKillSubagents: () => void;
}

const STARRED_KEY = 'claude_local_starred_sessions';

function loadStarred(): Set<string> {
  try {
    const raw = localStorage.getItem(STARRED_KEY);
    return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
  } catch {
    return new Set();
  }
}

function getDateGroup(ts: string): 'Today' | 'Yesterday' | 'Previous 7 Days' {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return 'Today';
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  const time = d.getTime();
  if (time >= startToday) return 'Today';
  if (time >= startYesterday) return 'Yesterday';
  return 'Previous 7 Days';
}

export function Sidebar({
  open,
  sessions,
  activeSession,
  selectedAgentId,
  activePage,
  theme,
  traceCount = 0,
  onNavigate,
  onSelectAgent,
  onNewSession,
  onCollapse,
  onToggleTheme,
  onRequestDeleteSession,
  onKillSubagents,
}: SidebarProps) {
  const [query, setQuery] = useState('');
  const [starredIds, setStarredIds] = useState<Set<string>>(() => loadStarred());

  const toggleStar = (id: string) => {
    setStarredIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(STARRED_KEY, JSON.stringify(Array.from(next)));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        (s.title || '').toLowerCase().includes(q) ||
        (s.model || '').toLowerCase().includes(q) ||
        (s.workspace_path || '').toLowerCase().includes(q),
    );
  }, [query, sessions]);

  const starred = useMemo(
    () => filtered.filter((s) => starredIds.has(s.id)),
    [filtered, starredIds],
  );

  const grouped = useMemo(() => {
    const buckets: Record<'Today' | 'Yesterday' | 'Previous 7 Days', SessionState[]> = {
      Today: [],
      Yesterday: [],
      'Previous 7 Days': [],
    };
    for (const s of filtered) {
      if (starredIds.has(s.id)) continue;
      buckets[getDateGroup(s.updated_at || s.created_at)].push(s);
    }
    return buckets;
  }, [filtered, starredIds]);

  if (!open) return null;

  const subagents = activeSession?.subagents || [];
  const processes = activeSession?.background_tasks || [];
  const schedules = activeSession?.schedules || [];
  const activeProcesses = processes.filter((p) => p.status === 'running');
  const activeSchedules = schedules.filter((s) => s.status === 'active');
  const runningSubagents = subagents.filter((a) => a.status === 'working');
  const currentChatId = activeSession?.id || sessions[0]?.id || 'new';

  const workspaceShort = activeSession?.workspace_path
    ? activeSession.workspace_path.split('/').filter(Boolean).pop() || activeSession.workspace_path
    : 'Local workspace';

  const groups: Array<'Today' | 'Yesterday' | 'Previous 7 Days'> = [
    'Today',
    'Yesterday',
    'Previous 7 Days',
  ];

  return (
    <aside
      className="fixed inset-y-0 left-0 z-40 flex h-full w-[264px] shrink-0 select-none flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] shadow-xl md:static md:shadow-none"
      aria-label="Workspace navigation"
    >
      {/* Top Desktop Brand & Collapse (exact port 5179 style) */}
      <div className="flex h-12 shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={() => onNavigate('chats')}
          className="flex cursor-pointer items-center gap-2 text-left"
        >
          <ClaudeMark size={18} />
          <span className="font-serif-editorial text-[18px] font-medium tracking-[-0.01em] text-[var(--ink-primary)]">
            Claude
          </span>
          <span className="rounded bg-[var(--bg-active)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-muted)]">
            Local
          </span>
        </button>
        <button
          type="button"
          onClick={onCollapse}
          title="Collapse sidebar"
          className="cursor-pointer rounded-lg p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>

      {/* 3-Way Segmented Switcher (Chats / Chat / Traces) matching port 5179 pill */}
      <div className="px-3 pb-2.5">
        <div className="grid grid-cols-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-hover)] p-0.5 text-[14px]">
          <button
            type="button"
            onClick={() => onNavigate('chats')}
            className={`flex cursor-pointer items-center justify-center gap-1 rounded-md py-1 font-medium transition-colors ${
              activePage === 'chats'
                ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-2xs'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            Chats
          </button>
          <button
            type="button"
            onClick={() => onNavigate('chat', activePage === 'chat' && !activeSession ? 'new' : currentChatId)}
            className={`flex cursor-pointer items-center justify-center gap-1 rounded-md py-1 font-medium transition-colors ${
              activePage === 'chat'
                ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-2xs'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Chat
          </button>
          <button
            type="button"
            onClick={() => onNavigate('traces')}
            className={`flex cursor-pointer items-center justify-center gap-1 rounded-md py-1 font-medium transition-colors ${
              activePage === 'traces' || activePage === 'trace'
                ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-2xs'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            Traces
          </button>
        </div>
      </div>

      {/* Console-style Action Links */}
      <div className="mb-2 space-y-0.5 border-b border-[var(--border-hairline)] px-2 pb-2">
        <button
          type="button"
          onClick={onNewSession}
          className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[14px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
        >
          <span className="flex items-center gap-2">
            <Plus className="h-3.5 w-3.5 text-[var(--accent)]" />
            New chat
          </span>
          <kbd className="font-mono-code text-[10px] text-[var(--ink-muted)]">⌘N</kbd>
        </button>

        {activeSession && (
          <button
            type="button"
            onClick={() => onNavigate('trace', activeSession.id)}
            className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[14px] transition-colors ${
              activePage === 'trace'
                ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Activity className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
              <span>Session Trace</span>
            </span>
            {traceCount > 0 && (
              <span className="font-mono-code rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)] tabular-nums">
                {traceCount}
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[14px] transition-colors ${
            activePage === 'settings'
              ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <Settings className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
          <span>Settings &amp; MCP</span>
        </button>
      </div>

      {/* Inline Filter Search */}
      <div className="px-3 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter chats..."
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-transparent py-1.5 pr-2.5 pl-8 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--border-strong)] focus:outline-none"
          />
        </div>
      </div>

      {/* Grouped Conversations + Agent Tree */}
      <div className="flex-1 space-y-4 overflow-y-auto px-2 py-1">
        {starred.length > 0 && (
          <div>
            <div className="px-2 pb-1 text-[14px] font-medium text-[var(--ink-muted)]">
              Starred
            </div>
            <div className="space-y-0.5">
              {starred.map((conv) => (
                <ConversationRow
                  key={conv.id}
                  conv={conv}
                  starred={true}
                  active={
                    activeSession?.id === conv.id &&
                    (activePage === 'chat' || activePage === 'trace')
                  }
                  onSelect={() => onNavigate('chat', conv.id)}
                  onToggleStar={() => toggleStar(conv.id)}
                  onDelete={() => onRequestDeleteSession(conv)}
                />
              ))}
            </div>
          </div>
        )}

        {groups.map((grp) => {
          const list = grouped[grp];
          if (list.length === 0) return null;
          return (
            <div key={grp}>
              <div className="px-2 pb-1 text-[14px] font-medium text-[var(--ink-muted)]">
                {grp}
              </div>
              <div className="space-y-0.5">
                {list.map((conv) => (
                  <ConversationRow
                    key={conv.id}
                    conv={conv}
                    starred={starredIds.has(conv.id)}
                    active={
                      activeSession?.id === conv.id &&
                      (activePage === 'chat' || activePage === 'trace')
                    }
                    onSelect={() => onNavigate('chat', conv.id)}
                    onToggleStar={() => toggleStar(conv.id)}
                    onDelete={() => onRequestDeleteSession(conv)}
                  />
                ))}
              </div>
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div className="px-3 py-6 text-center text-[14px] text-[var(--ink-muted)]">
            No matching conversations
          </div>
        )}

        {/* Active Session Agents */}
        {activeSession && (
          <div className="border-t border-[var(--border-hairline)] pt-3">
            <div className="flex items-center justify-between px-2 pb-1">
              <span className="text-[14px] font-medium text-[var(--ink-muted)]">Agents</span>
              {runningSubagents.length > 0 && (
                <button
                  type="button"
                  onClick={onKillSubagents}
                  className="cursor-pointer text-[10px] font-medium text-[var(--status-err)] hover:underline"
                >
                  Stop all
                </button>
              )}
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  onSelectAgent('coordinator');
                  if (activePage !== 'chat') onNavigate('chat', activeSession.id);
                }}
                className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-[14px] transition-colors ${
                  selectedAgentId === 'coordinator' && activePage === 'chat'
                    ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  <span className="truncate">Coordinator</span>
                </span>
                <span className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                  {activeSession.status}
                </span>
              </button>

              {subagents.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => {
                    onSelectAgent(sub.id);
                    if (activePage !== 'chat') onNavigate('chat', activeSession.id);
                  }}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-lg py-1.5 pr-2 pl-4 text-left text-[14px] transition-colors ${
                    selectedAgentId === sub.id
                      ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Bot className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
                    <span className="truncate">{sub.role}</span>
                  </span>
                  <span className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                    {sub.status}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Active Background Tasks & Schedules */}
        {(activeProcesses.length > 0 || activeSchedules.length > 0) && (
          <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
            {activeProcesses.map((proc) => (
              <div
                key={proc.id}
                className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[14px]"
              >
                <Terminal className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                <span className="font-mono-code truncate text-[var(--ink-secondary)]">
                  {proc.command}
                </span>
              </div>
            ))}
            {activeSchedules.map((sch) => (
              <div
                key={sch.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[14px]"
              >
                <span className="flex min-w-0 items-center gap-1.5 text-[var(--ink-secondary)]">
                  <Clock className="h-3 w-3 shrink-0 text-[var(--status-warn)]" />
                  <span className="truncate">{sch.prompt}</span>
                </span>
                <span className="font-mono-code shrink-0 text-[10px] text-[var(--ink-muted)]">
                  #{sch.iterations}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Footer matching port 5179 org card + theme toggle */}
      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] p-2.5">
        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
        >
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] text-[14px] font-semibold text-[var(--ink-primary)]">
            C
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-medium text-[var(--ink-primary)]">
              {activeSession ? activeSession.model : 'Local Runtime'}
            </div>
            <div className="truncate text-[10px] text-[var(--ink-muted)]">{workspaceShort}</div>
          </div>
          <Settings className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}
          className="cursor-pointer rounded-lg p-2 text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >
          {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
        </button>
      </div>
    </aside>
  );
}

function ConversationRow({
  conv,
  starred,
  active,
  onSelect,
  onToggleStar,
  onDelete,
}: {
  conv: SessionState;
  starred: boolean;
  active: boolean;
  onSelect: () => void;
  onToggleStar: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={`group flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[14px] transition-colors ${
        active
          ? 'bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
          : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="min-w-0 flex-1 cursor-pointer truncate text-left"
      >
        {conv.title || 'New Task'}
      </button>
      <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleStar();
          }}
          title={starred ? 'Unstar' : 'Star'}
          className="cursor-pointer rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--accent)]"
        >
          <Star
            className={`h-3 w-3 ${starred ? 'fill-[var(--accent)] text-[var(--accent)]' : ''}`}
          />
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          title="Delete chat"
          className="cursor-pointer rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--status-err)]"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}
