export interface StepItem {
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';
}

export interface ArtifactMeta {
  id: string;
  name: string;
  path: string;
  summary: string;
  user_facing: boolean;
  request_feedback: boolean;
  updated_at: string;
}

export interface SubagentRecord {
  id: string;
  parent_id: string;
  type_name: string;
  role: string;
  model: string;
  workspace_mode: 'inherit' | 'branch' | 'share';
  workspace_path: string;
  status: 'working' | 'waiting' | 'done' | 'failed' | 'killed';
  focus: string;
  created_at: string;
  updated_at: string;
  last_summary?: string | null;
}

export interface BackgroundTaskRecord {
  id: string;
  command: string;
  owner_agent_id: string;
  status: 'running' | 'completed' | 'failed' | 'killed';
  exit_code?: number | null;
  pid?: number | null;
  log_path: string;
  started_at: string;
  finished_at?: string | null;
}

export interface ScheduleRecord {
  id: string;
  owner_agent_id: string;
  kind: 'timer' | 'cron';
  duration_seconds?: number | null;
  cron_expression?: string | null;
  prompt: string;
  timer_condition: string;
  is_daemon: boolean;
  iterations: number;
  status: 'active' | 'triggered' | 'cancelled' | 'completed';
  next_run_at?: string | null;
}

export interface ApprovalRequest {
  id: string;
  agent_id: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  reason: string;
  status: 'pending' | 'approved' | 'denied';
  created_at: string;
}

export interface QuestionOption {
  question: string;
  options: string[];
  is_multi_select: boolean;
}

export interface QuestionRequest {
  id: string;
  agent_id: string;
  questions: QuestionOption[];
  status: 'pending' | 'answered';
  answers?: Record<string, unknown> | null;
  created_at: string;
}

export type ApprovalMode = 'auto' | 'balanced' | 'strict';

export interface SessionState {
  id: string;
  title: string;
  workspace_path: string;
  model: string;
  approval_mode: ApprovalMode;
  deep_thinking: boolean;
  focus: string;
  steps: StepItem[];
  status: 'idle' | 'working' | 'waiting' | 'error';
  artifacts: ArtifactMeta[];
  subagents: SubagentRecord[];
  background_tasks: BackgroundTaskRecord[];
  schedules: ScheduleRecord[];
  pending_approvals: ApprovalRequest[];
  pending_questions: QuestionRequest[];
  compaction_count: number;
  last_compaction_summary?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SessionEvent {
  id: string;
  session_id: string;
  agent_id: string;
  type: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface ContextSnapshot {
  agent_id: string;
  model: string;
  system_prompt: string;
  layers: Record<string, string>;
  estimated_tokens: number;
  budget_tokens: number;
  compaction_count: number;
  last_compaction_summary?: string | null;
  skills_indexed: number;
  rules_loaded: number;
  mcp_tools_indexed: number;
  mcp_tools_loaded: number;
  timestamp: string;
}

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  source: string;
}

export interface RuleInfo {
  name: string;
  path: string;
  description: string;
  content: string;
}

export interface MCPServerStatus {
  name: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  connected: boolean;
  tool_count: number;
  loaded_schema_count: number;
  error?: string | null;
  command?: string | null;
  args?: string[];
  url?: string | null;
}

export interface MCPToolSummary {
  server: string;
  name: string;
  description: string;
  eager: boolean;
}

export interface TimelineToolCall {
  call_id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: 'running' | 'done' | 'error' | 'stopped';
  output?: string;
}

export interface TimelineEntry {
  id: string;
  agent_id: string;
  kind: 'user' | 'assistant' | 'wakeup' | 'compacted' | 'artifact' | 'error';
  content: string;
  thinking?: string;
  streaming?: boolean;
  tool_calls?: TimelineToolCall[];
  meta?: Record<string, unknown>;
  timestamp: string;
  completedAt?: string;
}

export type TraceCategory =
  | 'llm'
  | 'context'
  | 'tool'
  | 'subagent'
  | 'compaction'
  | 'wakeup'
  | 'schedule'
  | 'system';

export interface TraceRecord {
  id: string;
  session_id: string;
  agent_id: string;
  category: TraceCategory;
  name: string;
  status: 'ok' | 'error' | 'running';
  started_at: string;
  ended_at: string;
  duration_ms: number;
  model?: string | null;
  turn?: number | null;
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  cached_tokens?: number | null;
  tokens_per_sec?: number | null;
  load_duration_ms?: number | null;
  prompt_eval_duration_ms?: number | null;
  eval_duration_ms?: number | null;
  estimated_context_tokens?: number | null;
  budget_tokens?: number | null;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  metadata: Record<string, unknown>;
}

export interface TraceSummary {
  total_traces: number;
  llm_calls: number;
  tool_calls: number;
  tool_errors: number;
  subagents: number;
  context_builds?: number;
  compactions?: number;
  errors?: number;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  cache_hit_pct?: number;
  avg_tokens_per_sec: number;
  total_llm_duration_ms: number;
  avg_llm_duration_ms?: number;
  by_category: Record<string, number>;
}

export interface TracesResponse {
  traces: TraceRecord[];
  summary: TraceSummary;
}

export interface TracesOverviewSessionItem {
  session_id: string;
  title: string;
  status: string;
  model: string;
  updated_at: string;
  summary: TraceSummary;
}

export interface TracesOverviewResponse {
  totals: TraceSummary & { sessions: number };
  sessions: TracesOverviewSessionItem[];
  recent_traces: TraceRecord[];
}

export interface RuntimeSettings {
  default_model: string;
  default_approval_mode: 'auto' | 'balanced' | 'strict';
  default_workspace_dir: string;
  ollama_base_url: string;
  context_budget_tokens: number;
}
