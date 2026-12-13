import crypto from 'node:crypto';
import http from 'node:http';
import type { AppDatabase } from './db';
import type { AgyEngine } from './agy';
import type { CronScheduler } from './scheduler';
import { ensureVelkoToolScript } from './velkoTools';

/**
 * Velko 전용 도구용 내부 로컬 브리지 (127.0.0.1 랜덤 포트 + 프로세스별 랜덤 토큰).
 * 외부 네트워크에 열리지 않으며, 에이전트가 velko-tool.ps1로 다른 세션 조회/전송/예약 관리 시에만 사용한다.
 */
export class ToolBridgeServer {
  private server: http.Server | null = null;
  private token = crypto.randomBytes(24).toString('hex');
  private port = 0;
  private scriptPath = '';

  constructor(
    private db: AppDatabase,
    private engine: AgyEngine,
    private scheduler: CronScheduler
  ) {}

  async start(): Promise<{ port: number; scriptPath: string }> {
    if (this.server) return { port: this.port, scriptPath: this.scriptPath };

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve();
      });
    });

    this.scriptPath = ensureVelkoToolScript(this.port, this.token);
    return { port: this.port, scriptPath: this.scriptPath };
  }

  getToolEnv(sessionId: string, sessionSeq: number): Record<string, string> {
    if (!this.port || !this.scriptPath) return {};
    return {
      VELKO_TOOL: this.scriptPath,
      VELKO_SESSION_ID: sessionId,
      VELKO_SESSION_SEQ: String(sessionSeq)
    };
  }

  stop(): void {
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }

  private readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve) => {
      let data = '';
      req.on('data', (chunk) => (data += chunk.toString('utf8')));
      req.on('end', () => resolve(data));
    });
  }

  private sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.headers['x-velko-token'] !== this.token) {
      this.sendJson(res, 403, { error: 'Forbidden' });
      return;
    }

    const url = req.url || '/';
    const method = req.method || 'GET';

    try {
      if (method === 'GET' && url === '/sessions') {
        const sessions = this.db
          .listSessions()
          .filter((s) => !s.trashedAt)
          .map((s) => ({
            seq: s.seq,
            title: s.title,
            cwd: s.cwd,
            archived: s.archived,
            runState: this.engine.getRunState(s.id),
            cronEnabled: Boolean(s.cronEnabled)
          }));
        this.sendJson(res, 200, { sessions });
        return;
      }

      const msgMatch = url.match(/^\/sessions\/(\d+)\/messages$/);
      if (method === 'GET' && msgMatch) {
        const seq = Number.parseInt(msgMatch[1], 10);
        const target = this.db.getSessionBySeq(seq);
        if (!target || target.trashedAt) {
          this.sendJson(res, 404, { error: `세션 #${seq}을(를) 찾을 수 없습니다.` });
          return;
        }
        const messages = this.db
          .listMessages(target.id)
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-30)
          .map((m) => ({
            role: m.role,
            content: m.content.slice(0, 4000),
            createdAt: new Date(m.createdAt).toISOString()
          }));
        this.sendJson(res, 200, { seq: target.seq, title: target.title, messages });
        return;
      }

      const cronMatch = url.match(/^\/sessions\/(\d+)\/cron$/);
      if (cronMatch) {
        const seq = Number.parseInt(cronMatch[1], 10);
        const target = this.db.getSessionBySeq(seq);
        if (!target || target.trashedAt) {
          this.sendJson(res, 404, { error: `세션 #${seq}을(를) 찾을 수 없습니다.` });
          return;
        }
        if (method === 'GET') {
          this.sendJson(res, 200, { cron: this.db.getCron(target.id) });
          return;
        }
        if (method === 'POST') {
          const body = JSON.parse((await this.readBody(req)) || '{}') as {
            expression?: string;
            prompt?: string;
            enabled?: boolean;
          };
          const expr = (body.expression || '').trim();
          const check = this.scheduler.validateExpression(expr);
          if (!check.valid) {
            this.sendJson(res, 400, { error: `잘못된 크론 표현식: ${check.error}` });
            return;
          }
          const enabled = body.enabled !== false;
          const existing = this.db.getCron(target.id);
          const saved = {
            sessionId: target.id,
            enabled,
            expression: expr,
            prompt: body.prompt || existing?.prompt || '',
            notify: existing?.notify ?? true,
            skipIfBusy: existing?.skipIfBusy ?? true,
            lastRunAt: existing?.lastRunAt ?? null,
            nextRunAt: enabled ? check.nextRunAt : null,
            lastError: null
          };
          this.db.upsertCron(saved);
          this.sendJson(res, 200, { ok: true, cron: saved });
          return;
        }
      }

      const sendMatch = url.match(/^\/sessions\/(\d+)\/send$/);
      if (method === 'POST' && sendMatch) {
        const seq = Number.parseInt(sendMatch[1], 10);
        const target = this.db.getSessionBySeq(seq);
        if (!target || target.trashedAt || target.archived) {
          this.sendJson(res, 404, { error: `전송 가능한 세션 #${seq}을(를) 찾을 수 없습니다.` });
          return;
        }
        const body = JSON.parse((await this.readBody(req)) || '{}') as {
          message?: string;
          fromSeq?: string;
        };
        if (!body.message?.trim()) {
          this.sendJson(res, 400, { error: 'message가 비어 있습니다.' });
          return;
        }
        const beforeIds = new Set(
          this.db
            .listMessages(target.id)
            .filter((m) => m.role === 'assistant')
            .map((m) => m.id)
        );
        const prefix = body.fromSeq ? `[세션 #${body.fromSeq} 에서 전달된 메시지]\n` : '';
        await this.engine.sendMessage(target.id, `${prefix}${body.message}`, [], {
          source: 'inter_session',
          notify: true
        });
        const start = Date.now();
        await new Promise((r) => setTimeout(r, 300));
        while (Date.now() - start < 120_000) {
          const state = this.engine.getRunState(target.id);
          const newAssistants = this.db
            .listMessages(target.id)
            .filter((m) => m.role === 'assistant' && !beforeIds.has(m.id));
          const latestNew = newAssistants[newAssistants.length - 1];
          if (state === 'idle' && latestNew && latestNew.content.trim().length > 0) {
            break;
          }
          if (state === 'idle' && Date.now() - start > 5000) {
            break;
          }
          await new Promise((r) => setTimeout(r, 400));
        }
        const targetMsgs = this.db
          .listMessages(target.id)
          .filter((m) => m.role === 'assistant' && !beforeIds.has(m.id));
        const reply = targetMsgs[targetMsgs.length - 1]?.content || '(응답 없음)';
        this.sendJson(res, 200, {
          ok: true,
          targetSeq: target.seq,
          targetTitle: target.title,
          reply
        });
        return;
      }

      this.sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      this.sendJson(res, 500, { error: (err as Error).message });
    }
  }
}
