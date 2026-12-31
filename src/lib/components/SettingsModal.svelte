<script lang="ts">
  import type {
    AgentMode,
    AgentType,
    AgyEnvironmentStatus,
    AgyModelInfo,
    AppConfig,
    CodexEnvironmentStatus,
    CronConfig,
    LinkOpenMode,
    ReasoningEffort,
    Session,
    UpdateCheckResult
  } from '@shared/types';
  import { applyTheme, loadThemePreference, type ThemePreference } from '../theme';

  interface Props {
    initialTab?: 'session' | 'cron' | 'velko' | 'agents';
    session: Session | null;
    models: AgyModelInfo[];
    codexModels: AgyModelInfo[];
    config: AppConfig;
    env: AgyEnvironmentStatus;
    codexEnv: CodexEnvironmentStatus | null;
    codexLog: string;
    updateInfo: UpdateCheckResult | null;
    updateProgress: { stage: string; percent: number; ready?: boolean } | null;
    onUpdateInfo: (info: UpdateCheckResult) => void;
    onResetUpdateProgress: () => void;
    onUpdateSession: (patch: Record<string, unknown>) => Promise<void>;
    onUpdateConfig: (patch: Partial<AppConfig>) => Promise<void>;
    onAfterRunCron?: () => void;
    onRefreshCodex: () => Promise<void>;
    onRerunOnboarding: () => void;
    onLogout: () => Promise<void>;
    onClose: () => void;
  }

  let {
    initialTab = 'session',
    session,
    models,
    codexModels,
    config,
    env,
    codexEnv,
    codexLog,
    updateInfo,
    updateProgress,
    onUpdateInfo,
    onResetUpdateProgress,
    onUpdateSession,
    onUpdateConfig,
    onAfterRunCron,
    onRefreshCodex,
    onRerunOnboarding,
    onLogout,
    onClose
  }: Props = $props();

  let tab = $state<'session' | 'cron' | 'velko' | 'agents'>(initialTab);

  // Session tab state
  let sTitle = $state(session?.title ?? '');
  let sModel = $state(session?.model ?? '');
  let sEffort = $state<string>(session?.effort ?? '');
  let sMode = $state<AgentMode>(session?.mode ?? 'auto');
  let sSandbox = $state(session?.sandbox ?? false);

  // Cron tab state
  let cronEnabled = $state(false);
  let cronExpr = $state('0 10 * * 1-5');
  let cronPrompt = $state('');
  let cronNotify = $state(true);
  let cronSkipBusy = $state(true);
  let cronPreview = $state<string | null>(null);
  let cronError = $state<string | null>(null);
  let cronSavedMsg = $state('');

  // Global tab state
  let gTray = $state(config.minimizeToTray);
  let gNotify = $state(config.notifyOnComplete);
  let gDefaultAgent = $state<AgentType>(config.defaultAgent ?? 'antigravity');
  let gDefaultModel = $state(config.defaultModel ?? '');
  let gDefaultMode = $state<AgentMode>(config.defaultMode);
  let gEnableSysPrompt = $state(config.enableSystemPrompt ?? true);
  let gSysPromptText = $state(config.systemPromptText ?? '');
  let gEnableTools = $state(config.enableVelkoTools ?? true);
  let gAutoUpdateCli = $state(config.autoUpdateCli ?? true);
  let gLinkOpenMode = $state<LinkOpenMode>(config.linkOpenMode ?? 'external');
  let themePref = $state<ThemePreference>(loadThemePreference());

  function selectTheme(next: ThemePreference) {
    themePref = next;
    applyTheme(next, true);
  }

  async function selectLinkOpenMode(next: LinkOpenMode) {
    gLinkOpenMode = next;
    await onUpdateConfig({ linkOpenMode: next });
  }
  let defaultSysPrompt = $state('');
  let subcmdOut = $state('');
  let updateStatusMsg = $state('');
  let checkingUpdate = $state(false);
  let downloadingUpdate = $state(false);
  let codexBusy = $state(false);
  let codexActionMsg = $state('');

  const sessionModels = $derived(session?.agent === 'codex' ? codexModels : models);

  const CRON_PRESETS = [
    { label: '매 10분', expr: '*/10 * * * *' },
    { label: '매 30분', expr: '*/30 * * * *' },
    { label: '매시간', expr: '0 * * * *' },
    { label: '매일 10시', expr: '0 10 * * *' },
    { label: '평일 10시', expr: '0 10 * * 1-5' }
  ];

  $effect(() => {
    void window.velko.getDefaultSystemPrompt().then((t) => {
      defaultSysPrompt = t;
    });
    if (session) {
      void (async () => {
        const c = await window.velko.getCron(session.id);
        if (c) {
          cronEnabled = c.enabled;
          cronExpr = c.expression;
          cronPrompt = c.prompt;
          cronNotify = c.notify;
          cronSkipBusy = c.skipIfBusy;
          cronError = c.lastError;
        }
        await validateExpr(cronExpr);
      })();
    }
  });

  async function validateExpr(expr: string) {
    const res = await window.velko.validateCron(expr);
    if (res.valid && res.nextRunAt) {
      cronError = null;
      cronPreview = new Date(res.nextRunAt).toLocaleString('ko-KR');
    } else {
      cronPreview = null;
      cronError = res.error || '올바르지 않은 크론 표현식입니다.';
    }
  }

  async function saveSessionSettings() {
    if (!session) return;
    await onUpdateSession({
      title: sTitle.trim() || session.title,
      titleAuto: false,
      model: sModel || null,
      effort: (sEffort || null) as ReasoningEffort | null,
      mode: sMode,
      sandbox: sSandbox
    });
    onClose();
  }

  async function saveCronSettings(runNow = false) {
    if (!session) return;
    const saved: CronConfig = await window.velko.saveCron({
      sessionId: session.id,
      enabled: cronEnabled,
      expression: cronExpr.trim(),
      prompt: cronPrompt,
      notify: cronNotify,
      skipIfBusy: cronSkipBusy
    });
    cronSavedMsg = saved.nextRunAt
      ? `저장됨 · 다음 실행: ${new Date(saved.nextRunAt).toLocaleString('ko-KR')}`
      : '저장됨 (예약 꺼짐)';
    if (runNow && cronPrompt.trim()) {
      await window.velko.runCronNow(session.id);
      onAfterRunCron?.();
    }
    onClose();
  }

  async function saveGlobalSettings() {
    await onUpdateConfig({
      minimizeToTray: gTray,
      notifyOnComplete: gNotify,
      defaultAgent: gDefaultAgent,
      defaultModel: gDefaultModel || null,
      defaultMode: gDefaultMode,
      enableSystemPrompt: gEnableSysPrompt,
      systemPromptText: gSysPromptText,
      enableVelkoTools: gEnableTools,
      linkOpenMode: gLinkOpenMode
    });
    onClose();
  }

  async function inspectAgy(args: string[]) {
    subcmdOut = '조회 중...';
    const res = await window.velko.runAgySubcommand(args);
    subcmdOut = res.output || '(출력 없음)';
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-6"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div class="w-full max-w-2xl h-[min(82vh,680px)] rounded-2xl border border-slate-700 bg-slate-950 shadow-2xl flex flex-col overflow-hidden">
    <!-- Tabs -->
    <div class="px-5 pt-4 pb-0 border-b border-slate-800 flex items-center justify-between">
      <div class="flex gap-1">
        {#if session}
          <button
            class="px-3.5 py-2 text-xs font-medium border-b-2 transition cursor-pointer {tab === 'session'
              ? 'border-indigo-500 text-white'
              : 'border-transparent text-slate-400 hover:text-slate-200'}"
            onclick={() => (tab = 'session')}
          >
            세션 설정
          </button>
          <button
            class="px-3.5 py-2 text-xs font-medium border-b-2 transition cursor-pointer {tab === 'cron'
              ? 'border-indigo-500 text-white'
              : 'border-transparent text-slate-400 hover:text-slate-200'}"
            onclick={() => (tab = 'cron')}
          >
            예약 실행 (Cron)
          </button>
        {/if}
        <button
          class="px-3.5 py-2 text-xs font-medium border-b-2 transition cursor-pointer {tab === 'velko'
            ? 'border-indigo-500 text-white'
            : 'border-transparent text-slate-400 hover:text-slate-200'}"
          onclick={() => (tab = 'velko')}
        >
          Velko 설정
        </button>
        <button
          class="px-3.5 py-2 text-xs font-medium border-b-2 transition cursor-pointer {tab === 'agents'
            ? 'border-indigo-500 text-white'
            : 'border-transparent text-slate-400 hover:text-slate-200'}"
          onclick={() => (tab = 'agents')}
        >
          에이전트 관리
        </button>
      </div>
      <button
        class="mb-2 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
        onclick={onClose}
      >
        닫기
      </button>
    </div>

    <div class="flex-1 overflow-y-auto p-5 space-y-4 text-sm">
      {#if tab === 'session' && session}
        <div>
          <label class="block text-xs text-slate-400 mb-1">세션 제목</label>
          <input
            type="text"
            bind:value={sTitle}
            class="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs text-slate-400 mb-1">모델 ({session.agent === 'codex' ? 'Codex' : 'Antigravity'})</label>
            <select
              bind:value={sModel}
              class="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-slate-100"
            >
              <option value="">
                기본 모델 ({session.agent === 'codex' ? codexModels[0]?.id || 'gpt-5.4' : config.defaultModel || models[0]?.id || 'CLI 기본'})
              </option>
              {#each sessionModels as m}
                <option value={m.id}>{m.name} ({m.id})</option>
              {/each}
            </select>
          </div>
          <div>
            <label class="block text-xs text-slate-400 mb-1">추론 강도 (Effort)</label>
            <select
              bind:value={sEffort}
              class="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-slate-100"
            >
              <option value="">
                기본값 ({config.defaultEffort || (session.agent === 'codex' ? 'medium' : 'auto')})
              </option>
              <option value="none">none</option>
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
              <option value="xhigh">xhigh</option>
              <option value="max">max</option>
            </select>
          </div>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs text-slate-400 mb-1">실행 모드</label>
            <select
              bind:value={sMode}
              class="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-slate-100"
            >
              <option value="auto">auto (자동 실행)</option>
              <option value="accept-edits">accept-edits (편집 자동 허용)</option>
              <option value="plan">plan (계획 모드)</option>
            </select>
          </div>
          <div class="flex items-end pb-2">
            <label class="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input type="checkbox" bind:checked={sSandbox} />
              터미널 샌드박스 제한 사용 (--sandbox)
            </label>
          </div>
        </div>

        <div class="pt-3 border-t border-slate-800 flex items-center justify-end">
          <button
            class="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            onclick={saveSessionSettings}
          >
            저장
          </button>
        </div>

      {:else if tab === 'cron' && session}
        <label class="flex items-center gap-2 text-sm text-slate-100 cursor-pointer">
          <input type="checkbox" bind:checked={cronEnabled} />
          이 세션의 예약 실행 활성화
        </label>

        <div>
          <label class="block text-xs text-slate-400 mb-1">Crontab 표현식 (5자리: 분 시 일 월 요일)</label>
          <input
            type="text"
            bind:value={cronExpr}
            oninput={() => validateExpr(cronExpr)}
            class="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-xs font-mono text-slate-100"
          />
          <div class="flex flex-wrap gap-1.5 mt-2">
            {#each CRON_PRESETS as p}
              <button
                class="px-2 py-1 rounded bg-slate-900 border border-slate-800 hover:border-indigo-500/50 text-[11px] text-slate-300 cursor-pointer"
                onclick={() => { cronExpr = p.expr; void validateExpr(p.expr); }}
              >
                {p.label}
              </button>
            {/each}
          </div>
          {#if cronPreview}
            <div class="mt-2 text-xs text-emerald-400">다음 예정 시각: {cronPreview}</div>
          {/if}
          {#if cronError}
            <div class="mt-2 text-xs text-rose-400">{cronError}</div>
          {/if}
        </div>

        <div>
          <label class="block text-xs text-slate-400 mb-1">자동 전송할 프롬프트</label>
          <textarea
            bind:value={cronPrompt}
            rows={4}
            placeholder="예: 오늘 커밋 내역을 요약해서 알려줘."
            class="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
          ></textarea>
        </div>

        <div class="flex items-center gap-4 text-xs text-slate-300">
          <label class="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" bind:checked={cronSkipBusy} />
            응답 중이면 이번 회차 건너뛰기
          </label>
          <label class="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" bind:checked={cronNotify} />
            완료 시 Windows 알림 받기
          </label>
        </div>

        {#if cronSavedMsg}
          <div class="text-xs text-indigo-300">{cronSavedMsg}</div>
        {/if}

        <div class="pt-3 border-t border-slate-800 flex items-center justify-between">
          <button
            class="px-3.5 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
            onclick={() => saveCronSettings(true)}
          >
            저장 후 지금 실행
          </button>
          <button
            class="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            onclick={() => saveCronSettings(false)}
          >
            예약 저장
          </button>
        </div>

      {:else if tab === 'velko'}
        <!-- Velko App Settings -->
        <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 text-xs space-y-2">
          <div class="flex items-center justify-between">
            <span class="font-semibold text-slate-200">Velko 앱 및 데이터</span>
            {#if env.appVersion}
              <span class="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 font-mono text-[11px]">v{env.appVersion}</span>
            {/if}
          </div>
          <div class="text-slate-400">
            데이터 폴더: <span class="text-slate-200 font-mono">{env.portableDataDir}</span>
          </div>
          <div class="pt-1 flex flex-wrap gap-2">
            <button
              class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
              onclick={() => window.velko.openInExplorer(env.portableDataDir)}
            >
              데이터 폴더 열기
            </button>
            <button
              class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
              onclick={onRerunOnboarding}
            >
              초기 설정 마법사 열기
            </button>
            <button
              class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
              onclick={() =>
                window.velko.openExternal(
                  env.appVersion
                    ? `https://github.com/ppodoru/velko/releases/tag/v${env.appVersion}`
                    : 'https://github.com/ppodoru/velko/releases'
                )}
            >
              릴리즈 노트
            </button>
            <button
              class="px-2.5 py-1 rounded bg-indigo-600/30 border border-indigo-500/40 hover:bg-indigo-600/50 text-indigo-200 cursor-pointer disabled:opacity-50"
              disabled={checkingUpdate || downloadingUpdate}
              onclick={async () => {
                checkingUpdate = true;
                updateStatusMsg = 'GitHub에서 최신 버전을 확인 중...';
                const res = await window.velko.checkForUpdates();
                checkingUpdate = false;
                onUpdateInfo(res);
                if (res.error) {
                  updateStatusMsg = `현재 v${res.currentVersion} · ${res.error}`;
                } else if (res.hasUpdate) {
                  updateStatusMsg = `새 버전 v${res.latestVersion}이(가) 있습니다 (현재 v${res.currentVersion}). 아래 버튼으로 업데이트할 수 있습니다.`;
                } else {
                  updateStatusMsg = `최신 버전입니다 (v${res.currentVersion}).`;
                }
              }}
            >
              {checkingUpdate ? '확인 중...' : '업데이트 확인'}
            </button>
            {#if updateProgress?.ready}
              <button
                class="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                onclick={async () => {
                  const res = await window.velko.installAndRestartUpdate();
                  if (!res.ok) updateStatusMsg = res.error || '재시작 적용 실패';
                }}
              >
                재시작하여 적용
              </button>
            {:else if updateInfo?.hasUpdate && updateInfo.downloadUrl && !downloadingUpdate}
              <button
                class="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
                onclick={async () => {
                  if (!updateInfo?.downloadUrl) return;
                  downloadingUpdate = true;
                  updateStatusMsg = `v${updateInfo.latestVersion} 설치 파일을 다운로드 중...`;
                  const applied = await window.velko.downloadAndApplyUpdate(updateInfo.downloadUrl);
                  downloadingUpdate = false;
                  if (applied.ok) {
                    updateStatusMsg = `v${updateInfo.latestVersion} 다운로드 완료! '재시작하여 적용'을 누르거나 앱을 종료하면 적용됩니다.`;
                  } else {
                    onResetUpdateProgress();
                    updateStatusMsg = applied.error || '업데이트 다운로드 실패';
                  }
                }}
              >
                v{updateInfo.latestVersion} 업데이트 다운로드
              </button>
              <button
                class="px-2.5 py-1 rounded border border-indigo-500/40 hover:bg-indigo-950/60 text-indigo-200 cursor-pointer"
                onclick={() => updateInfo && window.velko.openExternal(updateInfo.releaseUrl)}
              >
                v{updateInfo.latestVersion} 릴리즈 노트
              </button>
            {/if}
          </div>
          {#if updateProgress && !updateProgress.ready}
            <div class="pt-1.5 space-y-1">
              <div class="flex items-center justify-between text-[11px] text-indigo-300">
                <span>{updateProgress.stage}</span>
                <span class="font-mono">{updateProgress.percent}%</span>
              </div>
              <div class="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div
                  class="h-full bg-indigo-500 transition-all duration-150"
                  style="width: {Math.min(100, Math.max(0, updateProgress.percent))}%"
                ></div>
              </div>
            </div>
          {:else if updateStatusMsg}
            <div class="pt-1 text-[11px] {updateProgress?.ready ? 'text-emerald-300' : 'text-indigo-300'}">{updateStatusMsg}</div>
          {/if}
        </div>

        <!-- 화면 테마 선택 -->
        <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3 flex items-center justify-between gap-3">
          <div>
            <div class="text-xs font-semibold text-slate-200">화면 테마</div>
            <div class="text-[11px] text-slate-500">다크·라이트 또는 Windows 시스템 테마를 따라갑니다</div>
          </div>
          <div class="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 shrink-0">
            {#each [['dark', '🌙 다크'], ['light', '☀ 라이트'], ['system', '💻 시스템']] as [val, label]}
              <button
                type="button"
                class="px-2.5 py-1 rounded-md text-xs transition cursor-pointer {themePref === val
                  ? 'bg-indigo-600 text-white font-medium'
                  : 'text-slate-400 hover:text-slate-200'}"
                onclick={() => selectTheme(val as ThemePreference)}
              >
                {label}
              </button>
            {/each}
          </div>
        </div>

        <!-- 링크 열기 기본 방식 -->
        <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3 flex items-center justify-between gap-3">
          <div>
            <div class="text-xs font-semibold text-slate-200">링크 열기 기본 방식</div>
            <div class="text-[11px] text-slate-500">Shift + 클릭으로 반대 방식 열기 · 우클릭으로 선택 및 주소 복사</div>
          </div>
          <div class="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 shrink-0">
            {#each [['external', '🌐 외부 브라우저'], ['in-app', '🪟 내장 창']] as [val, label]}
              <button
                type="button"
                class="px-2.5 py-1 rounded-md text-xs transition cursor-pointer {gLinkOpenMode === val
                  ? 'bg-indigo-600 text-white font-medium'
                  : 'text-slate-400 hover:text-slate-200'}"
                onclick={() => void selectLinkOpenMode(val as LinkOpenMode)}
              >
                {label}
              </button>
            {/each}
          </div>
        </div>

        <div class="grid grid-cols-3 gap-3">
          <div>
            <label class="block text-xs text-slate-400 mb-1">새 세션 기본 에이전트</label>
            <select
              bind:value={gDefaultAgent}
              class="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-slate-100"
            >
              <option value="antigravity">Antigravity (agy)</option>
              <option value="codex">Codex (codex)</option>
            </select>
          </div>
          <div>
            <label class="block text-xs text-slate-400 mb-1">기본 AGY 모델</label>
            <select
              bind:value={gDefaultModel}
              class="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-slate-100"
            >
              <option value="">CLI 기본 모델 ({models[0]?.id || '자동'})</option>
              {#each models as m}
                <option value={m.id}>{m.name}</option>
              {/each}
            </select>
          </div>
          <div>
            <label class="block text-xs text-slate-400 mb-1">새 세션 기본 모드</label>
            <select
              bind:value={gDefaultMode}
              class="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-xs text-slate-100"
            >
              <option value="auto">auto</option>
              <option value="accept-edits">accept-edits</option>
              <option value="plan">plan</option>
            </select>
          </div>
        </div>

        <div class="space-y-2 text-xs text-slate-300">
          <label class="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" bind:checked={gTray} />
            창을 닫을 때 시스템 트레이로 최소화 (끄면 바로 종료)
          </label>
          <label class="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" bind:checked={gNotify} />
            응답 완료 시 Windows 알림 표시
          </label>
          <label class="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" bind:checked={gEnableSysPrompt} />
            전역 시스템 프롬프트 자동 주입 (Antigravity · Codex 공통)
          </label>
          <label class="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" bind:checked={gEnableTools} />
            Velko 전용 도구 활성화 (세션 목록·읽기·전송·예약 관리)
          </label>
        </div>

        {#if gEnableSysPrompt}
          <div class="space-y-1.5">
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold text-slate-300">전역 시스템 프롬프트 내용 (비워두면 기본값 사용)</span>
              <button
                class="text-[11px] text-indigo-400 hover:text-indigo-300 cursor-pointer"
                onclick={() => (gSysPromptText = defaultSysPrompt)}
              >
                기본값 불러오기
              </button>
            </div>
            <textarea
              bind:value={gSysPromptText}
              rows={5}
              placeholder={defaultSysPrompt || '기본 Velko 시스템 프롬프트가 사용됩니다.'}
              class="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-[11px] font-mono text-slate-200 focus:border-indigo-500 focus:outline-none"
            ></textarea>
          </div>
        {/if}

        <div class="pt-3 border-t border-slate-800 flex justify-end">
          <button
            class="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            onclick={saveGlobalSettings}
          >
            Velko 설정 저장
          </button>
        </div>

      {:else}
        <!-- Agents Management Tab (Antigravity + Codex) -->
        <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 text-xs space-y-2">
          <div class="flex items-center justify-between">
            <span class="font-semibold text-indigo-300">✦ Antigravity CLI (agy)</span>
            {#if env.installed && env.loggedIn}
              <span class="px-2 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/40 text-emerald-300 text-[11px]">연결됨 ✓</span>
            {:else if env.installed}
              <span class="px-2 py-0.5 rounded bg-amber-950/70 border border-amber-500/40 text-amber-300 text-[11px]">로그인 필요</span>
            {:else}
              <span class="px-2 py-0.5 rounded bg-slate-800 text-slate-400 text-[11px]">미설치</span>
            {/if}
          </div>
          <div class="text-slate-400">
            경로: <span class="text-slate-200 font-mono">{env.agyPath || '미설치'}</span> ({env.version || '-'})
          </div>
          <div class="flex flex-wrap gap-1.5 pt-1">
            <button class="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 hover:bg-slate-800 text-slate-200 cursor-pointer" onclick={() => inspectAgy(['mcp', 'list'])}>MCP 목록</button>
            <button class="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 hover:bg-slate-800 text-slate-200 cursor-pointer" onclick={() => inspectAgy(['plugin', 'list'])}>플러그인 목록</button>
            <button class="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 hover:bg-slate-800 text-slate-200 cursor-pointer" onclick={() => inspectAgy(['agents'])}>에이전트 목록</button>
            <button class="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 hover:bg-slate-800 text-slate-200 cursor-pointer" onclick={() => inspectAgy(['update'])}>CLI 업데이트</button>
            {#if env.loggedIn}
              <button
                class="px-2.5 py-1 rounded border border-rose-500/40 text-rose-300 hover:bg-rose-950/40 cursor-pointer"
                onclick={onLogout}
              >
                Antigravity 로그아웃
              </button>
            {/if}
          </div>
          {#if subcmdOut}
            <pre class="max-h-36 overflow-auto rounded-lg bg-slate-950 border border-slate-800 p-2.5 text-[11px] font-mono text-slate-300 whitespace-pre-wrap">{subcmdOut}</pre>
          {/if}
        </div>

        <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 text-xs space-y-2">
          <div class="flex items-center justify-between">
            <span class="font-semibold text-emerald-300">◈ OpenAI Codex CLI (codex)</span>
            {#if codexEnv?.installed && codexEnv?.loggedIn}
              <span class="px-2 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/40 text-emerald-300 text-[11px]">연결됨 ✓</span>
            {:else if codexEnv?.installed}
              <span class="px-2 py-0.5 rounded bg-amber-950/70 border border-amber-500/40 text-amber-300 text-[11px]">로그인 필요</span>
            {:else}
              <span class="px-2 py-0.5 rounded bg-slate-800 text-slate-400 text-[11px]">미설치</span>
            {/if}
          </div>
          <div class="text-slate-400">
            경로: <span class="text-slate-200 font-mono">{codexEnv?.codexPath || '미설치'}</span> ({codexEnv?.version || '-'})
          </div>
          {#if codexEnv?.authSummary}
            <div class="text-slate-400 truncate">인증: <span class="text-slate-300">{codexEnv.authSummary}</span></div>
          {/if}
          <div class="flex flex-wrap gap-2 pt-1">
            {#if !codexEnv?.installed}
              <button
                class="px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white cursor-pointer"
                disabled={codexBusy}
                onclick={async () => {
                  codexBusy = true;
                  codexActionMsg = 'Codex CLI를 설치하는 중...';
                  const res = await window.velko.installCodex();
                  codexBusy = false;
                  codexActionMsg = res.ok ? '설치 완료! 이제 로그인을 진행해주세요.' : (res.error || '설치 실패');
                  await onRefreshCodex();
                }}
              >
                {codexBusy ? '설치 중...' : 'Codex CLI 자동 설치'}
              </button>
              <button
                class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                onclick={async () => {
                  const p = await window.velko.pickExecutable();
                  if (p) {
                    await onUpdateConfig({ codexPath: p });
                    await onRefreshCodex();
                  }
                }}
              >
                직접 경로 선택
              </button>
            {:else if !codexEnv?.loggedIn}
              <button
                class="px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white cursor-pointer"
                disabled={codexBusy}
                onclick={async () => {
                  codexBusy = true;
                  codexActionMsg = '브라우저 로그인을 진행 중...';
                  const res = await window.velko.startCodexLogin();
                  codexBusy = false;
                  codexActionMsg = res.ok ? 'Codex 로그인 완료!' : (res.error || '로그인 실패');
                  await onRefreshCodex();
                }}
              >
                {codexBusy ? '로그인 대기 중...' : 'ChatGPT 계정으로 로그인'}
              </button>
            {:else}
              <button
                class="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 hover:bg-slate-800 disabled:opacity-50 text-slate-200 cursor-pointer"
                disabled={codexBusy}
                onclick={async () => {
                  codexBusy = true;
                  codexActionMsg = 'Codex CLI를 최신 버전으로 업데이트 중...';
                  const res = await window.velko.updateCodex();
                  codexBusy = false;
                  codexActionMsg = res.ok ? 'Codex CLI 업데이트 완료!' : (res.error || '업데이트 실패');
                  await onRefreshCodex();
                }}
              >
                {codexBusy ? '업데이트 중...' : 'CLI 업데이트'}
              </button>
              <button
                class="px-2.5 py-1 rounded border border-rose-500/40 text-rose-300 hover:bg-rose-950/40 cursor-pointer"
                onclick={async () => {
                  await window.velko.logoutCodex();
                  codexActionMsg = 'Codex에서 로그아웃했습니다.';
                  await onRefreshCodex();
                }}
              >
                Codex 로그아웃
              </button>
            {/if}
            <button
              class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              onclick={onRefreshCodex}
            >
              상태 새로고침
            </button>
          </div>
          {#if codexActionMsg}
            <div class="text-[11px] text-emerald-300">{codexActionMsg}</div>
          {/if}
          {#if codexLog}
            <pre class="max-h-28 overflow-auto rounded bg-slate-950 border border-slate-800 p-2 text-[11px] font-mono text-slate-300 whitespace-pre-wrap">{codexLog}</pre>
          {/if}
        </div>

        <!-- Daily CLI Auto-Update Toggle -->
        <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 text-xs space-y-1.5">
          <label class="flex items-center gap-2 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              bind:checked={gAutoUpdateCli}
              onchange={() => onUpdateConfig({ autoUpdateCli: gAutoUpdateCli })}
            />
            <span class="font-medium">CLI 자동 업데이트 (하루 1회 · agy / codex)</span>
          </label>
          <div class="text-[11px] text-slate-500 pl-5">
            활성화하면 유휴 상태일 때 하루 한 번 설치된 에이전트 CLI를 최신 버전으로 자동 업데이트합니다.
            {#if config.lastCliUpdateAt}
              (마지막 실행: {new Date(config.lastCliUpdateAt).toLocaleString('ko-KR')})
            {/if}
          </div>
        </div>
      {/if}
    </div>
  </div>
</div>
