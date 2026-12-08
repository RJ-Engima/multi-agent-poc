import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { ChatPane } from './components/ChatPane';
import { ChatsPage } from './components/ChatsPage';
import { CommandPalette } from './components/CommandPalette';
import { ConfirmDialog } from './components/ConfirmDialog';
import { ArtifactPanel, RuntimeInspectorModal } from './components/InspectorPane';
import { SettingsPage } from './components/SettingsPage';
import { Sidebar, type NavPage, type ThemeMode } from './components/Sidebar';
import { TracesPage } from './components/TracesPage';
import type {
  ApprovalRequest,
  ArtifactMeta,
  BackgroundTaskRecord,
  ContextSnapshot,
  QuestionRequest,
  ScheduleRecord,
  SessionEvent,
  SessionState,
  StepItem,
  SubagentRecord,
  TimelineEntry,
  TraceRecord,
} from './types';

function finishAgentTimeline(
  entries: TimelineEntry[],
  agentId: string,
  timestamp: string,
  toolStatus: 'error' | 'stopped',
): TimelineEntry[] {
  return entries.map((entry) => {
    if (entry.agent_id !== agentId) return entry;
    const hasRunningTools = entry.tool_calls?.some((call) => call.status === 'running') || false;
    if (!entry.streaming && !hasRunningTools) return entry;
    return {
      ...entry,
      streaming: false,
      completedAt: entry.completedAt || timestamp,
      tool_calls: entry.tool_calls?.map((call) =>
        call.status === 'running' ? { ...call, status: toolStatus } : call,
      ),
    };
  });
}

