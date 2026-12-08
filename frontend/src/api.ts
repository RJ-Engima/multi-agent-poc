import type {
  ContextSnapshot,
  MCPServerStatus,
  MCPToolSummary,
  RuleInfo,
  RuntimeSettings,
  SessionState,
  SkillInfo,
  TracesOverviewResponse,
  TracesResponse,
} from './types';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  listModels: () => jsonFetch<{ models: Array<{ name: string }>; error: string | null }>('/api/models'),
  listSessions: () => jsonFetch<SessionState[]>('/api/sessions'),
  createSession: (body: {
    title?: string;
    workspace_path?: string;
    model?: string;
    approval_mode?: string;
    deep_thinking?: boolean;
  }) => jsonFetch<SessionState>('/api/sessions', { method: 'POST', body: JSON.stringify(body) }),
  getSession: (sid: string) => jsonFetch<SessionState>(`/api/sessions/${sid}`),
  getSessionEvents: (sid: string) =>
    jsonFetch<{ session: SessionState; history: Array<import('./types').SessionEvent> }>(
      `/api/sessions/${sid}/events`,
    ),
  updateSession: (sid: string, body: Record<string, unknown>) =>
    jsonFetch<SessionState>(`/api/sessions/${sid}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteSession: (sid: string) =>
    jsonFetch<{ ok: boolean; deleted: string }>(`/api/sessions/${sid}`, { method: 'DELETE' }),
  getSettings: () => jsonFetch<RuntimeSettings>('/api/settings'),
  updateSettings: (body: {
    default_model?: string;
    default_approval_mode?: string;
    default_workspace_dir?: string;
  }) => jsonFetch<RuntimeSettings>('/api/settings', { method: 'PATCH', body: JSON.stringify(body) }),
  sendMessage: (sid: string, content: string) =>
    jsonFetch<{ ok: boolean; compacted?: boolean }>(`/api/sessions/${sid}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),
  stopSession: (sid: string) =>
    jsonFetch<{ ok: boolean }>(`/api/sessions/${sid}/stop`, { method: 'POST' }),
  compactSession: (sid: string) =>
    jsonFetch<{ compaction_count: number; summary: string }>(`/api/sessions/${sid}/compact`, { method: 'POST' }),
  resolveApproval: (sid: string, approvalId: string, approved: boolean) =>
    jsonFetch<{ ok: boolean }>(`/api/sessions/${sid}/approvals/${approvalId}`, {
      method: 'POST',
      body: JSON.stringify({ approved }),
    }),
  resolveQuestion: (sid: string, questionId: string, answers: Record<string, unknown>) =>
    jsonFetch<{ ok: boolean }>(`/api/sessions/${sid}/questions/${questionId}`, {
      method: 'POST',
      body: JSON.stringify({ answers }),
    }),
  killAllSubagents: (sid: string) =>
    jsonFetch<{ message: string }>(`/api/sessions/${sid}/subagents/kill_all`, { method: 'POST' }),
  getContext: (sid: string, agentId = 'coordinator') =>
    jsonFetch<ContextSnapshot>(`/api/sessions/${sid}/context?agent_id=${encodeURIComponent(agentId)}`),
  getTranscript: (sid: string, agentId = 'coordinator', tier = 'compact') =>
    jsonFetch<{ tier: string; agent_id: string; items: Array<Record<string, unknown>> }>(
      `/api/sessions/${sid}/transcript?agent_id=${encodeURIComponent(agentId)}&tier=${tier}`,
    ),
  readArtifact: (sid: string, artifactId: string) =>
    jsonFetch<{ artifact: Record<string, unknown>; content: string }>(`/api/sessions/${sid}/artifacts/${artifactId}`),
  getSkills: (sid: string) =>
    jsonFetch<{ skills: SkillInfo[]; rules: RuleInfo[] }>(`/api/sessions/${sid}/skills`),
  getMCP: () => jsonFetch<{ servers: MCPServerStatus[]; tools: MCPToolSummary[] }>('/api/mcp/servers'),
  upsertMCPServer: (cfg: Record<string, unknown>) =>
    jsonFetch<MCPServerStatus>('/api/mcp/servers', { method: 'POST', body: JSON.stringify(cfg) }),
  deleteMCPServer: (name: string) =>
    jsonFetch<{ ok: boolean }>(`/api/mcp/servers/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  connectMCPServer: (name: string) =>
    jsonFetch<MCPServerStatus>(`/api/mcp/servers/${encodeURIComponent(name)}/connect`, { method: 'POST' }),
  inspectMCPTool: (server: string, tool_name: string) =>
    jsonFetch<Record<string, unknown>>('/api/mcp/tools/inspect', {
      method: 'POST',
      body: JSON.stringify({ server, tool_name }),
    }),
  getTraces: (
    sid: string,
    opts?: { category?: string; agent_id?: string; limit?: number },
  ) => {
    const params = new URLSearchParams();
    if (opts?.category) params.set('category', opts.category);
    if (opts?.agent_id) params.set('agent_id', opts.agent_id);
    if (opts?.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return jsonFetch<TracesResponse>(`/api/sessions/${sid}/traces${qs ? `?${qs}` : ''}`);
  },
  getTracesOverview: (limitRecent = 120) =>
    jsonFetch<TracesOverviewResponse>(`/api/traces/overview?limit_recent=${limitRecent}`),
};
