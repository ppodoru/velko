import { type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import readline from 'node:readline';
import { app } from 'electron';
import type {
  AgyEnvironmentStatus,
  AgyModelInfo,
  AgyUsageItem,
  AttachmentMeta,
  ContentBlock,
  QueuedPrompt,
  Session,
  SessionRunState,
  StreamEventPayload,
  ToolBlock,
  TurnUsage
} from '../shared/types';
import type { AppDatabase } from './db';
import type { CodexEngine } from './codex';
import type { SessionNotificationPayload } from './notifications';
import { findAgyExecutable, getDefaultWorkspaceDir, getPortablePaths, spawnHidden } from './paths';
import { buildCronCommandPrompt, buildEffectiveSystemPrompt } from './velkoTools';

interface ActiveTurn {
  assistantMsgId: string;
  blocks: ContentBlock[];
  fullText: string;
  stopped: boolean;
  isNewCliHandover: boolean;
  notifyOnDone: boolean;
  source: 'user' | 'cron' | 'inter_session';
  rawContent: string;
  startedAt: number;
}

interface SessionWorker {
  proc: ChildProcess;
  rl: readline.Interface;
  configKey: string;
  modelUsed: string;
  conversationId: string | null;
  stderrBuf: string;
  activeTurn: ActiveTurn | null;
  idleTimer: NodeJS.Timeout | null;
  prevCumInput: number;
  prevCumOutput: number;
  prevCumThinking: number;
  prevCumCacheRead: number;
  prevCumDuration: number;
}

const WORKER_IDLE_TTL_MS = 15 * 60 * 1000;

export class AgyEngine {
  private workers = new Map<string, SessionWorker>();
  private queues = new Map<string, QueuedPrompt[]>();
  private loginProc: ChildProcess | null = null;
  private installProc: ChildProcess | null = null;
  private toolEnvProvider: ((sessionId: string, sessionSeq: number) => Record<string, string>) | null = null;
  private notifier: ((payload: SessionNotificationPayload) => void) | null = null;
  private codexEngine: CodexEngine | null = null;
  private cachedDefaultModel: string | null = null;

  constructor(
    private db: AppDatabase,
    private emit: (payload: StreamEventPayload) => void
  ) {}

  setCodexEngine(codex: CodexEngine): void {
    this.codexEngine = codex;
  }

  setToolEnvProvider(fn: (sessionId: string, sessionSeq: number) => Record<string, string>): void {
    this.toolEnvProvider = fn;
    this.codexEngine?.setToolEnvProvider(fn);
  }

  setNotifier(fn: (payload: SessionNotificationPayload) => void): void {
    this.notifier = fn;
    this.codexEngine?.setNotifier(fn);
  }

  getRunState(sessionId: string): SessionRunState {
    const codexState = this.codexEngine?.getRunState(sessionId);
    if (codexState && codexState !== 'idle') return codexState;
    const worker = this.workers.get(sessionId);
    if (!worker?.activeTurn) return 'idle';
    return worker.activeTurn.stopped ? 'stopping' : 'running';
  }

  getQueue(sessionId: string): QueuedPrompt[] {
    const session = this.db.getSession(sessionId);
    if (session?.agent === 'codex' && this.codexEngine) {
      return this.codexEngine.getQueue(sessionId);
    }
    return this.queues.get(sessionId) ?? [];
  }

  cancelQueuedPrompt(sessionId: string, queueId: string): QueuedPrompt[] {
    const session = this.db.getSession(sessionId);
    if (session?.agent === 'codex' && this.codexEngine) {
      return this.codexEngine.cancelQueuedPrompt(sessionId, queueId);
    }
    const list = (this.queues.get(sessionId) ?? []).filter((q) => q.id !== queueId);
    this.queues.set(sessionId, list);
    this.emit({ sessionId, type: 'queue_updated', data: list });
    return list;
  }

  /**
   * 세션 설정(모델/effort/mode/sandbox/cwd/conversationId)이 변경되면 상주 워커를 정리해
   * 다음 턴에 새 설정으로 기동되도록 한다.
   */
  resetSessionWorker(sessionId: string): void {
    const worker = this.workers.get(sessionId);
    if (!worker || worker.activeTurn) return;
    this.destroyWorker(sessionId);
  }

  private destroyWorker(sessionId: string): void {
    const worker = this.workers.get(sessionId);
    if (!worker) return;
    this.workers.delete(sessionId);
    if (worker.idleTimer) {
      clearTimeout(worker.idleTimer);
      worker.idleTimer = null;
    }
    try {
      worker.rl.close();
    } catch {
      // ignore
    }
    try {
      worker.proc.stdin?.end();
    } catch {
      // ignore
    }
    try {
      if (!worker.proc.killed) {
        worker.proc.kill('SIGTERM');
        setTimeout(() => {
          if (!worker.proc.killed) {
            try {
              worker.proc.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }, 1500);
      }
    } catch {
      // ignore
    }
  }

  private getAgyBin(): string | null {
    const cfg = this.db.getConfig();
    return findAgyExecutable(cfg.agyPath);
  }

  private runSimple(
    bin: string,
    args: string[],
    timeoutMs = 15000
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const proc = spawnHidden(bin, args, {
        stdio: ['ignore', 'pipe', 'pipe']
      });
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

  async checkEnvironment(): Promise<AgyEnvironmentStatus> {
    const cfg = this.db.getConfig();
    const paths = getPortablePaths();
    const agyPath = findAgyExecutable(cfg.agyPath);

    if (!agyPath) {
      return {
        installed: false,
        agyPath: null,
        version: null,
        appVersion: app.getVersion(),
        loggedIn: false,
        defaultCwd: cfg.defaultCwd || getDefaultWorkspaceDir(),
        portableDataDir: paths.dataDir
      };
    }

    const [verRes, loginRes] = await Promise.all([
      this.runSimple(agyPath, ['--version'], 8000),
      this.runSimple(agyPath, ['login', '--status'], 10000)
    ]);

    const version = (verRes.stdout || verRes.stderr).trim().split(/\r?\n/)[0] || null;
    const loggedIn = loginRes.code === 0;

    return {
      installed: true,
      agyPath,
      version,
      appVersion: app.getVersion(),
      loggedIn,
      defaultCwd: cfg.defaultCwd || getDefaultWorkspaceDir(),
      portableDataDir: paths.dataDir
    };
  }

  async installAgy(): Promise<{ ok: boolean; error?: string }> {
    if (this.installProc) {
      return { ok: false, error: '이미 설치가 진행 중입니다.' };
    }

    return new Promise((resolve) => {
      const emitLog = (text: string) => {
        this.emit({ sessionId: '__onboarding__', type: 'login_log', data: { channel: 'install', text } });
      };

      emitLog('Antigravity CLI(agy) 공식 설치 스크립트를 실행합니다...\n');
      const proc = spawnHidden(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          '[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; irm https://antigravity.google/cli/install.ps1 | iex'
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe']
        }
      );
      this.installProc = proc;

      proc.stdout?.on('data', (chunk) => emitLog(chunk.toString('utf8')));
      proc.stderr?.on('data', (chunk) => emitLog(chunk.toString('utf8')));

      proc.on('error', (err) => {
        this.installProc = null;
        emitLog(`\n설치 오류: ${err.message}\n`);
        resolve({ ok: false, error: err.message });
      });

      proc.on('close', (code) => {
        this.installProc = null;
        const found = findAgyExecutable();
        if (found) {
          this.db.updateConfig({ agyPath: found });
          emitLog(`\n설치 완료! 감지된 경로: ${found}\n`);
          resolve({ ok: true });
        } else if (code === 0) {
          emitLog('\n설치 스크립트가 종료되었으나 agy.exe 경로를 찾지 못했습니다.\n');
          resolve({ ok: false, error: 'agy.exe 경로를 자동으로 찾지 못했습니다. 수동으로 경로를 지정해주세요.' });
        } else {
          emitLog(`\n설치 실패 (종료 코드: ${code})\n`);
          resolve({ ok: false, error: `설치 스크립트 종료 코드: ${code}` });
        }
      });
    });
  }

  async startLogin(): Promise<{ ok: boolean; error?: string }> {
    const bin = this.getAgyBin();
    if (!bin) {
      return { ok: false, error: '먼저 Antigravity CLI(agy)를 설치해주세요.' };
    }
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
        this.emit({ sessionId: '__onboarding__', type: 'login_log', data: { channel: 'login', text } });
      };

      emitLog('브라우저에서 Google 계정 로그인 창을 엽니다...\n');
      const proc = spawnHidden(bin, ['login'], {
        stdio: ['ignore', 'pipe', 'pipe']
      });
      this.loginProc = proc;

      proc.stdout?.on('data', (chunk) => emitLog(chunk.toString('utf8')));
      proc.stderr?.on('data', (chunk) => emitLog(chunk.toString('utf8')));

      proc.on('error', (err) => {
        this.loginProc = null;
        emitLog(`\n로그인 실행 오류: ${err.message}\n`);
        resolve({ ok: false, error: err.message });
      });

      proc.on('close', async (code) => {
        this.loginProc = null;
        const status = await this.runSimple(bin, ['login', '--status'], 8000);
        if (status.code === 0) {
          emitLog('\n로그인 성공!\n');
          resolve({ ok: true });
        } else {
          emitLog(`\n로그인이 완료되지 않았습니다 (종료 코드: ${code}).\n`);
          resolve({ ok: false, error: '로그인이 완료되지 않았습니다. 다시 시도해주세요.' });
        }
      });
    });
  }

  cancelOnboardingProcess(): void {
    if (this.loginProc) {
      try {
        this.loginProc.kill();
      } catch {
        // ignore
      }
      this.loginProc = null;
    }
    if (this.installProc) {
      try {
        this.installProc.kill();
      } catch {
        // ignore
      }
      this.installProc = null;
    }
  }

  async logout(): Promise<boolean> {
    const bin = this.getAgyBin();
    if (!bin) return false;
    const res = await this.runSimple(bin, ['logout'], 10000);
    return res.code === 0;
  }

  async listModels(): Promise<AgyModelInfo[]> {
    const bin = this.getAgyBin();
    if (!bin) return [];
    const res = await this.runSimple(bin, ['models'], 15000);
    if (res.code !== 0) return [];

    const models: AgyModelInfo[] = [];
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('Fetching')) continue;
      const parts = line.split('\t');
      if (parts.length >= 2) {
        models.push({ id: parts[0].trim(), name: parts[1].trim() });
      } else {
        models.push({ id: line, name: line });
      }
    }
    if (models[0]?.id) {
      this.cachedDefaultModel = models[0].id;
    }
    return models;
  }

  async getUsage(): Promise<AgyUsageItem[]> {
    const bin = this.getAgyBin();
    if (!bin) return [];
    const res = await this.runSimple(bin, ['usage'], 15000);
    if (res.code !== 0) return [];

    const items: AgyUsageItem[] = [];
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split('\t');
      if (parts.length >= 3) {
        const pct = Number.parseInt(parts[2].replace('%', '').trim(), 10);
        items.push({
          group: parts[0].trim(),
          limitName: parts[1].trim(),
          remainingPercent: Number.isFinite(pct) ? pct : 0,
          resetAt: parts[3]?.trim() || null
        });
      }
    }
    return items;
  }

  async runSubcommandText(args: string[]): Promise<{ ok: boolean; output: string }> {
    const bin = this.getAgyBin();
    if (!bin) return { ok: false, output: 'agy.exe를 찾을 수 없습니다.' };
    const res = await this.runSimple(bin, args, 15000);
    return {
      ok: res.code === 0,
      output: [res.stdout, res.stderr].filter(Boolean).join('\n').trim()
    };
  }

  async sendMessage(
    sessionId: string,
    rawContent: string,
    attachments: AttachmentMeta[] = [],
    options?: { source?: 'user' | 'cron' | 'inter_session'; notify?: boolean }
  ): Promise<{ queued: boolean; handledLocally?: boolean }> {
    const session = this.db.getSession(sessionId);
    if (!session) throw new Error('세션을 찾을 수 없습니다.');
    if (session.trashedAt) throw new Error('휴지통의 세션에는 메시지를 보낼 수 없습니다.');

    const source = options?.source ?? 'user';
    const trimmed = rawContent.trim();

    const titleMatch = source === 'user' ? trimmed.match(/^\/title(?:\s+([\s\S]+))?$/) : null;
    if (titleMatch) {
      const nextTitle = (titleMatch[1] || '').trim();
      if (!nextTitle) {
        const msgs = this.db
          .listMessages(sessionId)
          .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim());
        if (msgs.length === 0) {
          const helpMsg = this.db.addMessage({
            sessionId,
            role: 'system',
            content: '아직 대화가 없어 제목을 자동 생성할 수 없습니다. (/title 새 세션 제목 으로 직접 지정 가능)',
            blocks: [],
            attachments: [],
            source: 'system'
          });
          this.emit({ sessionId, type: 'message_added', data: helpMsg });
          return { queued: false, handledLocally: true };
        }

        const pendingMsg = this.db.addMessage({
          sessionId,
          role: 'system',
          content: '대화 내용을 바탕으로 새 세션 제목을 생성하는 중...',
          blocks: [],
          attachments: [],
          source: 'system'
        });
        this.emit({ sessionId, type: 'message_added', data: pendingMsg });

        void this.generateAutoTitle(session, msgs);
        return { queued: false, handledLocally: true };
      }
      const updated = this.db.updateSession(sessionId, { title: nextTitle, titleAuto: false });
      if (updated) {
        this.emit({
          sessionId,
          type: 'session_updated',
          data: { ...updated, runState: this.getRunState(sessionId) }
        });
      }
      const sysMsg = this.db.addMessage({
        sessionId,
        role: 'system',
        content: `세션 제목을 "${nextTitle}"(으)로 변경했습니다.`,
        blocks: [],
        attachments: [],
        source: 'system'
      });
      this.emit({ sessionId, type: 'message_added', data: sysMsg });
      return { queued: false, handledLocally: true };
    }

    // Codex 세션은 CodexEngine으로 라우팅
    if (session.agent === 'codex' && this.codexEngine) {
      return this.codexEngine.sendMessage(session, rawContent, attachments, options);
    }

    // 현재 턴이 진행 중이면 대기열에 적재
    const existingWorker = this.workers.get(sessionId);
    if (existingWorker?.activeTurn) {
      const queued: QueuedPrompt = {
        id: crypto.randomUUID(),
        sessionId,
        content: rawContent,
        attachments,
        source,
        createdAt: Date.now()
      };
      const list = [...(this.queues.get(sessionId) ?? []), queued];
      this.queues.set(sessionId, list);
      this.emit({ sessionId, type: 'queue_updated', data: list });
      return { queued: true };
    }

    await this.executeTurn(session, rawContent, attachments, source, options?.notify ?? source === 'user');
    return { queued: false };
  }

  private async generateAutoTitle(
    session: Session,
    msgs: Array<{ role: string; content: string }>,
    options?: { silent?: boolean; expectedTitle?: string }
  ): Promise<void> {
    const snippet = msgs
      .slice(-10)
      .map((m) => `[${m.role === 'user' ? '사용자' : '에이전트'}] ${m.content.replace(/\s+/g, ' ').slice(0, 400)}`)
      .join('\n');

    const prompt =
      '아래 대화 내용을 요약하는 간결하고 명확한 한국어 세션 제목을 20자 이내로 한 줄만 출력하세요. 따옴표·기호·부가 설명 없이 제목 텍스트만 출력하세요.\n\n' +
      snippet;

    let generated: string | null = null;
    try {
      if (session.agent === 'codex' && this.codexEngine) {
        generated = await this.codexEngine.generateTitle(prompt, session.cwd);
      } else {
        const bin = this.getAgyBin();
        if (bin) {
          const res = await this.runSimple(
            bin,
            ['--print', prompt, '--output-format', 'text', '--mode', 'plan', '--disable-slash-commands'],
            30_000
          );
          if (res.code === 0 && res.stdout.trim()) {
            const firstLine = res.stdout
              .trim()
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => l.length > 0);
            if (firstLine) {
              generated = firstLine.replace(/^["'`#\-\s*]+|["'`\s]+$/g, '').trim().slice(0, 48);
            }
          }
        }
      }
    } catch {
      generated = null;
    }

    if (generated) {
      if (options?.expectedTitle !== undefined) {
        const current = this.db.getSession(session.id);
        if (!current || current.trashedAt || current.title !== options.expectedTitle) {
          return;
        }
      }
      const updated = this.db.updateSession(session.id, { title: generated, titleAuto: false });
      if (updated) {
        this.emit({
          sessionId: session.id,
          type: 'session_updated',
          data: { ...updated, runState: this.getRunState(session.id) }
        });
      }
      if (!options?.silent) {
        const okMsg = this.db.addMessage({
          sessionId: session.id,
          role: 'system',
          content: `세션 제목을 "${generated}"(으)로 자동 생성했습니다.`,
          blocks: [],
          attachments: [],
          source: 'system'
        });
        this.emit({ sessionId: session.id, type: 'message_added', data: okMsg });
      }
    } else if (!options?.silent) {
      const failMsg = this.db.addMessage({
        sessionId: session.id,
        role: 'system',
        content: '제목 자동 생성에 실패했습니다. (/title 새 제목 으로 직접 지정할 수 있습니다.)',
        blocks: [],
        attachments: [],
        source: 'system'
      });
      this.emit({ sessionId: session.id, type: 'message_added', data: failMsg });
    }
  }

  private buildContextPrefix(session: Session, rawContent: string): { promptToSend: string; isNewCli: boolean } {
    const trimmed = rawContent.trim();

    if (trimmed === '/new-cli') {
      return {
        isNewCli: true,
        promptToSend:
          '지금까지의 대화를 새로운 CLI 세션으로 넘기기 위한 인계 메모를 작성해 주세요. 도구 호출 없이 텍스트만으로 목표, 결정된 사항, 현재 진행 상태, 남은 작업, 주의할 점을 4,000자 이내로 핵심만 정리해 주세요.'
      };
    }

    const cronMatch = trimmed.match(/^\/cron(?:\s+([\s\S]*))?$/i);
    if (cronMatch) {
      return {
        isNewCli: false,
        promptToSend: buildCronCommandPrompt(this.db, session, (cronMatch[1] || '').trim())
      };
    }

    const importMatch = trimmed.match(/^\/import\s+#?(\d+)(?:\s+([\s\S]*))?$/);
    if (importMatch) {
      const targetSeq = Number.parseInt(importMatch[1], 10);
      const rest = (importMatch[2] || '').trim();
      const target = this.db.getSessionBySeq(targetSeq);
      if (target) {
        const msgs = this.db
          .listMessages(target.id)
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-16);
        const transcript = msgs
          .map((m) => `[${m.role === 'user' ? '사용자' : '어시스턴트'}]\n${m.content.slice(0, 1500)}`)
          .join('\n\n');
        const note = `[참고 맥락: 세션 #${target.seq} "${target.title}" 의 최근 대화입니다. 참고용이며 해당 작업을 자동으로 이어서 실행하지 마세요.]\n\n${transcript}\n\n---\n${rest || '위 세션 내용을 참고했습니다. 확인했다고 간단히 답해주세요.'}`;
        return { isNewCli: false, promptToSend: note };
      }
    }

    return { isNewCli: false, promptToSend: rawContent };
  }

  private buildWorkerConfigKey(session: Session): string {
    return JSON.stringify([
      session.cwd,
      session.model || '',
      session.effort || '',
      session.mode || 'auto',
      session.sandbox ? 1 : 0,
      session.conversationId || ''
    ]);
  }

  private ensureWorker(session: Session, bin: string): SessionWorker {
    const desiredKey = this.buildWorkerConfigKey(session);
    const existing = this.workers.get(session.id);

    if (
      existing &&
      !existing.proc.killed &&
      existing.proc.exitCode === null &&
      existing.proc.stdin?.writable &&
      existing.configKey === desiredKey
    ) {
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer);
        existing.idleTimer = null;
      }
      return existing;
    }

    if (existing) {
      this.destroyWorker(session.id);
    }

    const args: string[] = [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--print='
    ];

    if (session.conversationId) args.push('--conversation', session.conversationId);
    if (session.model) args.push('--model', session.model);
    if (session.effort) args.push('--effort', session.effort);
    if (session.mode) args.push('--mode', session.mode);
    if (session.sandbox) args.push('--sandbox');

    if (session.sandbox) {
      const paths = getPortablePaths();
      args.push('--add-dir', paths.attachmentsDir);
    }

    const safeCwd = fs.existsSync(session.cwd) ? session.cwd : getDefaultWorkspaceDir();

    const cfg = this.db.getConfig();
    const extraEnv = cfg.enableVelkoTools && this.toolEnvProvider
      ? this.toolEnvProvider(session.id, session.seq)
      : {};

    const proc = spawnHidden(bin, args, {
      cwd: safeCwd,
      env: { ...process.env, ...extraEnv },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const rl = readline.createInterface({ input: proc.stdout! });

    const worker: SessionWorker = {
      proc,
      rl,
      configKey: desiredKey,
      modelUsed: session.model || cfg.defaultModel || this.cachedDefaultModel || 'default',
      conversationId: session.conversationId,
      stderrBuf: '',
      activeTurn: null,
      idleTimer: null,
      prevCumInput: 0,
      prevCumOutput: 0,
      prevCumThinking: 0,
      prevCumCacheRead: 0,
      prevCumDuration: 0
    };

    proc.stderr?.on('data', (chunk) => {
      worker.stderrBuf += chunk.toString('utf8');
    });

    rl.on('line', (line) => {
      const trimmedLine = line.trim();
      if (!trimmedLine) return;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(trimmedLine) as Record<string, unknown>;
      } catch {
        return;
      }

      const ev = parsed.event;
      if (ev === 'init') {
        const cid = typeof parsed.conversation_id === 'string' ? parsed.conversation_id : null;
        if (cid && cid !== worker.conversationId) {
          worker.conversationId = cid;
          const updated = this.db.updateSession(session.id, { conversationId: cid });
          if (updated) {
            worker.configKey = this.buildWorkerConfigKey(updated);
          }
        }
        const initObj = parsed.init as Record<string, unknown> | undefined;
        if (initObj && typeof initObj.model === 'string') {
          worker.modelUsed = initObj.model;
        }
      } else if (ev === 'step_update') {
        const su = parsed.step_update as Record<string, unknown> | undefined;
        if (su && worker.activeTurn) {
          this.handleStepUpdate(session.id, worker.activeTurn, su);
        }
      } else if (ev === 'result') {
        const res = parsed.result as Record<string, unknown> | undefined;
        if (res) {
          const cid = typeof res.conversation_id === 'string' ? res.conversation_id : null;
          if (cid && cid !== worker.conversationId) {
            worker.conversationId = cid;
            const updated = this.db.updateSession(session.id, { conversationId: cid });
            if (updated) {
              worker.configKey = this.buildWorkerConfigKey(updated);
            }
          }
          this.finalizeTurn(session.id, worker, res, 0);
        }
      }
    });

    proc.on('close', (code) => {
      rl.close();
      if (this.workers.get(session.id) === worker) {
        this.workers.delete(session.id);
      }
      if (worker.idleTimer) {
        clearTimeout(worker.idleTimer);
        worker.idleTimer = null;
      }
      // 턴 도중에 프로세스가 비정상 종료 또는 중지된 경우 마무리
      if (worker.activeTurn) {
        this.finalizeTurn(session.id, worker, null, code ?? -1);
      }
    });

    this.workers.set(session.id, worker);
    return worker;
  }

  private async executeTurn(
    session: Session,
    rawContent: string,
    attachments: AttachmentMeta[],
    source: 'user' | 'cron' | 'inter_session',
    notifyOnDone: boolean
  ): Promise<void> {
    const bin = this.getAgyBin();
    if (!bin) {
      this.emit({
        sessionId: session.id,
        type: 'error',
        data: { message: 'agy.exe를 찾을 수 없습니다. 설정에서 설치 상태를 확인해주세요.' }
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

    const connectMatch = source === 'user' ? rawContent.trim().match(/^\/connect\s+#?(\d+)\s+([\s\S]+)$/) : null;
    if (connectMatch) {
      await this.handleInterSessionConnect(session, Number.parseInt(connectMatch[1], 10), connectMatch[2].trim());
      return;
    }

    const assistantMsg = this.db.addMessage({
      sessionId: session.id,
      role: 'assistant',
      content: '',
      blocks: [],
      attachments: [],
      source
    });
    this.emit({ sessionId: session.id, type: 'message_added', data: assistantMsg });

    const { promptToSend, isNewCli } = this.buildContextPrefix(session, rawContent);

    let finalPrompt = promptToSend;
    if (attachments.length > 0) {
      const lines = attachments.map(
        (a) => `- ${a.name} (${Math.round(a.size / 1024)} KB): ${a.path}`
      );
      finalPrompt = `[첨부 파일 목록 — 필요한 경우 파일 경로를 직접 읽어 참고하세요]\n${lines.join('\n')}\n\n${finalPrompt}`;
    }

    // 새 conversation의 첫 턴에만 전역 시스템 프롬프트 주입 (설정이 켜져 있을 때)
    if (!session.conversationId) {
      const sysPrompt = buildEffectiveSystemPrompt(this.db);
      if (sysPrompt) {
        finalPrompt = `[Velko 시스템 지침 — 아래 안내를 이 대화 전반에 적용하세요]\n${sysPrompt}\n\n---\n[사용자 메시지]\n${finalPrompt}`;
      }
    }

    const worker = this.ensureWorker(session, bin);
    worker.stderrBuf = '';
    worker.activeTurn = {
      assistantMsgId: assistantMsg.id,
      blocks: [],
      fullText: '',
      stopped: false,
      isNewCliHandover: isNewCli,
      notifyOnDone,
      source,
      rawContent,
      startedAt: Date.now()
    };

    this.emit({ sessionId: session.id, type: 'run_state', data: { runState: 'running' } });

    const inputPayload = JSON.stringify({
      event: 'user',
      message: { role: 'user', content: finalPrompt }
    });
    worker.proc.stdin?.write(`${inputPayload}\n`);
  }

  private finalizeTurn(
    sessionId: string,
    worker: SessionWorker,
    resultObj: Record<string, unknown> | null,
    exitCode: number
  ): void {
    const turn = worker.activeTurn;
    if (!turn) return;
    worker.activeTurn = null;

    let turnUsage: TurnUsage | null = null;
    if (resultObj) {
      const usage = resultObj.usage as Record<string, unknown> | undefined;
      if (usage) {
        const cumIn = Number(usage.input_tokens || 0);
        const cumOut = Number(usage.output_tokens || 0);
        const cumThink = Number(usage.thinking_tokens || 0);
        const cumCache = Number(usage.cache_read_tokens || 0);
        const cumDur = Number(resultObj.duration_seconds || 0);

        const dIn = Math.max(0, cumIn - worker.prevCumInput);
        const dOut = Math.max(0, cumOut - worker.prevCumOutput);
        const dThink = Math.max(0, cumThink - worker.prevCumThinking);
        const dCache = Math.max(0, cumCache - worker.prevCumCacheRead);
        const dDur = Math.max(0, (Date.now() - turn.startedAt) / 1000);

        worker.prevCumInput = cumIn;
        worker.prevCumOutput = cumOut;
        worker.prevCumThinking = cumThink;
        worker.prevCumCacheRead = cumCache;
        worker.prevCumDuration = cumDur;

        turnUsage = {
          inputTokens: dIn,
          outputTokens: dOut,
          thinkingTokens: dThink,
          cacheReadTokens: dCache,
          totalTokens: dIn + dOut,
          durationSeconds: dDur
        };
      }
      if (resultObj.status === 'ERROR' && typeof resultObj.error === 'string' && resultObj.error) {
        worker.stderrBuf = worker.stderrBuf ? `${worker.stderrBuf}\n${resultObj.error}` : resultObj.error;
      }
      if (!turn.fullText && typeof resultObj.response === 'string' && resultObj.response.trim()) {
        turn.fullText = resultObj.response;
      }
    }

    let finalText = turn.fullText;
    if (!finalText && worker.stderrBuf.trim() && !turn.stopped && (exitCode !== 0 || resultObj?.status === 'ERROR')) {
      finalText = `⚠️ 실행 중 오류가 발생했습니다:\n\n\`\`\`\n${worker.stderrBuf.trim()}\n\`\`\``;
    }

    this.db.updateMessage(turn.assistantMsgId, {
      content: finalText,
      blocks: turn.blocks,
      usage: turnUsage
    });

    if (turnUsage && (turnUsage.inputTokens > 0 || turnUsage.outputTokens > 0)) {
      this.db.addSessionTokens(sessionId, turnUsage, worker.modelUsed);
    }

    // /new-cli 성공 시 conversationId 초기화 + 상주 워커 종료
    if (turn.isNewCliHandover && !turn.stopped && exitCode === 0 && finalText.trim()) {
      this.db.updateSession(sessionId, { conversationId: null });
      this.destroyWorker(sessionId);
      const sysMsg = this.db.addMessage({
        sessionId,
        role: 'system',
        content: '새 Antigravity CLI 세션으로 전환되었습니다. 다음 메시지부터 새 대화 컨텍스트로 이어집니다.',
        blocks: [],
        attachments: [],
        source: 'system'
      });
      this.emit({ sessionId, type: 'message_added', data: sysMsg });
    }

    if (turn.stopped) {
      const sysMsg = this.db.addMessage({
        sessionId,
        role: 'system',
        content: '응답이 사용자에 의해 중지되었습니다.',
        blocks: [],
        attachments: [],
        source: 'system'
      });
      this.emit({ sessionId, type: 'message_added', data: sysMsg });
    }

    const latestSession = this.db.getSession(sessionId);
    let pendingAutoTitle: { session: Session; fallbackTitle: string } | null = null;
    if (latestSession && latestSession.titleAuto && turn.source === 'user' && turn.rawContent.trim()) {
      const fallbackTitle = turn.rawContent.replace(/\s+/g, ' ').trim().slice(0, 36);
      if (fallbackTitle) {
        this.db.updateSession(sessionId, { title: fallbackTitle, titleAuto: false });
        if (!turn.stopped) {
          pendingAutoTitle = { session: latestSession, fallbackTitle };
        }
      }
    }

    const updatedSession = this.db.updateSession(sessionId, {
      lastActiveAt: Date.now(),
      unread: true
    });

    this.emit({
      sessionId,
      type: 'assistant_done',
      data: {
        messageId: turn.assistantMsgId,
        content: finalText,
        blocks: turn.blocks,
        usage: turnUsage
      }
    });

    this.emit({ sessionId, type: 'run_state', data: { runState: 'idle' } });
    if (updatedSession) {
      this.emit({
        sessionId,
        type: 'session_updated',
        data: { ...updatedSession, runState: 'idle' }
      });
    }

    if (pendingAutoTitle) {
      const msgs = this.db
        .listMessages(sessionId)
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim());
      if (msgs.length > 0) {
        void this.generateAutoTitle(pendingAutoTitle.session, msgs, {
          silent: true,
          expectedTitle: pendingAutoTitle.fallbackTitle
        });
      }
    }

    const cfg = this.db.getConfig();
    if (cfg.notifyOnComplete && turn.notifyOnDone && !turn.stopped && this.notifier) {
      const preview = finalText.replace(/[#*`]/g, '').trim().slice(0, 90) || '응답이 완료되었습니다.';
      this.notifier({
        sessionId,
        title: `Velko · #${updatedSession?.seq ?? ''} ${updatedSession?.title ?? ''}`,
        body: preview
      });
    }

    // 대기열이 있으면 바로 다음 메시지 실행, 없으면 idle TTL 타이머 시작
    const nextQueue = this.queues.get(sessionId) ?? [];
    if (nextQueue.length > 0) {
      const [nextItem, ...rest] = nextQueue;
      this.queues.set(sessionId, rest);
      this.emit({ sessionId, type: 'queue_updated', data: rest });
      const fresh = this.db.getSession(sessionId);
      if (fresh && !fresh.trashedAt) {
        void this.executeTurn(fresh, nextItem.content, nextItem.attachments, nextItem.source, nextItem.source === 'user');
      }
    } else if (this.workers.get(sessionId) === worker) {
      worker.idleTimer = setTimeout(() => {
        if (!worker.activeTurn) {
          this.destroyWorker(sessionId);
        }
      }, WORKER_IDLE_TTL_MS);
    }
  }

  private handleStepUpdate(sessionId: string, turn: ActiveTurn, su: Record<string, unknown>): void {
    const stepType = String(su.step_type || '');
    const stepIndex = Number(su.step_index ?? 0);
    const state = String(su.state || '');

    if (stepType === 'agent_response') {
      const thinkingDelta = typeof su.thinking_delta === 'string' ? su.thinking_delta : '';
      const textDelta = typeof su.text_delta === 'string' ? su.text_delta : '';

      if (thinkingDelta) {
        let block = turn.blocks.find((b) => b.type === 'thinking' && b.stepIndex === stepIndex);
        if (!block) {
          block = { type: 'thinking', stepIndex, text: '' };
          turn.blocks.push(block);
        }
        if (block.type === 'thinking') {
          block.text += thinkingDelta;
        }
      }

      if (textDelta) {
        turn.fullText += textDelta;
        let block = turn.blocks.find((b) => b.type === 'text' && b.stepIndex === stepIndex);
        if (!block) {
          block = { type: 'text', stepIndex, text: '' };
          turn.blocks.push(block);
        }
        if (block.type === 'text') {
          block.text += textDelta;
        }
      }
    } else if (stepType === 'tool') {
      const toolName = String(su.tool_name || (su.tool_info as Record<string, unknown> | undefined)?.name || 'tool');
      const info = (su.tool_info as Record<string, unknown> | undefined) || {};
      let block = turn.blocks.find((b) => b.type === 'tool' && b.stepIndex === stepIndex) as ToolBlock | undefined;
      if (!block) {
        block = {
          type: 'tool',
          stepIndex,
          name: toolName,
          state: 'active',
          parameters: (info.parameters as Record<string, unknown> | undefined) || undefined,
          startedAt: Date.now()
        };
        turn.blocks.push(block);
      }

      if (state === 'DONE') {
        block.state = info.error ? 'error' : 'done';
        if (typeof info.output === 'string') block.output = info.output;
        if (typeof info.error === 'string') block.error = info.error;
        if (typeof su.duration_seconds === 'number') block.durationSeconds = su.duration_seconds;
      }
    }

    this.emit({
      sessionId,
      type: 'assistant_delta',
      data: {
        messageId: turn.assistantMsgId,
        content: turn.fullText,
        blocks: turn.blocks
      }
    });
  }

  private async handleInterSessionConnect(sourceSession: Session, targetSeq: number, question: string): Promise<void> {
    const target = this.db.getSessionBySeq(targetSeq);
    if (!target || target.trashedAt || target.archived) {
      const errMsg = this.db.addMessage({
        sessionId: sourceSession.id,
        role: 'system',
        content: `대상 세션 #${targetSeq} 을(를) 찾을 수 없거나 보관/휴지통 상태입니다.`,
        blocks: [],
        attachments: [],
        source: 'system'
      });
      this.emit({ sessionId: sourceSession.id, type: 'message_added', data: errMsg });
      return;
    }

    const start = Date.now();
    const initialBlock: ContentBlock = {
      type: 'inter_session',
      targetSeq: target.seq,
      targetTitle: target.title,
      requestText: question,
      replyText: '',
      status: 'waiting'
    };

    const cardMsg = this.db.addMessage({
      sessionId: sourceSession.id,
      role: 'assistant',
      content: '',
      blocks: [initialBlock],
      attachments: [],
      source: 'inter_session'
    });
    this.emit({ sessionId: sourceSession.id, type: 'message_added', data: cardMsg });

    await this.sendMessage(
      target.id,
      `[세션 #${sourceSession.seq} "${sourceSession.title}" 의 질문]\n${question}`,
      [],
      { source: 'inter_session', notify: false }
    );

    while (this.getRunState(target.id) !== 'idle' && Date.now() - start < 120_000) {
      await new Promise((r) => setTimeout(r, 400));
    }

    const durationSeconds = Math.max(0.1, (Date.now() - start) / 1000);
    const targetMsgs = this.db.listMessages(target.id).filter((m) => m.role === 'assistant');
    const latestReply = targetMsgs[targetMsgs.length - 1]?.content || '';
    const doneBlock: ContentBlock = {
      type: 'inter_session',
      targetSeq: target.seq,
      targetTitle: target.title,
      requestText: question,
      replyText: latestReply || '(응답 없음)',
      status: latestReply ? 'done' : 'error',
      durationSeconds
    };

    this.db.updateMessage(cardMsg.id, { content: '', blocks: [doneBlock], usage: null });
    this.emit({
      sessionId: sourceSession.id,
      type: 'assistant_done',
      data: {
        messageId: cardMsg.id,
        content: '',
        blocks: [doneBlock],
        usage: null
      }
    });
  }

  stopSession(sessionId: string): boolean {
    if (this.codexEngine?.stopSession(sessionId)) return true;
    const worker = this.workers.get(sessionId);
    if (!worker?.activeTurn) return false;
    worker.activeTurn.stopped = true;
    this.emit({ sessionId, type: 'run_state', data: { runState: 'stopping' } });
    this.destroyWorker(sessionId);
    return true;
  }

  stopAll(): void {
    this.cancelOnboardingProcess();
    this.codexEngine?.stopAll();
    for (const [id] of this.workers) {
      this.destroyWorker(id);
    }
  }
}
