import {
  Bot,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  FileCode2,
  FolderSearch,
  Globe,
  Loader2,
  Plug,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { StepItem, SubagentRecord, TimelineToolCall } from '../types';
import { MarkdownContent } from './MarkdownContent';

export interface ToolCallGroup {
  id: string;
  summary: string;
  response: string;
  calls: TimelineToolCall[];
}

function formatDurationMs(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}

function useLiveElapsed(startMs: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [active]);
  return Math.max(0, now - startMs);
}

export function describeToolCall(tc: TimelineToolCall): string {
  const args = tc.arguments || {};
  const path = String(args.path || args.file_path || '');
  const base = path ? path.split('/').filter(Boolean).pop() || path : '';
  const query = String(args.query || args.pattern || '');
  const cmd = String(args.command || '');

  switch (tc.name) {
    case 'read_file':
      return base ? `Read ${base}` : 'Read file';
    case 'write_file':
      return base ? `Write ${base}` : 'Write file';
    case 'edit_file':
      return base ? `Edit ${base}` : 'Edit file';
    case 'list_dir':
      return base ? `List ${base}` : 'List directory';
    case 'search_files':
    case 'grep_search':
      return query ? `Search "${query}"` : 'Search files';
    case 'run_command':
      return cmd ? `Run ${cmd.slice(0, 48)}${cmd.length > 48 ? '…' : ''}` : 'Run command';
    case 'web_search':
      return query ? `Web search "${query}"` : 'Web search';
    case 'fetch_url':
      return args.url ? `Fetch ${String(args.url).slice(0, 42)}` : 'Fetch URL';
    case 'update_steps':
      return 'Update plan steps';
    case 'update_focus':
      return args.focus ? String(args.focus) : 'Update status';
    case 'invoke_subagent':
      return args.role ? `Spawn ${String(args.role)}` : 'Spawn subagent';
    case 'send_message':
      return 'Send message to agent';
    case 'mcp_list_tools':
      return 'List MCP tools';
    case 'mcp_inspect_tool':
      return `Inspect MCP tool ${String(args.tool_name || '')}`;
    case 'mcp_call_tool':
      return `MCP ${String(args.server || '')}.${String(args.tool_name || '')}`;
    case 'write_artifact':
      return args.name ? `Artifact ${String(args.name)}` : 'Write artifact';
    default:
      return tc.name;
  }
}

function toolIcon(name: string) {
  if (name === 'run_command') return Terminal;
  if (name === 'read_file' || name === 'write_file' || name === 'edit_file') return FileCode2;
  if (name === 'list_dir' || name === 'search_files' || name === 'grep_search') return FolderSearch;
  if (name === 'web_search' || name === 'fetch_url') return Globe;
  if (name.startsWith('mcp_')) return Plug;
  if (name === 'invoke_subagent' || name === 'send_message') return Bot;
  return Wrench;
}

