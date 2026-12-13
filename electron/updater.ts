import { app } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StreamEventPayload, UpdateCheckResult } from '../shared/types';

const GITHUB_OWNER = 'ppodoru';
const GITHUB_REPO = 'velko';
const RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

function parseSemver(v: string): [number, number, number] {
  const cleaned = v.replace(/^v/i, '').split('-')[0];
  const parts = cleaned.split('.').map((n) => Number.parseInt(n, 10) || 0);
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function isNewerVersion(latest: string, current: string): boolean {
  const [la, lb, lc] = parseSemver(latest);
  const [ca, cb, cc] = parseSemver(current);
  if (la !== ca) return la > ca;
  if (lb !== cb) return lb > cb;
  return lc > cc;
}

export class PortableUpdater {
  private downloading = false;
  private pendingInstallerPath: string | null = null;
  private installTriggered = false;

  constructor(private emit: (payload: StreamEventPayload) => void) {}

  getCurrentVersion(): string {
    return app.getVersion();
  }

  async checkForUpdates(): Promise<UpdateCheckResult> {
    const currentVersion = this.getCurrentVersion();
    try {
      const res = await fetch(RELEASES_API, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Velko/${currentVersion}`
        }
      });
      if (!res.ok) {
        return {
          currentVersion,
          latestVersion: null,
          hasUpdate: false,
          downloadUrl: null,
          releaseUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
          releaseNotes: '',
          isPackaged: app.isPackaged,
          error: res.status === 404 ? '아직 등록된 릴리즈가 없습니다.' : `GitHub API 오류 (${res.status})`
        };
      }

      const data = (await res.json()) as {
        tag_name?: string;
        html_url?: string;
        body?: string;
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };

      const latestTag = (data.tag_name || '').trim();
      const latestVersion = latestTag.replace(/^v/i, '') || null;

      // 버전이 포함된 NSIS 설치 파일 우선, 없으면 일반 .exe / .zip fallback
      const installerAsset =
        (data.assets || []).find((a) => typeof a.name === 'string' && /^Velko-Setup-v.*\.exe$/i.test(a.name)) ||
        (data.assets || []).find((a) => typeof a.name === 'string' && /\.exe$/i.test(a.name)) ||
        (data.assets || []).find((a) => typeof a.name === 'string' && /\.zip$/i.test(a.name));

      const hasUpdate = Boolean(latestVersion && isNewerVersion(latestVersion, currentVersion));

      return {
        currentVersion,
        latestVersion,
        hasUpdate,
        downloadUrl: installerAsset?.browser_download_url || null,
        releaseUrl: data.html_url || `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
        releaseNotes: (data.body || '').slice(0, 2000),
        isPackaged: app.isPackaged
      };
    } catch (err) {
      return {
        currentVersion,
        latestVersion: null,
        hasUpdate: false,
        downloadUrl: null,
        releaseUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
        releaseNotes: '',
        isPackaged: app.isPackaged,
        error: (err as Error).message
      };
    }
  }

  async downloadAndApplyUpdate(downloadUrl: string): Promise<{ ok: boolean; error?: string }> {
    if (!app.isPackaged) {
      return {
        ok: false,
        error: '개발 모드에서는 자동 설치를 건너뜁니다. 설치된 Velko 앱에서 사용하세요.'
      };
    }
    if (this.downloading) {
      return { ok: false, error: '이미 업데이트 다운로드가 진행 중입니다.' };
    }

    this.downloading = true;
    this.pendingInstallerPath = null;
    this.installTriggered = false;
    const emitProgress = (stage: string, percent: number, ready = false) => {
      this.emit({
        sessionId: '__updater__',
        type: 'update_progress',
        data: { stage, percent, ready }
      });
    };

    try {
      const tempDir = path.join(os.tmpdir(), 'velko-updater');
      fs.mkdirSync(tempDir, { recursive: true });
      const fileName = decodeURIComponent(downloadUrl.split('/').pop() || 'Velko-Setup.exe');
      const installerPath = path.join(tempDir, fileName);

      emitProgress('새 버전 설치 파일 다운로드 중...', 5);

      const res = await fetch(downloadUrl, {
        headers: { 'User-Agent': `Velko/${this.getCurrentVersion()}` }
      });
      if (!res.ok || !res.body) {
        throw new Error(`다운로드 실패 (HTTP ${res.status})`);
      }

      const totalBytes = Number(res.headers.get('content-length') || 0);
      let received = 0;
      const chunks: Buffer[] = [];
      const reader = res.body.getReader();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(Buffer.from(value));
          received += value.length;
          if (totalBytes > 0) {
            const pct = Math.min(95, Math.round((received / totalBytes) * 90) + 5);
            emitProgress(`다운로드 중... (${Math.round(received / (1024 * 1024))} MB)`, pct);
          }
        }
      }

      fs.writeFileSync(installerPath, Buffer.concat(chunks));
      this.pendingInstallerPath = installerPath;
      emitProgress('업데이트 준비 완료 — 재시작하거나 앱을 종료하면 적용됩니다.', 100, true);

      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    } finally {
      this.downloading = false;
    }
  }

  installAndRestart(): { ok: boolean; error?: string } {
    if (!this.pendingInstallerPath || !fs.existsSync(this.pendingInstallerPath)) {
      return { ok: false, error: '다운로드된 업데이트 파일이 없습니다. 먼저 업데이트를 다운로드하세요.' };
    }
    if (this.installTriggered) return { ok: true };
    try {
      this.installTriggered = true;
      // 설치 마법사 없이 무음(/S)으로 기존 경로에 덮어쓴 뒤 자동 재실행(--force-run)
      const child = spawn(this.pendingInstallerPath, ['--updated', '/S', '--force-run'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();

      setTimeout(() => {
        app.quit();
      }, 300);

      return { ok: true };
    } catch (err) {
      this.installTriggered = false;
      return { ok: false, error: (err as Error).message };
    }
  }

  /**
   * 다운로드가 완료된 상태에서 사용자가 재시작 버튼 없이 그냥 앱을 종료할 때
   * 재실행(--force-run) 없이 무음 업데이트(/S)만 백그라운드로 적용한다.
   */
  installOnQuitIfPending(): void {
    if (this.installTriggered) return;
    if (!this.pendingInstallerPath || !fs.existsSync(this.pendingInstallerPath)) return;
    try {
      this.installTriggered = true;
      const child = spawn(this.pendingInstallerPath, ['--updated', '/S'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
    } catch {
      this.installTriggered = false;
    }
  }
}
