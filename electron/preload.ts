import { contextBridge, ipcRenderer } from 'electron';
import type {
  AgentType,
  AgyEnvironmentStatus,
  AgyModelInfo,
  AgyUsageItem,
  AppConfig,
  AttachmentMeta,
  Category,
  ChatMessage,
  CodexEnvironmentStatus,
  CronConfig,
  FsEntry,
  GitCommitInfo,
  GitStatusInfo,
  QueuedPrompt,
  SearchHit,
  Session,
  StreamEventPayload,
  UpdateCheckResult,
  UsageReport
} from '../shared/types';

export interface VelkoApi {
  // Environment & Onboarding
  checkEnvironment: () => Promise<AgyEnvironmentStatus>;
  installAgy: () => Promise<{ ok: boolean; error?: string }>;
  startLogin: () => Promise<{ ok: boolean; error?: string }>;
  cancelOnboarding: () => Promise<void>;
  logout: () => Promise<boolean>;
  listModels: () => Promise<AgyModelInfo[]>;
  getUsage: () => Promise<AgyUsageItem[]>;
  runAgySubcommand: (args: string[]) => Promise<{ ok: boolean; output: string }>;

  // Codex
  checkCodexEnvironment: () => Promise<CodexEnvironmentStatus>;
  installCodex: () => Promise<{ ok: boolean; error?: string }>;
  updateCodex: () => Promise<{ ok: boolean; error?: string }>;
  startCodexLogin: () => Promise<{ ok: boolean; error?: string }>;
  logoutCodex: () => Promise<boolean>;
  listCodexModels: () => Promise<AgyModelInfo[]>;
  getCodexUsage: () => Promise<AgyUsageItem[]>;

  // Config
  getConfig: () => Promise<AppConfig>;
  updateConfig: (patch: Partial<AppConfig>) => Promise<AppConfig>;
  getDefaultSystemPrompt: () => Promise<string>;

  // Categories
  listCategories: () => Promise<Category[]>;
  createCategory: (name: string) => Promise<Category>;
  updateCategory: (id: string, patch: Partial<Pick<Category, 'name' | 'collapsed' | 'sortOrder'>>) => Promise<void>;
  deleteCategory: (id: string) => Promise<void>;

  // Sessions
  listSessions: () => Promise<Session[]>;
  createSession: (input?: { agent?: AgentType; title?: string; cwd?: string; categoryId?: string | null }) => Promise<Session>;
  updateSession: (id: string, patch: Record<string, unknown>) => Promise<Session | null>;
  permanentDeleteSession: (id: string) => Promise<void>;
  emptyTrash: () => Promise<void>;
  searchSessions: (query: string) => Promise<SearchHit[]>;
  setActiveSession: (sessionId: string | null) => Promise<void>;

  // Messages & Chat
  listMessages: (sessionId: string) => Promise<ChatMessage[]>;
  getQueue: (sessionId: string) => Promise<QueuedPrompt[]>;
  cancelQueuedPrompt: (sessionId: string, queueId: string) => Promise<QueuedPrompt[]>;
  sendMessage: (
    sessionId: string,
    content: string,
    attachments?: AttachmentMeta[]
  ) => Promise<{ queued: boolean; handledLocally?: boolean }>;
  stopSession: (sessionId: string) => Promise<boolean>;

  // Attachments
  saveAttachment: (input: {
    sessionId: string;
    name: string;
    mimeType: string;
    base64Data: string;
  }) => Promise<AttachmentMeta>;

  // Cron
  getCron: (sessionId: string) => Promise<CronConfig | null>;
  saveCron: (cfg: Omit<CronConfig, 'nextRunAt' | 'lastRunAt' | 'lastError'>) => Promise<CronConfig>;
  validateCron: (expression: string) => Promise<{ valid: boolean; nextRunAt: number | null; error?: string }>;
  runCronNow: (sessionId: string) => Promise<void>;

  // FS & Git
  getGitStatus: (cwd: string) => Promise<GitStatusInfo>;
  getGitCommits: (cwd: string) => Promise<GitCommitInfo[]>;
  getGitCommitDiff: (cwd: string, sha: string) => Promise<string>;
  getGitWorkingDiff: (cwd: string) => Promise<{ hasChanges: boolean; changedCount: number; diff: string }>;
  listDirectory: (dirPath: string, showHidden?: boolean) => Promise<FsEntry[]>;
  readFilePreview: (filePath: string) => Promise<{
    kind: 'text' | 'image' | 'binary' | 'directory';
    content: string;
    size: number;
    truncated: boolean;
    mimeType: string;
  }>;

  // Usage Report
  getUsageReport: (daysBack: number) => Promise<UsageReport>;

  // Auto Update
  checkForUpdates: () => Promise<UpdateCheckResult>;
  downloadAndApplyUpdate: (downloadUrl: string) => Promise<{ ok: boolean; error?: string }>;
  installAndRestartUpdate: () => Promise<{ ok: boolean; error?: string }>;

