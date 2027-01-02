export type AgentType = 'antigravity' | 'codex';
export type AgentMode = 'auto' | 'accept-edits' | 'plan';
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type SessionRunState = 'idle' | 'spawning' | 'running' | 'stopping';
export type ThemeMode = 'system' | 'light' | 'dark';
export type LinkOpenMode = 'external' | 'in-app';

export interface AgyEnvironmentStatus {
  installed: boolean;
  agyPath: string | null;
  version: string | null;
  appVersion?: string;
  loggedIn: boolean;
  defaultCwd: string;
  portableDataDir: string;
  error?: string;
}

export interface CodexEnvironmentStatus {
  installed: boolean;
  codexPath: string | null;
  version: string | null;
  loggedIn: boolean;
  authSummary: string | null;
  npmAvailable: boolean;
}

export interface AgyModelInfo {
  id: string;
  name: string;
}

export interface AgyUsageItem {
  group: string;
  limitName: string;
  remainingPercent: number;
  resetAt: string | null;
}

export interface Category {
  id: string;
  name: string;
  collapsed: boolean;
  sortOrder: number;
  createdAt: number;
}

export interface Session {
  id: string;
  seq: number;
  agent: AgentType;
  title: string;
  titleAuto: boolean;
  cwd: string;
  conversationId: string | null;
  model: string | null;
  effort: ReasoningEffort | null;
  mode: AgentMode;
  sandbox: boolean;
  pinned: boolean;
  archived: boolean;
  trashedAt: number | null;
  categoryId: string | null;
  unread: boolean;
  runState: SessionRunState;
  lastActiveAt: number;
  createdAt: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  cronEnabled?: boolean;
  cronNextRunAt?: number | null;
}

export type MessageRole = 'user' | 'assistant' | 'system';

export interface ToolBlock {
  type: 'tool';
  stepIndex: number;
  name: string;
  state: 'active' | 'done' | 'error';
  parameters?: Record<string, unknown>;
  output?: string;
  error?: string;
  startedAt: number;
  durationSeconds?: number;
}

export interface TextBlock {
  type: 'text';
  stepIndex: number;
  text: string;
}

export interface ThinkingBlock {
  type: 'thinking';
  stepIndex: number;
  text: string;
}

export interface InterSessionBlock {
  type: 'inter_session';
  targetSeq: number;
  targetTitle: string;
  requestText: string;
  replyText: string;
  status: 'waiting' | 'done' | 'error';
  durationSeconds?: number;
}

export type ContentBlock = TextBlock | ThinkingBlock | ToolBlock | InterSessionBlock;

export interface AttachmentMeta {
  id: string;
  name: string;
  path: string;
  mimeType: string;
  size: number;
  isImage: boolean;
  previewDataUrl?: string;
}

export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  durationSeconds: number;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: MessageRole;
  content: string;
  blocks: ContentBlock[];
  attachments: AttachmentMeta[];
  source: 'user' | 'cron' | 'inter_session' | 'system';
  usage?: TurnUsage | null;
  createdAt: number;
}

export interface QueuedPrompt {
  id: string;
  sessionId: string;
  content: string;
  attachments: AttachmentMeta[];
  source: 'user' | 'cron' | 'inter_session';
  createdAt: number;
}

export interface CronConfig {
  sessionId: string;
  enabled: boolean;
  expression: string;
  prompt: string;
  notify: boolean;
  skipIfBusy: boolean;
  lastRunAt: number | null;
  nextRunAt: number | null;
  lastError: string | null;
}

export interface GitStatusInfo {
  isGitRepo: boolean;
  branch: string | null;
  ahead: number;
  behind: number;
  hasUpstream: boolean;
  dirtyCount: number;
  repoRoot: string | null;
}

export interface GitCommitInfo {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  subject: string;
}

export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mtimeMs: number;
  ext: string;
}

export interface AppConfig {
  agyPath: string | null;
  codexPath: string | null;
  defaultAgent: AgentType;
  defaultCwd: string;
  defaultModel: string | null;
  defaultMode: AgentMode;
  defaultEffort: ReasoningEffort | null;
  theme: ThemeMode;
  linkOpenMode: LinkOpenMode;
  minimizeToTray: boolean;
  notifyOnComplete: boolean;
  onboardingCompleted: boolean;
  enableSystemPrompt: boolean;
  systemPromptText: string;
  enableVelkoTools: boolean;
  autoUpdateCli: boolean;
  lastCliUpdateAt: number | null;
}

export interface UsageDailyStat {
  day: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  thinkingTokens: number;
}

export interface UsageReport {
  days: UsageDailyStat[];
  totals: {
    turns: number;
    sessions: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    thinkingTokens: number;
    cacheHitRate: number;
  };
  byModel: Array<{
    model: string;
    turns: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
  }>;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  downloadUrl: string | null;
  releaseUrl: string;
  releaseNotes: string;
  isPackaged: boolean;
  error?: string;
}

export interface SearchMessageHit {
  messageId: string;
  role: 'user' | 'assistant';
  snippet: string;
  createdAt: number;
}

export interface SearchHit {
  sessionId: string;
  titleMatched: boolean;
  seqMatched: boolean;
  matchCount: number;
  messages: SearchMessageHit[];
}

export interface StreamEventPayload {
  sessionId: string;
  type:
    | 'run_state'
    | 'message_added'
    | 'assistant_delta'
    | 'assistant_done'
    | 'session_updated'
    | 'focus_session'
    | 'queue_updated'
    | 'error'
    | 'login_log'
    | 'update_progress';
  data: unknown;
}
