<script lang="ts">
  import { onMount } from 'svelte';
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
    GitStatusInfo,
    QueuedPrompt,
    SearchHit,
    Session,
    StreamEventPayload,
    UpdateCheckResult
  } from '@shared/types';
  import OnboardingWizard from './lib/components/OnboardingWizard.svelte';
  import Sidebar from './lib/components/Sidebar.svelte';
  import ChatView from './lib/components/ChatView.svelte';
  import FileBrowserModal from './lib/components/FileBrowserModal.svelte';
  import GitModal from './lib/components/GitModal.svelte';
  import SettingsModal from './lib/components/SettingsModal.svelte';
  import ShortcutsModal from './lib/components/ShortcutsModal.svelte';
  import UsageModal from './lib/components/UsageModal.svelte';

  let loading = $state(true);
  let env = $state<AgyEnvironmentStatus | null>(null);
  let codexEnv = $state<CodexEnvironmentStatus | null>(null);
  let config = $state<AppConfig | null>(null);
  let forceOnboarding = $state(false);
  let installLog = $state('');
  let loginLog = $state('');
  let codexLog = $state('');

  let sessions = $state<Session[]>([]);
  let categories = $state<Category[]>([]);
  let activeSessionId = $state<string | null>(null);
  let messages = $state<ChatMessage[]>([]);
  let queue = $state<QueuedPrompt[]>([]);
  let models = $state<AgyModelInfo[]>([]);
  let codexModels = $state<AgyModelInfo[]>([]);
  let agyUsage = $state<AgyUsageItem[]>([]);
  let codexUsage = $state<AgyUsageItem[]>([]);
  let lastUsageFetchAt = 0;
  let gitStatus = $state<GitStatusInfo | null>(null);

  const DEFAULT_SIDEBAR_WIDTH = 288;
  const MIN_SIDEBAR_WIDTH = 220;
  const MAX_SIDEBAR_WIDTH = 520;

  function loadStoredSidebarVisible(): boolean {
    try {
      const v = localStorage.getItem('velko.sidebarVisible');
      return v === null ? true : v === '1';
    } catch {
      return true;
    }
  }

  function loadStoredSidebarWidth(): number {
    try {
      const raw = Number(localStorage.getItem('velko.sidebarWidth'));
      if (Number.isFinite(raw) && raw >= MIN_SIDEBAR_WIDTH && raw <= MAX_SIDEBAR_WIDTH) return raw;
    } catch {
      // ignore
    }
    return DEFAULT_SIDEBAR_WIDTH;
  }

  let sidebarVisible = $state(loadStoredSidebarVisible());
  let sidebarWidth = $state(loadStoredSidebarWidth());
  let resizingSidebar = $state(false);
  let sidebarRef = $state<{ focusSearch: () => void } | null>(null);
  let chatViewRef = $state<{
    focusInput: () => void;
    isInputEmpty: () => boolean;
    scrollByLine: (dir: -1 | 1) => void;
    scrollByPage: (dir: -1 | 1) => void;
    scrollToTop: () => void;
    scrollToBottom: () => void;
  } | null>(null);

  function setSidebarVisible(next: boolean) {
    sidebarVisible = next;
    try {
      localStorage.setItem('velko.sidebarVisible', next ? '1' : '0');
    } catch {
      // ignore
    }
  }

  function startSidebarResize(e: PointerEvent) {
    e.preventDefault();
    resizingSidebar = true;
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, startW + (ev.clientX - startX)));
      sidebarWidth = Math.round(next);
    };
    const onUp = () => {
      resizingSidebar = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        localStorage.setItem('velko.sidebarWidth', String(sidebarWidth));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function resetSidebarWidth() {
    sidebarWidth = DEFAULT_SIDEBAR_WIDTH;
    try {
      localStorage.setItem('velko.sidebarWidth', String(DEFAULT_SIDEBAR_WIDTH));
    } catch {
      // ignore
    }
  }
  let recentCwds = $state<string[]>(loadStoredRecentCwds());

  function normalizeCwdKey(p: string): string {
    return p.trim().replace(/[\\/]+$/, '').toLowerCase();
  }

  function loadStoredRecentCwds(): string[] {
    try {
      const raw = localStorage.getItem('velko.recentCwds');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 12) : [];
    } catch {
      return [];
    }
  }

  function saveStoredRecentCwds(list: string[]) {
    try {
      localStorage.setItem('velko.recentCwds', JSON.stringify(list.slice(0, 12)));
    } catch {
      // ignore
    }
  }

  function recordRecentCwd(dir: string) {
    const clean = dir.trim();
    if (!clean) return;
    const key = normalizeCwdKey(clean);
    const next = [clean, ...recentCwds.filter((p) => normalizeCwdKey(p) !== key)].slice(0, 12);
    recentCwds = next;
    saveStoredRecentCwds(next);
  }

  function removeRecentCwd(dir: string) {
    const key = normalizeCwdKey(dir);
    const next = recentCwds.filter((p) => normalizeCwdKey(p) !== key);
    recentCwds = next;
    saveStoredRecentCwds(next);
  }

  let searchQuery = $state('');
  let searchHits = $state<Map<string, SearchHit> | null>(null);

  // Modals
  let showFilesModal = $state(false);
  let fileModalTargetDir = $state<string | null>(null);
  let fileModalTargetFile = $state<string | null>(null);
  let showGitModal = $state(false);
  let showUsageModal = $state(false);
  let showShortcutsModal = $state(false);
  let settingsTab = $state<'session' | 'cron' | 'velko' | 'agents' | null>(null);
  let updateInfo = $state<UpdateCheckResult | null>(null);
  let updateDismissed = $state(false);
  let updateProgress = $state<{ stage: string; percent: number; ready?: boolean } | null>(null);
  let highlightTarget = $state<{
    sessionId: string;
    messageId?: string;
    hintText?: string;
    searchTerm?: string;
    token: number;
  } | null>(null);

  // Trash Undo / Permanent Delete Toast (8초 유지)
  let trashToast = $state<{ session: Session } | null>(null);
  let trashToastTimer: ReturnType<typeof setTimeout> | null = null;
  let confirmPermDeleteSession = $state<Session | null>(null);

  function clearTrashToastTimer() {
    if (trashToastTimer) {
      clearTimeout(trashToastTimer);
      trashToastTimer = null;
    }
  }

  function showTrashToast(s: Session) {
    clearTrashToastTimer();
    trashToast = { session: s };
    trashToastTimer = setTimeout(() => {
      if (!confirmPermDeleteSession) {
        trashToast = null;
      }
      trashToastTimer = null;
    }, 8000);
  }

  function dismissTrashToast() {
    clearTrashToastTimer();
    trashToast = null;
  }

  function openFileBrowser(filePath: string | null = null) {
    if (!activeSession) return;
    if (filePath) {
      const cleaned = filePath.replace(/[\\/]+$/, '');
      const idx = Math.max(cleaned.lastIndexOf('\\'), cleaned.lastIndexOf('/'));
      fileModalTargetDir = idx > 0 ? cleaned.slice(0, idx) + (idx <= 2 ? '\\' : '') : activeSession.cwd;
      fileModalTargetFile = filePath;
    } else {
      fileModalTargetDir = activeSession.cwd;
      fileModalTargetFile = null;
    }
    showFilesModal = true;
  }

  const activeSession = $derived(sessions.find((s) => s.id === activeSessionId) ?? null);
  const anyAgentReady = $derived(
    Boolean((env?.installed && env?.loggedIn) || (codexEnv?.installed && codexEnv?.loggedIn))
  );
  const showOnboarding = $derived(
    !env || !anyAgentReady || forceOnboarding || !config?.onboardingCompleted
  );

  async function refreshEnv() {
    const [e, c, ce] = await Promise.all([
      window.velko.checkEnvironment(),
      window.velko.getConfig(),
      window.velko.checkCodexEnvironment()
    ]);
    env = e;
    config = c;
    codexEnv = ce;
  }

  async function refreshCodex() {
    codexEnv = await window.velko.checkCodexEnvironment();
    codexModels = await window.velko.listCodexModels();
    codexUsage = await window.velko.getCodexUsage();
  }

  async function loadWorkspaceData() {
    const [sessList, catList] = await Promise.all([
      window.velko.listSessions(),
      window.velko.listCategories()
    ]);
    sessions = sessList;
    categories = catList;

    const firstValid = sessions.find((s) => !s.archived && !s.trashedAt);
    if (firstValid) {
      await selectSession(firstValid.id);
    } else {
      activeSessionId = null;
      messages = [];
      queue = [];
      gitStatus = null;
    }

    // 백그라운드 모델/사용량/Codex 상태 로드
    void window.velko.listModels().then((m) => (models = m));
    void window.velko.getUsage().then((u) => (agyUsage = u));
    void refreshCodex();
  }

  async function selectSession(id: string) {
    activeSessionId = id;
    const [msgs, q] = await Promise.all([
      window.velko.listMessages(id),
      window.velko.getQueue(id)
    ]);
    messages = msgs;
    queue = q;

    const target = sessions.find((s) => s.id === id);
    if (target) {
      if (target.unread) {
        const updated = await window.velko.updateSession(id, { unread: false });
        if (updated) patchSessionInList(updated);
      }
      gitStatus = await window.velko.getGitStatus(target.cwd);
    }
  }

  function patchSessionInList(updated: Session) {
    const idx = sessions.findIndex((s) => s.id === updated.id);
    if (idx >= 0) {
      sessions = [...sessions.slice(0, idx), updated, ...sessions.slice(idx + 1)];
    } else {
      sessions = [updated, ...sessions];
    }
    sessions = [...sessions].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.lastActiveAt - a.lastActiveAt;
    });
  }

  function handleStreamEvent(ev: StreamEventPayload) {
    if (ev.type === 'update_progress') {
      updateProgress = ev.data as { stage: string; percent: number; ready?: boolean };
      if (updateProgress.ready) updateDismissed = false;
      return;
    }

    if (ev.type === 'login_log') {
      const data = ev.data as { channel: 'install' | 'login' | 'codex_install' | 'codex_login'; text: string };
      if (data.channel === 'install') installLog += data.text;
      else if (data.channel === 'login') loginLog += data.text;
      else codexLog += data.text;
      return;
    }

    if (ev.type === 'run_state') {
      const { runState } = ev.data as { runState: Session['runState'] };
      sessions = sessions.map((s) => (s.id === ev.sessionId ? { ...s, runState } : s));
      return;
    }

    if (ev.type === 'focus_session') {
      const targetId = (ev.data as { sessionId?: string })?.sessionId || ev.sessionId;
      if (targetId && sessions.some((s) => s.id === targetId && !s.trashedAt)) {
        void selectSession(targetId);
      }
      return;
    }

    if (ev.type === 'session_updated') {
      const updated = ev.data as Session;
      if (updated.id === activeSessionId && updated.unread && document.hasFocus()) {
        updated.unread = false;
        void window.velko.updateSession(updated.id, { unread: false });
      }
      patchSessionInList(updated);
      return;
    }

    if (ev.sessionId !== activeSessionId) return;

    if (ev.type === 'message_added') {
      const msg = ev.data as ChatMessage;
      if (!messages.some((m) => m.id === msg.id)) {
        messages = [...messages, msg];
      }
    } else if (ev.type === 'assistant_delta') {
      const { messageId, content, blocks } = ev.data as {
        messageId: string;
        content: string;
        blocks: ChatMessage['blocks'];
      };
      messages = messages.map((m) =>
        m.id === messageId ? { ...m, content, blocks } : m
      );
    } else if (ev.type === 'assistant_done') {
      const { messageId, content, blocks, usage } = ev.data as {
        messageId: string;
        content: string;
        blocks: ChatMessage['blocks'];
        usage: ChatMessage['usage'];
      };
      messages = messages.map((m) =>
        m.id === messageId ? { ...m, content, blocks, usage } : m
      );
      if (activeSession) {
        void window.velko.getGitStatus(activeSession.cwd).then((g) => (gitStatus = g));
      }
      if (Date.now() - lastUsageFetchAt > 60_000) {
        lastUsageFetchAt = Date.now();
        void window.velko.getUsage().then((u) => (agyUsage = u));
      }
      void window.velko.getCodexUsage().then((u) => (codexUsage = u));
    } else if (ev.type === 'queue_updated') {
      queue = ev.data as QueuedPrompt[];
    } else if (ev.type === 'error') {
      const { message } = ev.data as { message: string };
      alert(message);
    }
  }

  async function handleCompleteOnboarding(defaultCwd: string) {
    config = await window.velko.updateConfig({
      defaultCwd,
      onboardingCompleted: true
    });
    forceOnboarding = false;
    await loadWorkspaceData();
  }

  async function handleNewSession(categoryId: string | null = null, agent?: AgentType) {
    const created = await window.velko.createSession({ categoryId, agent });
    patchSessionInList(created);
    await selectSession(created.id);
  }

  async function handleSearchChange(q: string) {
    searchQuery = q;
    if (!q.trim()) {
      searchHits = null;
      return;
    }
    const hits = await window.velko.searchSessions(q);
    if (searchQuery !== q) return;
    const map = new Map<string, SearchHit>();
    for (const h of hits) map.set(h.sessionId, h);
    searchHits = map;
  }

  async function handleSetCwd(dir: string) {
    if (!activeSession || !dir.trim()) return;
    const clean = dir.trim();
    const updated = await window.velko.updateSession(activeSession.id, { cwd: clean });
    if (updated) {
      patchSessionInList(updated);
      gitStatus = await window.velko.getGitStatus(clean);
      recordRecentCwd(clean);
    }
  }

  async function handleChangeCwd() {
    if (!activeSession) return;
    const dir = await window.velko.pickDirectory(activeSession.cwd);
    if (!dir) return;
    await handleSetCwd(dir);
  }

  async function handleTrashActiveSession(s: Session) {
    const activeList = sessions.filter((x) => !x.archived && !x.trashedAt);
    const curIdx = activeList.findIndex((x) => x.id === s.id);
    const isEmptySession =
      s.id === activeSessionId
        ? messages.length === 0
        : (await window.velko.listMessages(s.id)).length === 0;

    if (isEmptySession) {
      await window.velko.permanentDeleteSession(s.id);
      sessions = sessions.filter((x) => x.id !== s.id);
      if (trashToast?.session.id === s.id) dismissTrashToast();
    } else {
      const u = await window.velko.updateSession(s.id, { trashedAt: Date.now() });
      if (u) patchSessionInList(u);
      showTrashToast(u || s);
    }

    if (activeSessionId === s.id) {
      const remaining = sessions.filter((x) => !x.archived && !x.trashedAt);
      const next = remaining[curIdx] || remaining[curIdx - 1] || null;
      if (next) {
        await selectSession(next.id);
      } else {
        activeSessionId = null;
        messages = [];
        queue = [];
        gitStatus = null;
      }
    }
  }

  function navigateAdjacentSession(delta: -1 | 1) {
    const list = sessions.filter((x) => !x.archived && !x.trashedAt);
    if (list.length === 0) return;
    const idx = list.findIndex((x) => x.id === activeSessionId);
    const nextIdx = idx === -1 ? 0 : (idx + delta + list.length) % list.length;
    void selectSession(list[nextIdx].id);
  }

  function handleGlobalKeydown(e: KeyboardEvent) {
    const activeEl = document.activeElement as HTMLElement | null;
    const tag = activeEl?.tagName?.toUpperCase() || '';
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(activeEl?.isContentEditable);
    const isChatTextarea = tag === 'TEXTAREA' && Boolean(activeEl?.closest('[role="main"]'));
    const anyModalOpen =
      showFilesModal ||
      showGitModal ||
      showUsageModal ||
      showShortcutsModal ||
      settingsTab !== null ||
      confirmPermDeleteSession !== null;
    const mod = e.ctrlKey || e.metaKey;

    if (e.key === 'Escape') {
      if (anyModalOpen) {
        showFilesModal = false;
        showGitModal = false;
        showUsageModal = false;
        showShortcutsModal = false;
        settingsTab = null;
        confirmPermDeleteSession = null;
        return;
      }
      if (isTyping && activeEl) {
        activeEl.blur();
      }
      return;
    }

    // Ctrl/Cmd 조합 단축키 (입력 중에도 동작)
    if (mod && !e.altKey) {
      const low = e.key.toLowerCase();
      if (e.key === '/' || (e.shiftKey && e.key === '?')) {
        e.preventDefault();
        showShortcutsModal = !showShortcutsModal;
        return;
      }
      if (low === 'k' && !e.shiftKey) {
        e.preventDefault();
        setSidebarVisible(true);
        queueMicrotask(() => sidebarRef?.focusSearch());
        return;
      }
      if (low === 'n' && !e.shiftKey) {
        e.preventDefault();
        void handleNewSession(null);
        return;
      }
      if (low === 'b' && !e.shiftKey) {
        e.preventDefault();
        setSidebarVisible(!sidebarVisible);
        return;
      }
      if (e.key === ',' && !e.shiftKey) {
        e.preventDefault();
        settingsTab = activeSession ? 'session' : 'velko';
        return;
      }
      if (e.key === '.' && !e.shiftKey && !anyModalOpen && activeSession && messages.length === 0) {
        e.preventDefault();
        void handleChangeCwd();
        return;
      }
      if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !anyModalOpen) {
        e.preventDefault();
        navigateAdjacentSession(e.key === 'ArrowUp' ? -1 : 1);
        return;
      }
      if (e.code === 'Space' && !e.shiftKey && !anyModalOpen) {
        e.preventDefault();
        chatViewRef?.focusInput();
        return;
      }
      if (e.shiftKey && low === 's' && !anyModalOpen && activeSession) {
        e.preventDefault();
        void window.velko.stopSession(activeSession.id);
        return;
      }
      if (!isTyping && !anyModalOpen && (e.key === 'Delete' || e.key === 'Backspace') && activeSession) {
        e.preventDefault();
        void handleTrashActiveSession(activeSession);
        return;
      }
    }

    if (anyModalOpen) return;

    // Alt + ↑/↓ : 항상 한 줄 스크롤
    if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      chatViewRef?.scrollByLine(e.key === 'ArrowUp' ? -1 : 1);
      return;
    }

    // PageUp / PageDown / Home / End : 입력창이 비어있거나 포커스 없을 때 스크롤
    if (!mod && !e.altKey && (e.key === 'PageUp' || e.key === 'PageDown' || e.key === 'Home' || e.key === 'End')) {
      const allowScroll = !isTyping || (isChatTextarea && Boolean(chatViewRef?.isInputEmpty()));
      if (allowScroll && chatViewRef) {
        e.preventDefault();
        if (e.key === 'PageUp') chatViewRef.scrollByPage(-1);
        else if (e.key === 'PageDown') chatViewRef.scrollByPage(1);
        else if (e.key === 'Home') chatViewRef.scrollToTop();
        else if (e.key === 'End') chatViewRef.scrollToBottom();
        return;
      }
    }

    // 이하 단축키는 입력창 밖에서만 동작
    if (isTyping || mod || e.altKey) return;

    if (e.key === '?' || e.key.toLowerCase() === 'h') {
      e.preventDefault();
      showShortcutsModal = true;
    } else if (e.key.toLowerCase() === 'n' && !e.shiftKey) {
      e.preventDefault();
      void handleNewSession(null);
    } else if (e.key.toLowerCase() === 'k' && !e.shiftKey) {
      e.preventDefault();
      setSidebarVisible(true);
      queueMicrotask(() => sidebarRef?.focusSearch());
    } else if (e.code === 'Space' && !e.shiftKey) {
      e.preventDefault();
      chatViewRef?.focusInput();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      chatViewRef?.scrollByLine(e.key === 'ArrowUp' ? -1 : 1);
    } else if (e.key === 'Insert' && activeSession) {
      e.preventDefault();
      void window.velko.updateSession(activeSession.id, { pinned: !activeSession.pinned }).then((u) => {
        if (u) patchSessionInList(u);
      });
    } else if ((e.key === 'Delete' || (e.shiftKey && e.key === 'Backspace')) && activeSession) {
      e.preventDefault();
      void window.velko.updateSession(activeSession.id, { archived: !activeSession.archived }).then((u) => {
        if (u) patchSessionInList(u);
      });
    } else if ((e.key === '>' || e.key.toLowerCase() === 'w') && activeSession && messages.length === 0) {
      e.preventDefault();
      void handleChangeCwd();
    }
  }

  function handleGlobalLinkClick(e: MouseEvent) {
    if (e.defaultPrevented || e.button !== 0) return;
    const anchor = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[href]');
    if (!anchor || anchor.classList.contains('velko-file-link')) return;
    const href = anchor.getAttribute('href')?.trim() || '';
    if (!/^https?:\/\//i.test(href) && !/^mailto:/i.test(href)) return;

    e.preventDefault();
    if (/^mailto:/i.test(href)) {
      void window.velko.openExternal(href);
      return;
    }

    const defaultMode = config?.linkOpenMode ?? 'external';
    const openInApp = e.shiftKey ? defaultMode === 'external' : defaultMode === 'in-app';
    if (openInApp) {
      void window.velko.openInAppBrowser(href);
    } else {
      void window.velko.openExternal(href);
    }
  }

  $effect(() => {
    void window.velko.setActiveSession(activeSessionId);
  });

  function handleWindowFocus() {
    if (!activeSessionId) return;
    const current = sessions.find((s) => s.id === activeSessionId);
    if (current?.unread) {
      void window.velko.updateSession(current.id, { unread: false }).then((updated) => {
        if (updated) patchSessionInList(updated);
      });
    }
  }

  onMount(() => {
    const unsub = window.velko.onEvent(handleStreamEvent);
    window.addEventListener('keydown', handleGlobalKeydown);
    window.addEventListener('click', handleGlobalLinkClick);
    window.addEventListener('focus', handleWindowFocus);

    let updateCheckInterval: ReturnType<typeof setInterval> | null = null;
    const runUpdateCheck = () => {
      void window.velko.checkForUpdates().then((res) => {
        if (res.hasUpdate) {
          if (updateInfo?.latestVersion !== res.latestVersion) {
            updateDismissed = false;
          }
          updateInfo = res;
        }
      });
    };

    void (async () => {
      await refreshEnv();
      const ready = Boolean((env?.installed && env?.loggedIn) || (codexEnv?.installed && codexEnv?.loggedIn));
      if (ready && config?.onboardingCompleted) {
        await loadWorkspaceData();
      }
      loading = false;

      // 백그라운드 자동 업데이트 체크 (실행 직후 1회 + 6시간마다 주기적 확인)
      setTimeout(runUpdateCheck, 2500);
      updateCheckInterval = setInterval(runUpdateCheck, 6 * 60 * 60 * 1000);
    })();

    return () => {
      unsub();
      window.removeEventListener('keydown', handleGlobalKeydown);
      window.removeEventListener('click', handleGlobalLinkClick);
      window.removeEventListener('focus', handleWindowFocus);
      if (updateCheckInterval) clearInterval(updateCheckInterval);
    };
  });
</script>

{#if loading}
  <div class="h-full w-full flex items-center justify-center bg-slate-950 text-slate-400 text-sm">
    Velko 환경을 확인하는 중...
  </div>
{:else if showOnboarding && env}
  <OnboardingWizard
    {env}
    {codexEnv}
    {installLog}
    {loginLog}
    {codexLog}
    onRefresh={refreshEnv}
    onComplete={handleCompleteOnboarding}
  />
{:else}
  <div class="h-full w-full flex flex-col overflow-hidden bg-slate-950 text-slate-100">
    {#if updateInfo?.hasUpdate && !updateDismissed}
      <div class="velko-drag shrink-0 pl-4 pr-[148px] py-2 bg-indigo-950/90 border-b border-indigo-500/40 flex items-center justify-between gap-3 text-xs">
        <div class="flex items-center gap-2 min-w-0">
          <span class="text-indigo-300 font-semibold">✨ 새 버전 v{updateInfo.latestVersion} 출시</span>
          {#if updateProgress?.ready}
            <span class="text-emerald-300 font-medium">{updateProgress.stage}</span>
          {:else if updateProgress}
            <span class="text-slate-300">{updateProgress.stage} ({updateProgress.percent}%)</span>
          {:else}
            <span class="text-slate-400 truncate">현재 v{updateInfo.currentVersion} · 업데이트를 내려받은 뒤 원할 때 재시작하여 적용할 수 있습니다.</span>
          {/if}
        </div>
        <div class="flex items-center gap-2 shrink-0">
          {#if updateProgress?.ready}
            <button
              class="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
              onclick={async () => {
                const res = await window.velko.installAndRestartUpdate();
                if (!res.ok) alert(res.error || '재시작 적용에 실패했습니다.');
              }}
            >
              재시작하여 적용
            </button>
          {:else if updateInfo.downloadUrl && !updateProgress}
            <button
              class="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer"
              onclick={async () => {
                if (!updateInfo?.downloadUrl) return;
                const res = await window.velko.downloadAndApplyUpdate(updateInfo.downloadUrl);
                if (!res.ok) {
                  updateProgress = null;
                  alert(res.error || '업데이트 다운로드에 실패했습니다.');
                }
              }}
            >
              업데이트 다운로드
            </button>
          {/if}
          <button
            class="px-2.5 py-1 rounded-lg border border-indigo-500/40 hover:bg-indigo-900/60 text-indigo-200 cursor-pointer"
            onclick={() => updateInfo && window.velko.openExternal(updateInfo.releaseUrl)}
          >
            릴리즈 노트
          </button>
          <button
            class="text-slate-400 hover:text-slate-200 cursor-pointer"
            onclick={() => (updateDismissed = true)}
          >
            ✕
          </button>
        </div>
      </div>
    {/if}

    <div class="flex-1 flex min-h-0 overflow-hidden {resizingSidebar ? 'select-none cursor-col-resize' : ''}">
    {#if sidebarVisible}
      <Sidebar
        bind:this={sidebarRef}
        appVersion={env?.appVersion || ''}
        width={sidebarWidth}
        {sessions}
        {categories}
        {activeSessionId}
        {searchQuery}
        {searchHits}
        onSearchChange={handleSearchChange}
        onSelectSession={(id, messageId, searchTerm) => {
          if (messageId) {
            highlightTarget = {
              sessionId: id,
              messageId,
              searchTerm,
              token: Date.now()
            };
          }
          void selectSession(id);
        }}
        onNewSession={handleNewSession}
        onPinSession={async (s) => {
          const u = await window.velko.updateSession(s.id, { pinned: !s.pinned });
          if (u) patchSessionInList(u);
        }}
        onArchiveSession={async (s) => {
          const u = await window.velko.updateSession(s.id, { archived: !s.archived });
          if (u) patchSessionInList(u);
        }}
        onTrashSession={handleTrashActiveSession}
        onRestoreSession={async (s) => {
          const u = await window.velko.updateSession(s.id, { trashedAt: null });
          if (u) patchSessionInList(u);
          if (trashToast?.session.id === s.id) dismissTrashToast();
        }}
        onPermanentDelete={async (s) => {
          confirmPermDeleteSession = s;
        }}
        onEmptyTrash={async () => {
          if (!confirm('휴지통의 모든 세션을 영구 삭제할까요?')) return;
          await window.velko.emptyTrash();
          sessions = sessions.filter((x) => x.trashedAt === null);
        }}
        onCreateCategory={async (name) => {
          const c = await window.velko.createCategory(name);
          categories = [...categories, c];
        }}
        onToggleCategory={async (c) => {
          await window.velko.updateCategory(c.id, { collapsed: !c.collapsed });
          categories = categories.map((x) => (x.id === c.id ? { ...x, collapsed: !x.collapsed } : x));
        }}
        onDeleteCategory={async (c) => {
          await window.velko.deleteCategory(c.id);
          categories = categories.filter((x) => x.id !== c.id);
          sessions = sessions.map((s) => (s.categoryId === c.id ? { ...s, categoryId: null } : s));
        }}
        onMoveToCategory={async (sessionId, categoryId) => {
          const u = await window.velko.updateSession(sessionId, { categoryId });
          if (u) patchSessionInList(u);
        }}
        onOpenUsage={() => (showUsageModal = true)}
        onOpenSettings={() => (settingsTab = 'velko')}
        onOpenShortcuts={() => (showShortcutsModal = true)}
        onCollapse={() => setSidebarVisible(false)}
      />
      <!-- Sidebar Resize Handle -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="w-1 shrink-0 h-full cursor-col-resize transition-colors {resizingSidebar
          ? 'bg-indigo-500/70'
          : 'bg-transparent hover:bg-indigo-500/45'}"
        title="드래그하여 사이드바 너비 조절 (더블클릭: 기본 너비)"
        onpointerdown={startSidebarResize}
        ondblclick={resetSidebarWidth}
      ></div>
    {/if}

    {#if activeSession}
      <ChatView
        bind:this={chatViewRef}
        session={activeSession}
        allSessions={sessions}
        {config}
        {models}
        {codexModels}
        {messages}
        {queue}
        {gitStatus}
        {agyUsage}
        {codexUsage}
        onSend={async (content: string, attachments: AttachmentMeta[]) => {
          await window.velko.sendMessage(activeSession.id, content, attachments);
        }}
        onStop={async () => {
          await window.velko.stopSession(activeSession.id);
        }}
        onCancelQueue={async (qId: string) => {
          queue = await window.velko.cancelQueuedPrompt(activeSession.id, qId);
        }}
        onChangeCwd={handleChangeCwd}
        onSetCwd={handleSetCwd}
        {recentCwds}
        onRemoveRecentCwd={removeRecentCwd}
        onOpenFiles={(fp = null) => openFileBrowser(fp)}
        onOpenGit={() => (showGitModal = true)}
        onOpenSettings={(tab = 'session') => (settingsTab = tab)}
        highlightTarget={highlightTarget && highlightTarget.sessionId === activeSession.id ? highlightTarget : null}
        {sidebarVisible}
        onToggleSidebar={() => setSidebarVisible(!sidebarVisible)}
        onSelectSessionBySeq={(seq, hintText) => {
          const target = sessions.find((s) => s.seq === seq && !s.trashedAt);
          if (target) {
            if (hintText && hintText.trim()) {
              highlightTarget = { sessionId: target.id, hintText: hintText.trim(), token: Date.now() };
            }
            void selectSession(target.id);
          }
        }}
      />
    {:else}
      <!-- Empty State (no active session selected) -->
      <div class="flex-1 h-full flex flex-col bg-slate-900/40 relative">
        <div class="velko-drag shrink-0 h-12 pl-3 pr-[144px] border-b border-slate-800/90 bg-slate-950 flex items-center">
          {#if !sidebarVisible}
            <button
              class="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-xs text-slate-300 hover:text-white flex items-center gap-1.5 cursor-pointer"
              title="사이드바 펼치기 (Ctrl+B)"
              onclick={() => setSidebarVisible(true)}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
                <line x1="6" y1="2.5" x2="6" y2="13.5" />
                <polyline points="8.5 6 10.5 8 8.5 10" />
              </svg>
              사이드바 열기
            </button>
          {/if}
        </div>
        <div class="flex-1 flex flex-col items-center justify-center p-6 text-center">
        <div class="w-14 h-14 rounded-2xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-2xl mb-4">
          ✦
        </div>
        <h2 class="text-lg font-bold text-slate-100 mb-1">진행 중인 대화가 없습니다</h2>
        <p class="text-xs text-slate-400 max-w-sm mb-5 leading-relaxed">
          원하는 에이전트를 선택해 새 대화를 시작하거나, 왼쪽 사이드바에서 보관함·휴지통 세션을 열어볼 수 있습니다.
        </p>
        <div class="flex items-center gap-2.5">
          <button
            class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition cursor-pointer"
            onclick={() => handleNewSession(null, 'antigravity')}
          >
            + Antigravity 새 대화
          </button>
          <button
            class="px-4 py-2 rounded-xl bg-emerald-700/85 hover:bg-emerald-600 text-white text-xs font-semibold transition cursor-pointer"
            onclick={() => handleNewSession(null, 'codex')}
          >
            + Codex 새 대화
          </button>
        </div>
        </div>
      </div>
    {/if}
    </div>
  </div>

  <!-- Trash Undo / Permanent Delete Toast (사이드바 하단 바 바로 위) -->
  {#if trashToast}
    <div
      style="width: {sidebarVisible ? Math.max(200, sidebarWidth - 20) : 268}px"
      class="fixed left-2.5 bottom-14 z-40 rounded-xl border border-slate-700/90 bg-slate-900/95 backdrop-blur-md shadow-2xl p-2.5 space-y-2 text-xs"
    >
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0 flex-1">
          <div class="text-slate-200 truncate font-medium">
            <span class="font-mono text-indigo-300">#{trashToast.session.seq}</span> {trashToast.session.title}
          </div>
          <div class="text-[10px] text-slate-400">휴지통으로 이동됨</div>
        </div>
        <button
          class="text-slate-500 hover:text-slate-300 px-1 cursor-pointer shrink-0"
          onclick={dismissTrashToast}
        >
          ✕
        </button>
      </div>
      <div class="flex items-center gap-1.5">
        <button
          class="flex-1 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 text-[11px] font-medium cursor-pointer"
          onclick={async () => {
            if (!trashToast) return;
            const target = trashToast.session;
            const u = await window.velko.updateSession(target.id, { trashedAt: null });
            if (u) {
              patchSessionInList(u);
              await selectSession(u.id);
            }
            dismissTrashToast();
          }}
        >
          되돌리기
        </button>
        <button
          class="flex-1 py-1 rounded-lg bg-rose-950/80 border border-rose-500/40 hover:bg-rose-900/80 text-rose-300 text-[11px] font-medium cursor-pointer"
          onclick={() => {
            if (!trashToast) return;
            clearTrashToastTimer();
            confirmPermDeleteSession = trashToast.session;
          }}
        >
          영구 삭제
        </button>
      </div>
    </div>
  {/if}

  <!-- Permanent Delete Confirmation Modal -->
  {#if confirmPermDeleteSession}
    <div class="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div class="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-950 p-5 shadow-2xl space-y-4">
        <div>
          <h3 class="text-sm font-bold text-white">세션을 영구 삭제할까요?</h3>
          <p class="mt-1.5 text-xs text-slate-400 leading-relaxed">
            <span class="font-mono text-indigo-300">#{confirmPermDeleteSession.seq}</span> "{confirmPermDeleteSession.title}" 의 대화 기록과 첨부파일이 모두 삭제되며 되돌릴 수 없습니다.
          </p>
        </div>
        <div class="flex justify-end gap-2">
          <button
            class="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium cursor-pointer"
            onclick={() => {
              confirmPermDeleteSession = null;
              if (trashToast) showTrashToast(trashToast.session);
            }}
          >
            취소
          </button>
          <button
            class="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
            onclick={async () => {
              if (!confirmPermDeleteSession) return;
              const target = confirmPermDeleteSession;
              confirmPermDeleteSession = null;
              if (trashToast?.session.id === target.id) dismissTrashToast();
              await window.velko.permanentDeleteSession(target.id);
              sessions = sessions.filter((x) => x.id !== target.id);
              if (activeSessionId === target.id) {
                const next = sessions.find((x) => !x.archived && !x.trashedAt);
                if (next) await selectSession(next.id);
                else {
                  activeSessionId = null;
                  messages = [];
                  queue = [];
                  gitStatus = null;
                }
              }
            }}
          >
            영구 삭제
          </button>
        </div>
      </div>
    </div>
  {/if}

  {#if showFilesModal && activeSession}
    <FileBrowserModal
      initialDir={fileModalTargetDir || activeSession.cwd}
      initialFile={fileModalTargetFile}
      onClose={() => {
        showFilesModal = false;
        fileModalTargetFile = null;
      }}
    />
  {/if}

  {#if showGitModal && activeSession}
    <GitModal
      cwd={activeSession.cwd}
      branch={gitStatus?.branch ?? null}
      onClose={() => (showGitModal = false)}
    />
  {/if}

  {#if showShortcutsModal}
    <ShortcutsModal onClose={() => (showShortcutsModal = false)} />
  {/if}

  {#if showUsageModal}
    <UsageModal
      {agyUsage}
      {codexUsage}
      onRefreshQuota={async () => {
        const [a, c] = await Promise.all([
          window.velko.getUsage(),
          window.velko.getCodexUsage()
        ]);
        agyUsage = a;
        codexUsage = c;
        lastUsageFetchAt = Date.now();
      }}
      onClose={() => (showUsageModal = false)}
    />
  {/if}

  {#if settingsTab && config && env}
    <SettingsModal
      initialTab={settingsTab}
      session={activeSession}
      {models}
      {codexModels}
      {config}
      {env}
      {codexEnv}
      {codexLog}
      {updateInfo}
      {updateProgress}
      onUpdateInfo={(info) => {
        updateInfo = info;
        if (info?.hasUpdate) updateDismissed = false;
      }}
      onResetUpdateProgress={() => (updateProgress = null)}
      onUpdateSession={async (patch) => {
        if (!activeSession) return;
        const u = await window.velko.updateSession(activeSession.id, patch);
        if (u) patchSessionInList(u);
      }}
      onAfterRunCron={() => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => chatViewRef?.scrollToBottom());
        });
      }}
      onUpdateConfig={async (patch) => {
        config = await window.velko.updateConfig(patch);
      }}
      onRefreshCodex={refreshCodex}
      onRerunOnboarding={() => {
        settingsTab = null;
        forceOnboarding = true;
      }}
      onLogout={async () => {
        await window.velko.logout();
        settingsTab = null;
        await refreshEnv();
      }}
      onClose={() => (settingsTab = null)}
    />
  {/if}
{/if}
