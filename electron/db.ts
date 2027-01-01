import fs from 'node:fs';
import crypto from 'node:crypto';
import initSqlJs, { type Database } from 'sql.js';
import type {
  AgentMode,
  AgentType,
  AppConfig,
  AttachmentMeta,
  Category,
  ChatMessage,
  ContentBlock,
  CronConfig,
  ReasoningEffort,
  SearchHit,
  Session,
  TurnUsage,
  UsageReport
} from '../shared/types';
import { getDefaultWorkspaceDir, getPortablePaths, getSqlWasmPath } from './paths';

const DEFAULT_CONFIG: AppConfig = {
  agyPath: null,
  codexPath: null,
  defaultAgent: 'antigravity',
  defaultCwd: getDefaultWorkspaceDir(),
  defaultModel: null,
  defaultMode: 'auto',
  defaultEffort: null,
  theme: 'dark',
  linkOpenMode: 'external',
  minimizeToTray: false,
  notifyOnComplete: true,
  onboardingCompleted: false,
  enableSystemPrompt: true,
  systemPromptText: '',
  enableVelkoTools: true,
  autoUpdateCli: true,
  lastCliUpdateAt: null
};

export interface WindowBoundsState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized: boolean;
}

export class AppDatabase {
  private db!: Database;
  private dbPath!: string;
  private saveTimer: NodeJS.Timeout | null = null;

  async init(): Promise<void> {
    const paths = getPortablePaths();
    this.dbPath = paths.dbPath;

    const wasmPath = getSqlWasmPath();
    const SQL = await initSqlJs({
      locateFile: () => wasmPath
    });

    if (fs.existsSync(this.dbPath)) {
      const fileBuffer = fs.readFileSync(this.dbPath);
      this.db = new SQL.Database(fileBuffer);
    } else {
      this.db = new SQL.Database();
    }

    this.migrate();
    this.flushNow();
  }

  private migrate(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS kv_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        collapsed INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL UNIQUE,
        agent TEXT NOT NULL DEFAULT 'antigravity',
        title TEXT NOT NULL,
        title_auto INTEGER NOT NULL DEFAULT 1,
        cwd TEXT NOT NULL,
        conversation_id TEXT,
        model TEXT,
        effort TEXT,
        mode TEXT NOT NULL DEFAULT 'auto',
        sandbox INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        trashed_at INTEGER,
        category_id TEXT,
        unread INTEGER NOT NULL DEFAULT 0,
        last_active_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        total_input_tokens INTEGER NOT NULL DEFAULT 0,
        total_output_tokens INTEGER NOT NULL DEFAULT 0,
        total_cache_read_tokens INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        blocks_json TEXT NOT NULL DEFAULT '[]',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT 'user',
        usage_json TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);

      CREATE TABLE IF NOT EXISTS cron_jobs (
        session_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        expression TEXT NOT NULL,
        prompt TEXT NOT NULL,
        notify INTEGER NOT NULL DEFAULT 0,
        skip_if_busy INTEGER NOT NULL DEFAULT 1,
        last_run_at INTEGER,
        next_run_at INTEGER,
        last_error TEXT,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS cron_runs (
        session_id TEXT NOT NULL,
        scheduled_at INTEGER NOT NULL,
        executed_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, scheduled_at)
      );

