import { Notification, type BrowserWindow } from 'electron';
import { spawnHidden } from './paths';

export const APP_USER_MODEL_ID = 'com.velko.app';

export interface SessionNotificationPayload {
  sessionId: string;
  sessionSeq?: number | null;
  title: string;
  body: string;
}

/**
 * Windows 데스크탑 알림(Toast) + 알림 센터(Action Center) 수명 관리자:
 * - Electron의 `notification.close()`는 화면 위 활성 팝업만 닫고
 *   이미 Windows 알림 센터 히스토리로 넘어간 알림은 지우지 못하므로,
 *   Windows WinRT `ToastNotificationManager.History`를 함께 호출해 확실히 제거한다.
 * - 알림이 실제로 존재하는 세션 번호(`actionCenterSeqs`)만 추적해
 *   알림이 없는 일반 세션 전환 시에는 PowerShell을 호출하지 않는다.
 */
export class NotificationManager {
  private activeSessionId: string | null = null;
  private bySession = new Map<string, Set<Notification>>();
  private actionCenterSeqs = new Set<number>();
  private seqChains = new Map<number, Promise<void>>();

  constructor(
    private getMainWindow: () => BrowserWindow | null,
    private getSessionSeq: (sessionId: string) => number | null,
    private onFocusSession: (sessionId: string) => void
  ) {
    // 앱 시작 시 이전에 Windows 알림 센터에 남아 있던 Velko 알림의 세션 번호를 스캔해 추적
    void this.syncExistingActionCenterSeqs();
  }

