import { app } from 'electron';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface PortablePaths {
  rootDir: string;
  dataDir: string;
  dbPath: string;
  attachmentsDir: string;
  logsDir: string;
  configPath: string;
}

let cachedPaths: PortablePaths | null = null;

/**
 * 앱 데이터 저장 경로 계산:
 * - 설치된 앱: Windows 표준 사용자 데이터 폴더 (%APPDATA%\Velko\data)
 *   (앱 업데이트·재설치 시에도 대화 DB 및 첨부파일 유지)
 * - 개발 모드: 프로젝트 루트의 `data/` 사용
 */
export function getPortablePaths(): PortablePaths {
  if (cachedPaths) return cachedPaths;

  const isPackaged = app.isPackaged;
  const rootDir = isPackaged
    ? app.getPath('userData')
    : process.cwd();

  const dataDir = path.join(rootDir, 'data');
  const attachmentsDir = path.join(dataDir, 'attachments');
  const logsDir = path.join(dataDir, 'logs');

  for (const dir of [dataDir, attachmentsDir, logsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  cachedPaths = {
    rootDir,
    dataDir,
    dbPath: path.join(dataDir, 'velko.db'),
    attachmentsDir,
    logsDir,
    configPath: path.join(dataDir, 'config.json')
  };
  return cachedPaths;
}

export function getSqlWasmPath(): string {
  if (app.isPackaged) {
    const resPath = path.join(process.resourcesPath, 'sql-wasm.wasm');
    if (fs.existsSync(resPath)) return resPath;
  }
  const localBuilt = path.join(__dirname, 'sql-wasm.wasm');
  if (fs.existsSync(localBuilt)) return localBuilt;
  return path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
}

/**
 * Windows 환경에서 agy.exe 실행 파일 자동 탐색
 */
export function findAgyExecutable(customPath?: string | null): string | null {
  const candidates: string[] = [];

  if (customPath && customPath.trim()) {
    candidates.push(customPath.trim());
  }

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  candidates.push(
    path.join(localAppData, 'agy', 'bin', 'agy.exe'),
    path.join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy.exe'),
    path.join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy.cmd'),
    path.join(os.homedir(), '.local', 'bin', 'agy.exe')
  );

  // PATH 탐색
  const envPath = process.env.PATH || '';
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    candidates.push(path.join(dir, 'agy.exe'));
    candidates.push(path.join(dir, 'agy.cmd'));
  }

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore permission/path errors
    }
  }
  return null;
}

/**
 * Windows 환경에서 codex 실행 파일(.cmd / .exe) 자동 탐색
 */
export function findCodexExecutable(customPath?: string | null): string | null {
  const candidates: string[] = [];

  if (customPath && customPath.trim() && !/codex\.cmd$/i.test(customPath.trim())) {
    candidates.push(customPath.trim());
  }

  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

  // 1순위: npm 패키지 내 네이티브 codex.exe (cmd.exe 없이 실행되어 콘솔 창 깜빡임 방지)
  candidates.push(
    path.join(
      appData,
      'npm',
      'node_modules',
      '@openai',
      'codex',
      'node_modules',
      '@openai',
      'codex-win32-x64',
      'vendor',
      'x86_64-pc-windows-msvc',
      'bin',
      'codex.exe'
    ),
    path.join(
      appData,
      'npm',
      'node_modules',
      '@openai',
      'codex',
      'node_modules',
      '@openai',
      'codex-win32-arm64',
      'vendor',
      'aarch64-pc-windows-msvc',
      'bin',
      'codex.exe'
    ),
    path.join(appData, 'npm', 'codex.exe'),
    path.join(localAppData, 'codex', 'bin', 'codex.exe'),
    path.join(os.homedir(), '.local', 'bin', 'codex.exe'),
    path.join(appData, 'npm', 'codex.cmd')
  );

  const envPath = process.env.PATH || '';
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    candidates.push(path.join(dir, 'codex.exe'));
    candidates.push(path.join(dir, 'codex.cmd'));
  }

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export function getVelkoExecPath(): string | null {
  if (process.platform !== 'win32') return null;
  if (app.isPackaged) {
    const resPath = path.join(process.resourcesPath, 'velko-exec.exe');
    if (fs.existsSync(resPath)) return resPath;
  }
  const devPath = path.join(process.cwd(), 'assets', 'velko-exec.exe');
  if (fs.existsSync(devPath)) return devPath;
  return null;
}

/**
 * Windows에서 GUI 앱이 콘솔 CLI를 띄울 때 손자 프로세스까지 숨김 콘솔을 상속받도록
 * velko-exec.exe (CREATE_NEW_CONSOLE + SW_HIDE + JobObject)를 통해 실행한다.
 */
export function spawnHidden(bin: string, args: string[], options: SpawnOptions = {}): ChildProcess {
  if (process.platform === 'win32' && !options.shell) {
    const wrapper = getVelkoExecPath();
    if (wrapper) {
      return spawn(wrapper, [bin, ...args], {
        ...options,
        shell: false,
        windowsHide: true
      });
    }
  }
  return spawn(bin, args, {
    ...options,
    windowsHide: true
  });
}

export function getDefaultWorkspaceDir(): string {
  const home = os.homedir();
  const docs = path.join(home, 'Documents');
  const base = fs.existsSync(docs) ? docs : home;
  const workspaceRoot = path.join(base, 'velko');
  const defaultProjectDir = path.join(workspaceRoot, 'project');

  try {
    fs.mkdirSync(defaultProjectDir, { recursive: true });
    return defaultProjectDir;
  } catch {
    return base;
  }
}