      CREATE TABLE IF NOT EXISTS turn_stats (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        thinking_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        duration_seconds REAL NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_turn_stats_created ON turn_stats(created_at);
    `);

    // 기존 DB 호환성 마이그레이션: sessions.agent 컬럼 추가
    const cols = this.queryAll<{ name: string }>('PRAGMA table_info(sessions)');
    if (!cols.some((c) => c.name === 'agent')) {
      this.db.run("ALTER TABLE sessions ADD COLUMN agent TEXT NOT NULL DEFAULT 'antigravity'");
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushNow();
    }, 150);
  }

  flushNow(): void {
    if (!this.db) return;
    const data = this.db.export();
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, this.dbPath);
  }

  private queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
    const stmt = this.db.prepare(sql);
    stmt.bind(params as (string | number | Uint8Array | null)[]);
    const rows: T[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as T);
    }
    stmt.free();
    return rows;
  }

  private queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T | null {
    const rows = this.queryAll<T>(sql, params);
    return rows.length > 0 ? rows[0] : null;
  }

  private exec(sql: string, params: unknown[] = []): void {
    const stmt = this.db.prepare(sql);
    stmt.bind(params as (string | number | Uint8Array | null)[]);
    stmt.step();
    stmt.free();
    this.scheduleSave();
  }

  // ===== Config =====
  getConfig(): AppConfig {
    const row = this.queryOne<{ value: string }>('SELECT value FROM kv_config WHERE key = ?', ['app_config']);
    if (!row) return { ...DEFAULT_CONFIG };
    try {
      return { ...DEFAULT_CONFIG, ...JSON.parse(row.value) };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  updateConfig(partial: Partial<AppConfig>): AppConfig {
    const merged = { ...this.getConfig(), ...partial };
    this.exec(
      'INSERT INTO kv_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ['app_config', JSON.stringify(merged)]
    );
    this.flushNow();
    return merged;
  }

  getWindowBounds(): WindowBoundsState | null {
    const row = this.queryOne<{ value: string }>('SELECT value FROM kv_config WHERE key = ?', ['window_bounds']);
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value) as Partial<WindowBoundsState>;
      if (
        typeof parsed.width !== 'number' ||
        typeof parsed.height !== 'number' ||
        !Number.isFinite(parsed.width) ||
        !Number.isFinite(parsed.height)
      ) {
        return null;
      }
      return {
        x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? Math.round(parsed.x) : undefined,
        y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? Math.round(parsed.y) : undefined,
        width: Math.round(parsed.width),
        height: Math.round(parsed.height),
        isMaximized: Boolean(parsed.isMaximized)
      };
    } catch {
      return null;
    }
  }

  saveWindowBounds(bounds: WindowBoundsState, immediate = false): void {
    this.exec(
      'INSERT INTO kv_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ['window_bounds', JSON.stringify(bounds)]
    );
    if (immediate) {
      this.flushNow();
    }
  }

  // ===== Categories =====
  listCategories(): Category[] {
    const rows = this.queryAll<Record<string, unknown>>(
      'SELECT * FROM categories ORDER BY sort_order ASC, created_at ASC'
    );
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      collapsed: Boolean(r.collapsed),
      sortOrder: Number(r.sort_order),
      createdAt: Number(r.created_at)
    }));
  }

  createCategory(name: string): Category {
    const id = crypto.randomUUID();
    const now = Date.now();
    const maxRow = this.queryOne<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM categories');
    const sortOrder = (maxRow?.m ?? -1) + 1;
    this.exec(
      'INSERT INTO categories (id, name, collapsed, sort_order, created_at) VALUES (?, ?, 0, ?, ?)',
      [id, name.trim(), sortOrder, now]
    );
    return { id, name: name.trim(), collapsed: false, sortOrder, createdAt: now };
  }

  updateCategory(id: string, patch: Partial<Pick<Category, 'name' | 'collapsed' | 'sortOrder'>>): void {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.name !== undefined) {
      sets.push('name = ?');
      params.push(patch.name.trim());
    }
    if (patch.collapsed !== undefined) {
      sets.push('collapsed = ?');
      params.push(patch.collapsed ? 1 : 0);
    }
    if (patch.sortOrder !== undefined) {
      sets.push('sort_order = ?');
      params.push(patch.sortOrder);
    }
    if (sets.length === 0) return;
    params.push(id);
    this.exec(`UPDATE categories SET ${sets.join(', ')} WHERE id = ?`, params);
  }

  deleteCategory(id: string): void {
    this.exec('UPDATE sessions SET category_id = NULL WHERE category_id = ?', [id]);
    this.exec('DELETE FROM categories WHERE id = ?', [id]);
  }

  // ===== Sessions =====
  private mapSession(r: Record<string, unknown>): Session {
    return {
      id: String(r.id),
      seq: Number(r.seq),
      agent: (r.agent === 'codex' ? 'codex' : 'antigravity') as AgentType,
      title: String(r.title),
      titleAuto: Boolean(r.title_auto),
      cwd: String(r.cwd),
      conversationId: r.conversation_id ? String(r.conversation_id) : null,
      model: r.model ? String(r.model) : null,
      effort: r.effort ? (String(r.effort) as ReasoningEffort) : null,
      mode: (r.mode ? String(r.mode) : 'auto') as AgentMode,
      sandbox: Boolean(r.sandbox),
      pinned: Boolean(r.pinned),
      archived: Boolean(r.archived),
      trashedAt: r.trashed_at != null ? Number(r.trashed_at) : null,
      categoryId: r.category_id ? String(r.category_id) : null,
      unread: Boolean(r.unread),
      runState: 'idle',
      lastActiveAt: Number(r.last_active_at),
      createdAt: Number(r.created_at),
      totalInputTokens: Number(r.total_input_tokens ?? 0),
      totalOutputTokens: Number(r.total_output_tokens ?? 0),
      totalCacheReadTokens: Number(r.total_cache_read_tokens ?? 0),
      cronEnabled: Boolean(r.cron_enabled),
      cronNextRunAt: r.cron_next_run_at != null ? Number(r.cron_next_run_at) : null
    };
  }

  private allocateSeq(): number {
    const rows = this.queryAll<{ seq: number }>('SELECT seq FROM sessions ORDER BY seq ASC');
    let expected = 1;
    for (const row of rows) {
      if (row.seq > expected) return expected;
      expected = row.seq + 1;
    }
    return expected;
  }

  listSessions(): Session[] {
    const rows = this.queryAll<Record<string, unknown>>(`
      SELECT s.*, c.enabled AS cron_enabled, c.next_run_at AS cron_next_run_at
      FROM sessions s
      LEFT JOIN cron_jobs c ON c.session_id = s.id
      ORDER BY s.pinned DESC, s.last_active_at DESC
    `);
    return rows.map((r) => this.mapSession(r));
  }

  getSession(id: string): Session | null {
    const row = this.queryOne<Record<string, unknown>>(`
      SELECT s.*, c.enabled AS cron_enabled, c.next_run_at AS cron_next_run_at
      FROM sessions s
      LEFT JOIN cron_jobs c ON c.session_id = s.id
      WHERE s.id = ?
    `, [id]);
    return row ? this.mapSession(row) : null;
  }

  getSessionBySeq(seq: number): Session | null {
    const row = this.queryOne<Record<string, unknown>>(`
      SELECT s.*, c.enabled AS cron_enabled, c.next_run_at AS cron_next_run_at
      FROM sessions s
      LEFT JOIN cron_jobs c ON c.session_id = s.id
      WHERE s.seq = ?
    `, [seq]);
    return row ? this.mapSession(row) : null;
  }

  private getLastCreatedSessionCwd(): string | null {
    const rows = this.queryAll<{ cwd: string }>(
      'SELECT cwd FROM sessions WHERE trashed_at IS NULL ORDER BY created_at DESC, seq DESC LIMIT 5'
    );
    for (const row of rows) {
      const dir = (row.cwd || '').trim();
      if (!dir) continue;
      try {
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
          return dir;
        }
      } catch {
        // ignore invalid/inaccessible path
      }
    }
    return null;
  }

  createSession(input?: {
    agent?: AgentType;
    title?: string;
    cwd?: string;
    model?: string | null;
    effort?: ReasoningEffort | null;
    mode?: AgentMode;
    categoryId?: string | null;
  }): Session {
    const config = this.getConfig();
    const id = crypto.randomUUID();
    const seq = this.allocateSeq();
    const now = Date.now();
    const agent: AgentType = input?.agent || config.defaultAgent || 'antigravity';
    const title = input?.title?.trim() || `새 대화 #${seq}`;
    const titleAuto = input?.title?.trim() ? 0 : 1;
    const cwd = input?.cwd || this.getLastCreatedSessionCwd() || config.defaultCwd || getDefaultWorkspaceDir();
    const model = input?.model !== undefined ? input.model : agent === 'antigravity' ? config.defaultModel : null;
    const effort = input?.effort !== undefined ? input.effort : config.defaultEffort;
    const mode = input?.mode || config.defaultMode || 'auto';
    const categoryId = input?.categoryId ?? null;

    this.exec(
      `INSERT INTO sessions (
        id, seq, agent, title, title_auto, cwd, conversation_id, model, effort, mode, sandbox,
        pinned, archived, trashed_at, category_id, unread, last_active_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, 0, 0, NULL, ?, 0, ?, ?)`,
      [id, seq, agent, title, titleAuto, cwd, model, effort, mode, categoryId, now, now]
    );

    return this.getSession(id)!;
  }

