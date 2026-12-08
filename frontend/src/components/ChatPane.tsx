import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  AtSign,
  Bot,
  Brain,
  Check,
  Copy,
  FileText,
  FolderGit2,
  HelpCircle,
  Layers,
  PanelLeftOpen,
  Paperclip,
  Scissors,
  Search,
  Shield,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type {
  ApprovalMode,
  ApprovalRequest,
  ContextSnapshot,
  MCPServerStatus,
  QuestionRequest,
  SessionState,
  SubagentRecord,
  TimelineEntry,
} from '../types';
import { CoordinatorWorkBlock, SubagentGroupCard, type ToolCallGroup } from './AgentActivity';
import { ClaudeMark } from './ClaudeMark';
import { MarkdownContent } from './MarkdownContent';

interface ChatPaneProps {
  sidebarOpen: boolean;
  session: SessionState | null;
  timeline: TimelineEntry[];
  contextSnapshot: ContextSnapshot | null;
  selectedAgentId: string;
  artifactPanelOpen: boolean;
  onSelectAgent: (id: string) => void;
  onOpenArtifact: (artId?: string) => void;
  onOpenInspector: () => void;
  onOpenSearch: () => void;
  onBackToChats: () => void;
  onOpenTraces: () => void;
  onRequestDeleteChat: () => void;
  onOpenSidebar: () => void;
  onSendMessage: (content: string) => Promise<void>;
  onStopSession: (sessionId: string) => Promise<void>;
  onResolveApproval: (id: string, approved: boolean) => Promise<void>;
  onResolveQuestion: (id: string, answers: Record<string, string>) => Promise<void>;
  onChangeApprovalMode: (mode: ApprovalMode) => Promise<void>;
  onChangeModel: (model: string) => Promise<void>;
  onToggleThinking: () => Promise<void>;
}

const SLASH_COMMANDS = [
  {
    cmd: '/compact',
    desc: 'Compress older turns into a summary snapshot',
    mode: 'send' as const,
  },
  {
    cmd: '/explain',
    desc: 'Walk through how a file or module behaves',
    mode: 'insert' as const,
    template: 'Explain how ',
  },
  {
    cmd: '/fix',
    desc: 'Investigate and fix an issue in the workspace',
    mode: 'insert' as const,
    template: 'Investigate and fix ',
  },
  {
    cmd: '/review',
    desc: 'Inspect code for bugs, edge cases, and tests',
    mode: 'insert' as const,
    template: 'Review the workspace for potential bugs in ',
  },
];

const STARTER_CARDS = [
  {
    id: 'explore',
    category: 'Workspace',
    label: 'Map architecture & key files',
    hint: 'Inspect directory layout, entry points, and core modules.',
    prompt: 'Explore the project architecture and summarize key files',
  },
  {
    id: 'tests',
    category: 'Verification',
    label: 'Run tests & inspect failures',
    hint: 'Execute the workspace test suite and diagnose issues.',
    prompt: 'Run the existing test suite and inspect any failures',
  },
  {
    id: 'mcp',
    category: 'Tools & MCP',
    label: 'Audit available skills & MCP tools',
    hint: 'Check loaded context skills and connected MCP tool schemas.',
    prompt: 'Check available MCP tools and skills for this workspace',
  },
  {
    id: 'review',
    category: 'Code Review',
    label: 'Summarize recent workspace changes',
    hint: 'Check recent edits and highlight open items or risks.',
    prompt: 'Summarize recent changes and open tasks in this repo',
  },
];

const MAX_LENGTH = 4000;

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function formatTime(ts?: string): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

type TimelineGroup =
  | { type: 'single'; entry: TimelineEntry }
  | { type: 'assistant_run'; items: TimelineEntry[]; id: string };

function groupTimelineEntries(entries: TimelineEntry[]): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  for (const entry of entries) {
    if (entry.kind === 'assistant') {
      const last = groups[groups.length - 1];
      if (last && last.type === 'assistant_run') {
        last.items.push(entry);
      } else {
        groups.push({ type: 'assistant_run', id: entry.id, items: [entry] });
      }
    } else {
      groups.push({ type: 'single', entry });
    }
  }
  return groups;
}

