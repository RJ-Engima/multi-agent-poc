import {
  ChevronRight,
  Copy,
  Database,
  FileText,
  Layers,
  Plug,
  RefreshCw,
  Scissors,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { MarkdownContent } from './MarkdownContent';
import type {
  ContextSnapshot,
  MCPServerStatus,
  MCPToolSummary,
  RuleInfo,
  SessionState,
  SkillInfo,
} from '../types';

interface ArtifactPanelProps {
  session: SessionState;
  selectedArtifactId: string | null;
  onSelectArtifact: (id: string) => void;
  onClose: () => void;
}

export function ArtifactPanel({
  session,
  selectedArtifactId,
  onSelectArtifact,
  onClose,
}: ArtifactPanelProps) {
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const activeArt =
    session.artifacts.find((a) => a.id === selectedArtifactId) ||
    session.artifacts[session.artifacts.length - 1] ||
    null;

  useEffect(() => {
    if (!activeArt) {
      setContent('');
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .readArtifact(session.id, activeArt.id)
      .then((res) => {
        if (!cancelled) setContent(res.content);
      })
      .catch(() => {
        if (!cancelled) setContent('Unable to read artifact.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeArt?.id, session.id]);

  const handleCopy = () => {
    if (!content) return;
    navigator.clipboard.writeText(content).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <aside className="flex h-full w-full shrink-0 flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-surface)] sm:w-[440px]">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-[var(--accent)]" />
          <span className="text-[14px] font-medium text-[var(--ink-primary)]">Artifacts</span>
          <span className="rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 font-mono-code text-[10px] text-[var(--ink-muted)]">
            {session.artifacts.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {content && (
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-2 py-1 text-[14px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
            >
              <Copy className="h-3 w-3" />
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close artifacts panel"
            className="cursor-pointer rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {session.artifacts.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-[14px] leading-[1.6] text-[var(--ink-muted)]">
          <FileText className="mb-2 h-6 w-6 opacity-60" />
          <p>No artifacts saved in this conversation yet.</p>
        </div>
      ) : (
        <>
          <div className="flex gap-1.5 overflow-x-auto border-b border-[var(--border-hairline)] px-3 py-2">
            {session.artifacts.map((art) => {
              const selected = activeArt?.id === art.id;
              return (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => onSelectArtifact(art.id)}
                  className={`shrink-0 cursor-pointer rounded-lg border px-2.5 py-1 text-[14px] font-medium transition-colors ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {art.name}
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {activeArt && (
              <div className="mb-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-3 text-[14px] leading-[1.6]">
                <div className="font-medium text-[var(--ink-primary)]">{activeArt.name}</div>
                <div className="mt-0.5 text-[12px] text-[var(--ink-muted)]">{activeArt.summary}</div>
              </div>
            )}

            {loading ? (
              <div className="text-[14px] text-[var(--ink-muted)]">Loading artifact…</div>
            ) : (
              <MarkdownContent content={content} />
            )}
          </div>
        </>
      )}
    </aside>
  );
}

interface RuntimeInspectorModalProps {
  open: boolean;
  session: SessionState;
  selectedAgentId: string;
  contextSnapshot: ContextSnapshot | null;
  onRefreshContext: () => void;
  onCompact: () => Promise<void>;
  onClose: () => void;
}

const LAYER_COLORS = [
  { key: 'identity_and_policy', label: 'Identity & Policy', color: '#75A9E6' },
  { key: 'role', label: 'Agent Role', color: '#E38968' },
  { key: 'environment', label: 'Environment', color: '#BCD1C9' },
  { key: 'skills', label: 'Skills Index', color: '#D6B86C' },
  { key: 'live_state', label: 'Live State', color: '#A78BFA' },
];

export function RuntimeInspectorModal({
  open,
  session,
  selectedAgentId,
  contextSnapshot,
  onRefreshContext,
  onCompact,
  onClose,
}: RuntimeInspectorModalProps) {
  const [tab, setTab] = useState<'context' | 'transcript' | 'mcp'>('context');
  const [tier, setTier] = useState<'compact' | 'full'>('compact');
  const [transcript, setTranscript] = useState<Array<Record<string, unknown>>>([]);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [rules, setRules] = useState<RuleInfo[]>([]);
  const [mcpServers, setMcpServers] = useState<MCPServerStatus[]>([]);
  const [mcpTools, setMcpTools] = useState<MCPToolSummary[]>([]);
  const [inspectedSchema, setInspectedSchema] = useState<string>('');
  const [hoveredCat, setHoveredCat] = useState<string | null>(null);
  const [compacting, setCompacting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (tab === 'transcript') {
      api
        .getTranscript(session.id, selectedAgentId, tier)
        .then((res) => setTranscript(res.items))
        .catch(() => setTranscript([]));
    } else if (tab === 'mcp') {
      api
        .getSkills(session.id)
        .then((res) => {
          setSkills(res.skills);
          setRules(res.rules);
        })
        .catch(() => {});
      api
        .getMCP()
        .then((res) => {
          setMcpServers(res.servers);
          setMcpTools(res.tools);
        })
        .catch(() => {});
    }
  }, [open, tab, tier, selectedAgentId, session.id]);

  // 200-Cell Context Window Grid matching port 5179 ContextWindowGrid.tsx
  const cells = useMemo(() => {
    const TOTAL_CELLS = 200;
    const budget = Math.max(1, contextSnapshot?.budget_tokens || 32000);
    const used = Math.min(budget, Math.max(0, contextSnapshot?.estimated_tokens || 0));
    const totalUsedCells = Math.min(
      TOTAL_CELLS,
      Math.max(used > 0 ? 1 : 0, Math.round((used / budget) * TOTAL_CELLS)),
    );

    const layers = contextSnapshot?.layers || {};
    const out: Array<{ key: string; label: string; color: string }> = [];

    for (const meta of LAYER_COLORS) {
      const layerText = layers[meta.key] || '';
      const estTokens = Math.round(layerText.length / 4);
      const count = Math.round((estTokens / budget) * TOTAL_CELLS);
      for (let i = 0; i < count && out.length < totalUsedCells; i++) {
        out.push({
          key: meta.key,
          label: `${meta.label} (~${estTokens.toLocaleString()} tok)`,
          color: meta.color,
        });
      }
    }

    while (out.length < totalUsedCells) {
      out.push({ key: 'messages', label: 'Messages & Tools', color: '#9E9C94' });
    }
    while (out.length < TOTAL_CELLS) {
      out.push({ key: 'free', label: 'Available context space', color: 'var(--bg-surface-muted)' });
    }
    return out;
  }, [contextSnapshot]);

  if (!open) return null;

  const budget = contextSnapshot?.budget_tokens || 32000;
  const used = contextSnapshot?.estimated_tokens || 0;
  const pct = Math.min(100, Math.round((used / Math.max(1, budget)) * 100));

  const handleInspectTool = async (server: string, toolName: string) => {
    const res = await api.inspectMCPTool(server, toolName);
    setInspectedSchema(JSON.stringify(res, null, 2));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="animate-enter flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-3">
            <Layers className="h-4 w-4 text-[var(--accent)]" />
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                Runtime Inspector
              </h2>
              <p className="font-mono-code text-[14px] text-[var(--ink-muted)]">
                agent: {selectedAgentId} · model: {session.model}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex gap-1 border-b border-[var(--border-hairline)] px-5 pt-2.5">
          {[
            { id: 'context', label: 'Context Window', icon: Layers },
            { id: 'transcript', label: 'Transcript Tiers', icon: Database },
            { id: 'mcp', label: 'Skills & MCP', icon: Plug },
          ].map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id as typeof tab)}
                className={`flex cursor-pointer items-center gap-1.5 border-b-2 px-3 pb-2.5 text-[14px] font-medium transition-colors ${
                  active
                    ? 'border-[var(--accent)] text-[var(--ink-primary)]'
                    : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto p-5 text-[14px] leading-[1.6]">
          {tab === 'context' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
                <div>
                  <div className="text-[14px] text-[var(--ink-muted)]">Estimated Context Usage</div>
                  <div className="font-mono-code mt-1 text-[20px] font-medium text-[var(--ink-primary)] tabular-nums">
                    {used.toLocaleString()} / {budget.toLocaleString()}{' '}
                    <span className="text-[14px] text-[var(--ink-muted)]">tokens ({pct}%)</span>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={onRefreshContext}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-[14px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Refresh
                  </button>
                  <button
                    type="button"
                    disabled={compacting}
                    onClick={async () => {
                      setCompacting(true);
                      try {
                        await onCompact();
                      } finally {
                        setCompacting(false);
                      }
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-3 py-1.5 text-[14px] font-medium text-[var(--accent)] hover:opacity-90 disabled:opacity-50"
                  >
                    <Scissors className="h-3.5 w-3.5" />
                    {compacting ? 'Compacting…' : 'Compact now'}
                  </button>
                </div>
              </div>

              {/* 200-Cell Context Grid (port 5179 style) */}
              <div className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[14px] font-semibold text-[var(--ink-primary)]">
                      Context Window (200-Cell Budget)
                    </div>
                    <div className="text-[12px] text-[var(--ink-muted)] tabular-nums">
                      ~{Math.round(budget / 200).toLocaleString()} tok/cell · Compactions:{' '}
                      {contextSnapshot?.compaction_count || 0}
                    </div>
                  </div>
                </div>

                <div
                  className="grid gap-1"
                  style={{ gridTemplateColumns: 'repeat(20, minmax(0, 1fr))' }}
                >
                  {cells.map((cell, idx) => {
                    const dimmed = hoveredCat !== null && cell.key !== hoveredCat;
                    return (
                      <span
                        key={idx}
                        title={cell.label}
                        className="aspect-square rounded-[2px] transition-opacity duration-150"
                        style={{
                          backgroundColor: cell.color,
                          opacity: dimmed ? 0.25 : 1,
                        }}
                      />
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-1 text-[14px] sm:grid-cols-3">
                  {LAYER_COLORS.map((l) => (
                    <button
                      key={l.key}
                      type="button"
                      onMouseEnter={() => setHoveredCat(l.key)}
                      onMouseLeave={() => setHoveredCat(null)}
                      className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                        style={{ backgroundColor: l.color }}
                      />
                      <span className="truncate text-[var(--ink-secondary)]">{l.label}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onMouseEnter={() => setHoveredCat('messages')}
                    onMouseLeave={() => setHoveredCat(null)}
                    className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-left hover:bg-[var(--bg-hover)]"
                  >
                    <span className="h-2.5 w-2.5 shrink-0 rounded-[2px] bg-[#9E9C94]" />
                    <span className="truncate text-[var(--ink-secondary)]">Messages</span>
                  </button>
                </div>
              </div>

              {contextSnapshot && (
                <div className="space-y-1.5">
                  <div className="text-[14px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
                    Ordered Prompt Assembly Layers
                  </div>
                  {Object.entries(contextSnapshot.layers).map(([k, text]) => {
                    const chars = text.length;
                    return (
                      <div
                        key={k}
                        className="font-mono-code flex items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                      >
                        <span className="text-[var(--ink-primary)]">{k}</span>
                        <span className="text-[var(--ink-muted)] tabular-nums">
                          {chars.toLocaleString()} chars (~{Math.round(chars / 4).toLocaleString()} tok)
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {contextSnapshot?.system_prompt && (
                <details className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                  <summary className="flex cursor-pointer items-center gap-2 px-3.5 py-2.5 font-medium text-[var(--ink-primary)]">
                    <ChevronRight className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                    Compiled System Prompt
                  </summary>
                  <pre className="font-mono-code max-h-60 overflow-auto whitespace-pre-wrap border-t border-[var(--border-hairline)] p-3.5 text-[14px] text-[var(--ink-secondary)]">
                    {contextSnapshot.system_prompt}
                  </pre>
                </details>
              )}
            </div>
          )}

          {tab === 'transcript' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5">
                  {(['compact', 'full'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTier(t)}
                      className={`cursor-pointer rounded-md px-3 py-1 font-medium capitalize ${
                        tier === t
                          ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                          : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {t} tier
                    </button>
                  ))}
                </div>
                <span className="font-mono-code text-[14px] text-[var(--ink-muted)]">
                  {transcript.length} entries
                </span>
              </div>

              <div className="space-y-2">
                {transcript.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3"
                  >
                    <div className="font-mono-code mb-1 flex items-center justify-between text-[10px] text-[var(--ink-muted)]">
                      <span className="uppercase text-[var(--accent)]">
                        {String(item.role || '')}
                      </span>
                      <span>{String(item.timestamp || '').slice(11, 19)}</span>
                    </div>
                    <pre className="font-mono-code max-h-40 overflow-auto whitespace-pre-wrap text-[14px] text-[var(--ink-secondary)]">
                      {String(item.content || JSON.stringify(item.tool_calls || item, null, 2))}
                    </pre>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'mcp' && (
            <div className="space-y-5">
              <section>
                <div className="mb-2 flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                  Skills ({skills.length})
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {skills.map((s) => (
                    <div
                      key={s.name}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[var(--ink-primary)]">{s.name}</span>
                        <span className="font-mono-code text-[10px] text-[var(--ink-muted)]">
                          {s.source}
                        </span>
                      </div>
                      <p className="mt-1 text-[14px] text-[var(--ink-secondary)]">{s.description}</p>
                    </div>
                  ))}
                </div>
              </section>

              {rules.length > 0 && (
                <section>
                  <div className="mb-2 font-semibold text-[var(--ink-primary)]">
                    Workspace Rules ({rules.length})
                  </div>
                  <div className="space-y-2">
                    {rules.map((r) => (
                      <div
                        key={r.name}
                        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3"
                      >
                        <div className="font-medium text-[var(--ink-primary)]">{r.name}</div>
                        <div className="mt-1 text-[14px] text-[var(--ink-secondary)]">
                          {r.content.slice(0, 240)}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <section>
                <div className="mb-2 flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                  <Plug className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                  MCP Servers ({mcpServers.length})
                </div>
                {mcpServers.length === 0 ? (
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 text-[var(--ink-muted)]">
                    No MCP servers configured. Add one on the Settings page.
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                    {mcpServers.map((srv) => (
                      <div key={srv.name} className="p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-[var(--ink-primary)]">{srv.name}</span>
                          <span
                            className={`font-mono-code text-[10px] ${
                              srv.connected
                                ? 'text-[var(--status-ok)]'
                                : 'text-[var(--status-err)]'
                            }`}
                          >
                            {srv.connected ? `${srv.tool_count} tools` : 'disconnected'}
                          </span>
                        </div>
                        {srv.error && (
                          <div className="mt-1 text-[14px] text-[var(--status-err)]">
                            {srv.error}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {mcpTools.length > 0 && (
                  <div className="mt-3 space-y-1.5">
                    <div className="text-[14px] font-medium text-[var(--ink-muted)]">
                      Lazy Tool Catalog
                    </div>
                    <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                      {mcpTools.map((t) => (
                        <div
                          key={`${t.server}.${t.name}`}
                          className="flex items-center justify-between gap-2 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <div className="font-mono-code truncate text-[14px] text-[var(--ink-primary)]">
                              {t.server}.{t.name}
                            </div>
                            <div className="truncate text-[10px] text-[var(--ink-muted)]">
                              {t.description}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleInspectTool(t.server, t.name)}
                            className="shrink-0 cursor-pointer rounded border border-[var(--border-hairline)] px-2 py-0.5 text-[10px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]"
                          >
                            {t.eager ? 'Loaded' : 'Inspect'}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {inspectedSchema && (
                  <pre className="font-mono-code mt-3 max-h-48 overflow-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 text-[10px] text-[var(--ink-secondary)]">
                    {inspectedSchema}
                  </pre>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