  updateSession(
    id: string,
    patch: Partial<{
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
      lastActiveAt: number;
    }>
  ): Session | null {
    const sets: string[] = [];
    const params: unknown[] = [];

    const mapField = (col: string, val: unknown) => {
      sets.push(`${col} = ?`);
      params.push(val);
    };

    if (patch.title !== undefined) mapField('title', patch.title);
    if (patch.titleAuto !== undefined) mapField('title_auto', patch.titleAuto ? 1 : 0);
    if (patch.cwd !== undefined) mapField('cwd', patch.cwd);
    if (patch.conversationId !== undefined) mapField('conversation_id', patch.conversationId);
    if (patch.model !== undefined) mapField('model', patch.model);
    if (patch.effort !== undefined) mapField('effort', patch.effort);
    if (patch.mode !== undefined) mapField('mode', patch.mode);
    if (patch.sandbox !== undefined) mapField('sandbox', patch.sandbox ? 1 : 0);
    if (patch.pinned !== undefined) mapField('pinned', patch.pinned ? 1 : 0);
    if (patch.archived !== undefined) mapField('archived', patch.archived ? 1 : 0);
    if (patch.trashedAt !== undefined) mapField('trashed_at', patch.trashedAt);
    if (patch.categoryId !== undefined) mapField('category_id', patch.categoryId);
    if (patch.unread !== undefined) mapField('unread', patch.unread ? 1 : 0);
    if (patch.lastActiveAt !== undefined) mapField('last_active_at', patch.lastActiveAt);

    if (sets.length > 0) {
      params.push(id);
      this.exec(`UPDATE sessions SET ${sets.join(', ')} WHERE id = ?`, params);
    }
    return this.getSession(id);
  }