  private runPs(command: string, captureStdout = false): Promise<string> {
    if (process.platform !== 'win32') return Promise.resolve('');
    return new Promise((resolve) => {
      const proc = spawnHidden(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
        { stdio: ['ignore', captureStdout ? 'pipe' : 'ignore', 'ignore'] }
      );
      let out = '';
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        resolve(out);
      }, 6000);

      if (captureStdout) {
        proc.stdout?.on('data', (chunk) => {
          out += chunk.toString('utf8');
        });
      }
      proc.on('error', () => {
        clearTimeout(timer);
        resolve(out);
      });
      proc.on('close', () => {
        clearTimeout(timer);
        resolve(out);
      });
    });
  }

  private async syncExistingActionCenterSeqs(): Promise<void> {
    if (process.platform !== 'win32') return;
    const cmd = [
      '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
      `$h = [Windows.UI.Notifications.ToastNotificationManager]::History`,
      `foreach ($t in @($h.GetHistory('${APP_USER_MODEL_ID}'))) {`,
      `  $xml = $t.Content.GetXml()`,
      `  if ($xml -match '<text id="1">[^<]*#(\\d+)(?:\\s|<)') { Write-Output $Matches[1] }`,
      `}`
    ].join('; ');

    const stdout = await this.runPs(cmd, true);
    for (const line of stdout.split(/\r?\n/)) {
      const seq = Number.parseInt(line.trim(), 10);
      if (Number.isFinite(seq) && seq > 0) {
        this.actionCenterSeqs.add(seq);
      }
    }

    if (this.activeSessionId && this.isWindowViewingSession(this.activeSessionId)) {
      const activeSeq = this.getSessionSeq(this.activeSessionId);
      if (activeSeq && this.actionCenterSeqs.has(activeSeq)) {
        this.dismissForSession(this.activeSessionId, activeSeq);
      }
    }
  }

  private enqueueSeqOp(seq: number, op: () => Promise<void>): Promise<void> {
    const prev = this.seqChains.get(seq) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(op)
      .finally(() => {
        if (this.seqChains.get(seq) === next) {
          this.seqChains.delete(seq);
        }
      });
    this.seqChains.set(seq, next);
    return next;
  }

  private async removeActionCenterForSeq(seq: number): Promise<void> {
    if (process.platform !== 'win32' || !Number.isFinite(seq) || seq <= 0) return;
    const cmd = [
      '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
      `$h = [Windows.UI.Notifications.ToastNotificationManager]::History`,
      `foreach ($t in @($h.GetHistory('${APP_USER_MODEL_ID}'))) {`,
      `  if ($t.Content.GetXml() -match '<text id="1">[^<]*#${seq}(?:\\s|<)') {`,
      `    $h.Remove($t.Tag, $t.Group, '${APP_USER_MODEL_ID}')`,
      `  }`,
      `}`
    ].join('; ');
    await this.runPs(cmd, false);
  }

  private isWindowViewingSession(sessionId: string): boolean {
    const win = this.getMainWindow();
    return Boolean(
      win &&
        !win.isDestroyed() &&
        win.isVisible() &&
        !win.isMinimized() &&
        win.isFocused() &&
        this.activeSessionId === sessionId
    );
  }

  setActiveSession(sessionId: string | null): void {
    this.activeSessionId = sessionId;
    if (sessionId) {
      const win = this.getMainWindow();
      if (win && !win.isDestroyed() && win.isFocused()) {
        this.dismissForSession(sessionId);
      }
    }
  }

  onWindowFocus(): void {
    if (this.activeSessionId) {
      this.dismissForSession(this.activeSessionId);
    }
  }

  showForSession(payload: SessionNotificationPayload): void {
    if (!Notification.isSupported()) return;
    if (this.isWindowViewingSession(payload.sessionId)) return;

    const seq = payload.sessionSeq ?? this.getSessionSeq(payload.sessionId);

    const displayNow = () => {
      // 이전 히스토리 정리를 기다리는 동안 사용자가 이미 창으로 돌아왔다면 표시 생략
      if (this.isWindowViewingSession(payload.sessionId)) return;

      this.closeLivePopups(payload.sessionId);

      const notif = new Notification({
        title: payload.title,
        body: payload.body
      });

      let set = this.bySession.get(payload.sessionId);
      if (!set) {
        set = new Set();
        this.bySession.set(payload.sessionId, set);
      }
      set.add(notif);
      if (seq && seq > 0) {
        this.actionCenterSeqs.add(seq);
      }

      const cleanup = () => {
        const current = this.bySession.get(payload.sessionId);
        if (!current) return;
        current.delete(notif);
        if (current.size === 0) {
          this.bySession.delete(payload.sessionId);
        }
      };

      notif.on('click', () => {
        this.dismissForSession(payload.sessionId, seq);
        this.onFocusSession(payload.sessionId);
      });
      notif.on('close', cleanup);
      notif.on('failed', cleanup);

      notif.show();
    };

    // 같은 세션의 기존 알림이 알림 센터에 남아 있으면 먼저 제거한 뒤 새 알림을 표시(레이스 방지)
    if (seq && seq > 0 && this.actionCenterSeqs.has(seq)) {
      void this.enqueueSeqOp(seq, async () => {
        this.closeLivePopups(payload.sessionId);
        await this.removeActionCenterForSeq(seq);
        this.actionCenterSeqs.delete(seq);
        displayNow();
      });
    } else if (seq && seq > 0) {
      void this.enqueueSeqOp(seq, async () => {
        displayNow();
      });
    } else {
      displayNow();
    }
  }

  private closeLivePopups(sessionId: string): void {
    const set = this.bySession.get(sessionId);
    if (!set) return;
    this.bySession.delete(sessionId);
    for (const notif of set) {
      try {
        notif.close();
      } catch {
        // ignore
      }
    }
  }

  dismissForSession(sessionId: string, seqOverride?: number | null): void {
    this.closeLivePopups(sessionId);
    const seq = seqOverride ?? this.getSessionSeq(sessionId);
    if (seq && seq > 0 && this.actionCenterSeqs.has(seq)) {
      this.actionCenterSeqs.delete(seq);
      void this.enqueueSeqOp(seq, async () => {
        await this.removeActionCenterForSeq(seq);
      });
    }
  }

  dismissAll(): void {
    const allIds = [...this.bySession.keys()];
    for (const id of allIds) {
      this.closeLivePopups(id);
    }
    this.actionCenterSeqs.clear();
    if (process.platform === 'win32') {
      const cmd = [
        '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
        `[Windows.UI.Notifications.ToastNotificationManager]::History.Clear('${APP_USER_MODEL_ID}')`
      ].join('; ');
      void this.runPs(cmd, false);
    }
  }
}
