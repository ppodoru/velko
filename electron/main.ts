import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, protocol, screen, shell, Tray } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AttachmentMeta, CronConfig, StreamEventPayload } from '../shared/types';
import { AppDatabase, type WindowBoundsState } from './db';
import { AgyEngine } from './agy';
import { CodexEngine } from './codex';
import { CronScheduler } from './scheduler';
import { ToolBridgeServer } from './toolBridge';
import { PortableUpdater } from './updater';
import { APP_USER_MODEL_ID, NotificationManager } from './notifications';
import { DEFAULT_SYSTEM_PROMPT } from './velkoTools';
import { getGitCommitDiff, getGitCommits, getGitStatus, getGitWorkingDiff, listDirectory, readFilePreview } from './fsGit';
import { getPortablePaths } from './paths';

const DEFAULT_WINDOW_WIDTH = 1360;
const DEFAULT_WINDOW_HEIGHT = 880;
const MIN_WINDOW_WIDTH = 960;
const MIN_WINDOW_HEIGHT = 620;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let windowBoundsSaveTimer: NodeJS.Timeout | null = null;
let lastNormalBounds: { x: number; y: number; width: number; height: number } | null = null;
let lastIsMaximized = false;

const db = new AppDatabase();
let engine: AgyEngine;
let codexEngine: CodexEngine;
let scheduler: CronScheduler;
let toolBridge: ToolBridgeServer;
let updater: PortableUpdater;
let notificationManager: NotificationManager;

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'velko-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true
    }
  }
]);

const LOCAL_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif'
};

function registerVelkoFileProtocol(): void {
  protocol.handle('velko-file', async (request) => {
    try {
      const url = new URL(request.url);
      const rawPath = url.searchParams.get('path') || '';
      const cwd = url.searchParams.get('cwd') || '';
      if (!rawPath) return new Response('Missing path', { status: 400 });

      const cleanPath = rawPath.replace(/#.*$/, '').replace(/\?.*$/, '');
      const resolved = path.isAbsolute(cleanPath)
        ? path.normalize(cleanPath)
        : cwd
          ? path.resolve(cwd, cleanPath)
          : path.resolve(cleanPath);

      const ext = path.extname(resolved).toLowerCase();
      const mime = LOCAL_IMAGE_MIME[ext];
      if (!mime) {
        return new Response('Unsupported file type', { status: 403 });
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        return new Response('Not found', { status: 404 });
      }
      const data = await fs.promises.readFile(resolved);
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Cache-Control': 'no-cache'
        }
      });
    } catch {
      return new Response('Error reading file', { status: 500 });
    }
  });
}

function broadcast(payload: StreamEventPayload): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('velko:event', payload);
  }
}

function loadAppIcon(forTray = false): Electron.NativeImage {
  const fileName = forTray ? 'tray-icon.png' : 'icon.png';
  const candidates = [
    app.isPackaged ? path.join(process.resourcesPath, fileName) : '',
    path.join(process.cwd(), 'assets', fileName),
    path.join(__dirname, '..', 'assets', fileName)
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) return forTray ? img.resize({ width: 16, height: 16 }) : img;
    }
  }
  return nativeImage.createEmpty();
}

function setupTray(): void {
  if (tray) return;
  tray = new Tray(loadAppIcon(true));
  tray.setToolTip('Velko — Local AI Agent Workspace');
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Velko 열기',
      click: () => {
        if (!mainWindow) createWindow();
        mainWindow?.show();
        mainWindow?.focus();
      }
    },
    { type: 'separator' },
    {
      label: '완전 종료',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    if (!mainWindow) createWindow();
    mainWindow?.show();
    mainWindow?.focus();
  });
}

function isBoundsVisibleOnAnyDisplay(bounds: { x: number; y: number; width: number; height: number }): boolean {
  const displays = screen.getAllDisplays();
  for (const display of displays) {
    const wa = display.workArea;
    const overlapX = Math.min(bounds.x + bounds.width, wa.x + wa.width) - Math.max(bounds.x, wa.x);
    const overlapY = Math.min(bounds.y + bounds.height, wa.y + wa.height) - Math.max(bounds.y, wa.y);
    const titleBarReachable = bounds.y >= wa.y - 16 && bounds.y < wa.y + wa.height - 40;
    if (overlapX >= 100 && overlapY >= 48 && titleBarReachable) {
      return true;
    }
  }
  return false;
}