  addSessionTokens(id: string, usage: TurnUsage, modelName: string): void {
    this.exec(
      `UPDATE sessions
       SET total_input_tokens = total_input_tokens + ?,
           total_output_tokens = total_output_tokens + ?,
           total_cache_read_tokens = total_cache_read_tokens + ?,
           last_active_at = ?
       WHERE id = ?`,
      [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, Date.now(), id]
    );
    this.exec(
      `INSERT INTO turn_stats (
        id, session_id, model, input_tokens, output_tokens, thinking_tokens,
        cache_read_tokens, duration_seconds, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        id,
        modelName || 'default',
        usage.inputTokens,
        usage.outputTokens,
        usage.thinkingTokens,
        usage.cacheReadTokens,
        usage.durationSeconds,
        Date.now()
      ]
    );
  }

  permanentDeleteSession(id: string): void {
    this.exec('UPDATE turn_stats SET session_id = NULL WHERE session_id = ?', [id]);
    this.exec('DELETE FROM messages WHERE session_id = ?', [id]);
    this.exec('DELETE FROM cron_jobs WHERE session_id = ?', [id]);
    this.exec('DELETE FROM cron_runs WHERE session_id = ?', [id]);
    this.exec('DELETE FROM sessions WHERE id = ?', [id]);
  }

  emptyTrash(): void {
    const trashed = this.queryAll<{ id: string }>('SELECT id FROM sessions WHERE trashed_at IS NOT NULL');
    for (const row of trashed) {
      this.permanentDeleteSession(row.id);
    }
  }

  // ===== Messages =====
  listMessages(sessionId: string): ChatMessage[] {
    const rows = this.queryAll<Record<string, unknown>>(
      'SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC',
      [sessionId]
    );
    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      role: String(r.role) as ChatMessage['role'],
      content: String(r.content),
      blocks: this.safeParse<ContentBlock[]>(r.blocks_json, []),
      attachments: this.safeParse<AttachmentMeta[]>(r.attachments_json, []),
      source: (r.source ? String(r.source) : 'user') as ChatMessage['source'],
      usage: r.usage_json ? this.safeParse<TurnUsage | null>(r.usage_json, null) : null,
      createdAt: Number(r.created_at)
    }));
  }

  addMessage(msg: Omit<ChatMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: number }): ChatMessage {
    const id = msg.id || crypto.randomUUID();
    const createdAt = msg.createdAt ?? Date.now();
    this.exec(
      `INSERT INTO messages (
        id, session_id, role, content, blocks_json, attachments_json, source, usage_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        msg.sessionId,
        msg.role,
        msg.content,
        JSON.stringify(msg.blocks ?? []),
        JSON.stringify(msg.attachments ?? []),
        msg.source ?? 'user',
        msg.usage ? JSON.stringify(msg.usage) : null,
        createdAt
      ]
    );
    return {
      id,
      sessionId: msg.sessionId,
      role: msg.role,
      content: msg.content,
      blocks: msg.blocks ?? [],
      attachments: msg.attachments ?? [],
      source: msg.source ?? 'user',
      usage: msg.usage ?? null,
      createdAt
    };
  }