  // OS Native Dialogs & Shell
  pickDirectory: (defaultPath?: string) => Promise<string | null>;
  pickExecutable: () => Promise<string | null>;
  openInExplorer: (targetPath: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  openInAppBrowser: (url: string) => Promise<void>;
  setTitleBarTheme: (resolved: 'dark' | 'light') => Promise<void>;

  // Stream Events
  onEvent: (listener: (payload: StreamEventPayload) => void) => () => void;
}

const api: VelkoApi = {
  checkEnvironment: () => ipcRenderer.invoke('env:check'),
  installAgy: () => ipcRenderer.invoke('env:installAgy'),
  startLogin: () => ipcRenderer.invoke('env:startLogin'),
  cancelOnboarding: () => ipcRenderer.invoke('env:cancelOnboarding'),
  logout: () => ipcRenderer.invoke('env:logout'),
  listModels: () => ipcRenderer.invoke('agy:listModels'),
  getUsage: () => ipcRenderer.invoke('agy:getUsage'),
  runAgySubcommand: (args) => ipcRenderer.invoke('agy:subcommand', args),

  checkCodexEnvironment: () => ipcRenderer.invoke('codex:check'),
  installCodex: () => ipcRenderer.invoke('codex:install'),
  updateCodex: () => ipcRenderer.invoke('codex:update'),
  startCodexLogin: () => ipcRenderer.invoke('codex:login'),
  logoutCodex: () => ipcRenderer.invoke('codex:logout'),
  listCodexModels: () => ipcRenderer.invoke('codex:listModels'),
  getCodexUsage: () => ipcRenderer.invoke('codex:getUsage'),

  getConfig: () => ipcRenderer.invoke('config:get'),
  updateConfig: (patch) => ipcRenderer.invoke('config:update', patch),
  getDefaultSystemPrompt: () => ipcRenderer.invoke('config:defaultSystemPrompt'),

  listCategories: () => ipcRenderer.invoke('cat:list'),
  createCategory: (name) => ipcRenderer.invoke('cat:create', name),
  updateCategory: (id, patch) => ipcRenderer.invoke('cat:update', id, patch),
  deleteCategory: (id) => ipcRenderer.invoke('cat:delete', id),

  listSessions: () => ipcRenderer.invoke('session:list'),
  createSession: (input) => ipcRenderer.invoke('session:create', input),
  updateSession: (id, patch) => ipcRenderer.invoke('session:update', id, patch),
  permanentDeleteSession: (id) => ipcRenderer.invoke('session:permanentDelete', id),
  emptyTrash: () => ipcRenderer.invoke('session:emptyTrash'),
  searchSessions: (query) => ipcRenderer.invoke('session:search', query),
  setActiveSession: (sessionId) => ipcRenderer.invoke('session:setActive', sessionId),

  listMessages: (sessionId) => ipcRenderer.invoke('chat:listMessages', sessionId),
  getQueue: (sessionId) => ipcRenderer.invoke('chat:getQueue', sessionId),
  cancelQueuedPrompt: (sessionId, queueId) => ipcRenderer.invoke('chat:cancelQueue', sessionId, queueId),
  sendMessage: (sessionId, content, attachments = []) =>
    ipcRenderer.invoke(
      'chat:send',
      sessionId,
      content,
      attachments.map((a) => ({ ...a }))
    ),
  stopSession: (sessionId) => ipcRenderer.invoke('chat:stop', sessionId),

  saveAttachment: (input) => ipcRenderer.invoke('att:save', input),

  getCron: (sessionId) => ipcRenderer.invoke('cron:get', sessionId),
  saveCron: (cfg) => ipcRenderer.invoke('cron:save', cfg),
  validateCron: (expression) => ipcRenderer.invoke('cron:validate', expression),
  runCronNow: (sessionId) => ipcRenderer.invoke('cron:runNow', sessionId),

  getGitStatus: (cwd) => ipcRenderer.invoke('git:status', cwd),
  getGitCommits: (cwd) => ipcRenderer.invoke('git:commits', cwd),
  getGitCommitDiff: (cwd, sha) => ipcRenderer.invoke('git:diff', cwd, sha),
  getGitWorkingDiff: (cwd) => ipcRenderer.invoke('git:workingDiff', cwd),
  listDirectory: (dirPath, showHidden = false) => ipcRenderer.invoke('fs:list', dirPath, showHidden),
  readFilePreview: (filePath) => ipcRenderer.invoke('fs:preview', filePath),

  getUsageReport: (daysBack) => ipcRenderer.invoke('stats:report', daysBack),

  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadAndApplyUpdate: (downloadUrl) => ipcRenderer.invoke('updater:apply', downloadUrl),
  installAndRestartUpdate: () => ipcRenderer.invoke('updater:installAndRestart'),

  pickDirectory: (defaultPath) => ipcRenderer.invoke('dialog:pickDirectory', defaultPath),
  pickExecutable: () => ipcRenderer.invoke('dialog:pickExecutable'),
  openInExplorer: (targetPath) => ipcRenderer.invoke('shell:openInExplorer', targetPath),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  openInAppBrowser: (url) => ipcRenderer.invoke('shell:openInAppBrowser', url),
  setTitleBarTheme: (resolved) => ipcRenderer.invoke('window:setTitleBarTheme', resolved),

  onEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: StreamEventPayload) => listener(payload);
    ipcRenderer.on('velko:event', wrapped);
    return () => ipcRenderer.removeListener('velko:event', wrapped);
  }
};

contextBridge.exposeInMainWorld('velko', api);
