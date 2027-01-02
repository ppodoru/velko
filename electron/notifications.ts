import { Notification, type BrowserWindow } from 'electron';

export interface SessionNotificationPayload {
  sessionId: string;
  title: string;
  body: string;
}

/**
 * Windows 데스크탑 알림(Toast) 수명 관리자:
 * - 현재 포커스된 창에서 보고 있는 세션에는 불필요한 알림을 띄우지 않음
 * - 같은 세션의 이전 알림은 새 알림 표시 시 자동 닫기(중복 누적 방지)
 * - 세션 선택·읽음 처리·창 포커스·메시지 전송·앱 종료 시 알림 자동 제거
 * - 알림 클릭 시 Velko 창을 앞으로 띄우고 해당 세션으로 전환
 */
export class NotificationManager {
  private activeSessionId: string | null = null;
  private bySession = new Map<string, Set<Notification>>();

  constructor(
    private getMainWindow: () => BrowserWindow | null,
    private onFocusSession: (sessionId: string) => void
  ) {}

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

    const win = this.getMainWindow();
    if (
      win &&
      !win.isDestroyed() &&
      win.isVisible() &&
      !win.isMinimized() &&
      win.isFocused() &&
      this.activeSessionId === payload.sessionId
    ) {
      return;
    }

    // 같은 세션의 기존 알림이 남아 있다면 먼저 닫아 알림 센터 누적 방지
    this.dismissForSession(payload.sessionId);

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

    const cleanup = () => {
      const current = this.bySession.get(payload.sessionId);
      if (!current) return;
      current.delete(notif);
      if (current.size === 0) {
        this.bySession.delete(payload.sessionId);
      }
    };

    notif.on('click', () => {
      this.dismissForSession(payload.sessionId);
      this.onFocusSession(payload.sessionId);
    });
    notif.on('close', cleanup);
    notif.on('failed', cleanup);

    notif.show();
  }

  dismissForSession(sessionId: string): void {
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

  dismissAll(): void {
    const allIds = [...this.bySession.keys()];
    for (const id of allIds) {
      this.dismissForSession(id);
    }
  }
}