  updateMessage(
    id: string,
    patch: { content?: string; blocks?: ContentBlock[]; usage?: TurnUsage | null }
  ): void {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.content !== undefined) {
      sets.push('content = ?');
      params.push(patch.content);
    }
    if (patch.blocks !== undefined) {
      sets.push('blocks_json = ?');
      params.push(JSON.stringify(patch.blocks));
    }
    if (patch.usage !== undefined) {
      sets.push('usage_json = ?');
      params.push(patch.usage ? JSON.stringify(patch.usage) : null);
    }
    if (sets.length === 0) return;
    params.push(id);
    this.exec(`UPDATE messages SET ${sets.join(', ')} WHERE id = ?`, params);
  }

  searchSessions(query: string): SearchHit[] {
    const raw = query.trim();
    if (!raw) return [];
    const likeQ = `%${raw}%`;
    const seqStr = raw.replace(/^#/, '');
    const lowerNeedle = raw.toLowerCase();

    const hitMap = new Map<string, SearchHit>();

    // 1) 제목 / 세션 번호 매칭
    const sessionRows = this.queryAll<{ id: string; seq: number; title: string }>(
      `SELECT id, seq, title
       FROM sessions
       WHERE trashed_at IS NULL
         AND (title LIKE ? OR CAST(seq AS TEXT) = ?)`,
      [likeQ, seqStr]
    );
    for (const s of sessionRows) {
      hitMap.set(s.id, {
        sessionId: s.id,
        titleMatched: s.title.toLowerCase().includes(lowerNeedle),
        seqMatched: String(s.seq) === seqStr,
        matchCount: 0,
        messages: []
      });
    }

    // 2) 대화 내용 매칭 (최신순)
    const msgRows = this.queryAll<{
      id: string;
      session_id: string;
      role: string;
      content: string;
      created_at: number;
    }>(
      `SELECT m.id, m.session_id, m.role, m.content, m.created_at
       FROM messages m
       INNER JOIN sessions s ON s.id = m.session_id
       WHERE s.trashed_at IS NULL
         AND m.role IN ('user', 'assistant')
         AND m.content LIKE ?
       ORDER BY m.created_at DESC
       LIMIT 300`,
      [likeQ]
    );

    for (const m of msgRows) {
      let hit = hitMap.get(m.session_id);
      if (!hit) {
        hit = {
          sessionId: m.session_id,
          titleMatched: false,
          seqMatched: false,
          matchCount: 0,
          messages: []
        };
        hitMap.set(m.session_id, hit);
      }
      hit.matchCount += 1;
      if (hit.messages.length < 3) {
        const flat = String(m.content || '').replace(/\s+/g, ' ').trim();
        const idx = flat.toLowerCase().indexOf(lowerNeedle);
        let snippet = flat.slice(0, 72);
        if (idx >= 0) {
          const start = Math.max(0, idx - 24);
          const end = Math.min(flat.length, idx + raw.length + 44);
          snippet = `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
        }
        hit.messages.push({
          messageId: m.id,
          role: m.role === 'user' ? 'user' : 'assistant',
          snippet,
          createdAt: Number(m.created_at)
        });
      }
    }

    return Array.from(hitMap.values());
  }

  // ===== Cron =====
  getCron(sessionId: string): CronConfig | null {
    const r = this.queryOne<Record<string, unknown>>(
      'SELECT * FROM cron_jobs WHERE session_id = ?',
      [sessionId]
    );
    if (!r) return null;
    return {
      sessionId: String(r.session_id),
      enabled: Boolean(r.enabled),
      expression: String(r.expression),
      prompt: String(r.prompt),
      notify: Boolean(r.notify),
      skipIfBusy: Boolean(r.skip_if_busy),
      lastRunAt: r.last_run_at != null ? Number(r.last_run_at) : null,
      nextRunAt: r.next_run_at != null ? Number(r.next_run_at) : null,
      lastError: r.last_error ? String(r.last_error) : null
    };
  }

  listEnabledCrons(): CronConfig[] {
    const rows = this.queryAll<Record<string, unknown>>(`
      SELECT c.*
      FROM cron_jobs c
      JOIN sessions s ON s.id = c.session_id
      WHERE c.enabled = 1 AND s.trashed_at IS NULL AND s.archived = 0
    `);
    return rows.map((r) => ({
      sessionId: String(r.session_id),
      enabled: true,
      expression: String(r.expression),
      prompt: String(r.prompt),
      notify: Boolean(r.notify),
      skipIfBusy: Boolean(r.skip_if_busy),
      lastRunAt: r.last_run_at != null ? Number(r.last_run_at) : null,
      nextRunAt: r.next_run_at != null ? Number(r.next_run_at) : null,
      lastError: r.last_error ? String(r.last_error) : null
    }));
  }

  upsertCron(cfg: CronConfig): void {
    this.exec(
      `INSERT INTO cron_jobs (
        session_id, enabled, expression, prompt, notify, skip_if_busy, last_run_at, next_run_at, last_error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        enabled = excluded.enabled,
        expression = excluded.expression,
        prompt = excluded.prompt,
        notify = excluded.notify,
        skip_if_busy = excluded.skip_if_busy,
        last_run_at = excluded.last_run_at,
        next_run_at = excluded.next_run_at,
        last_error = excluded.last_error`,
      [
        cfg.sessionId,
        cfg.enabled ? 1 : 0,
        cfg.expression,
        cfg.prompt,
        cfg.notify ? 1 : 0,
        cfg.skipIfBusy ? 1 : 0,
        cfg.lastRunAt,
        cfg.nextRunAt,
        cfg.lastError
      ]
    );
  }

  claimCronSlot(sessionId: string, scheduledAt: number): boolean {
    const existing = this.queryOne<{ scheduled_at: number }>(
      'SELECT scheduled_at FROM cron_runs WHERE session_id = ? AND scheduled_at = ?',
      [sessionId, scheduledAt]
    );
    if (existing) return false;
    this.exec(
      'INSERT INTO cron_runs (session_id, scheduled_at, executed_at) VALUES (?, ?, ?)',
      [sessionId, scheduledAt, Date.now()]
    );
    return true;
  }

  // ===== Usage Report =====
  getUsageReport(daysBack: number): UsageReport {
    const since = Date.now() - Math.max(1, daysBack) * 24 * 60 * 60 * 1000;
    const rows = this.queryAll<Record<string, unknown>>(
      'SELECT * FROM turn_stats WHERE created_at >= ? ORDER BY created_at ASC',
      [since]
    );

    const dayMap = new Map<string, {
      day: string;
      turns: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      thinkingTokens: number;
    }>();
    const modelMap = new Map<string, {
      model: string;
      turns: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
    }>();
    const sessionSet = new Set<string>();

    let totalTurns = 0;
    let totalIn = 0;
    let totalOut = 0;
    let totalCache = 0;
    let totalThink = 0;

    for (const r of rows) {
      const ts = Number(r.created_at);
      const d = new Date(ts);
      const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const model = String(r.model || 'default');
      const inp = Number(r.input_tokens || 0);
      const out = Number(r.output_tokens || 0);
      const think = Number(r.thinking_tokens || 0);
      const cache = Number(r.cache_read_tokens || 0);

      totalTurns += 1;
      totalIn += inp;
      totalOut += out;
      totalCache += cache;
      totalThink += think;
      if (r.session_id) sessionSet.add(String(r.session_id));

      const dm = dayMap.get(dayKey) || {
        day: dayKey,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        thinkingTokens: 0
      };
      dm.turns += 1;
      dm.inputTokens += inp;
      dm.outputTokens += out;
      dm.cacheReadTokens += cache;
      dm.thinkingTokens += think;
      dayMap.set(dayKey, dm);

      const mm = modelMap.get(model) || {
        model,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0
      };
      mm.turns += 1;
      mm.inputTokens += inp;
      mm.outputTokens += out;
      mm.cacheReadTokens += cache;
      modelMap.set(model, mm);
    }

    const denom = totalIn + totalCache;
    return {
      days: Array.from(dayMap.values()).sort((a, b) => a.day.localeCompare(b.day)),
      totals: {
        turns: totalTurns,
        sessions: sessionSet.size,
        inputTokens: totalIn,
        outputTokens: totalOut,
        cacheReadTokens: totalCache,
        thinkingTokens: totalThink,
        cacheHitRate: denom > 0 ? Math.round((totalCache / denom) * 1000) / 10 : 0
      },
      byModel: Array.from(modelMap.values()).sort((a, b) => (b.inputTokens + b.outputTokens) - (a.inputTokens + a.outputTokens))
    };
  }

  private safeParse<T>(raw: unknown, fallback: T): T {
    if (typeof raw !== 'string') return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
}