export function ToolCallRow({ tc }: { tc: TimelineToolCall }) {
  const [open, setOpen] = useState(false);
  const Icon = toolIcon(tc.name);

  return (
    <div className="text-[14px]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 py-1.5 text-left text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Icon className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
          <span className="truncate">
            <span className="font-mono-code font-medium text-[var(--ink-primary)]">
              {tc.name}
            </span>
            <span
              className={`ml-2 ${
                tc.status === 'running' ? 'text-shimmer' : 'text-[var(--ink-muted)]'
              }`}
            >
              {describeToolCall(tc)}
            </span>
          </span>
        </div>

        <span className="font-mono-code shrink-0 text-[10px] text-[var(--ink-muted)] tabular-nums">
          {tc.status === 'running'
            ? 'running…'
            : tc.status === 'error'
              ? 'error'
              : tc.status === 'stopped'
                ? 'stopped'
                : 'done'}
        </span>
      </button>

      {open && (
        <div className="font-mono-code ml-5 space-y-1 border-l border-[var(--border-hairline)] py-1 pl-3 text-[14px] text-[var(--ink-muted)]">
          {Object.keys(tc.arguments || {}).length > 0 && (
            <pre className="max-h-36 overflow-auto rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-3 py-2 whitespace-pre-wrap break-all text-[var(--ink-secondary)]">
              {JSON.stringify(tc.arguments, null, 2)}
            </pre>
          )}
          {tc.output && (
            <pre className="max-h-44 overflow-auto rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-3 py-2 whitespace-pre-wrap break-all text-[var(--ink-primary)]">
              {tc.output.slice(0, 1400)}
              {tc.output.length > 1400 ? '\n…[truncated]' : ''}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/* Inline Sub-Agents Grid matching port 5179 SubAgentsInlineGrid */
export function SubagentGroupCard({
  items,
  selectedAgentId,
  onSelectAgent,
}: {
  items: SubagentRecord[];
  selectedAgentId: string;
  onSelectAgent: (id: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {items.map((ag) => {
        const running = ag.status === 'working';
        const isSelected = selectedAgentId === ag.id;
        return (
          <button
            key={ag.id}
            type="button"
            onClick={() => onSelectAgent(isSelected ? 'coordinator' : ag.id)}
            className={`cursor-pointer space-y-1.5 rounded-xl border p-3 text-left transition-colors ${
              isSelected
                ? 'border-[var(--border-strong)] bg-[var(--bg-surface-muted)]'
                : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[var(--ink-primary)]">
                <Bot className="h-3.5 w-3.5 text-[var(--accent)]" />
                {ag.role}
              </span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                  running
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : ag.status === 'done'
                      ? 'bg-[var(--status-ok-soft)] text-[var(--status-ok)]'
                      : 'bg-[var(--bg-surface-muted)] text-[var(--ink-muted)]'
                }`}
              >
                {running ? 'Running' : ag.status === 'done' ? 'Done' : ag.status}
              </span>
            </div>
            <div
              className={`truncate text-[14px] ${
                running ? 'text-shimmer' : 'text-[var(--ink-muted)]'
              }`}
            >
              {ag.focus && ag.focus !== 'Ready' ? ag.focus : ag.type_name}
            </div>
            <div className="font-mono-code flex items-center justify-between pt-0.5 text-[12px] text-[var(--ink-muted)] tabular-nums">
              <span>{ag.type_name}</span>
              <span>{ag.model}</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

/* Thinking Accordion + Steps Accordion matching port 5179 MessageItem.tsx */
export function CoordinatorWorkBlock({
  isStreaming,
  startAt,
  endAt,
  sessionFocus,
  steps,
  thoughts,
  toolCallGroups,
  onInspectTraces,
}: {
  isStreaming: boolean;
  startAt: string;
  endAt: string;
  sessionFocus: string;
  steps: StepItem[];
  thoughts: string[];
  toolCallGroups: ToolCallGroup[];
  onInspectTraces?: () => void;
}) {
  const [thinkingOpen, setThinkingOpen] = useState(isStreaming && thoughts.length > 0);
  const [stepsOpen, setStepsOpen] = useState(isStreaming);
  const [wasStreaming, setWasStreaming] = useState(isStreaming);

  useEffect(() => {
    if (wasStreaming && !isStreaming) {
      setStepsOpen(false);
      setThinkingOpen(false);
    } else if (!wasStreaming && isStreaming) {
      setStepsOpen(true);
    }
    setWasStreaming(isStreaming);
  }, [isStreaming, wasStreaming]);

  const startMs = startAt ? new Date(startAt).getTime() : Date.now();
  const liveElapsedMs = useLiveElapsed(startMs, isStreaming);
  const finalElapsedMs =
    startAt && endAt ? Math.max(0, new Date(endAt).getTime() - new Date(startAt).getTime()) : 0;
  const elapsedLabel = formatDurationMs(isStreaming ? liveElapsedMs : finalElapsedMs);

  const normalizedSteps = steps.map((s) =>
    !isStreaming && s.status === 'in_progress' ? { ...s, status: 'done' as const } : s,
  );
  const doneSteps = normalizedSteps.filter((s) => s.status === 'done').length;
  const toolCallCount = toolCallGroups.reduce((count, group) => count + group.calls.length, 0);

  return (
    <div className="space-y-2.5">
      {/* 1. Thinking Block (port 5179 ThinkingAccordion) */}
      {thoughts.length > 0 && (
        <div>
          <button
            type="button"
            aria-expanded={thinkingOpen}
            onClick={() => setThinkingOpen((v) => !v)}
            className="flex w-full cursor-pointer items-center justify-between py-2 text-[14px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Brain
                className={`h-3.5 w-3.5 ${
                  isStreaming
                    ? 'animate-pulse text-[var(--accent)]'
                    : 'text-[var(--ink-muted)]'
                }`}
              />
              <span className={`tabular-nums ${isStreaming ? 'text-shimmer' : ''}`}>
                {isStreaming ? `Thinking… ${elapsedLabel}` : `Thought for ${elapsedLabel}`}
              </span>
            </span>
            {thinkingOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
          {thinkingOpen && (
            <div className="ml-2 space-y-2 border-l border-[var(--border-hairline)] py-1 pl-4 text-[14px] leading-relaxed whitespace-pre-wrap text-[var(--ink-muted)]">
              {thoughts.map((th, idx) => (
                <div key={idx}>{th}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 2. Steps & Tools Accordion (port 5179 StepsAccordion) */}
      {(isStreaming || normalizedSteps.length > 0 || toolCallCount > 0) && (
        <div>
          <div className="flex items-center justify-between gap-2 py-2 text-[14px]">
            <button
              type="button"
              aria-expanded={stepsOpen}
              onClick={() => setStepsOpen((v) => !v)}
              className="flex flex-1 cursor-pointer items-center gap-2 text-left text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              {isStreaming ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
              )}
              <span className={`font-medium tabular-nums ${isStreaming ? 'text-shimmer' : ''}`}>
                {isStreaming
                  ? sessionFocus && sessionFocus !== 'Ready'
                    ? sessionFocus
                    : normalizedSteps.length > 0
                      ? `Running step ${Math.min(normalizedSteps.length, doneSteps + 1)} of ${normalizedSteps.length}`
                      : 'Working through steps…'
                  : normalizedSteps.length > 0
                    ? `Completed ${doneSteps} step${doneSteps === 1 ? '' : 's'}`
                    : `Worked for ${elapsedLabel}`}
              </span>
              {toolCallCount > 0 && (
                <span className="text-[12px] text-[var(--ink-muted)] tabular-nums">
                  · {toolCallCount} tool call{toolCallCount === 1 ? '' : 's'}
                </span>
              )}
            </button>

            <div className="flex items-center gap-2">
              {onInspectTraces && (
                <button
                  type="button"
                  onClick={onInspectTraces}
                  className="cursor-pointer text-[14px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  Trace
                </button>
              )}
              <button
                type="button"
                aria-label="Toggle steps"
                onClick={() => setStepsOpen((v) => !v)}
                className="cursor-pointer text-[var(--ink-muted)]"
              >
                {stepsOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>

          {stepsOpen && (normalizedSteps.length > 0 || toolCallCount > 0) && (
            <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
              {normalizedSteps.length > 0 && (
                <div className="space-y-1.5 px-3 py-2">
                  {normalizedSteps.map((step, idx) => (
                    <div
                      key={`${idx}-${step.title}`}
                      className="flex items-center gap-2 text-[14px]"
                    >
                      {step.status === 'in_progress' ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                      ) : step.status === 'done' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                      ) : step.status === 'failed' ? (
                        <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--status-err)]" />
                      ) : (
                        <Circle className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                      )}
                      <span
                        className={`truncate font-medium ${
                          step.status === 'in_progress'
                            ? 'text-shimmer'
                            : step.status === 'done'
                              ? 'text-[var(--ink-secondary)]'
                              : 'text-[var(--ink-primary)]'
                        }`}
                      >
                        {idx + 1}. {step.title}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {toolCallCount > 0 && (
                <div className="ml-2 border-l border-[var(--border-hairline)] pl-4">
                  {toolCallGroups.map((group) => (
                    <details key={group.id} className="group/action">
                        <summary className="flex cursor-pointer list-none items-center gap-2 py-2 text-[14px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] [&::-webkit-details-marker]:hidden">
                          <ChevronRight className="h-3 w-3 shrink-0 transition-transform group-open/action:rotate-90" />
                          <span className="min-w-0 flex-1 truncate font-medium text-[var(--ink-primary)]">
                            {group.summary}
                          </span>
                          <span className="shrink-0 text-[12px] text-[var(--ink-muted)]">
                          {group.calls.length} tool{group.calls.length === 1 ? '' : 's'}
                        </span>
                      </summary>
                      <div className="ml-1 space-y-1 border-l border-[var(--border-hairline)] py-1 pl-3">
                        {group.response && <MarkdownContent content={group.response} />}
                        {group.calls.map((tc) => (
                          <ToolCallRow key={tc.call_id} tc={tc} />
                        ))}
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
