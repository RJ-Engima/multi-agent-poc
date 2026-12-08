import {
  Check,
  Cpu,
  Folder,
  PanelLeftOpen,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Search,
  Server,
  Shield,
  Sliders,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type {
  ApprovalMode,
  MCPServerStatus,
  MCPToolSummary,
  RuntimeSettings,
  SessionState,
} from '../types';

interface SettingsPageProps {
  sidebarOpen: boolean;
  sessions: SessionState[];
  activeSession: SessionState | null;
  onSessionUpdated: (session: SessionState) => void;
  onOpenSearch: () => void;
  onOpenSidebar: () => void;
}

type SettingsTab = 'defaults' | 'session' | 'mcp';

export function SettingsPage({
  sidebarOpen,
  sessions,
  activeSession,
  onSessionUpdated,
  onOpenSearch,
  onOpenSidebar,
}: SettingsPageProps) {
  const [tab, setTab] = useState<SettingsTab>('defaults');

  const [runtimeSettings, setRuntimeSettings] = useState<RuntimeSettings | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [defaultModel, setDefaultModel] = useState('');
  const [defaultApprovalMode, setDefaultApprovalMode] = useState<ApprovalMode>('balanced');
  const [defaultWorkspaceDir, setDefaultWorkspaceDir] = useState('');
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [defaultsSaved, setDefaultsSaved] = useState(false);

  const [targetSessionId, setTargetSessionId] = useState(
    activeSession?.id || sessions[0]?.id || '',
  );
  const [sessionModel, setSessionModel] = useState('');
  const [sessionApproval, setSessionApproval] = useState<ApprovalMode>('balanced');
  const [sessionWorkspace, setSessionWorkspace] = useState('');
  const [sessionThinking, setSessionThinking] = useState(true);
  const [savingSession, setSavingSession] = useState(false);
  const [sessionSaved, setSessionSaved] = useState(false);

  const [mcpServers, setMcpServers] = useState<MCPServerStatus[]>([]);
  const [mcpTools, setMcpTools] = useState<MCPToolSummary[]>([]);
  const [inspectedTool, setInspectedTool] = useState<{ name: string; schema: string } | null>(
    null,
  );
  const [busyServer, setBusyServer] = useState<string | null>(null);
  const [mcpError, setMcpError] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newTransport, setNewTransport] = useState<'stdio' | 'sse' | 'http'>('stdio');
  const [newCommand, setNewCommand] = useState('');
  const [newArgs, setNewArgs] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [addingMcp, setAddingMcp] = useState(false);

  const loadAll = useCallback(async () => {
    const [settingsRes, modelsRes, mcpRes] = await Promise.all([
      api.getSettings().catch(() => null),
      api.listModels().catch(() => null),
      api.getMCP().catch(() => null),
    ]);

    if (settingsRes) {
      setRuntimeSettings(settingsRes);
      setDefaultModel(settingsRes.default_model);
      setDefaultApprovalMode(settingsRes.default_approval_mode);
      setDefaultWorkspaceDir(settingsRes.default_workspace_dir);
    }
    if (modelsRes) {
      setModels((modelsRes.models || []).map((m) => m.name));
    }
    if (mcpRes) {
      setMcpServers(mcpRes.servers || []);
      setMcpTools(mcpRes.tools || []);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!targetSessionId && (activeSession?.id || sessions[0]?.id)) {
      setTargetSessionId(activeSession?.id || sessions[0]?.id || '');
    }
  }, [activeSession?.id, sessions, targetSessionId]);

  useEffect(() => {
    const found = sessions.find((s) => s.id === targetSessionId);
    if (!found) return;
    setSessionModel(found.model);
    setSessionApproval(found.approval_mode);
    setSessionWorkspace(found.workspace_path || '');
    setSessionThinking(Boolean(found.deep_thinking));
  }, [sessions, targetSessionId]);

  const handleSaveDefaults = async () => {
    setSavingDefaults(true);
    setDefaultsSaved(false);
    try {
      const res = await api.updateSettings({
        default_model: defaultModel,
        default_approval_mode: defaultApprovalMode,
        default_workspace_dir: defaultWorkspaceDir,
      });
      setRuntimeSettings(res);
      setDefaultsSaved(true);
      window.setTimeout(() => setDefaultsSaved(false), 1800);
    } finally {
      setSavingDefaults(false);
    }
  };

  const handleSaveSession = async () => {
    if (!targetSessionId) return;
    setSavingSession(true);
    setSessionSaved(false);
    try {
      const updated = await api.updateSession(targetSessionId, {
        model: sessionModel,
        approval_mode: sessionApproval,
        workspace_path: sessionWorkspace,
        deep_thinking: sessionThinking,
      });
      onSessionUpdated(updated);
      setSessionSaved(true);
      window.setTimeout(() => setSessionSaved(false), 1800);
    } finally {
      setSavingSession(false);
    }
  };

  const handleAddMCP = async () => {
    if (!newName.trim()) return;
    setAddingMcp(true);
    setMcpError(null);
    try {
      const cfg = {
        name: newName.trim(),
        transport: newTransport === 'stdio' ? 'stdio' : 'http',
        command: newTransport === 'stdio' ? newCommand.trim() : '',
        args:
          newTransport === 'stdio'
            ? newArgs
                .split(/\s+/)
                .map((x) => x.trim())
                .filter(Boolean)
            : [],
        url: newTransport !== 'stdio' ? newUrl.trim() : '',
        env: {},
        enabled: true,
      };
      await api.upsertMCPServer(cfg);
      const res = await api.getMCP();
      setMcpServers(res.servers || []);
      setMcpTools(res.tools || []);
      setNewName('');
      setNewCommand('');
      setNewArgs('');
      setNewUrl('');
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : 'Failed to save MCP server');
    } finally {
      setAddingMcp(false);
    }
  };

  const handleConnectServer = async (name: string) => {
    setBusyServer(name);
    setMcpError(null);
    try {
      await api.connectMCPServer(name);
      const res = await api.getMCP();
      setMcpServers(res.servers || []);
      setMcpTools(res.tools || []);
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : 'Failed to connect MCP server');
    } finally {
      setBusyServer(null);
    }
  };

  const handleDeleteServer = async (name: string) => {
    setBusyServer(name);
    setMcpError(null);
    try {
      await api.deleteMCPServer(name);
      const res = await api.getMCP();
      setMcpServers(res.servers || []);
      setMcpTools(res.tools || []);
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : 'Failed to delete MCP server');
    } finally {
      setBusyServer(null);
    }
  };

  const handleInspectTool = async (server: string, toolName: string) => {
    const res = await api.inspectMCPTool(server, toolName);
    setInspectedTool({
      name: `${server}.${toolName}`,
      schema: JSON.stringify(res, null, 2),
    });
  };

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
          <span className="text-[14px] font-medium text-[var(--ink-primary)]">Settings</span>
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

        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Reload
        </button>
      </header>

      {/* Main Content with Horizontal Tabs (No Secondary Sidebar) */}
      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
        <div className="mx-auto max-w-4xl space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="font-serif-editorial text-[28px] font-normal text-[var(--ink-primary)]">
                Workspace Settings
              </h1>
              <p className="mt-1 text-[14px] text-[var(--ink-muted)]">
                Manage runtime defaults, conversation overrides, and MCP tool integrations.
              </p>
            </div>
            {runtimeSettings && (
              <div className="font-mono-code flex items-center gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-[14px] text-[var(--ink-muted)]">
                <span>{runtimeSettings.ollama_base_url}</span>
                <span>·</span>
                <span>{runtimeSettings.context_budget_tokens.toLocaleString()} tok</span>
              </div>
            )}
          </div>

          {/* Horizontal Tab Strip */}
          <div className="flex items-center gap-6 border-b border-[var(--border-hairline)]">
            {[
              { id: 'defaults', label: 'Runtime defaults', icon: Sliders },
              { id: 'session', label: 'Conversation override', icon: Cpu },
              { id: 'mcp', label: 'MCP servers & tools', icon: Plug, count: mcpServers.length },
            ].map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id as SettingsTab)}
                  className={`inline-flex cursor-pointer items-center gap-2 border-b-2 pb-2.5 text-[14px] font-medium transition-colors ${
                    active
                      ? 'border-[var(--accent)] text-[var(--ink-primary)]'
                      : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 ${active ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'}`}
                  />
                  <span>{item.label}</span>
                  {item.count !== undefined && (
                    <span className="font-mono-code rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)] tabular-nums">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {tab === 'defaults' && (
            <div className="space-y-4 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
              <div>
                <label className="mb-1.5 block text-[14px] font-medium text-[var(--ink-secondary)]">
                  Default local model
                </label>
                <select
                  value={defaultModel}
                  onChange={(e) => setDefaultModel(e.target.value)}
                  className="font-mono-code w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                >
                  {models.length === 0 ? (
                    <option value={defaultModel}>{defaultModel || 'Loading models…'}</option>
                  ) : (
                    models.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-[14px] font-medium text-[var(--ink-secondary)]">
                  Default tool approval policy
                </label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {(
                    [
                      {
                        id: 'balanced',
                        label: 'Balanced',
                        hint: 'Ask on writes & shell; approve each MCP tool once per session',
                      },
                      { id: 'auto', label: 'Auto', hint: 'Run tools without prompt' },
                      {
                        id: 'strict',
                        label: 'Strict',
                        hint: 'Confirm tools; MCP approval is remembered per session',
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setDefaultApprovalMode(opt.id)}
                      className={`cursor-pointer rounded-xl border p-3 text-left transition-colors ${
                        defaultApprovalMode === opt.id
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink-primary)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-[14px] font-medium">
                        <Shield className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {opt.label}
                      </div>
                      <div className="mt-0.5 text-[12px] text-[var(--ink-muted)]">{opt.hint}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-[14px] font-medium text-[var(--ink-secondary)]">
                  Default workspace directory
                </label>
                <div className="relative">
                  <Folder className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]" />
                  <input
                    value={defaultWorkspaceDir}
                    onChange={(e) => setDefaultWorkspaceDir(e.target.value)}
                    className="font-mono-code w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-2 pr-3 pl-9 text-[14px] text-[var(--ink-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                </div>
              </div>

              {runtimeSettings && (
                <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-hairline)] pt-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                    <div className="text-[14px] text-[var(--ink-muted)]">
                      Ollama / Inference URL
                    </div>
                    <div className="font-mono-code mt-1 text-[14px] text-[var(--ink-secondary)]">
                      {runtimeSettings.ollama_base_url}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                    <div className="text-[14px] text-[var(--ink-muted)]">Context Budget</div>
                    <div className="font-mono-code mt-1 text-[14px] text-[var(--ink-secondary)]">
                      {runtimeSettings.context_budget_tokens.toLocaleString()} tokens
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                {defaultsSaved && (
                  <span className="inline-flex items-center gap-1 text-[14px] text-[var(--status-ok)]">
                    <Check className="h-3.5 w-3.5" />
                    Defaults saved
                  </span>
                )}
                <button
                  type="button"
                  disabled={savingDefaults}
                  onClick={() => void handleSaveDefaults()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--ink-primary)] px-4 py-2 text-[14px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingDefaults ? 'Saving…' : 'Save defaults'}
                </button>
              </div>
            </div>
          )}

          {tab === 'session' && (
            <>
              {sessions.length === 0 ? (
                <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-center text-[14px] text-[var(--ink-muted)]">
                  Create a chat first to configure per-conversation overrides.
                </div>
              ) : (
                <div className="space-y-4 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
                  <div>
                    <label className="mb-1.5 block text-[14px] font-medium text-[var(--ink-secondary)]">
                      Target conversation
                    </label>
                    <select
                      value={targetSessionId}
                      onChange={(e) => setTargetSessionId(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)]"
                    >
                      {sessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title} ({s.id})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[14px] font-medium text-[var(--ink-secondary)]">
                      Session model
                    </label>
                    <select
                      value={sessionModel}
                      onChange={(e) => setSessionModel(e.target.value)}
                      className="font-mono-code w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)]"
                    >
                      {(models.length ? models : [sessionModel]).map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[14px] font-medium text-[var(--ink-secondary)]">
                      Session workspace path
                    </label>
                    <input
                      value={sessionWorkspace}
                      onChange={(e) => setSessionWorkspace(e.target.value)}
                      className="font-mono-code w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)]"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
                    <div>
                      <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                        Approval mode
                      </div>
                      <div className="text-[14px] text-[var(--ink-muted)]">
                        MCP approval is remembered per server/tool for this session
                      </div>
                    </div>
                    <select
                      value={sessionApproval}
                      onChange={(e) => setSessionApproval(e.target.value as ApprovalMode)}
                      className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-[14px] text-[var(--ink-primary)]"
                    >
                      <option value="balanced">Balanced</option>
                      <option value="auto">Auto</option>
                      <option value="strict">Strict</option>
                    </select>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
                    <div>
                      <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                        Extended thinking
                      </div>
                      <div className="text-[14px] text-[var(--ink-muted)]">
                        Enable model reasoning traces before answering
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={sessionThinking}
                      onChange={(e) => setSessionThinking(e.target.checked)}
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                  </label>

                  <div className="flex items-center justify-end gap-3 pt-2">
                    {sessionSaved && (
                      <span className="inline-flex items-center gap-1 text-[14px] text-[var(--status-ok)]">
                        <Check className="h-3.5 w-3.5" />
                        Updated conversation
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={savingSession}
                      onClick={() => void handleSaveSession()}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--ink-primary)] px-4 py-2 text-[14px] font-medium text-[var(--bg-canvas)] hover:opacity-90 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {savingSession ? 'Applying…' : 'Apply to conversation'}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {tab === 'mcp' && (
            <div className="space-y-5">
              {mcpError && (
                <div className="rounded-xl border border-[var(--status-err)]/35 bg-[var(--status-err-soft)] px-4 py-2.5 text-[14px] text-[var(--status-err)]">
                  {mcpError}
                </div>
              )}

              <div className="overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
                  <div className="flex items-center gap-2">
                    <Server className="h-4 w-4 text-[var(--accent)]" />
                    <span className="text-[14px] font-medium text-[var(--ink-primary)]">
                      Configured Servers ({mcpServers.length})
                    </span>
                  </div>
                </div>

                {mcpServers.length === 0 ? (
                  <div className="px-4 py-8 text-center text-[14px] text-[var(--ink-muted)]">
                    No MCP servers configured yet. Add one below.
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-hairline)]">
                    {mcpServers.map((srv) => (
                      <div
                        key={srv.name}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-[14px] font-medium text-[var(--ink-primary)]">
                              {srv.name}
                            </span>
                            <span className="font-mono-code rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                              {srv.transport}
                            </span>
                            <span
                              className={`font-mono-code rounded-full px-2 py-0.5 text-[10px] ${
                                srv.connected
                                  ? 'bg-[var(--status-ok-soft)] text-[var(--status-ok)]'
                                  : 'bg-[var(--status-err-soft)] text-[var(--status-err)]'
                              }`}
                            >
                              {srv.connected ? `${srv.tool_count} tools` : 'disconnected'}
                            </span>
                          </div>
                          {srv.error && (
                            <div className="font-mono-code mt-1 text-[14px] text-[var(--status-err)]">
                              {srv.error}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyServer === srv.name}
                            onClick={() => void handleConnectServer(srv.name)}
                            className="cursor-pointer rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] px-2.5 py-1 text-[14px] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            {busyServer === srv.name ? 'Connecting…' : 'Reconnect'}
                          </button>
                          <button
                            type="button"
                            disabled={busyServer === srv.name}
                            onClick={() => void handleDeleteServer(srv.name)}
                            className="cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1.5 text-[var(--ink-muted)] hover:border-[var(--status-err)]/40 hover:text-[var(--status-err)]"
                            aria-label={`Delete ${srv.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
                <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--ink-primary)]">
                  <Plus className="h-4 w-4 text-[var(--accent)]" />
                  Register MCP Server
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Server name (e.g. filesystem)"
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                  />
                  <select
                    value={newTransport}
                    onChange={(e) =>
                      setNewTransport(e.target.value as 'stdio' | 'sse' | 'http')
                    }
                    className="font-mono-code rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)]"
                  >
                    <option value="stdio">stdio</option>
                    <option value="sse">sse</option>
                    <option value="http">http</option>
                  </select>
                </div>

                {newTransport === 'stdio' ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <input
                      value={newCommand}
                      onChange={(e) => setNewCommand(e.target.value)}
                      placeholder="Command (e.g. npx)"
                      className="font-mono-code rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                    />
                    <input
                      value={newArgs}
                      onChange={(e) => setNewArgs(e.target.value)}
                      placeholder="Args (e.g. -y @modelcontextprotocol/server-memory)"
                      className="font-mono-code rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                    />
                  </div>
                ) : (
                  <input
                    value={newUrl}
                    onChange={(e) => setNewUrl(e.target.value)}
                    placeholder="Server URL (e.g. http://localhost:3100/sse)"
                    className="font-mono-code w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                  />
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={addingMcp || !newName.trim()}
                    onClick={() => void handleAddMCP()}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-1.5 text-[14px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {addingMcp ? 'Connecting…' : 'Add & Connect'}
                  </button>
                </div>
              </div>

              {mcpTools.length > 0 && (
                <div className="overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                  <div className="border-b border-[var(--border-hairline)] px-4 py-3 text-[14px] font-medium text-[var(--ink-primary)]">
                    Discovered MCP Tools ({mcpTools.length})
                  </div>
                  <div className="divide-y divide-[var(--border-hairline)]">
                    {mcpTools.map((t) => (
                      <div
                        key={`${t.server}.${t.name}`}
                        className="flex items-center justify-between gap-3 px-4 py-2.5"
                      >
                        <div className="min-w-0">
                          <div className="font-mono-code truncate text-[14px] text-[var(--ink-primary)]">
                            {t.server}.{t.name}
                          </div>
                          <div className="truncate text-[14px] text-[var(--ink-muted)]">
                            {t.description}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleInspectTool(t.server, t.name)}
                          className="cursor-pointer shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[14px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]"
                        >
                          {t.eager ? 'Loaded' : 'Inspect schema'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {inspectedTool && (
                <div className="overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                  <div className="font-mono-code flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-2.5 text-[14px] text-[var(--accent)]">
                    <span>{inspectedTool.name}</span>
                    <button
                      type="button"
                      onClick={() => setInspectedTool(null)}
                      className="cursor-pointer text-[14px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    >
                      Close
                    </button>
                  </div>
                  <pre className="font-mono-code max-h-64 overflow-auto p-4 text-[14px] text-[var(--ink-primary)]">
                    {inspectedTool.schema}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