function AssistantRunBlock({
  items,
  session,
  selectedAgentId,
  onSelectAgent,
  onInspectTraces,
}: {
  items: TimelineEntry[];
  session: SessionState;
  selectedAgentId: string;
  onSelectAgent: (id: string) => void;
  onInspectTraces: () => void;
}) {
  const [copiedTurn, setCopiedTurn] = useState(false);

  const toolCallGroups = useMemo<ToolCallGroup[]>(
    () => {
      let batchNumber = 0;
      return items.flatMap((item) => {
        const calls = item.tool_calls || [];
        if (calls.length === 0) return [];
        batchNumber += 1;
        const response = item.content.trim();
        const summary = response.replace(/\s+/g, ' ');
        return [
          {
            id: item.id,
            summary: summary ? summary.slice(0, 120) : `Tool batch ${batchNumber}`,
            response,
            calls,
          },
        ];
      });
    },
    [items],
  );
  const mergedToolCalls = useMemo(
    () => toolCallGroups.flatMap((group) => group.calls),
    [toolCallGroups],
  );
  const mergedThoughts = useMemo(
    () => items.map((i) => (i.thinking || '').trim()).filter(Boolean),
    [items],
  );
  const contentParts = useMemo(
    () =>
      items
        .filter((item) => !item.tool_calls?.length)
        .map((item) => item.content.trim())
        .filter(Boolean),
    [items],
  );
  const combinedContent = contentParts.join('\n\n');
  const isStreaming = items.some((i) => i.streaming);
  const startAt = items[0]?.timestamp || '';
  const endAt = items[items.length - 1]?.completedAt || items[items.length - 1]?.timestamp || '';

  const startMs = startAt ? new Date(startAt).getTime() : 0;
  const endMs = endAt ? new Date(endAt).getTime() : 0;
  const relevantSubagents: SubagentRecord[] = useMemo(() => {
    if (!session.subagents.length) return [];
    if (selectedAgentId !== 'coordinator') return [];
    return session.subagents.filter((sub) => {
      if (sub.status === 'working' && isStreaming) return true;
      if (!startMs) return false;
      const subStart = sub.created_at ? new Date(sub.created_at).getTime() : 0;
      return subStart >= startMs - 3000 && (!endMs || isStreaming || subStart <= endMs + 10000);
    });
  }, [endMs, isStreaming, selectedAgentId, session.subagents, startMs]);

  const hasWork =
    isStreaming ||
    mergedToolCalls.length > 0 ||
    mergedThoughts.length > 0 ||
    (isStreaming && session.steps.length > 0);

  return (
    <article aria-busy={isStreaming} className="group mx-auto w-full max-w-[760px] px-4 py-4">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 shrink-0">
          <ClaudeMark size={20} spinning={isStreaming} />
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          {hasWork && (
            <CoordinatorWorkBlock
              isStreaming={isStreaming}
              startAt={startAt}
              endAt={endAt}
              sessionFocus={session.focus}
              steps={session.steps}
              thoughts={mergedThoughts}
              toolCallGroups={toolCallGroups}
              onInspectTraces={onInspectTraces}
            />
          )}

          {relevantSubagents.length > 0 && (
            <SubagentGroupCard
              items={relevantSubagents}
              selectedAgentId={selectedAgentId}
              onSelectAgent={onSelectAgent}
            />
          )}

          {combinedContent && (
            <div>
              <MarkdownContent content={combinedContent} />
              {!isStreaming && (
                <div className="mt-1.5 flex items-center justify-between gap-2 text-[14px] text-[var(--ink-muted)] sm:opacity-75 sm:group-hover:opacity-100 transition-opacity">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(combinedContent).catch(() => {});
                        setCopiedTurn(true);
                        window.setTimeout(() => setCopiedTurn(false), 1400);
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    >
                      {copiedTurn ? (
                        <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedTurn ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  {endAt && (
                    <span className="font-mono-code text-[12px] tabular-nums">
                      {formatTime(endAt)}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

function ApprovalCard({
  approval,
  onResolve,
}: {
  approval: ApprovalRequest;
  onResolve: (id: string, approved: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);

  if (approval.status !== 'pending') {
    return (
      <div className="mx-auto flex w-full max-w-[760px] items-center justify-between px-4">
        <div className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-3.5 py-2 text-[14px] leading-[1.6] text-[var(--ink-muted)]">
          Action <code className="text-[var(--ink-primary)]">{approval.tool_name}</code> —{' '}
          <strong
            className={
              approval.status === 'approved'
                ? 'text-[var(--status-ok)]'
                : 'text-[var(--status-err)]'
            }
          >
            {approval.status}
          </strong>
        </div>
      </div>
    );
  }

  return (
    <div className="animate-enter mx-auto w-full max-w-[760px] px-4">
      <div className="overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)]">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Shield className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <span className="truncate text-[14px] font-semibold text-[var(--ink-primary)]">
              Permission required · {approval.tool_name}
            </span>
          </div>
        </div>
        <div className="space-y-2.5 p-3.5">
          <p className="m-0 text-[14px] text-[var(--ink-secondary)]">{approval.reason}</p>
          {approval.tool_name === 'call_mcp_tool' && (
            <p className="m-0 text-[13px] leading-[1.5] text-[var(--ink-muted)]">
              Allowing this grants the named MCP server/tool access for the rest of this session,
              including calls with different arguments.
            </p>
          )}
          <pre className="font-mono-code max-h-36 overflow-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 text-[14px] text-[var(--ink-primary)]">
            {JSON.stringify(approval.arguments, null, 2)}
          </pre>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await onResolve(approval.id, false);
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] px-3 py-1.5 text-[14px] leading-[1.6] font-medium text-[var(--ink-secondary)] hover:text-[var(--status-err)] disabled:opacity-40"
            >
              <X className="h-3.5 w-3.5" />
              Deny
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await onResolve(approval.id, true);
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[14px] leading-[1.6] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" />
              {approval.tool_name === 'call_mcp_tool' ? 'Allow for session' : 'Allow once'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function QuestionCard({
  question,
  onResolve,
}: {
  question: QuestionRequest;
  onResolve: (id: string, answers: Record<string, string>) => Promise<void>;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  if (question.status === 'answered') {
    return (
      <div className="mx-auto w-full max-w-[760px] px-4">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-3.5 py-2 text-[14px] leading-[1.6] text-[var(--ink-muted)]">
          Clarification submitted.
        </div>
      </div>
    );
  }

  return (
    <div className="animate-enter mx-auto w-full max-w-[760px] px-4">
      <div className="space-y-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-primary)]">
          <HelpCircle className="h-4 w-4 text-[var(--accent)]" />
          Clarification requested
        </div>

        <div className="space-y-3">
          {question.questions.map((q, idx) => (
            <div key={idx} className="space-y-1.5">
              <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                {q.question}
              </div>
              {q.options && q.options.length > 0 && (
                <div className="space-y-1.5">
                  {q.options.map((opt) => {
                    const selected = answers[q.question] === opt;
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setAnswers((prev) => ({ ...prev, [q.question]: opt }))}
                        className={`w-full cursor-pointer rounded-lg border px-3 py-2 text-left text-[14px] font-medium transition-colors ${
                          selected
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink-primary)]'
                            : 'border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              )}
              <input
                type="text"
                placeholder="Type custom answer or leave option selected…"
                value={answers[q.question] || ''}
                onChange={(e) =>
                  setAnswers((prev) => ({ ...prev, [q.question]: e.target.value }))
                }
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[14px] leading-[1.6] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
            </div>
          ))}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onResolve(question.id, answers);
            }}
            className="cursor-pointer rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[14px] leading-[1.6] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            Submit answer
          </button>
        </div>
      </div>
    </div>
  );
}

export function ChatPane({
  sidebarOpen,
  session,
  timeline,
  contextSnapshot,
  selectedAgentId,
  artifactPanelOpen,
  onSelectAgent,
  onOpenArtifact,
  onOpenInspector,
  onOpenSearch,
  onBackToChats,
  onOpenTraces,
  onRequestDeleteChat,
  onOpenSidebar,
  onSendMessage,
  onStopSession,
  onResolveApproval,
  onResolveQuestion,
  onChangeApprovalMode,
  onChangeModel,
  onToggleThinking,
}: ChatPaneProps) {
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<'model' | 'mcp' | 'policy' | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [models, setModels] = useState<string[]>([]);
  const [mcpServers, setMcpServers] = useState<MCPServerStatus[]>([]);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isNearBottomRef = useRef(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);

  useEffect(() => {
    Promise.all([
      api.listModels().catch(() => null),
      api.getMCP().catch(() => null),
    ]).then(([mRes, mcpRes]) => {
      if (mRes?.models) setModels(mRes.models.map((m) => m.name));
      if (mcpRes?.servers) setMcpServers(mcpRes.servers);
    });
  }, []);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (!(e.target as HTMLElement).closest('[data-composer-popover]')) {
        setOpenMenu(null);
      }
    }
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, []);

  const visibleTimeline = useMemo(
    () =>
      timeline.filter((e) => {
        if (selectedAgentId === 'coordinator') {
          return e.agent_id === 'coordinator' || e.agent_id === 'user';
        }
        return e.agent_id === selectedAgentId;
      }),
    [selectedAgentId, timeline],
  );

  const groupedTimeline = useMemo(
    () => groupTimelineEntries(visibleTimeline),
    [visibleTimeline],
  );

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 90;
    isNearBottomRef.current = nearBottom;
    setShowJumpToBottom(!nearBottom);
  }, []);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
    isNearBottomRef.current = true;
    setShowJumpToBottom(false);
  }, []);

  useEffect(() => {
    isNearBottomRef.current = true;
    setShowJumpToBottom(false);
    const id = window.requestAnimationFrame(() => scrollToBottom(false));
    return () => window.cancelAnimationFrame(id);
  }, [scrollToBottom, selectedAgentId, session?.id]);

  useEffect(() => {
    if (isNearBottomRef.current) {
      scrollToBottom(false);
    }
  }, [
    scrollToBottom,
    visibleTimeline.length,
    visibleTimeline[visibleTimeline.length - 1]?.content,
    visibleTimeline[visibleTimeline.length - 1]?.tool_calls?.length,
    session?.pending_approvals.length,
    session?.pending_questions.length,
    session?.steps.length,
  ]);

  const showSlash = input.startsWith('/') && !input.includes(' ');
  const mentionMatch = /(?:^|\s)@([^\s]*)$/.exec(input);
  const showMention = Boolean(mentionMatch) && !showSlash;

  const filteredSlash = showSlash
    ? SLASH_COMMANDS.filter((c) => c.cmd.toLowerCase().includes(input.toLowerCase()))
    : [];

  const mentionTargets = useMemo(() => {
    if (!session) return [];
    const list = [
      { id: 'coordinator', label: 'coordinator', kind: 'agent', detail: 'Main orchestrator' },
      ...session.subagents.map((s) => ({
        id: s.id,
        label: s.role.toLowerCase().replace(/\s+/g, '-'),
        kind: 'subagent',
        detail: `${s.type_name} (${s.status})`,
      })),
    ];
    const q = (mentionMatch?.[1] ?? '').toLowerCase();
    return q ? list.filter((m) => m.label.toLowerCase().includes(q)) : list;
  }, [mentionMatch, session]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  const handleSubmit = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || !session || sending || text.length > MAX_LENGTH) return;
    setOpenMenu(null);
    setInput('');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    setSending(true);
    isNearBottomRef.current = true;
    try {
      await onSendMessage(text);
    } finally {
      setSending(false);
      window.requestAnimationFrame(() => scrollToBottom(true));
    }
  };

  const handleStop = async () => {
    if (!session || stopping) return;
    setStopping(true);
    setStopError(null);
    try {
      await onStopSession(session.id);
    } catch (error) {
      setStopError(error instanceof Error ? error.message : 'Failed to stop the session.');
    } finally {
      setStopping(false);
    }
  };

  const contextBudget = contextSnapshot?.budget_tokens || 32000;
  const contextUsed = contextSnapshot?.estimated_tokens || 0;
  const contextPct = Math.min(100, Math.round((contextUsed / Math.max(1, contextBudget)) * 100));
  const pendingApprovals = (session?.pending_approvals || []).filter(
    (a) => a.status === 'pending',
  );
  const pendingQuestions = (session?.pending_questions || []).filter(
    (q) => q.status === 'pending',
  );

  const overLimit = input.length > MAX_LENGTH;
  const showCounterRing = input.length >= MAX_LENGTH * 0.8;
  const charPct = Math.min(1, input.length / MAX_LENGTH);
  const workspaceShort = session?.workspace_path
    ? session.workspace_path.split('/').filter(Boolean).pop() || session.workspace_path
    : '';
  const connectedMcpCount = mcpServers.filter((s) => s.connected).length;
  const runningAgents = (session?.subagents || []).filter((a) => a.status === 'working').length;
  const isDraft = session?.id === 'new';

  if (!session) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center bg-[var(--bg-canvas)] p-8 text-center">
        <ClaudeMark size={30} />
        <p className="font-serif-editorial mt-4 text-[24px] text-[var(--ink-primary)]">
          Select a conversation to begin
        </p>
        <p className="mt-1 text-[14px] text-[var(--ink-muted)]">
          Or return to Chats to start a new local agent session.
        </p>
        <button
          type="button"
          onClick={onBackToChats}
          className="mt-4 cursor-pointer rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-[14px] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
        >
          Back to Chats
        </button>
      </div>
    );
  }

  return (
    <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* TopBar matching port 5179 TopBar.tsx */}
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

          <h1 className="truncate text-[14px] font-medium text-[var(--ink-primary)]">
            {session.title || 'New Task'}
          </h1>

          {workspaceShort && (
            <span className="hidden shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-hover)] px-2 py-0.5 text-[14px] text-[var(--ink-secondary)] lg:inline-flex">
              <FolderGit2 className="h-3 w-3 text-[var(--ink-muted)]" />
              {workspaceShort}
            </span>
          )}
        </div>

        {/* Centered Console Search Trigger (matching port 5179) */}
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

        {/* Right Action Pills matching port 5179 */}
        <div className="flex shrink-0 items-center gap-1.5">
          {selectedAgentId !== 'coordinator' && (
            <button
              type="button"
              onClick={() => onSelectAgent('coordinator')}
              className="cursor-pointer rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-1 text-[14px] font-medium text-[var(--accent)]"
            >
              Subagent · Back
            </button>
          )}

          {!isDraft && (
            <button
              type="button"
              onClick={onOpenInspector}
              title="Inspect context window, transcript tiers & MCP tools"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] tabular-nums transition-colors hover:bg-[var(--bg-hover)]"
            >
              <Layers className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Context</span>
              <span className="font-mono-code rounded bg-[var(--bg-surface-muted)] px-1 text-[14px] text-[var(--ink-muted)]">
                {contextPct}%
              </span>
            </button>
          )}

          {session.subagents.length > 0 && (
            <button
              type="button"
              onClick={() =>
                onSelectAgent(
                  selectedAgentId === 'coordinator' ? session.subagents[0].id : 'coordinator',
                )
              }
              className="hidden cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] tabular-nums transition-colors hover:bg-[var(--bg-hover)] sm:inline-flex"
            >
              <Bot className="h-3.5 w-3.5" />
              Agents
              <span
                className={`rounded px-1 text-[14px] ${
                  runningAgents > 0
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'bg-[var(--bg-surface-muted)] text-[var(--ink-muted)]'
                }`}
              >
                {runningAgents > 0 ? runningAgents : session.subagents.length}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onOpenArtifact()}
            className={`hidden cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] tabular-nums transition-colors md:inline-flex ${
              artifactPanelOpen
                ? 'border-[var(--border-strong)] bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]'
                : 'border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            Artifacts
            {session.artifacts.length > 0 && (
              <span className="rounded bg-[var(--bg-surface-muted)] px-1 text-[14px] text-[var(--ink-muted)]">
                {session.artifacts.length}
              </span>
            )}
          </button>

          {!isDraft && (
            <button
              type="button"
              onClick={onOpenTraces}
              title="Inspect execution traces"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <Activity className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Trace</span>
            </button>
          )}

          {!isDraft && (
            <button
              type="button"
              onClick={onRequestDeleteChat}
              title="Delete conversation"
              className="cursor-pointer rounded-lg p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-err)]"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {/* Main Message Feed (port 5179 WelcomeScreen + MessageItem spacing) */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto py-4"
      >
        {groupedTimeline.length === 0 ? (
          <div className="mx-auto flex w-full max-w-[740px] flex-col items-center px-4 pt-10 pb-6 text-center">
            <div className="mb-3 flex items-center gap-3">
              <ClaudeMark size={30} />
              <h2 className="font-serif-editorial m-0 text-[32px] font-normal tracking-[-0.02em] text-[var(--ink-primary)] sm:text-[36px]">
                {getGreeting()}
              </h2>
            </div>
            <p className="mb-8 max-w-[560px] text-[14px] leading-[1.65] text-[var(--ink-muted)]">
              Running locally on <span className="font-mono-code text-[var(--ink-secondary)]">{session.model}</span>
              {workspaceShort ? ` inside ${workspaceShort}` : ''}. Ask anything, inspect tool traces, or run multi-step flows.
            </p>

            <div className="grid w-full grid-cols-1 gap-3 text-left sm:grid-cols-2">
              {STARTER_CARDS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleSubmit(item.prompt)}
                  className="group flex cursor-pointer flex-col justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 transition-colors hover:border-[var(--border-strong)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[14px] font-medium text-[var(--accent)]">
                      {item.category}
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-[var(--ink-muted)] transition-colors group-hover:text-[var(--ink-primary)]" />
                  </div>
                  <div>
                    <div className="text-[14px] leading-[1.5] font-medium text-[var(--ink-primary)]">
                      {item.label}
                    </div>
                    <div className="mt-1 text-[14px] leading-[1.55] text-[var(--ink-muted)]">{item.hint}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-1 pb-8">
            {groupedTimeline.map((group) => {
              if (group.type === 'assistant_run') {
                return (
                  <AssistantRunBlock
                    key={group.id}
                    items={group.items}
                    session={session}
                    selectedAgentId={selectedAgentId}
                    onSelectAgent={onSelectAgent}
                    onInspectTraces={onOpenTraces}
                  />
                );
              }

              const entry = group.entry;
              if (entry.kind === 'user') {
                return (
                  <article
                    key={entry.id}
                    className="mx-auto flex w-full max-w-[760px] flex-col items-end px-4 py-3"
                  >
                    <div className="max-w-[85%] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-user-bubble)] px-4 py-3 text-[16px] leading-[1.7] whitespace-pre-wrap text-[var(--ink-primary)]">
                      {entry.content}
                    </div>
                  </article>
                );
              }

              if (entry.kind === 'wakeup') {
                return (
                  <div key={entry.id} className="mx-auto w-full max-w-[760px] px-4 py-1">
                    <div className="font-mono-code flex items-center gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-3 py-1.5 text-[14px] text-[var(--ink-muted)]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warn)]" />
                      <span>
                        Wakeup [{String(entry.meta?.source || 'system')}]: {entry.content}
                      </span>
                    </div>
                  </div>
                );
              }

              if (entry.kind === 'compacted') {
                return (
                  <div
                    key={entry.id}
                    className="font-mono-code mx-auto flex w-full max-w-[760px] items-center justify-center gap-2 px-4 py-2 text-[14px] text-[var(--ink-muted)]"
                  >
                    <Scissors className="h-3 w-3 text-[var(--accent)]" />
                    <span>{entry.content}</span>
                  </div>
                );
              }

              if (entry.kind === 'artifact') {
                const artId = String(entry.meta?.artifact_id || '');
                const name = String(entry.meta?.name || 'Artifact');
                return (
                  <div key={entry.id} className="mx-auto w-full max-w-[760px] px-4 py-1">
                    <button
                      type="button"
                      onClick={() => onOpenArtifact(artId)}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--border-strong)]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                          <FileText className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-[14px] font-medium text-[var(--ink-primary)]">
                            {name}
                          </div>
                          <div className="truncate text-[14px] text-[var(--ink-muted)]">
                            {entry.content}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 text-[14px] font-medium text-[var(--accent)]">
                        Open
                      </span>
                    </button>
                  </div>
                );
              }

              return (
                <div key={entry.id} className="mx-auto w-full max-w-[760px] px-4 py-1">
                  <div className="font-mono-code flex items-start gap-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--status-err-soft)] p-3 text-[14px] leading-[1.6] text-[var(--status-err)]">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div className="whitespace-pre-wrap">{entry.content}</div>
                  </div>
                </div>
              );
            })}

            {pendingApprovals.map((app) => (
              <ApprovalCard key={app.id} approval={app} onResolve={onResolveApproval} />
            ))}

            {pendingQuestions.map((q) => (
              <QuestionCard key={q.id} question={q} onResolve={onResolveQuestion} />
            ))}
          </div>
        )}
      </div>

      {/* Scroll-to-bottom pill */}
      {showJumpToBottom && (
        <div className="pointer-events-none absolute right-0 bottom-36 left-0 flex justify-center">
          <button
            type="button"
            onClick={() => scrollToBottom(true)}
            className="pointer-events-auto inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1 text-[12px] text-[var(--ink-primary)] shadow-xl"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            Jump to latest
          </button>
        </div>
      )}

      {/* Port-5179 Composer */}
      <div className="relative mx-auto w-full max-w-[760px] shrink-0 px-4 pt-2 pb-4">
        {/* Slash Command List */}
        {showSlash && filteredSlash.length > 0 && (
          <div
            role="listbox"
            aria-label="Slash commands"
            className="z-30 mb-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-xl"
          >
            <div className="flex items-center gap-1.5 px-2.5 py-1 text-[14px] font-medium text-[var(--ink-muted)]">
              <Terminal className="h-3 w-3" />
              Commands
            </div>
            {filteredSlash.map((item, idx) => (
              <button
                key={item.cmd}
                type="button"
                onClick={() => {
                  if (item.mode === 'send') void handleSubmit(item.cmd);
                  else {
                    setInput(item.template || `${item.cmd} `);
                    textareaRef.current?.focus();
                  }
                }}
                className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-left text-[14px] ${
                  idx === slashIndex ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span className="font-mono-code font-medium text-[var(--accent)]">{item.cmd}</span>
                <span className="text-[14px] text-[var(--ink-muted)]">{item.desc}</span>
              </button>
            ))}
          </div>
        )}

        {/* @ Mention List */}
        {showMention && mentionTargets.length > 0 && (
          <div
            role="listbox"
            aria-label="Agents"
            className="z-30 mb-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-xl"
          >
            <div className="flex items-center gap-1.5 px-2.5 py-1 text-[14px] font-medium text-[var(--ink-muted)]">
              <AtSign className="h-3 w-3" />
              Mention coordinator or subagent
            </div>
            {mentionTargets.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setInput(input.replace(/@([^\s]*)$/, `@${item.label} `));
                  textareaRef.current?.focus();
                }}
                className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-left text-[14px] ${
                  idx === mentionIndex ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                    {item.kind}
                  </span>
                  <span className="font-mono-code truncate text-[var(--ink-primary)]">
                    {item.label}
                  </span>
                </span>
                <span className="ml-2 shrink-0 text-[14px] text-[var(--ink-muted)]">
                  {item.detail}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[0_2px_14px_rgba(0,0,0,0.08)] transition-colors focus-within:border-[var(--border-strong)]">
          <textarea
            ref={textareaRef}
            aria-label="Message"
            rows={2}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setSlashIndex(0);
              setMentionIndex(0);
            }}
            onKeyDown={(e) => {
              if (showSlash && filteredSlash.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIndex((i) => (i + 1) % filteredSlash.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIndex((i) => (i - 1 + filteredSlash.length) % filteredSlash.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  const chosen = filteredSlash[slashIndex];
                  if (chosen.mode === 'send') void handleSubmit(chosen.cmd);
                  else setInput(chosen.template || `${chosen.cmd} `);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setInput('');
                  return;
                }
              }
              if (showMention && mentionTargets.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setMentionIndex((i) => (i + 1) % mentionTargets.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setMentionIndex((i) => (i - 1 + mentionTargets.length) % mentionTargets.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  setInput(input.replace(/@([^\s]*)$/, `@${mentionTargets[mentionIndex].label} `));
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (!sending && input.trim() && !overLimit) void handleSubmit();
              }
            }}
            placeholder={
              session.status === 'working'
                ? 'Queue a follow-up message or type /compact…'
                : 'Ask anything, / for commands, @ to mention an agent'
            }
            className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[16px] leading-[1.65] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
          />

          {/* Bottom Control Strip (matching port 5179 Composer.tsx) */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-1 pb-2.5">
            <div className="flex flex-wrap items-center gap-1" data-composer-popover>
              <button
                type="button"
                onClick={onOpenInspector}
                title="Inspect context window & skills"
                className="cursor-pointer rounded-lg p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <Paperclip className="h-4 w-4" />
              </button>

              {/* Thinking Pill */}
              <button
                type="button"
                aria-pressed={session.deep_thinking}
                onClick={() => void onToggleThinking()}
                title="Toggle Extended Thinking"
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[14px] transition-colors ${
                  session.deep_thinking
                    ? 'border-transparent bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                    : 'border-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Brain className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Thinking</span>
              </button>

              {/* Policy / Approval Popover */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu(openMenu === 'policy' ? null : 'policy')}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] capitalize transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <Shield className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{session.approval_mode}</span>
                </button>
                {openMenu === 'policy' && (
                  <div className="absolute bottom-full left-0 z-30 mb-2 w-48 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-lg">
                    <div className="px-2 py-1 text-[14px] font-medium text-[var(--ink-muted)]">
                      Approval policy
                    </div>
                    {(['balanced', 'auto', 'strict'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => {
                          void onChangeApprovalMode(mode);
                          setOpenMenu(null);
                        }}
                        className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[14px] capitalize text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <span>{mode}</span>
                        {session.approval_mode === mode && (
                          <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* MCP Servers Popover */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu(openMenu === 'mcp' ? null : 'mcp')}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] tabular-nums transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <Wrench className="h-3.5 w-3.5" />
                  <span>MCP</span>
                  <span className="text-[14px] text-[var(--ink-muted)]">{connectedMcpCount}</span>
                </button>
                {openMenu === 'mcp' && (
                  <div className="absolute bottom-full left-0 z-30 mb-2 w-64 space-y-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-2 shadow-lg">
                    <div className="px-2 py-1 text-[14px] font-medium text-[var(--ink-muted)]">
                      MCP Servers ({mcpServers.length})
                    </div>
                    {mcpServers.length === 0 ? (
                      <div className="px-2 py-2 text-[14px] text-[var(--ink-muted)]">
                        No MCP servers configured. Add in Settings.
                      </div>
                    ) : (
                      mcpServers.map((srv) => (
                        <div
                          key={srv.name}
                          className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[14px]"
                        >
                          <span className="truncate font-medium text-[var(--ink-primary)]">
                            {srv.name}
                          </span>
                          <span
                            className={`font-mono-code text-[10px] ${
                              srv.connected ? 'text-[var(--status-ok)]' : 'text-[var(--ink-muted)]'
                            }`}
                          >
                            {srv.connected ? `${srv.tool_count} tools` : 'offline'}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Right controls: Char counter ring + Model selector + Morphing Send/Stop */}
            <div className="flex items-center gap-2" data-composer-popover>
              {showCounterRing && (
                <div
                  className="font-mono-code inline-flex items-center gap-1.5 text-[12px] tabular-nums"
                  title={`${input.length} / ${MAX_LENGTH} characters`}
                >
                  <svg className="h-4 w-4 -rotate-90" viewBox="0 0 20 20">
                    <circle
                      cx="10"
                      cy="10"
                      r="7"
                      fill="none"
                      stroke="var(--border-strong)"
                      strokeWidth="2.2"
                    />
                    <circle
                      cx="10"
                      cy="10"
                      r="7"
                      fill="none"
                      stroke={
                        overLimit
                          ? 'var(--status-err)'
                          : input.length >= MAX_LENGTH * 0.95
                            ? 'var(--status-warn)'
                            : 'var(--accent)'
                      }
                      strokeWidth="2.2"
                      strokeDasharray={44}
                      strokeDashoffset={44 * (1 - charPct)}
                      strokeLinecap="round"
                    />
                  </svg>
                  <span
                    className={
                      overLimit ? 'text-[var(--status-err)]' : 'text-[var(--ink-muted)]'
                    }
                  >
                    {MAX_LENGTH - input.length}
                  </span>
                </div>
              )}

              {/* Model Picker */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu(openMenu === 'model' ? null : 'model')}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[14px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                  <span className="max-w-[140px] truncate">{session.model}</span>
                </button>
                {openMenu === 'model' && (
                  <div className="absolute right-0 bottom-full z-30 mb-2 w-72 space-y-0.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-xl">
                    <div className="px-2 py-1 text-[14px] font-medium text-[var(--ink-muted)]">
                      Switch session model
                    </div>
                    {(models.length ? models : [session.model]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          void onChangeModel(m);
                          setOpenMenu(null);
                        }}
                        className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[14px] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <span className="font-mono-code truncate">{m}</span>
                        {m === session.model && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {(session.status === 'working' || session.status === 'waiting') && (
                <button
                  type="button"
                  disabled={stopping}
                  onClick={() => void handleStop()}
                  aria-label="Stop agent"
                  title={stopping ? 'Stopping agent…' : 'Stop agent'}
                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--status-err-soft)] text-[var(--status-err)] transition-colors hover:bg-[var(--status-err)] hover:text-white disabled:cursor-wait disabled:opacity-60"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              )}
              <button
                type="button"
                disabled={!input.trim() || overLimit || sending}
                onClick={() => void handleSubmit()}
                aria-label="Send message"
                title="Send message"
                className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                  input.trim() && !overLimit && !sending
                    ? 'cursor-pointer bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)]'
                    : 'cursor-not-allowed bg-[var(--bg-hover)] text-[var(--ink-muted)]'
                }`}
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        <div className="mt-1.5 flex items-center justify-between px-1 text-[14px] text-[var(--ink-muted)]">
          <span>Enter to send · / commands · @ agents · ⌘K search</span>
          <span className="font-mono-code tabular-nums">
            {contextUsed.toLocaleString()} / {contextBudget.toLocaleString()} tok
          </span>
        </div>
        {stopError && (
          <div role="alert" className="px-1 pt-1 text-[12px] text-[var(--status-err)]">
            Could not stop agent: {stopError}
          </div>
        )}
      </div>
    </div>
  );
}
