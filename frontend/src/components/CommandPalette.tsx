import {
  Activity,
  CornerDownLeft,
  LayoutGrid,
  MessageSquare,
  Plus,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionState } from '../types';
import type { NavPage } from './Sidebar';

interface CommandPaletteProps {
  open: boolean;
  sessions: SessionState[];
  activeSessionId: string | null;
  onClose: () => void;
  onNavigate: (page: NavPage, sessionId?: string) => void;
  onNewSession: () => void;
}

interface PaletteItem {
  id: string;
  group: 'Navigation' | 'Conversations' | 'Session Traces';
  label: string;
  subtitle?: string;
  page: NavPage;
  sessionId?: string;
  action?: () => void;
}

export function CommandPalette({
  open,
  sessions,
  activeSessionId,
  onClose,
  onNavigate,
  onNewSession,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIndex(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(t);
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const base: PaletteItem[] = [
      {
        id: 'nav-new-chat',
        group: 'Navigation',
        label: 'New chat',
        subtitle: 'Start a fresh agent conversation',
        page: 'chats',
        action: () => onNewSession(),
      },
      {
        id: 'nav-chats',
        group: 'Navigation',
        label: 'Dashboard & Chats',
        subtitle: '/chats — all sessions and local models',
        page: 'chats',
      },
      {
        id: 'nav-traces',
        group: 'Navigation',
        label: 'Usage & Traces Overview',
        subtitle: '/traces — aggregated telemetry across all sessions',
        page: 'traces',
      },
      {
        id: 'nav-settings',
        group: 'Navigation',
        label: 'Settings & MCP',
        subtitle: '/settings — runtime defaults, approval mode, MCP tools',
        page: 'settings',
      },
    ];

    if (activeSessionId) {
      const current = sessions.find((s) => s.id === activeSessionId);
      base.splice(2, 0, {
        id: 'nav-current-chat',
        group: 'Navigation',
        label: `Current chat: ${current?.title || activeSessionId}`,
        subtitle: `/chats/${activeSessionId}`,
        page: 'chat',
        sessionId: activeSessionId,
      });
    }

    const chatItems: PaletteItem[] = sessions.slice(0, 12).map((s) => ({
      id: `chat-${s.id}`,
      group: 'Conversations',
      label: s.title || 'Untitled Chat',
      subtitle: `${s.model} · ${s.status} · ${s.id}`,
      page: 'chat',
      sessionId: s.id,
    }));

    const traceItems: PaletteItem[] = sessions.slice(0, 10).map((s) => ({
      id: `trace-${s.id}`,
      group: 'Session Traces',
      label: `Trace: ${s.title || 'Untitled Chat'}`,
      subtitle: `/traces/${s.id} · ${s.model}`,
      page: 'trace',
      sessionId: s.id,
    }));

    const all = [...base, ...chatItems, ...traceItems];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.subtitle || '').toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q),
    );
  }, [activeSessionId, onNewSession, query, sessions]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (items.length ? (prev + 1) % items.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          items.length ? (prev - 1 + items.length) % items.length : 0,
        );
      } else if (e.key === 'Enter' && items[selectedIndex]) {
        e.preventDefault();
        const chosen = items[selectedIndex];
        if (chosen.action) {
          chosen.action();
        } else {
          onNavigate(chosen.page, chosen.sessionId);
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [items, onClose, onNavigate, open, selectedIndex]);

  if (!open) return null;

  const groups: PaletteItem['group'][] = ['Navigation', 'Conversations', 'Session Traces'];

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 px-4 pt-[12vh] backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search workspace"
        onClick={(e) => e.stopPropagation()}
        className="animate-enter w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl"
      >
        <div className="flex items-center gap-3 border-b border-[var(--border-hairline)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversations, traces, or commands..."
            className="w-full bg-transparent text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="max-h-[58vh] overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="px-3 py-8 text-center text-[14px] text-[var(--ink-muted)]">
              No matching pages, conversations, or traces.
            </div>
          ) : (
            groups.map((grp) => {
              const groupItems = items.filter((i) => i.group === grp);
              if (groupItems.length === 0) return null;
              return (
                <div key={grp} className="mb-2 last:mb-0">
                  <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
                    {grp}
                  </div>
                  <div className="space-y-0.5">
                    {groupItems.map((item) => {
                      const idx = items.indexOf(item);
                      const active = idx === selectedIndex;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onMouseEnter={() => setSelectedIndex(idx)}
                          onClick={() => {
                            if (item.action) {
                              item.action();
                            } else {
                              onNavigate(item.page, item.sessionId);
                            }
                            onClose();
                          }}
                          className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            active
                              ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                              : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            {item.id === 'nav-new-chat' ? (
                              <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            ) : item.page === 'chats' ? (
                              <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                            ) : item.page === 'chat' ? (
                              <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                            ) : item.page === 'traces' || item.page === 'trace' ? (
                              <Activity className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                            ) : (
                              <Settings className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                            )}
                            <div className="min-w-0">
                              <div className="truncate text-[14px] font-medium">{item.label}</div>
                              {item.subtitle && (
                                <div className="font-mono-code truncate text-[14px] text-[var(--ink-muted)]">
                                  {item.subtitle}
                                </div>
                              )}
                            </div>
                          </div>
                          {active && (
                            <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