function applyEventsToTimeline(
  prev: TimelineEntry[],
  evt: SessionEvent,
): TimelineEntry[] {
  const { type, payload, agent_id, id, timestamp } = evt;

  if (type === 'status_changed' && agent_id === 'coordinator' && payload.status !== 'working') {
    return finishAgentTimeline(prev, agent_id, timestamp, 'stopped');
  }

  if (type === 'subagent_finished') {
    return finishAgentTimeline(prev, agent_id, timestamp, payload.status === 'failed' ? 'error' : 'stopped');
  }

  if (type === 'subagents_killed') {
    const killedIds = new Set((payload.ids as string[]) || []);
    return [...killedIds].reduce<TimelineEntry[]>(
      (entries, killedId) => finishAgentTimeline(entries, killedId, timestamp, 'stopped'),
      prev,
    );
  }

  if (type === 'user_message') {
    return [
      ...prev,
      {
        id,
        agent_id: 'user',
        kind: 'user',
        content: String(payload.content || ''),
        timestamp,
      },
    ];
  }

  if (type === 'wakeup_received') {
    return [
      ...prev,
      {
        id,
        agent_id,
        kind: 'wakeup',
        content: String(payload.preview || ''),
        meta: {
          source: String(payload.source || ''),
          kind: String(payload.kind || ''),
        },
        timestamp,
      },
    ];
  }

  if (type === 'context_compacted') {
    return [
      ...prev,
      {
        id,
        agent_id,
        kind: 'compacted',
        content: `Compaction #${String(payload.compaction_count || 1)} complete.`,
        timestamp,
      },
    ];
  }

  if (type === 'artifact_updated') {
    const artId = String(payload.id || id);
    const name = String(payload.name || 'Artifact');
    const summary = String(payload.summary || 'Saved artifact');
    return [
      ...prev,
      {
        id: `art_card_${artId}_${id}`,
        agent_id,
        kind: 'artifact',
        content: summary,
        meta: { artifact_id: artId, name },
        timestamp,
      },
    ];
  }

  if (type === 'agent_error') {
    return [
      ...finishAgentTimeline(prev, agent_id, timestamp, 'error'),
      {
        id,
        agent_id,
        kind: 'error',
        content: String(payload.error || 'Unknown error'),
        timestamp,
      },
    ];
  }

  if (type === 'assistant_start') {
    const msgId = String(payload.message_id || id);
    if (prev.some((e) => e.id === msgId)) return prev;
    return [
      ...prev,
      {
        id: msgId,
        agent_id,
        kind: 'assistant',
        content: '',
        thinking: '',
        streaming: true,
        tool_calls: [],
        timestamp,
      },
    ];
  }

  if (type === 'thinking_delta') {
    const msgId = String(payload.message_id || '');
    const delta = String(payload.delta || '');
    return prev.map((e) =>
      e.id === msgId ? { ...e, thinking: (e.thinking || '') + delta } : e,
    );
  }

  if (type === 'text_delta') {
    const msgId = String(payload.message_id || '');
    const delta = String(payload.delta || '');
    return prev.map((e) =>
      e.id === msgId ? { ...e, content: e.content + delta } : e,
    );
  }

  if (type === 'assistant_done') {
    const msgId = String(payload.message_id || id);
    const toolCalls = Array.isArray(payload.tool_calls)
      ? payload.tool_calls
          .map((value) => {
            const call = value as Record<string, unknown>;
            const callId = String(call.id || '');
            if (!callId) return null;
            return {
              call_id: callId,
              name: String(call.name || ''),
              arguments: (call.arguments as Record<string, unknown>) || {},
              status: 'running' as const,
            };
          })
          .filter((call): call is NonNullable<typeof call> => call !== null)
      : [];
    const exists = prev.some((e) => e.id === msgId);
    if (!exists) {
      return [
        ...prev,
        {
          id: msgId,
          agent_id,
          kind: 'assistant',
          content: String(payload.content ?? ''),
          thinking: String(payload.thinking ?? ''),
          streaming: false,
          tool_calls: toolCalls,
          timestamp,
          completedAt: timestamp,
        },
      ];
    }
    return prev.map((e) =>
      e.id === msgId
        ? {
            ...e,
            content: String(payload.content ?? e.content),
            thinking: String(payload.thinking ?? (e.thinking || '')),
            streaming: false,
            completedAt: timestamp,
            tool_calls: toolCalls.length > 0 ? toolCalls : e.tool_calls,
          }
        : e,
    );
  }

  if (type === 'tool_started') {
    const callId = String(payload.call_id || '');
    const name = String(payload.name || '');
    const args = (payload.arguments as Record<string, unknown>) || {};
    const idx = [...prev]
      .reverse()
      .findIndex((e) => e.kind === 'assistant' && e.agent_id === agent_id);
    if (idx === -1) return prev;
    const realIdx = prev.length - 1 - idx;
    const copy = [...prev];
    const target = copy[realIdx];
    const existingCalls = target.tool_calls || [];
    if (existingCalls.some((c) => c.call_id === callId)) return prev;
    copy[realIdx] = {
      ...target,
      tool_calls: [
        ...existingCalls,
        { call_id: callId, name, arguments: args, status: 'running' },
      ],
    };
    return copy;
  }

  if (type === 'tool_finished') {
    const callId = String(payload.call_id || '');
    const output = String(payload.output || '');
    const isError = Boolean(payload.is_error);
    return prev.map((e) => {
      if (!e.tool_calls || !e.tool_calls.some((c) => c.call_id === callId)) {
        return e;
      }
      return {
        ...e,
        tool_calls: e.tool_calls.map((c) =>
          c.call_id === callId
            ? { ...c, status: isError ? 'error' : 'done', output }
            : c,
        ),
      };
    });
  }

  return prev;
}

