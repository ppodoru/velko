import { type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { SessionNotificationPayload } from './notifications';
import type {
  AgyModelInfo,
  AgyUsageItem,
  AttachmentMeta,
  CodexEnvironmentStatus,
  ContentBlock,
  QueuedPrompt,
  Session,
  SessionRunState,
  StreamEventPayload,
  ToolBlock,
  TurnUsage
} from '../shared/types';
import type { AppDatabase } from './db';
import { findCodexExecutable, getDefaultWorkspaceDir, spawnHidden } from './paths';
import { buildCronCommandPrompt, buildEffectiveSystemPrompt } from './velkoTools';

interface ActiveCodexRun {
  proc: ChildProcess;
  assistantMsgId: string;
  blocks: ContentBlock[];
  fullText: string;
  stopped: boolean;
  isNewCliHandover: boolean;
  notifyOnDone: boolean;
  source: 'user' | 'cron' | 'inter_session';
  rawContent: string;
  modelUsed: string;
  startedAt: number;
  itemIndexMap: Map<string, number>;
  nextStepIdx: number;
}

const FALLBACK_CODEX_MODELS: AgyModelInfo[] = [
  { id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' },
  { id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' },
  { id: 'gpt-5.1-codex-mini', name: 'GPT-5.1 Codex Mini' },
  { id: 'o4-mini', name: 'o4-mini' }
];

export class CodexEngine {
  private activeRuns = new Map<string, ActiveCodexRun>();
  private queues = new Map<string, QueuedPrompt[]>();
  private installProc: ChildProcess | null = null;
  private loginProc: ChildProcess | null = null;
  private toolEnvProvider: ((sessionId: string, sessionSeq: number) => Record<string, string>) | null = null;
  private notifier: ((payload: SessionNotificationPayload) => void) | null = null;

  constructor(
    private db: AppDatabase,
    private emit: (payload: StreamEventPayload) => void
  ) {}

  setToolEnvProvider(fn: (sessionId: string, sessionSeq: number) => Record<string, string>): void {
    this.toolEnvProvider = fn;
  }

  setNotifier(fn: (payload: SessionNotificationPayload) => void): void {
    this.notifier = fn;
  }

  getRunState(sessionId: string): SessionRunState {
    const run = this.activeRuns.get(sessionId);
    if (!run) return 'idle';
    return run.stopped ? 'stopping' : 'running';
  }

  getQueue(sessionId: string): QueuedPrompt[] {
    return this.queues.get(sessionId) ?? [];
  }

  cancelQueuedPrompt(sessionId: string, queueId: string): QueuedPrompt[] {
    const list = (this.queues.get(sessionId) ?? []).filter((q) => q.id !== queueId);
    this.queues.set(sessionId, list);
    this.emit({ sessionId, type: 'queue_updated', data: list });
    return list;
  }

  private getCodexBin(): string | null {
    const cfg = this.db.getConfig();
    return findCodexExecutable(cfg.codexPath);
  }

  private spawnBin(
    bin: string,
    args: string[],
    opts: { cwd?: string; env?: NodeJS.ProcessEnv; stdinMode?: 'ignore' | 'pipe' } = {}
  ): ChildProcess {
    // codex.cmd 대신 가능하면 node.exe로 codex.js를 직접 실행해 cmd.exe 콘솔 깜빡임 방지
    if (/codex\.cmd$/i.test(bin)) {
      const jsEntry = path.join(path.dirname(bin), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (fs.existsSync(jsEntry)) {
        return spawnHidden('node', [jsEntry, ...args], {
          cwd: opts.cwd,
          env: opts.env,
          shell: false,
          stdio: [opts.stdinMode ?? 'ignore', 'pipe', 'pipe']
        });
      }
    }

    const isCmd = /\.(cmd|bat)$/i.test(bin);
    return spawnHidden(bin, args, {
      cwd: opts.cwd,
      env: opts.env,
      shell: isCmd,
      stdio: [opts.stdinMode ?? 'ignore', 'pipe', 'pipe']
    });
  }

  private runSimple(
    bin: string,
    args: string[],
    timeoutMs = 15000
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const proc = this.spawnBin(bin, args);
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }, timeoutMs);

      proc.stdout?.on('data', (d) => (stdout += d.toString('utf8')));
      proc.stderr?.on('data', (d) => (stderr += d.toString('utf8')));
      proc.on('error', (err) => {
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: err.message });
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr });
      });
    });
  }

  private findNodeAndNpmCli(): { nodeExe: string; npmCliJs: string } | null {
    const dirs = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs')];
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (dir) dirs.push(dir);
    }
    for (const dir of dirs) {
      try {
        const nodeExe = path.join(dir, 'node.exe');
        const npmCliJs = path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
        if (fs.existsSync(nodeExe) && fs.existsSync(npmCliJs)) {
          return { nodeExe, npmCliJs };
        }
      } catch {
        // ignore
      }
    }
    return null;
  }

  private isNpmAvailable(): boolean {
    if (this.findNodeAndNpmCli()) return true;
    const candidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'npm.cmd')
    ];
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (!dir) continue;
      candidates.push(path.join(dir, 'npm.cmd'), path.join(dir, 'npm.exe'));
    }
    return candidates.some((p) => {
      try {
        return fs.existsSync(p) && fs.statSync(p).isFile();
      } catch {
        return false;
      }
    });
  }

  private readLocalCodexVersion(): string | null {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const pkgPath = path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'package.json');
    try {
      if (!fs.existsSync(pkgPath)) return null;
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      return pkg.version ? `codex-cli ${pkg.version}` : null;
    } catch {
      return null;
    }
  }

  private readLocalCodexAuth(): { loggedIn: boolean; summary: string | null } | null {
    const authPath = path.join(os.homedir(), '.codex', 'auth.json');
    try {
      if (!fs.existsSync(authPath)) return { loggedIn: false, summary: null };
      const data = JSON.parse(fs.readFileSync(authPath, 'utf8')) as {
        auth_mode?: string;
        OPENAI_API_KEY?: string | null;
        tokens?: Record<string, unknown> | null;
      };
      if (data.tokens && Object.keys(data.tokens).length > 0) {
        return {
          loggedIn: true,
          summary: data.auth_mode ? `Logged in (${data.auth_mode})` : 'Logged in using ChatGPT'
        };
      }
      if (data.OPENAI_API_KEY && String(data.OPENAI_API_KEY).trim().length > 0) {
        return { loggedIn: true, summary: 'Logged in using API key' };
      }
      return { loggedIn: false, summary: null };
    } catch {
      return null;
    }
  }

  async checkEnvironment(): Promise<CodexEnvironmentStatus> {
    const codexPath = this.getCodexBin();
    const npmAvailable = this.isNpmAvailable();

    if (!codexPath) {
      return {
        installed: false,
        codexPath: null,
        version: null,
        loggedIn: false,
        authSummary: null,
        npmAvailable
      };
    }

    // 앱 시작 시 콘솔 창 깜빡임과 지연을 줄이기 위해 로컬 파일에서 우선 확인
    let version = this.readLocalCodexVersion();
    const localAuth = this.readLocalCodexAuth();

    if (!version) {
      const verRes = await this.runSimple(codexPath, ['--version'], 8000);
      version = (verRes.stdout || verRes.stderr).trim().split(/\r?\n/)[0] || null;
    }

    let loggedIn: boolean;
    let authSummary: string | null;
    if (localAuth !== null) {
      loggedIn = localAuth.loggedIn;
      authSummary = localAuth.summary;
    } else {
      const statusRes = await this.runSimple(codexPath, ['login', 'status'], 10000);
      const statusText = [statusRes.stdout, statusRes.stderr].filter(Boolean).join(' ').trim();
      loggedIn = statusRes.code === 0 && !/not logged in/i.test(statusText);
      authSummary = statusText || null;
    }

    return {
      installed: true,
      codexPath,
      version,
      loggedIn,
      authSummary,
      npmAvailable
    };
  }

  async installCodex(): Promise<{ ok: boolean; error?: string }> {
    return this.installOrUpdateCodex(false);
  }

  async updateCodex(): Promise<{ ok: boolean; error?: string }> {
    return this.installOrUpdateCodex(true);
  }

  private async installOrUpdateCodex(isUpdate: boolean): Promise<{ ok: boolean; error?: string }> {
    if (this.installProc) {
      return { ok: false, error: '이미 Codex CLI 설치/업데이트가 진행 중입니다.' };
    }

    const npmOk = this.isNpmAvailable();
    if (!npmOk) {
      return {
        ok: false,
        error: 'Node.js(npm)가 설치되어 있지 않습니다. nodejs.org에서 Node.js를 먼저 설치해주세요.'
      };
    }

    return new Promise((resolve) => {
      const emitLog = (text: string) => {
        this.emit({ sessionId: '__onboarding__', type: 'login_log', data: { channel: 'codex_install', text } });
      };

      const pkg = isUpdate ? '@openai/codex@latest' : '@openai/codex';
      emitLog(`npm install -g ${pkg} 를 실행합니다...\n`);
      const nodeNpm = this.findNodeAndNpmCli();
      const proc = nodeNpm
        ? spawnHidden(nodeNpm.nodeExe, [nodeNpm.npmCliJs, 'install', '-g', pkg], {
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe']
          })
        : this.spawnBin('npm.cmd', ['install', '-g', pkg]);
      this.installProc = proc;

      proc.stdout?.on('data', (c) => emitLog(c.toString('utf8')));
      proc.stderr?.on('data', (c) => emitLog(c.toString('utf8')));

      proc.on('error', (err) => {
        this.installProc = null;
        emitLog(`\n오류: ${err.message}\n`);
        resolve({ ok: false, error: err.message });
      });

      proc.on('close', (code) => {
        this.installProc = null;
        const found = findCodexExecutable();
        if (found) {
          this.db.updateConfig({ codexPath: found });
          emitLog(`\n${isUpdate ? '업데이트' : '설치'} 완료! (${found})\n`);
          resolve({ ok: true });
        } else {
          emitLog(`\n종료 (코드: ${code})\n`);
          resolve({ ok: false, error: `Codex CLI ${isUpdate ? '업데이트' : '설치'} 실패 (코드: ${code})` });
        }
      });
    });
  }

  async startLogin(): Promise<{ ok: boolean; error?: string }> {
    const bin = this.getCodexBin();
    if (!bin) return { ok: false, error: '먼저 Codex CLI를 설치해주세요.' };

    if (this.loginProc) {
      try {
        this.loginProc.kill();
      } catch {
        // ignore
      }
      this.loginProc = null;
    }

    return new Promise((resolve) => {
      const emitLog = (text: string) => {
        this.emit({ sessionId: '__onboarding__', type: 'login_log', data: { channel: 'codex_login', text } });
      };

      emitLog('브라우저에서 ChatGPT / OpenAI 계정 로그인 창을 엽니다...\n');
      const proc = this.spawnBin(bin, ['login']);
      this.loginProc = proc;

      proc.stdout?.on('data', (c) => emitLog(c.toString('utf8')));
      proc.stderr?.on('data', (c) => emitLog(c.toString('utf8')));

      proc.on('error', (err) => {
        this.loginProc = null;
        resolve({ ok: false, error: err.message });
      });

      proc.on('close', async (code) => {
        this.loginProc = null;
        const status = await this.checkEnvironment();
        if (status.loggedIn) {
          emitLog('\nCodex 로그인 성공!\n');
          resolve({ ok: true });
        } else {
          emitLog(`\n로그인이 완료되지 않았습니다 (코드: ${code}).\n`);
          resolve({ ok: false, error: 'Codex 로그인이 완료되지 않았습니다.' });
        }
      });
    });
  }

  async logout(): Promise<boolean> {
    const bin = this.getCodexBin();
    if (!bin) return false;
    const res = await this.runSimple(bin, ['logout'], 10000);
    return res.code === 0;
  }

  listModels(): AgyModelInfo[] {
    const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const cachePath = path.join(codexHome, 'models_cache.json');
    try {
      if (fs.existsSync(cachePath)) {
        const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as {
          models?: Array<{ slug?: string; id?: string; display_name?: string; name?: string }>;
        };
        if (Array.isArray(raw.models) && raw.models.length > 0) {
          return raw.models
            .map((m) => ({
              id: m.slug || m.id || '',
              name: m.display_name || m.name || m.slug || m.id || ''
            }))
            .filter((m) => m.id);
        }
      }
    } catch {
      // fallback
    }
    return FALLBACK_CODEX_MODELS;
  }

  /**
   * ~/.codex/sessions 의 최신 rollout jsonl 에서 rate_limits(잔여 한도)를 파싱해 반환
   */
  getUsage(): AgyUsageItem[] {
    const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const sessionsDir = path.join(codexHome, 'sessions');
    if (!fs.existsSync(sessionsDir)) return [];

    // 가장 최근 수정된 .jsonl 파일 찾기 (재귀 탐색, 최대 300개)
    let latestFile: { path: string; mtimeMs: number } | null = null;
    const stack = [sessionsDir];
    let visited = 0;

    while (stack.length > 0 && visited < 400) {
      const dir = stack.pop()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          stack.push(full);
        } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
          visited++;
          try {
            const st = fs.statSync(full);
            if (!latestFile || st.mtimeMs > latestFile.mtimeMs) {
              latestFile = { path: full, mtimeMs: st.mtimeMs };
            }
          } catch {
            // ignore
          }
        }
      }
    }

    if (!latestFile) return [];

    try {
      // 파일 끝 256KB만 읽어 최신 token_count 이벤트 탐색
      const st = fs.statSync(latestFile.path);
      const readSize = Math.min(st.size, 256 * 1024);
      const buf = Buffer.alloc(readSize);
      const fd = fs.openSync(latestFile.path, 'r');
      fs.readSync(fd, buf, 0, readSize, st.size - readSize);
      fs.closeSync(fd);

      const lines = buf.toString('utf8').split(/\r?\n/).reverse();
      for (const line of lines) {
        if (!line.includes('"token_count"') || !line.includes('"rate_limits"')) continue;
        try {
          const parsed = JSON.parse(line) as {
            payload?: {
              rate_limits?: {
                plan_type?: string | null;
                primary?: { used_percent?: number; window_minutes?: number; resets_at?: number } | null;
                secondary?: { used_percent?: number; window_minutes?: number; resets_at?: number } | null;
              };
            };
          };
          const rl = parsed.payload?.rate_limits;
          if (!rl) continue;

          const planLabel = rl.plan_type ? `Codex (${rl.plan_type})` : 'Codex';
          const items: AgyUsageItem[] = [];

          const formatWindow = (mins?: number): string => {
            if (!mins) return 'Limit';
            if (mins >= 40000) return `${Math.round(mins / 1440)}일 한도`;
            if (mins >= 1440) return `${Math.round(mins / 1440)}일 한도`;
            return `${Math.round(mins / 60)}시간 한도`;
          };

          for (const slot of [rl.primary, rl.secondary]) {
            if (!slot || typeof slot.used_percent !== 'number') continue;
            const remaining = Math.max(0, Math.min(100, Math.round(100 - slot.used_percent)));
            const resetAt =
              typeof slot.resets_at === 'number'
                ? new Date(slot.resets_at * 1000).toISOString()
                : null;
            items.push({
              group: planLabel,
              limitName: formatWindow(slot.window_minutes),
              remainingPercent: remaining,
              resetAt
            });
          }

          if (items.length > 0) return items;
        } catch {
          // ignore malformed line
        }
      }
    } catch {
      // ignore read errors
    }

    return [];
  }

  async sendMessage(
    session: Session,
    rawContent: string,
    attachments: AttachmentMeta[] = [],
    options?: { source?: 'user' | 'cron' | 'inter_session'; notify?: boolean }
  ): Promise<{ queued: boolean; handledLocally?: boolean }> {
    const source = options?.source ?? 'user';

    if (this.activeRuns.has(session.id)) {
      const queued: QueuedPrompt = {
        id: crypto.randomUUID(),
        sessionId: session.id,
        content: rawContent,
        attachments,
        source,
        createdAt: Date.now()
      };
      const list = [...(this.queues.get(session.id) ?? []), queued];
      this.queues.set(session.id, list);
      this.emit({ sessionId: session.id, type: 'queue_updated', data: list });
      return { queued: true };
    }

    await this.executeTurn(session, rawContent, attachments, source, options?.notify ?? source === 'user');
    return { queued: false };
  }

  private async executeTurn(
    session: Session,
    rawContent: string,
    attachments: AttachmentMeta[],
    source: 'user' | 'cron' | 'inter_session',
    notifyOnDone: boolean
  ): Promise<void> {
    const bin = this.getCodexBin();
    if (!bin) {
      this.emit({
        sessionId: session.id,
        type: 'error',
        data: { message: 'Codex CLI를 찾을 수 없습니다. 설정 → 전역 · 에이전트에서 설치해주세요.' }
      });
      return;
    }

    const userMsg = this.db.addMessage({
      sessionId: session.id,
      role: 'user',
      content: rawContent,
      blocks: [],
      attachments,
      source
    });
    this.emit({ sessionId: session.id, type: 'message_added', data: userMsg });
    this.db.updateSession(session.id, { lastActiveAt: Date.now(), unread: false });

    const assistantMsg = this.db.addMessage({
      sessionId: session.id,
      role: 'assistant',
      content: '',
      blocks: [],
      attachments: [],
      source
    });
    this.emit({ sessionId: session.id, type: 'message_added', data: assistantMsg });

    const trimmedRaw = rawContent.trim();
    const isNewCli = trimmedRaw === '/new-cli';
    const cronMatch = trimmedRaw.match(/^\/cron(?:\s+([\s\S]*))?$/i);
    let finalPrompt = isNewCli
      ? '지금까지의 대화를 새로운 Codex 세션으로 넘기기 위한 인계 메모를 작성해 주세요. 도구 호출 없이 목표, 결정 사항, 현재 상태, 남은 작업, 주의점을 4,000자 이내로 정리해 주세요.'
      : cronMatch
        ? buildCronCommandPrompt(this.db, session, (cronMatch[1] || '').trim())
        : rawContent;

    if (attachments.length > 0) {
      const lines = attachments.map((a) => `- ${a.name} (${Math.round(a.size / 1024)} KB): ${a.path}`);
      finalPrompt = `[첨부 파일 목록 — 필요한 경우 파일 경로를 직접 읽어 참고하세요]\n${lines.join('\n')}\n\n${finalPrompt}`;
    }

    if (!session.conversationId) {
      const sysPrompt = buildEffectiveSystemPrompt(this.db);
      if (sysPrompt) {
        finalPrompt = `[Velko 시스템 지침]\n${sysPrompt}\n\n---\n[사용자 메시지]\n${finalPrompt}`;
      }
    }

    const safeCwd = fs.existsSync(session.cwd) ? session.cwd : getDefaultWorkspaceDir();
    const args: string[] = ['exec', '--json', '--skip-git-repo-check'];

    if (session.sandbox) {
      args.push('--sandbox', 'workspace-write', '--full-auto');
    } else {
      args.push('--dangerously-bypass-approvals-and-sandbox');
    }

    if (session.model) {
      args.push('-m', session.model);
    }
    if (session.effort) {
      args.push('-c', `model_reasoning_effort=${session.effort}`);
    }

    if (session.conversationId) {
      args.push('resume', session.conversationId, '-');
    } else {
      args.push('-C', safeCwd, '-');
    }

    const cfg = this.db.getConfig();
    const extraEnv = cfg.enableVelkoTools && this.toolEnvProvider
      ? this.toolEnvProvider(session.id, session.seq)
      : {};

    const proc = this.spawnBin(bin, args, {
      cwd: safeCwd,
      env: { ...process.env, ...extraEnv },
      stdinMode: 'pipe'
    });

    const run: ActiveCodexRun = {
      proc,
      assistantMsgId: assistantMsg.id,
      blocks: [],
      fullText: '',
      stopped: false,
      isNewCliHandover: isNewCli,
      notifyOnDone,
      source,
      rawContent,
      modelUsed: session.model || this.listModels()[0]?.id || 'codex-default',
      startedAt: Date.now(),
      itemIndexMap: new Map(),
      nextStepIdx: 1
    };

    this.activeRuns.set(session.id, run);
    this.emit({ sessionId: session.id, type: 'run_state', data: { runState: 'running' } });

    proc.stdin?.write(finalPrompt, 'utf8');
    proc.stdin?.end();

    let stderrBuf = '';
    let turnUsage: TurnUsage | null = null;
    proc.stderr?.on('data', (c) => (stderrBuf += c.toString('utf8')));

    const rl = readline.createInterface({ input: proc.stdout! });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(ev.type || '');
      if (type === 'thread.started' && typeof ev.thread_id === 'string') {
        this.db.updateSession(session.id, { conversationId: ev.thread_id });
      } else if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
        const item = ev.item as Record<string, unknown> | undefined;
        if (item) this.handleCodexItem(session.id, run, item, type === 'item.completed');
      } else if (type === 'turn.completed') {
        const usage = ev.usage as Record<string, unknown> | undefined;
        if (usage) {
          const inp = Number(usage.input_tokens || 0);
          const out = Number(usage.output_tokens || 0);
          const cached = Number(usage.cached_input_tokens || 0);
          turnUsage = {
            inputTokens: inp,
            outputTokens: out,
            thinkingTokens: 0,
            cacheReadTokens: cached,
            totalTokens: inp + out,
            durationSeconds: (Date.now() - run.startedAt) / 1000
          };
        }
      } else if (type === 'turn.failed' || type === 'error') {
        const errObj = (ev.error as Record<string, unknown> | undefined) || ev;
        const msg = typeof errObj.message === 'string' ? errObj.message : JSON.stringify(errObj);
        stderrBuf = stderrBuf ? `${stderrBuf}\n${msg}` : msg;
      }
    });

    proc.on('close', (code) => {
      rl.close();
      this.activeRuns.delete(session.id);

      let finalText = run.fullText;
      if (!finalText && stderrBuf.trim() && !run.stopped && code !== 0) {
        finalText = `⚠️ Codex 실행 오류:\n\n\`\`\`\n${stderrBuf.trim()}\n\`\`\``;
      }

      this.db.updateMessage(run.assistantMsgId, {
        content: finalText,
        blocks: run.blocks,
        usage: turnUsage
      });

      if (turnUsage && (turnUsage.inputTokens > 0 || turnUsage.outputTokens > 0)) {
        this.db.addSessionTokens(session.id, turnUsage, run.modelUsed);
      }

      if (run.isNewCliHandover && !run.stopped && code === 0 && finalText.trim()) {
        this.db.updateSession(session.id, { conversationId: null });
        const sysMsg = this.db.addMessage({
          sessionId: session.id,
          role: 'system',
          content: '새 Codex 스레드로 전환되었습니다. 다음 메시지부터 새 컨텍스트로 이어집니다.',
          blocks: [],
          attachments: [],
          source: 'system'
        });
        this.emit({ sessionId: session.id, type: 'message_added', data: sysMsg });
      }

      if (run.stopped) {
        const sysMsg = this.db.addMessage({
          sessionId: session.id,
          role: 'system',
          content: '응답이 사용자에 의해 중지되었습니다.',
          blocks: [],
          attachments: [],
          source: 'system'
        });
        this.emit({ sessionId: session.id, type: 'message_added', data: sysMsg });
      }

      const latest = this.db.getSession(session.id);
      let pendingAutoTitle: { cwd: string; fallbackTitle: string } | null = null;
      if (latest && latest.titleAuto && run.source === 'user' && run.rawContent.trim()) {
        const fallbackTitle = run.rawContent.replace(/\s+/g, ' ').trim().slice(0, 36);
        if (fallbackTitle) {
          this.db.updateSession(session.id, { title: fallbackTitle, titleAuto: false });
          if (!run.stopped) {
            pendingAutoTitle = { cwd: latest.cwd, fallbackTitle };
          }
        }
      }

      const updated = this.db.updateSession(session.id, { lastActiveAt: Date.now(), unread: true });

      this.emit({
        sessionId: session.id,
        type: 'assistant_done',
        data: {
          messageId: run.assistantMsgId,
          content: finalText,
          blocks: run.blocks,
          usage: turnUsage
        }
      });
      this.emit({ sessionId: session.id, type: 'run_state', data: { runState: 'idle' } });
      if (updated) {
        this.emit({ sessionId: session.id, type: 'session_updated', data: { ...updated, runState: 'idle' } });
      }

      if (pendingAutoTitle) {
        void this.autoGenerateFirstTurnTitle(session.id, pendingAutoTitle.cwd, pendingAutoTitle.fallbackTitle);
      }

      const appCfg = this.db.getConfig();
      if (appCfg.notifyOnComplete && run.notifyOnDone && !run.stopped && this.notifier) {
        const preview = finalText.replace(/[#*`]/g, '').trim().slice(0, 90) || '응답이 완료되었습니다.';
        this.notifier({
          sessionId: session.id,
          title: `Velko (Codex) · #${updated?.seq ?? ''} ${updated?.title ?? ''}`,
          body: preview
        });
      }

      const nextQueue = this.queues.get(session.id) ?? [];
      if (nextQueue.length > 0) {
        const [nextItem, ...rest] = nextQueue;
        this.queues.set(session.id, rest);
        this.emit({ sessionId: session.id, type: 'queue_updated', data: rest });
        const fresh = this.db.getSession(session.id);
        if (fresh && !fresh.trashedAt) {
          void this.executeTurn(fresh, nextItem.content, nextItem.attachments, nextItem.source, nextItem.source === 'user');
        }
      }
    });
  }

  private handleCodexItem(
    sessionId: string,
    run: ActiveCodexRun,
    item: Record<string, unknown>,
    completed: boolean
  ): void {
    const itemId = String(item.id || `item-${run.nextStepIdx}`);
    let stepIndex = run.itemIndexMap.get(itemId);
    if (stepIndex === undefined) {
      stepIndex = run.nextStepIdx++;
      run.itemIndexMap.set(itemId, stepIndex);
    }

    const itemType = String(item.type || '');

    if (itemType === 'reasoning') {
      const text = String(item.text || '');
      let block = run.blocks.find((b) => b.type === 'thinking' && b.stepIndex === stepIndex);
      if (!block) {
        block = { type: 'thinking', stepIndex, text };
        run.blocks.push(block);
      } else if (block.type === 'thinking') {
        block.text = text;
      }
    } else if (itemType === 'agent_message') {
      const text = String(item.text || '');
      let block = run.blocks.find((b) => b.type === 'text' && b.stepIndex === stepIndex);
      if (!block) {
        block = { type: 'text', stepIndex, text };
        run.blocks.push(block);
      } else if (block.type === 'text') {
        block.text = text;
      }
      run.fullText = run.blocks
        .filter((b) => b.type === 'text')
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('\n\n');
    } else if (
      itemType === 'command_execution' ||
      itemType === 'mcp_tool_call' ||
      itemType === 'file_change' ||
      itemType === 'web_search'
    ) {
      const name =
        itemType === 'command_execution'
          ? 'shell'
          : itemType === 'mcp_tool_call'
            ? String(item.tool || item.name || 'mcp')
            : itemType;

      let block = run.blocks.find((b) => b.type === 'tool' && b.stepIndex === stepIndex) as ToolBlock | undefined;
      if (!block) {
        const params: Record<string, unknown> = {};
        if (item.command) params.command = item.command;
        if (item.arguments) params.arguments = item.arguments;
        if (item.changes) params.changes = item.changes;
        if (item.query) params.query = item.query;

        block = {
          type: 'tool',
          stepIndex,
          name,
          state: 'active',
          parameters: Object.keys(params).length > 0 ? params : undefined,
          startedAt: Date.now()
        };
        run.blocks.push(block);
      }

      if (completed) {
        const exitCode = typeof item.exit_code === 'number' ? item.exit_code : 0;
        block.state = item.status === 'failed' || exitCode !== 0 ? 'error' : 'done';
        if (typeof item.aggregated_output === 'string') block.output = item.aggregated_output;
        else if (typeof item.result === 'string') block.output = item.result;
        if (typeof item.error === 'string') block.error = item.error;
        block.durationSeconds = (Date.now() - block.startedAt) / 1000;
      }
    }

    this.emit({
      sessionId,
      type: 'assistant_delta',
      data: {
        messageId: run.assistantMsgId,
        content: run.fullText,
        blocks: run.blocks
      }
    });
  }

  private async autoGenerateFirstTurnTitle(
    sessionId: string,
    cwd: string,
    expectedTitle: string
  ): Promise<void> {
    const msgs = this.db
      .listMessages(sessionId)
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim());
    if (msgs.length === 0) return;

    const snippet = msgs
      .slice(-10)
      .map((m) => `[${m.role === 'user' ? '사용자' : '에이전트'}] ${m.content.replace(/\s+/g, ' ').slice(0, 400)}`)
      .join('\n');

    const prompt =
      '아래 대화 내용을 요약하는 간결하고 명확한 한국어 세션 제목을 20자 이내로 한 줄만 출력하세요. 따옴표·기호·부가 설명 없이 제목 텍스트만 출력하세요.\n\n' +
      snippet;

    let generated: string | null = null;
    try {
      generated = await this.generateTitle(prompt, cwd);
    } catch {
      generated = null;
    }

    if (!generated) return;
    const current = this.db.getSession(sessionId);
    if (!current || current.trashedAt || current.title !== expectedTitle) return;

    const updated = this.db.updateSession(sessionId, { title: generated, titleAuto: false });
    if (updated) {
      this.emit({
        sessionId,
        type: 'session_updated',
        data: { ...updated, runState: this.getRunState(sessionId) }
      });
    }
  }

  async generateTitle(prompt: string, cwd: string): Promise<string | null> {
    const bin = this.getCodexBin();
    if (!bin) return null;
    const safeCwd = fs.existsSync(cwd) ? cwd : getDefaultWorkspaceDir();

    return new Promise((resolve) => {
      const proc = this.spawnBin(
        bin,
        ['exec', '--ephemeral', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', safeCwd, '-'],
        { cwd: safeCwd, stdinMode: 'pipe' }
      );
      let buf = '';
      let reply = '';
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        resolve(null);
      }, 30_000);

      proc.stdout?.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          const t = line.trim();
          if (!t) continue;
          try {
            const ev = JSON.parse(t) as Record<string, unknown>;
            if (ev.type === 'item.completed') {
              const item = ev.item as Record<string, unknown> | undefined;
              if (item?.type === 'agent_message' && typeof item.text === 'string') {
                reply = item.text;
              }
            }
          } catch {
            // ignore
          }
        }
      });

      proc.on('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
      proc.on('close', () => {
        clearTimeout(timer);
        const cleaned = reply
          .trim()
          .split(/\r?\n/)[0]
          ?.replace(/^["'`#\-\s*]+|["'`\s]+$/g, '')
          .trim();
        resolve(cleaned ? cleaned.slice(0, 48) : null);
      });

      proc.stdin?.write(prompt);
      proc.stdin?.end();
    });
  }

  stopSession(sessionId: string): boolean {
    const run = this.activeRuns.get(sessionId);
    if (!run) return false;
    run.stopped = true;
    this.emit({ sessionId, type: 'run_state', data: { runState: 'stopping' } });
    try {
      run.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    return true;
  }

  stopAll(): void {
    if (this.installProc) {
      try {
        this.installProc.kill();
      } catch {
        // ignore
      }
      this.installProc = null;
    }
    if (this.loginProc) {
      try {
        this.loginProc.kill();
      } catch {
        // ignore
      }
      this.loginProc = null;
    }
    for (const [id] of this.activeRuns) {
      this.stopSession(id);
    }
  }
}
