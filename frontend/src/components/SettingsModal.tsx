import { useEffect, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { api } from '../api';
import type { MCPServerStatus, SessionState } from '../types';

interface SettingsModalProps {
  open: boolean;
  session: SessionState | null;
  onClose: () => void;
  onSessionUpdated: (session: SessionState) => void;
}

export function SettingsModal({
  open,
  session,
  onClose,
  onSessionUpdated,
}: SettingsModalProps) {
  const [models, setModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState(session?.model || 'gemma4:12b-mlx');
  const [workspacePath, setWorkspacePath] = useState(session?.workspace_path || '');
  const [servers, setServers] = useState<MCPServerStatus[]>([]);
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'http'>('stdio');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedModel(session?.model || 'gemma4:12b-mlx');
    setWorkspacePath(session?.workspace_path || '');
    void api.listModels().then((res) => {
      setModels(res.models.map((m) => m.name));
    });
    void api.getMCP().then((res) => setServers(res.servers));
  }, [open, session]);

  if (!open) return null;

  const handleSaveSession = async () => {
    if (!session) return;
    setSaving(true);
    try {
      const updated = await api.updateSession(session.id, {
        model: selectedModel,
        workspace_path: workspacePath,
      });
      onSessionUpdated(updated);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleAddMCP = async () => {
    if (!mcpName.trim()) return;
    await api.upsertMCPServer({
      name: mcpName.trim(),
      transport: mcpTransport,
      command: mcpTransport === 'stdio' ? mcpCommand.trim() : null,
      args: mcpTransport === 'stdio' ? mcpArgs.split(/\s+/).filter(Boolean) : [],
      url: mcpTransport === 'http' ? mcpUrl.trim() : null,
      enabled: true,
    });
    setMcpName('');
    setMcpCommand('');
    setMcpArgs('');
    setMcpUrl('');
    const res = await api.getMCP();
    setServers(res.servers);
  };

  const handleDeleteMCP = async (name: string) => {
    await api.deleteMCPServer(name);
    const res = await api.getMCP();
    setServers(res.servers);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="w-full max-w-xl rounded-2xl border border-[#26272C] bg-[#131315] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-100">Runtime &amp; MCP Settings</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 text-xs">
          {session && (
            <section className="space-y-3 rounded-xl border border-[#1E222B] bg-[#11141B] p-4">
              <div className="font-semibold text-zinc-200">Active Session</div>
              <div>
                <label className="mb-1 block text-zinc-400">Ollama Model</label>
                <select
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  className="w-full rounded-lg border border-[#1E222B] bg-[#090A0D] px-3 py-2 text-zinc-200 focus:border-sky-500 focus:outline-none"
                >
                  {Array.from(new Set([selectedModel, ...models])).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-zinc-400">Workspace Directory</label>
                <input
                  type="text"
                  value={workspacePath}
                  onChange={(e) => setWorkspacePath(e.target.value)}
                  className="w-full rounded-lg border border-[#1E222B] bg-[#090A0D] px-3 py-2 font-mono text-zinc-200 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveSession()}
                  className="rounded-lg bg-zinc-100 px-3.5 py-1.5 font-semibold text-zinc-950 transition hover:bg-white"
                >
                  Save Settings
                </button>
              </div>
            </section>
          )}

          <section className="space-y-3 rounded-xl border border-[#1E222B] bg-[#11141B] p-4">
            <div className="font-semibold text-zinc-200">Connect MCP Server</div>
            <div className="grid grid-cols-2 gap-2">
              <input
                placeholder="Server name (e.g. filesystem)"
                value={mcpName}
                onChange={(e) => setMcpName(e.target.value)}
                className="rounded-lg border border-[#1E222B] bg-[#090A0D] px-2.5 py-1.5 text-zinc-200 focus:border-sky-500 focus:outline-none"
              />
              <select
                value={mcpTransport}
                onChange={(e) => setMcpTransport(e.target.value as 'stdio' | 'http')}
                className="rounded-lg border border-[#1E222B] bg-[#090A0D] px-2.5 py-1.5 text-zinc-200 focus:border-sky-500 focus:outline-none"
              >
                <option value="stdio">stdio</option>
                <option value="http">Streamable HTTP</option>
              </select>
            </div>
            {mcpTransport === 'stdio' ? (
              <div className="grid grid-cols-2 gap-2">
                <input
                  placeholder="Command (e.g. npx)"
                  value={mcpCommand}
                  onChange={(e) => setMcpCommand(e.target.value)}
                  className="rounded-lg border border-[#1E222B] bg-[#090A0D] px-2.5 py-1.5 font-mono text-zinc-200 focus:border-sky-500 focus:outline-none"
                />
                <input
                  placeholder="Args (space separated)"
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  className="rounded-lg border border-[#1E222B] bg-[#090A0D] px-2.5 py-1.5 font-mono text-zinc-200 focus:border-sky-500 focus:outline-none"
                />
              </div>
            ) : (
              <input
                placeholder="Server URL (e.g. http://localhost:3000/mcp)"
                value={mcpUrl}
                onChange={(e) => setMcpUrl(e.target.value)}
                className="w-full rounded-lg border border-[#1E222B] bg-[#090A0D] px-2.5 py-1.5 font-mono text-zinc-200 focus:border-sky-500 focus:outline-none"
              />
            )}
            <button
              type="button"
              onClick={() => void handleAddMCP()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1A1E28] px-3 py-1.5 font-medium text-zinc-100 transition hover:bg-zinc-700"
            >
              <Plus className="h-3.5 w-3.5" />
              Add &amp; Connect MCP Server
            </button>

            {servers.length > 0 && (
              <div className="space-y-1.5 pt-2">
                {servers.map((s) => (
                  <div
                    key={s.name}
                    className="flex items-center justify-between rounded-lg border border-[#1E222B] bg-[#090A0D] px-3 py-2"
                  >
                    <div>
                      <span className="font-medium text-zinc-200">{s.name}</span>{' '}
                      <span className="text-zinc-500">
                        ({s.transport} ·{' '}
                        {s.connected ? `${s.tool_count} tools` : s.error || 'disconnected'})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteMCP(s.name)}
                      className="text-zinc-500 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