function resolveInitialWindowBounds(): WindowBoundsState {
  const saved = db.getWindowBounds();
  if (!saved) {
    return {
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      isMaximized: false
    };
  }

  let width = Math.max(MIN_WINDOW_WIDTH, saved.width);
  let height = Math.max(MIN_WINDOW_HEIGHT, saved.height);

  if (typeof saved.x === 'number' && typeof saved.y === 'number') {
    const candidate = { x: saved.x, y: saved.y, width, height };
    if (isBoundsVisibleOnAnyDisplay(candidate)) {
      return {
        x: candidate.x,
        y: candidate.y,
        width: candidate.width,
        height: candidate.height,
        isMaximized: saved.isMaximized
      };
    }
  }

  // 저장된 모니터가 분리되었거나 화면 밖이면 주 모니터 작업 영역에 맞게 안전 복원
  const primaryWa = screen.getPrimaryDisplay().workArea;
  width = Math.max(MIN_WINDOW_WIDTH, Math.min(width, primaryWa.width));
  height = Math.max(MIN_WINDOW_HEIGHT, Math.min(height, primaryWa.height));
  return {
    width,
    height,
    isMaximized: saved.isMaximized
  };
}

function captureAndPersistWindowBounds(immediate = false): void {
  if (windowBoundsSaveTimer) {
    clearTimeout(windowBoundsSaveTimer);
    windowBoundsSaveTimer = null;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;

  if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
    lastIsMaximized = mainWindow.isMaximized();
    if (!lastIsMaximized && !mainWindow.isFullScreen()) {
      const b = mainWindow.getBounds();
      if (b.width >= MIN_WINDOW_WIDTH && b.height >= MIN_WINDOW_HEIGHT) {
        lastNormalBounds = { x: b.x, y: b.y, width: b.width, height: b.height };
      }
    } else if (!lastNormalBounds) {
      const nb = mainWindow.getNormalBounds();
      if (nb.width >= MIN_WINDOW_WIDTH && nb.height >= MIN_WINDOW_HEIGHT) {
        lastNormalBounds = { x: nb.x, y: nb.y, width: nb.width, height: nb.height };
      }
    }
  }

  const normal = lastNormalBounds;
  if (!normal) return;

  db.saveWindowBounds(
    {
      x: normal.x,
      y: normal.y,
      width: normal.width,
      height: normal.height,
      isMaximized: lastIsMaximized
    },
    immediate
  );
}

function schedulePersistWindowBounds(): void {
  if (windowBoundsSaveTimer) clearTimeout(windowBoundsSaveTimer);
  windowBoundsSaveTimer = setTimeout(() => {
    windowBoundsSaveTimer = null;
    captureAndPersistWindowBounds(false);
  }, 300);
}

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function openExternalSafe(url: string): void {
  if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) {
    void shell.openExternal(url);
  }
}