export default function App() {
  const [sessions, setSessions] = useState<SessionState[]>([]);
  const [activeSession, setActiveSession] = useState<SessionState | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('coordinator');
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [contextSnapshot, setContextSnapshot] = useState<ContextSnapshot | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(false);
  const [artifactPanelOpen, setArtifactPanelOpen] = useState<boolean>(false);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('claude_local_theme');
      return saved === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const [liveTraces, setLiveTraces] = useState<TraceRecord[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<SessionState | null>(null);
  const [deletingChat, setDeletingChat] = useState<boolean>(false);
  const [draftConfig, setDraftConfig] = useState<{
    model: string;
    workspace_path: string;
    approval_mode: 'auto' | 'balanced' | 'strict';
    deep_thinking: boolean;
  }>({
    model: 'gemma4:12b-mlx',
    workspace_path: '',
    approval_mode: 'balanced',
    deep_thinking: false,
  });

  useEffect(() => {
    void api
      .getSettings()
      .then((s) => {
        setDraftConfig((prev) => ({
          ...prev,
          model: prev.model || s.default_model,
          workspace_path: prev.workspace_path || s.default_workspace_dir,
          approval_mode: s.default_approval_mode || prev.approval_mode,
        }));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('claude_local_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const parseRoute = useCallback((): { page: NavPage; sessionId?: string | null } => {
    const path = window.location.pathname.replace(/\/+$/, '') || '/';
    if (path === '/traces') {
      const qs = new URLSearchParams(window.location.search);
      const qSid = qs.get('session');
      return qSid ? { page: 'trace', sessionId: qSid } : { page: 'traces' };
    }
    if (path.startsWith('/traces/')) {
      const sid = decodeURIComponent(path.slice('/traces/'.length));
      if (sid) return { page: 'trace', sessionId: sid };
      return { page: 'traces' };
    }
    if (path === '/settings') return { page: 'settings' };
    if (path === '/chats') return { page: 'chats' };
    if (path === '/chats/new') return { page: 'chat', sessionId: 'new' };
    if (path.startsWith('/chats/')) {
      const sid = decodeURIComponent(path.slice('/chats/'.length));
      if (sid) return { page: 'chat', sessionId: sid };
    }
    return { page: 'chats' };
  }, []);

  const [route, setRoute] = useState<{ page: NavPage; sessionId?: string | null }>(() =>
    parseRoute(),
  );
  const [commandOpen, setCommandOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((o) => !o);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        void handleNewSession();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const navigate = useCallback((page: NavPage, sessionId?: string, replace = false) => {
    let url = '/chats';
    if (page === 'chat' && sessionId) {
      url = `/chats/${encodeURIComponent(sessionId)}`;
    } else if (page === 'traces') {
      url = '/traces';
    } else if (page === 'trace' && sessionId) {
      url = `/traces/${encodeURIComponent(sessionId)}`;
    } else if (page === 'settings') {
      url = '/settings';
    }
    if (replace) {
      window.history.replaceState(null, '', url);
    } else if (window.location.pathname + window.location.search !== url) {
      window.history.pushState(null, '', url);
    }
    setRoute({ page, sessionId: sessionId || null });
  }, []);

  useEffect(() => {
    if (window.location.pathname === '/') {
      window.history.replaceState(null, '', '/chats');
    }
    const onPop = () => {
      setRoute(parseRoute());
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [parseRoute]);
  const esRef = useRef<EventSource | null>(null);
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const selectedAgentRef = useRef<string>(selectedAgentId);
  const sessionStatusRef = useRef<string>('idle');
  const eventsEndpointSupportedRef = useRef<boolean>(true);

  useEffect(() => {
    selectedAgentRef.current = selectedAgentId;
  }, [selectedAgentId]);

  useEffect(() => {
    sessionStatusRef.current = activeSession?.status || 'idle';
  }, [activeSession?.status]);

  const loadSessions = useCallback(async () => {
    const list = await api.listSessions();
    setSessions(list);
    const currentRoute = parseRoute();
    if (currentRoute.page === 'chat' && currentRoute.sessionId === 'new') {
      setActiveSession(null);
      return;
    }
    const savedId = localStorage.getItem('nexus_active_session_id');
    const desiredId =
      currentRoute.sessionId ||
      (currentRoute.page === 'chat' ? undefined : savedId) ||
      list[0]?.id;

    if (desiredId) {
      const found = list.find((s) => s.id === desiredId);
      if (found) {
        setActiveSession(found);
      } else if (currentRoute.page === 'chat') {
        setActiveSession(list[0] || null);
        navigate('chats', undefined, true);
      } else if (list[0]) {
        setActiveSession(list[0]);
      }
    } else if (list[0]) {
      setActiveSession(list[0]);
    }
  }, [parseRoute, navigate]);

  useEffect(() => {
    if (!route.sessionId || route.sessionId === 'new' || sessions.length === 0) return;
    const matched = sessions.find((s) => s.id === route.sessionId);
    if (matched && activeSession?.id !== matched.id) {
      setActiveSession(matched);
      setSelectedAgentId('coordinator');
    }
  }, [route.sessionId, sessions, activeSession?.id]);

  useEffect(() => {
    if (activeSession?.id) {
      localStorage.setItem('nexus_active_session_id', activeSession.id);
    }
  }, [activeSession?.id]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const refreshContext = useCallback(() => {
    if (!activeSession) return;
    void api
      .getContext(activeSession.id, selectedAgentId)
      .then(setContextSnapshot)
      .catch(() => setContextSnapshot(null));
  }, [activeSession?.id, selectedAgentId]);

  useEffect(() => {
    if (!activeSession) return;
    refreshContext();
  }, [activeSession?.id, selectedAgentId, refreshContext]);

  const applySessionEvent = useCallback((evt: SessionEvent) => {
    if (seenEventIdsRef.current.has(evt.id)) return;
    seenEventIdsRef.current.add(evt.id);
    setTimeline((prev) => applyEventsToTimeline(prev, evt));

    setActiveSession((prev) => {
      if (!prev || prev.id !== evt.session_id) return prev;
      const p = evt.payload;
      if (evt.type === 'status_changed' && evt.agent_id === 'coordinator') {
        return { ...prev, status: p.status as SessionState['status'] };
      }
      if (evt.type === 'focus_updated') {
        if (evt.agent_id === 'coordinator') {
          return { ...prev, focus: String(p.focus || prev.focus) };
        }
        return {
          ...prev,
          subagents: prev.subagents.map((s) =>
            s.id === evt.agent_id ? { ...s, focus: String(p.focus || s.focus) } : s,
          ),
        };
      }
      if (evt.type === 'steps_updated' && evt.agent_id === 'coordinator') {
        return { ...prev, steps: (p.steps as StepItem[]) || [] };
      }
      if (evt.type === 'artifact_updated') {
        const art = p as unknown as ArtifactMeta;
        const exists = prev.artifacts.some((a) => a.id === art.id);
        return {
          ...prev,
          artifacts: exists
            ? prev.artifacts.map((a) => (a.id === art.id ? art : a))
            : [...prev.artifacts, art],
        };
      }
      if (evt.type === 'subagent_spawned') {
        const sub = p as unknown as SubagentRecord;
        if (prev.subagents.some((s) => s.id === sub.id)) return prev;
        return { ...prev, subagents: [...prev.subagents, sub] };
      }
      if (evt.type === 'subagent_finished') {
        const sid = String(p.subagent_id || '');
        return {
          ...prev,
          subagents: prev.subagents.map((s) =>
            s.id === sid
              ? {
                  ...s,
                  status: (p.status as SubagentRecord['status']) || 'done',
                  focus: p.status === 'failed' ? 'Failed' : 'Completed',
                  last_summary: String(p.summary || ''),
                }
              : s,
          ),
        };
      }
      if (evt.type === 'subagents_killed') {
        const killedIds = new Set((p.ids as string[]) || []);
        return {
          ...prev,
          subagents: prev.subagents.map((s) =>
            killedIds.has(s.id) ? { ...s, status: 'killed', focus: 'Killed' } : s,
          ),
        };
      }
      if (evt.type === 'background_task_updated') {
        const rec = p as unknown as BackgroundTaskRecord;
        const exists = prev.background_tasks.some((t) => t.id === rec.id);
        return {
          ...prev,
          background_tasks: exists
            ? prev.background_tasks.map((t) => (t.id === rec.id ? rec : t))
            : [...prev.background_tasks, rec],
        };
      }
      if (evt.type === 'schedule_updated') {
        const rec = p as unknown as ScheduleRecord;
        const exists = prev.schedules.some((sc) => sc.id === rec.id);
        return {
          ...prev,
          schedules: exists
            ? prev.schedules.map((sc) => (sc.id === rec.id ? rec : sc))
            : [...prev.schedules, rec],
        };
      }
      if (evt.type === 'approval_requested') {
        const req = p as unknown as ApprovalRequest;
        if (prev.pending_approvals.some((a) => a.id === req.id)) return prev;
        return { ...prev, pending_approvals: [...prev.pending_approvals, req] };
      }
      if (evt.type === 'approval_resolved') {
        const id = String(p.id || '');
        const approved = Boolean(p.approved);
        return {
          ...prev,
          pending_approvals: prev.pending_approvals.map((a) =>
            a.id === id ? { ...a, status: approved ? 'approved' : 'denied' } : a,
          ),
        };
      }
      if (evt.type === 'question_requested') {
        const req = p as unknown as QuestionRequest;
        if (prev.pending_questions.some((q) => q.id === req.id)) return prev;
        return { ...prev, pending_questions: [...prev.pending_questions, req] };
      }
      if (evt.type === 'question_answered') {
        const id = String(p.id || '');
        return {
          ...prev,
          pending_questions: prev.pending_questions.map((q) =>
            q.id === id ? { ...q, status: 'answered', answers: p.answers as Record<string, unknown> } : q,
          ),
        };
      }
      if (evt.type === 'context_compacted') {
        return {
          ...prev,
          compaction_count: Number(p.compaction_count || prev.compaction_count + 1),
          last_compaction_summary: String(p.summary || ''),
        };
      }
      if (evt.type === 'session_updated') {
        return p as unknown as SessionState;
      }
      return prev;
    });

    if (evt.type === 'context_snapshot') {
      setContextSnapshot((prev) =>
        prev && evt.agent_id === selectedAgentRef.current
          ? {
              ...prev,
              estimated_tokens: Number(evt.payload.estimated_tokens ?? prev.estimated_tokens),
              budget_tokens: Number(evt.payload.budget_tokens ?? prev.budget_tokens),
              compaction_count: Number(evt.payload.compaction_count ?? prev.compaction_count),
              skills_indexed: Number(evt.payload.skills_indexed ?? prev.skills_indexed),
              mcp_tools_indexed: Number(evt.payload.mcp_tools_indexed ?? prev.mcp_tools_indexed),
              mcp_tools_loaded: Number(evt.payload.mcp_tools_loaded ?? prev.mcp_tools_loaded),
            }
          : prev,
      );
    }

    if (evt.type === 'trace_recorded') {
      const tr = evt.payload as unknown as TraceRecord;
      if (tr && tr.id) {
        setLiveTraces((prev) => {
          if (prev.some((x) => x.id === tr.id)) return prev;
          return [...prev.slice(-399), tr];
        });
      }
    }
  }, []);

  const syncFromHistory = useCallback((sessionData: SessionState, history: SessionEvent[]) => {
    setActiveSession(sessionData);
    const seen = new Set<string>();
    let rebuilt: TimelineEntry[] = [];
    const recoveredTraces: TraceRecord[] = [];
    for (const h of history) {
      if (seen.has(h.id)) continue;
      seen.add(h.id);
      rebuilt = applyEventsToTimeline(rebuilt, h);
      if (h.type === 'trace_recorded' && h.payload && (h.payload as { id?: string }).id) {
        recoveredTraces.push(h.payload as unknown as TraceRecord);
      }
    }
    seenEventIdsRef.current = seen;
    setTimeline(rebuilt);
    if (recoveredTraces.length > 0) {
      setLiveTraces(recoveredTraces.slice(-400));
    }
  }, []);

  useEffect(() => {
    const sid = activeSession?.id;
    if (!sid) return;

    let cancelled = false;
    let reconnectTimer: number | null = null;
    let pollTimer: number | null = null;

    seenEventIdsRef.current = new Set();
    setTimeline([]);
    setLiveTraces([]);

    const fetchRestSnapshot = async () => {
      if (eventsEndpointSupportedRef.current) {
        try {
          const res = await api.getSessionEvents(sid);
          if (!cancelled) {
            syncFromHistory(res.session, res.history);
          }
          return;
        } catch (err) {
          if (err instanceof Error && err.message.includes('Not found')) {
            eventsEndpointSupportedRef.current = false;
          }
        }
      }

      // Fallback if backend process hasn't restarted with /events yet
      try {
        const [sess, tr] = await Promise.all([
          api.getSession(sid),
          api.getTranscript(sid, 'coordinator', 'full'),
        ]);
        if (!cancelled) {
          setActiveSession(sess);
          const fallbackTimeline: TimelineEntry[] = [];
          for (const item of tr.items) {
            const role = String(item.role || '');
            const content = String(item.content || '');
            if (role === 'user' && content) {
              fallbackTimeline.push({
                id: `tr_${fallbackTimeline.length}`,
                agent_id: 'user',
                kind: 'user',
                content,
                timestamp: String(item.timestamp || ''),
              });
            } else if (role === 'assistant' && content) {
              fallbackTimeline.push({
                id: `tr_${fallbackTimeline.length}`,
                agent_id: 'coordinator',
                kind: 'assistant',
                content,
                thinking: item.thinking ? String(item.thinking) : undefined,
                timestamp: String(item.timestamp || ''),
              });
            }
          }
          if (fallbackTimeline.length > 0) {
            setTimeline(fallbackTimeline);
          }
        }
      } catch {
        // Ignore transient network errors
      }
    };

    void fetchRestSnapshot();

    const connectStream = () => {
      if (cancelled) return;
      esRef.current?.close();
      const es = new EventSource(`/api/sessions/${sid}/stream`);
      esRef.current = es;

      es.onmessage = (msg) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(msg.data as string);
          if (data.type === 'state_sync') {
            syncFromHistory(data.session as SessionState, (data.history as SessionEvent[]) || []);
          } else if (data.type === 'event') {
            applySessionEvent(data.event as SessionEvent);
          }
        } catch {
          // Ignore malformed frames
        }
      };

      es.onerror = () => {
        if (cancelled) return;
        if (es.readyState === EventSource.CLOSED) {
          reconnectTimer = window.setTimeout(connectStream, 1500);
        }
      };
    };

    connectStream();

    // Fallback sync only while actively working/waiting if SSE stream is disconnected
    pollTimer = window.setInterval(() => {
      const isBusy =
        sessionStatusRef.current === 'working' || sessionStatusRef.current === 'waiting';
      if (isBusy && (!esRef.current || esRef.current.readyState !== EventSource.OPEN)) {
        void fetchRestSnapshot();
      }
    }, 1500);

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pollTimer !== null) window.clearInterval(pollTimer);
      esRef.current?.close();
      esRef.current = null;
    };
  }, [activeSession?.id, applySessionEvent, syncFromHistory]);

  const handleNewSession = () => {
    if (activeSession) {
      setDraftConfig({
        model: activeSession.model,
        workspace_path: activeSession.workspace_path,
        approval_mode: activeSession.approval_mode,
        deep_thinking: activeSession.deep_thinking,
      });
    }
    setActiveSession(null);
    setSelectedAgentId('coordinator');
    setTimeline([]);
    setLiveTraces([]);
    setContextSnapshot(null);
    setArtifactPanelOpen(false);
    setInspectorOpen(false);
    navigate('chat', 'new');
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deletingChat) return;
    const victimId = deleteTarget.id;
    setDeletingChat(true);
    try {
      await api.deleteSession(victimId);
      const remaining = sessions.filter((s) => s.id !== victimId);
      setSessions(remaining);
      if (localStorage.getItem('nexus_active_session_id') === victimId) {
        localStorage.removeItem('nexus_active_session_id');
      }
      if (activeSession?.id === victimId) {
        setActiveSession(remaining[0] || null);
        setTimeline([]);
        setLiveTraces([]);
        setArtifactPanelOpen(false);
        setInspectorOpen(false);
      }
      setDeleteTarget(null);
      if (route.page === 'chat' && route.sessionId === victimId) {
        navigate('chats');
      }
    } finally {
      setDeletingChat(false);
    }
  };

  const isDraftChat = route.page === 'chat' && (route.sessionId === 'new' || !activeSession);

  const draftSession: SessionState = {
    id: 'new',
    title: 'New Chat',
    workspace_path: draftConfig.workspace_path,
    model: draftConfig.model,
    approval_mode: draftConfig.approval_mode,
    deep_thinking: draftConfig.deep_thinking,
    focus: 'Ready',
    steps: [],
    status: 'idle',
    artifacts: [],
    subagents: [],
    background_tasks: [],
    schedules: [],
    pending_approvals: [],
    pending_questions: [],
    compaction_count: 0,
    last_compaction_summary: null,
    created_at: '',
    updated_at: '',
  };

  const handleSendMessage = async (content: string) => {
    let targetSession = activeSession;
    if (isDraftChat || !targetSession) {
      const trimmed = content.trim();
      const title = trimmed
        ? `${trimmed.slice(0, 48)}${trimmed.length > 48 ? '...' : ''}`
        : 'New Task';
      const created = await api.createSession({
        title,
        model: draftConfig.model || undefined,
        workspace_path: draftConfig.workspace_path || undefined,
        approval_mode: draftConfig.approval_mode,
        deep_thinking: draftConfig.deep_thinking,
      });
      targetSession = { ...created, status: 'working' };
      sessionStatusRef.current = 'working';
      setSessions((prev) => [created, ...prev]);
      setActiveSession(targetSession);
      setSelectedAgentId('coordinator');
      navigate('chat', created.id, true);
    }

    const sid = targetSession.id;
    sessionStatusRef.current = 'working';
    setActiveSession((prev) => (prev && prev.id === sid ? { ...prev, status: 'working' } : prev));
    await api.sendMessage(sid, content);
    const updatedList = await api.listSessions();
    setSessions(updatedList);
    const found = updatedList.find((s) => s.id === sid);
    if (found) {
      setActiveSession((prev) =>
        prev && prev.id === sid
          ? { ...found, status: prev.status === 'working' ? 'working' : found.status }
          : found,
      );
    }
    if (!esRef.current || esRef.current.readyState !== EventSource.OPEN) {
      if (eventsEndpointSupportedRef.current) {
        try {
          const res = await api.getSessionEvents(sid);
          syncFromHistory(res.session, res.history);
          return;
        } catch {
          eventsEndpointSupportedRef.current = false;
        }
      }
      const tr = await api.getTranscript(sid, 'coordinator', 'full');
      setTimeline(
        tr.items
          .filter((i) => i.content && (i.role === 'user' || i.role === 'assistant'))
          .map((i, idx) => ({
            id: `tr_${idx}`,
            agent_id: i.role === 'user' ? 'user' : 'coordinator',
            kind: i.role === 'user' ? 'user' : 'assistant',
            content: String(i.content || ''),
            timestamp: String(i.timestamp || ''),
          })),
      );
    }
  };

  const handleStopSession = async (sessionId: string) => {
    await api.stopSession(sessionId);
    const updated = await api.getSession(sessionId);
    sessionStatusRef.current = updated.status;
    setActiveSession((prev) => (prev?.id === sessionId ? updated : prev));
    setSessions((prev) => prev.map((session) => (session.id === sessionId ? updated : session)));
  };

  const handleCompact = async () => {
    if (!activeSession) return;
    await api.compactSession(activeSession.id);
    refreshContext();
  };

  return (
    <div className="relative flex h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <Sidebar
        open={sidebarOpen}
        sessions={sessions}
        activeSession={activeSession}
        selectedAgentId={selectedAgentId}
        activePage={route.page}
        theme={theme}
        traceCount={liveTraces.length}
        onNavigate={(page, sid) => {
          if (sid === 'new') {
            handleNewSession();
            if (window.innerWidth < 768) setSidebarOpen(false);
            return;
          }
          if (sid) {
            const found = sessions.find((s) => s.id === sid);
            if (found) {
              setActiveSession(found);
              setSelectedAgentId('coordinator');
            }
          }
          navigate(page, sid);
          if (window.innerWidth < 768) setSidebarOpen(false);
        }}
        onSelectAgent={(aid) => {
          setSelectedAgentId(aid);
          if (window.innerWidth < 768) setSidebarOpen(false);
        }}
        onNewSession={() => {
          void handleNewSession();
          if (window.innerWidth < 768) setSidebarOpen(false);
        }}
        onCollapse={() => setSidebarOpen(false)}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onRequestDeleteSession={(sess) => setDeleteTarget(sess)}
        onKillSubagents={() => {
          if (activeSession) void api.killAllSubagents(activeSession.id);
        }}
      />

      {sidebarOpen && (
        <button
          type="button"
          aria-label="Close sidebar"
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-black/60 md:hidden"
        />
      )}

      {route.page === 'chats' && (
        <ChatsPage
          sidebarOpen={sidebarOpen}
          sessions={sessions}
          activeSessionId={activeSession?.id || null}
          onOpenChat={(sid) => {
            const found = sessions.find((s) => s.id === sid);
            if (found) {
              setActiveSession(found);
              setSelectedAgentId('coordinator');
            }
            navigate('chat', sid);
          }}
          onOpenTraces={(sid) => {
            if (sid) {
              const found = sessions.find((s) => s.id === sid);
              if (found) setActiveSession(found);
              navigate('trace', sid);
            } else {
              navigate('traces');
            }
          }}
          onOpenSettings={() => navigate('settings')}
          onOpenSearch={() => setCommandOpen(true)}
          onNewChat={() => void handleNewSession()}
          onRequestDeleteChat={(sess) => setDeleteTarget(sess)}
          onOpenSidebar={() => setSidebarOpen(true)}
        />
      )}

      {(route.page === 'traces' || route.page === 'trace') && (
        <TracesPage
          sidebarOpen={sidebarOpen}
          mode={route.page === 'trace' ? 'detail' : 'overview'}
          routeSessionId={route.sessionId || null}
          activeSession={activeSession}
          sessions={sessions}
          liveTraces={liveTraces}
          onSelectSession={(sid) => {
            const found = sessions.find((s) => s.id === sid);
            if (found) {
              setActiveSession(found);
              setSelectedAgentId('coordinator');
            }
            navigate('trace', sid);
          }}
          onBackToOverview={() => navigate('traces')}
          onOpenChat={(sid) => {
            const found = sessions.find((s) => s.id === sid);
            if (found) {
              setActiveSession(found);
              setSelectedAgentId('coordinator');
            }
            navigate('chat', sid);
          }}
          onOpenSearch={() => setCommandOpen(true)}
          onOpenSidebar={() => setSidebarOpen(true)}
        />
      )}

      {route.page === 'settings' && (
        <SettingsPage
          sidebarOpen={sidebarOpen}
          sessions={sessions}
          activeSession={activeSession}
          onSessionUpdated={(updated) => {
            setActiveSession(updated);
            setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
            refreshContext();
          }}
          onOpenSearch={() => setCommandOpen(true)}
          onOpenSidebar={() => setSidebarOpen(true)}
        />
      )}

      {route.page === 'chat' && (
        <>
          <ChatPane
            sidebarOpen={sidebarOpen}
            session={isDraftChat ? draftSession : activeSession}
            timeline={timeline}
            contextSnapshot={isDraftChat ? null : contextSnapshot}
            selectedAgentId={selectedAgentId}
            artifactPanelOpen={artifactPanelOpen}
            onSelectAgent={setSelectedAgentId}
            onOpenArtifact={(artId) => {
              if (artId) {
                setSelectedArtifactId(artId);
                setArtifactPanelOpen(true);
              } else {
                setArtifactPanelOpen((prev) => !prev);
              }
            }}
            onOpenInspector={() => setInspectorOpen(true)}
            onOpenSearch={() => setCommandOpen(true)}
            onBackToChats={() => navigate('chats')}
            onOpenTraces={() => {
              if (activeSession) navigate('trace', activeSession.id);
              else navigate('traces');
            }}
            onRequestDeleteChat={() => {
              if (activeSession) setDeleteTarget(activeSession);
            }}
            onOpenSidebar={() => setSidebarOpen(true)}
            onSendMessage={handleSendMessage}
            onStopSession={handleStopSession}
            onResolveApproval={async (id, approved) => {
              if (activeSession) await api.resolveApproval(activeSession.id, id, approved);
            }}
            onResolveQuestion={async (id, answers) => {
              if (activeSession) await api.resolveQuestion(activeSession.id, id, answers);
            }}
            onChangeApprovalMode={async (mode) => {
              if (isDraftChat || !activeSession) {
                setDraftConfig((prev) => ({ ...prev, approval_mode: mode }));
                return;
              }
              const updated = await api.updateSession(activeSession.id, { approval_mode: mode });
              setActiveSession(updated);
              setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
            }}
            onChangeModel={async (model) => {
              if (isDraftChat || !activeSession) {
                setDraftConfig((prev) => ({ ...prev, model }));
                return;
              }
              const updated = await api.updateSession(activeSession.id, { model });
              setActiveSession(updated);
              setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
            }}
            onToggleThinking={async () => {
              if (isDraftChat || !activeSession) {
                setDraftConfig((prev) => ({ ...prev, deep_thinking: !prev.deep_thinking }));
                return;
              }
              const updated = await api.updateSession(activeSession.id, {
                deep_thinking: !activeSession.deep_thinking,
              });
              setActiveSession(updated);
            }}
          />

          {artifactPanelOpen && activeSession && !isDraftChat && (
            <div className="fixed inset-y-0 right-0 z-40 flex lg:relative lg:z-auto">
              <ArtifactPanel
                session={activeSession}
                selectedArtifactId={selectedArtifactId}
                onSelectArtifact={setSelectedArtifactId}
                onClose={() => setArtifactPanelOpen(false)}
              />
            </div>
          )}
        </>
      )}

      {activeSession && route.page === 'chat' && (
        <RuntimeInspectorModal
          open={inspectorOpen}
          session={activeSession}
          selectedAgentId={selectedAgentId}
          contextSnapshot={contextSnapshot}
          onRefreshContext={refreshContext}
          onCompact={handleCompact}
          onClose={() => setInspectorOpen(false)}
        />
      )}

      <CommandPalette
        open={commandOpen}
        sessions={sessions}
        activeSessionId={activeSession?.id || null}
        onClose={() => setCommandOpen(false)}
        onNavigate={(page, sid) => {
          if (sid) {
            const found = sessions.find((s) => s.id === sid);
            if (found) {
              setActiveSession(found);
              setSelectedAgentId('coordinator');
            }
          }
          navigate(page, sid);
        }}
        onNewSession={() => void handleNewSession()}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete conversation?"
        description="This permanently removes the chat history, event log, artifacts, subagent workspaces, and recorded traces on disk. Running tasks will be stopped."
        detail={deleteTarget ? `${deleteTarget.title} (${deleteTarget.id})` : undefined}
        confirmLabel="Delete Chat"
        busy={deletingChat}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => {
          if (!deletingChat) setDeleteTarget(null);
        }}
      />
    </div>
  );
}