function openInAppBrowser(url: string): void {
  if (!isSafeHttpUrl(url)) {
    openExternalSafe(url);
    return;
  }

  const popup = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 640,
    minHeight: 480,
    title: url,
    backgroundColor: '#0f172a',
    icon: loadAppIcon(false),
    autoHideMenuBar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  const menu = Menu.buildFromTemplate([
    {
      label: '← 뒤로',
      click: () => {
        if (popup.webContents.navigationHistory.canGoBack()) {
          popup.webContents.navigationHistory.goBack();
        }
      }
    },
    {
      label: '→ 앞으로',
      click: () => {
        if (popup.webContents.navigationHistory.canGoForward()) {
          popup.webContents.navigationHistory.goForward();
        }
      }
    },
    {
      label: '↻ 새로고침',
      click: () => popup.webContents.reload()
    },
    {
      label: '🌐 외부 브라우저로 열기',
      click: () => {
        const current = popup.webContents.getURL() || url;
        openExternalSafe(current);
      }
    },
    {
      label: '📋 주소 복사',
      click: () => {
        const current = popup.webContents.getURL() || url;
        if (current) clipboard.writeText(current);
      }
    }
  ]);
  popup.setMenu(menu);

  popup.webContents.setWindowOpenHandler(({ url: childUrl }) => {
    if (isSafeHttpUrl(childUrl)) {
      openInAppBrowser(childUrl);
    } else {
      openExternalSafe(childUrl);
    }
    return { action: 'deny' };
  });

  popup.webContents.on('context-menu', (_event, params) => {
    if (!params.linkURL || !isSafeHttpUrl(params.linkURL)) return;
    const linkUrl = params.linkURL;
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: '외부 브라우저로 열기', click: () => openExternalSafe(linkUrl) },
      { label: '새 내장 창으로 열기', click: () => openInAppBrowser(linkUrl) },
      { label: '링크 주소 복사', click: () => clipboard.writeText(linkUrl) }
    ];
    if (params.selectionText?.trim()) {
      items.push({ type: 'separator' }, { label: '복사', role: 'copy' });
    }
    Menu.buildFromTemplate(items).popup({ window: popup });
  });

  void popup.loadURL(url);
}

function openUrlByConfig(url: string): void {
  const mode = db.getConfig().linkOpenMode ?? 'external';
  if (mode === 'in-app' && isSafeHttpUrl(url)) {
    openInAppBrowser(url);
  } else {
    openExternalSafe(url);
  }
}

function createWindow(): void {
  const initialBounds = resolveInitialWindowBounds();
  lastIsMaximized = initialBounds.isMaximized;
  lastNormalBounds =
    typeof initialBounds.x === 'number' && typeof initialBounds.y === 'number'
      ? {
          x: initialBounds.x,
          y: initialBounds.y,
          width: initialBounds.width,
          height: initialBounds.height
        }
      : null;

  mainWindow = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    title: 'Velko',
    backgroundColor: '#020617',
    icon: loadAppIcon(false),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#94a3b8',
      height: 47
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  if (!lastNormalBounds) {
    const b = mainWindow.getBounds();
    lastNormalBounds = { x: b.x, y: b.y, width: b.width, height: b.height };
  }

  if (initialBounds.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.on('move', () => {
    schedulePersistWindowBounds();
  });

  mainWindow.on('resize', () => {
    schedulePersistWindowBounds();
  });

  mainWindow.on('maximize', () => {
    lastIsMaximized = true;
    captureAndPersistWindowBounds(false);
  });

  mainWindow.on('unmaximize', () => {
    lastIsMaximized = false;
    captureAndPersistWindowBounds(false);
  });

  mainWindow.on('focus', () => {
    notificationManager?.onWindowFocus();
  });

  mainWindow.on('close', (event) => {
    captureAndPersistWindowBounds(true);
    if (!isQuitting) {
      const cfg = db.getConfig();
      if (cfg.minimizeToTray) {
        event.preventDefault();
        mainWindow?.hide();
        return;
      }
      isQuitting = true;
    }
  });

  mainWindow.on('closed', () => {
    if (windowBoundsSaveTimer) {
      clearTimeout(windowBoundsSaveTimer);
      windowBoundsSaveTimer = null;
    }
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openUrlByConfig(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    const isAppUrl = devUrl ? url.startsWith(devUrl) : url.startsWith('file://');
    if (!isAppUrl && (isSafeHttpUrl(url) || /^mailto:/i.test(url))) {
      event.preventDefault();
      openUrlByConfig(url);
    }
  });

  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (!params.linkURL) return;
    const linkUrl = params.linkURL;
    if (isSafeHttpUrl(linkUrl)) {
      const items: Electron.MenuItemConstructorOptions[] = [
        { label: '외부 브라우저로 열기', click: () => openExternalSafe(linkUrl) },
        { label: '내장 창으로 열기', click: () => openInAppBrowser(linkUrl) },
        { label: '링크 주소 복사', click: () => clipboard.writeText(linkUrl) }
      ];
      if (params.selectionText?.trim()) {
        items.push({ type: 'separator' }, { label: '복사', role: 'copy' });
      }
      Menu.buildFromTemplate(items).popup({ window: mainWindow ?? undefined });
    } else if (/^mailto:/i.test(linkUrl)) {
      Menu.buildFromTemplate([
        { label: '메일 앱으로 열기', click: () => openExternalSafe(linkUrl) },
        { label: '주소 복사', click: () => clipboard.writeText(linkUrl.replace(/^mailto:/i, '')) }
      ]).popup({ window: mainWindow ?? undefined });
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

function registerIpcHandlers(): void {
  // Environment & Onboarding
  ipcMain.handle('env:check', () => engine.checkEnvironment());
  ipcMain.handle('env:installAgy', () => engine.installAgy());
  ipcMain.handle('env:startLogin', () => engine.startLogin());
  ipcMain.handle('env:cancelOnboarding', () => engine.cancelOnboardingProcess());
  ipcMain.handle('env:logout', () => engine.logout());
  ipcMain.handle('agy:listModels', () => engine.listModels());
  ipcMain.handle('agy:getUsage', () => engine.getUsage());
  ipcMain.handle('agy:subcommand', (_e, args: string[]) => engine.runSubcommandText(args));

  // Codex
  ipcMain.handle('codex:check', () => codexEngine.checkEnvironment());
  ipcMain.handle('codex:install', () => codexEngine.installCodex());
  ipcMain.handle('codex:update', () => codexEngine.updateCodex());
  ipcMain.handle('codex:login', () => codexEngine.startLogin());
  ipcMain.handle('codex:logout', () => codexEngine.logout());
  ipcMain.handle('codex:listModels', () => codexEngine.listModels());
  ipcMain.handle('codex:getUsage', () => codexEngine.getUsage());

  // Config
  ipcMain.handle('config:get', () => db.getConfig());
  ipcMain.handle('config:update', (_e, patch) => db.updateConfig(patch));
  ipcMain.handle('config:defaultSystemPrompt', () => DEFAULT_SYSTEM_PROMPT);

  // Categories
  ipcMain.handle('cat:list', () => db.listCategories());
  ipcMain.handle('cat:create', (_e, name: string) => db.createCategory(name));
  ipcMain.handle('cat:update', (_e, id: string, patch) => db.updateCategory(id, patch));
  ipcMain.handle('cat:delete', (_e, id: string) => db.deleteCategory(id));

  // Sessions
  ipcMain.handle('session:list', () =>
    db.listSessions().map((s) => ({ ...s, runState: engine.getRunState(s.id) }))
  );
  ipcMain.handle('session:create', (_e, input) => {
    const s = db.createSession(input);
    return { ...s, runState: 'idle' };
  });
  ipcMain.handle('session:update', (_e, id: string, patch) => {
    const s = db.updateSession(id, patch);
    if (
      patch &&
      ('model' in patch ||
        'effort' in patch ||
        'mode' in patch ||
        'sandbox' in patch ||
        'cwd' in patch ||
        'conversationId' in patch)
    ) {
      engine.resetSessionWorker(id);
    }
    if (patch && patch.unread === false) {
      notificationManager?.dismissForSession(id);
    }
    return s ? { ...s, runState: engine.getRunState(s.id) } : null;
  });
  ipcMain.handle('session:setActive', (_e, sessionId: string | null) => {
    notificationManager?.setActiveSession(sessionId);
  });
  ipcMain.handle('session:permanentDelete', (_e, id: string) => {
    const seq = db.getSession(id)?.seq ?? null;
    notificationManager?.dismissForSession(id, seq);
    engine.stopSession(id);
    const paths = getPortablePaths();
    const attDir = path.join(paths.attachmentsDir, id);
    if (fs.existsSync(attDir)) {
      fs.rmSync(attDir, { recursive: true, force: true });
    }
    db.permanentDeleteSession(id);
  });
  ipcMain.handle('session:emptyTrash', () => db.emptyTrash());
  ipcMain.handle('session:search', (_e, query: string) => db.searchSessions(query));

  // Chat
  ipcMain.handle('chat:listMessages', (_e, sessionId: string) => db.listMessages(sessionId));
  ipcMain.handle('chat:getQueue', (_e, sessionId: string) => engine.getQueue(sessionId));
  ipcMain.handle('chat:cancelQueue', (_e, sessionId: string, queueId: string) =>
    engine.cancelQueuedPrompt(sessionId, queueId)
  );
  ipcMain.handle('chat:send', (_e, sessionId: string, content: string, attachments: AttachmentMeta[]) => {
    notificationManager?.dismissForSession(sessionId);
    return engine.sendMessage(sessionId, content, attachments);
  });
  ipcMain.handle('chat:stop', (_e, sessionId: string) => engine.stopSession(sessionId));

  // Attachments
  ipcMain.handle(
    'att:save',
    (_e, input: { sessionId: string; name: string; mimeType: string; base64Data: string }) => {
      const paths = getPortablePaths();
      const id = crypto.randomUUID().slice(0, 8);
      const safeName = input.name.replace(/[<>:"/\\|?*]/g, '_');
      const dir = path.join(paths.attachmentsDir, input.sessionId);
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, `${id}-${safeName}`);
      const buf = Buffer.from(input.base64Data, 'base64');
      fs.writeFileSync(filePath, buf);
      const isImage = input.mimeType.startsWith('image/');
      const meta: AttachmentMeta = {
        id,
        name: input.name,
        path: filePath,
        mimeType: input.mimeType,
        size: buf.length,
        isImage,
        previewDataUrl: isImage && buf.length <= 5 * 1024 * 1024 ? `data:${input.mimeType};base64,${input.base64Data}` : undefined
      };
      return meta;
    }
  );

  // Cron
  ipcMain.handle('cron:get', (_e, sessionId: string) => db.getCron(sessionId));
  ipcMain.handle('cron:validate', (_e, expression: string) => scheduler.validateExpression(expression));
  ipcMain.handle('cron:save', (_e, input: Omit<CronConfig, 'nextRunAt' | 'lastRunAt' | 'lastError'>) => {
    const existing = db.getCron(input.sessionId);
    const nextRunAt = input.enabled ? scheduler.computeNextRun(input.expression) : null;
    const saved: CronConfig = {
      ...input,
      lastRunAt: existing?.lastRunAt ?? null,
      nextRunAt,
      lastError: null
    };
    db.upsertCron(saved);
    const refreshed = db.getSession(input.sessionId);
    if (refreshed) {
      broadcast({
        sessionId: input.sessionId,
        type: 'session_updated',
        data: { ...refreshed, runState: engine.getRunState(input.sessionId) }
      });
    }
    return saved;
  });
  ipcMain.handle('cron:runNow', async (_e, sessionId: string) => {
    const cron = db.getCron(sessionId);
    if (!cron || !cron.prompt.trim()) throw new Error('실행할 예약 프롬프트가 없습니다.');
    await engine.sendMessage(sessionId, cron.prompt, [], { source: 'user', notify: true });
  });

  // FS & Git
  ipcMain.handle('git:status', (_e, cwd: string) => getGitStatus(cwd));
  ipcMain.handle('git:commits', (_e, cwd: string) => getGitCommits(cwd));
  ipcMain.handle('git:diff', (_e, cwd: string, sha: string) => getGitCommitDiff(cwd, sha));
  ipcMain.handle('git:workingDiff', (_e, cwd: string) => getGitWorkingDiff(cwd));
  ipcMain.handle('fs:list', (_e, dirPath: string, showHidden: boolean) => listDirectory(dirPath, showHidden));
  ipcMain.handle('fs:preview', (_e, filePath: string) => readFilePreview(filePath));

  // Stats
  ipcMain.handle('stats:report', (_e, daysBack: number) => db.getUsageReport(daysBack));

  // Auto Update
  ipcMain.handle('updater:check', () => updater.checkForUpdates());
  ipcMain.handle('updater:apply', (_e, downloadUrl: string) => updater.downloadAndApplyUpdate(downloadUrl));
  ipcMain.handle('updater:installAndRestart', () => updater.installAndRestart());

  // Dialogs & Shell
  ipcMain.handle('dialog:pickDirectory', async (_e, defaultPath?: string) => {
    const res = await dialog.showOpenDialog({
      defaultPath,
      properties: ['openDirectory']
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });
  ipcMain.handle('dialog:pickExecutable', async () => {
    const res = await dialog.showOpenDialog({
      filters: [{ name: 'Executable', extensions: ['exe', 'cmd', 'bat'] }],
      properties: ['openFile']
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });
  ipcMain.handle('shell:openInExplorer', (_e, targetPath: string) => {
    if (fs.existsSync(targetPath)) {
      const st = fs.statSync(targetPath);
      if (st.isDirectory()) {
        void shell.openPath(targetPath);
      } else {
        shell.showItemInFolder(targetPath);
      }
    }
  });
  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    openExternalSafe(url);
  });
  ipcMain.handle('shell:openInAppBrowser', (_e, url: string) => {
    openInAppBrowser(url);
  });
  ipcMain.handle('window:setTitleBarTheme', (_e, resolved: 'dark' | 'light') => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      if (resolved === 'light') {
        mainWindow.setTitleBarOverlay({
          color: '#00000000',
          symbolColor: '#475569',
          height: 47
        });
      } else {
        mainWindow.setTitleBarOverlay({
          color: '#00000000',
          symbolColor: '#94a3b8',
          height: 47
        });
      }
    } catch {
      // ignore on platforms without titleBarOverlay
    }
  });
}

// Single Instance Lock
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId(APP_USER_MODEL_ID);
    await db.init();
    engine = new AgyEngine(db, broadcast);
    codexEngine = new CodexEngine(db, broadcast);
    engine.setCodexEngine(codexEngine);
    scheduler = new CronScheduler(db, engine);
    toolBridge = new ToolBridgeServer(db, engine, scheduler, broadcast);
    updater = new PortableUpdater(broadcast);
    notificationManager = new NotificationManager(
      () => mainWindow,
      (sessionId) => db.getSession(sessionId)?.seq ?? null,
      (sessionId) => {
        if (!mainWindow || mainWindow.isDestroyed()) createWindow();
        if (mainWindow?.isMinimized()) mainWindow.restore();
        mainWindow?.show();
        mainWindow?.focus();
        broadcast({ sessionId, type: 'focus_session', data: { sessionId } });
      }
    );
    engine.setNotifier((payload) => notificationManager.showForSession(payload));
    await toolBridge.start();
    engine.setToolEnvProvider((sid, seq) => toolBridge.getToolEnv(sid, seq));
    scheduler.start();

    registerVelkoFileProtocol();
    registerIpcHandlers();
    setupTray();
    createWindow();

    // 하루 1회 자동 CLI 업데이트 체크 (설정이 켜져 있고 유휴 상태일 때)
    const runDailyCliUpdateIfDue = async () => {
      const cfg = db.getConfig();
      if (!cfg.autoUpdateCli) return;
      const now = Date.now();
      if (cfg.lastCliUpdateAt && now - cfg.lastCliUpdateAt < 24 * 60 * 60 * 1000) return;
      const anyRunning = db.listSessions().some((s) => engine.getRunState(s.id) !== 'idle');
      if (anyRunning) return;

      db.updateConfig({ lastCliUpdateAt: now });
      const [agyEnv, cdxEnv] = await Promise.all([
        engine.checkEnvironment(),
        codexEngine.checkEnvironment()
      ]);
      if (agyEnv.installed) {
        await engine.runSubcommandText(['update']);
      }
      if (cdxEnv.installed && cdxEnv.npmAvailable) {
        await codexEngine.updateCodex();
      }
    };
    setTimeout(() => void runDailyCliUpdateIfDue(), 60_000);
    setInterval(() => void runDailyCliUpdateIfDue(), 60 * 60 * 1000);
  });

  app.on('before-quit', () => {
    isQuitting = true;
    captureAndPersistWindowBounds(true);
    notificationManager?.dismissAll();
    scheduler?.stop();
    toolBridge?.stop();
    engine?.stopAll();
    db.flushNow();
    updater?.installOnQuitIfPending();
  });

  app.on('window-all-closed', () => {
    if (isQuitting) app.quit();
  });
}
