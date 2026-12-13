<script lang="ts">
  import type { AgyEnvironmentStatus, CodexEnvironmentStatus } from '@shared/types';
  import velkoIcon from '../../assets/velko-icon.png';

  interface Props {
    env: AgyEnvironmentStatus;
    codexEnv: CodexEnvironmentStatus | null;
    installLog: string;
    loginLog: string;
    codexLog: string;
    onRefresh: () => Promise<void>;
    onComplete: (defaultCwd: string) => Promise<void>;
  }

  let { env, codexEnv, installLog, loginLog, codexLog, onRefresh, onComplete }: Props = $props();

  let installing = $state(false);
  let loggingIn = $state(false);
  let codexInstalling = $state(false);
  let codexLoggingIn = $state(false);
  let errorMsg = $state<string | null>(null);
  let selectedCwd = $state('');

  $effect(() => {
    if (!selectedCwd && env.defaultCwd) {
      selectedCwd = env.defaultCwd;
    }
  });

  const agyReady = $derived(env.installed && env.loggedIn);
  const codexReady = $derived(Boolean(codexEnv?.installed && codexEnv?.loggedIn));
  const anyReady = $derived(agyReady || codexReady);

  async function handleAutoInstall() {
    errorMsg = null;
    installing = true;
    try {
      const res = await window.velko.installAgy();
      if (!res.ok) {
        errorMsg = res.error || '자동 설치에 실패했습니다.';
      }
      await onRefresh();
    } finally {
      installing = false;
    }
  }

  async function handlePickAgyExe() {
    const picked = await window.velko.pickExecutable();
    if (!picked) return;
    await window.velko.updateConfig({ agyPath: picked });
    await onRefresh();
  }

  async function handleLogin() {
    errorMsg = null;
    loggingIn = true;
    try {
      const res = await window.velko.startLogin();
      if (!res.ok) {
        errorMsg = res.error || '로그인을 완료하지 못했습니다.';
      }
      await onRefresh();
    } finally {
      loggingIn = false;
    }
  }

  async function handlePickWorkspace() {
    const dir = await window.velko.pickDirectory(selectedCwd || env.defaultCwd);
    if (dir) {
      selectedCwd = dir;
    }
  }

  async function handleStart() {
    await onComplete(selectedCwd || env.defaultCwd);
  }

  async function handleCodexInstall() {
    errorMsg = null;
    codexInstalling = true;
    try {
      const res = await window.velko.installCodex();
      if (!res.ok) errorMsg = res.error || 'Codex CLI 설치에 실패했습니다.';
      await onRefresh();
    } finally {
      codexInstalling = false;
    }
  }

  async function handleCodexLogin() {
    errorMsg = null;
    codexLoggingIn = true;
    try {
      const res = await window.velko.startCodexLogin();
      if (!res.ok) errorMsg = res.error || 'Codex 로그인을 완료하지 못했습니다.';
      await onRefresh();
    } finally {
      codexLoggingIn = false;
    }
  }
</script>

<div class="h-full w-full flex items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950/60 p-6 overflow-y-auto">
  <div class="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900/90 shadow-2xl p-8 backdrop-blur">
    <!-- Brand Header -->
    <div class="flex items-center gap-3.5 mb-6">
      <img src={velkoIcon} alt="Velko" class="w-12 h-12 rounded-xl shadow-lg shadow-indigo-600/30" />
      <div>
        <h1 class="text-2xl font-bold text-white tracking-tight">Velko 시작하기</h1>
        <p class="text-sm text-slate-400">
          로컬 AI 에이전트 Windows 포터블 워크스페이스 (Antigravity 기본 지원) · 별도 서버 설정 없이 바로 시작합니다.
        </p>
      </div>
    </div>

    {#if errorMsg}
      <div class="mb-5 rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-sm text-rose-200 flex items-start justify-between gap-3">
        <span>{errorMsg}</span>
        <button class="text-rose-400 hover:text-rose-200 text-xs" onclick={() => (errorMsg = null)}>닫기</button>
      </div>
    {/if}

    <div class="space-y-4">
      <!-- Step 1: Install agy CLI -->
      <div class="rounded-xl border {env.installed ? 'border-emerald-500/40 bg-emerald-950/15' : 'border-slate-700/80 bg-slate-800/40'} p-4">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold {env.installed ? 'bg-emerald-500 text-slate-950' : 'bg-indigo-600 text-white'}">
              {env.installed ? '✓' : '1'}
            </div>
            <div>
              <div class="font-semibold text-slate-100">Antigravity CLI (agy) 설치</div>
              {#if env.installed}
                <div class="text-xs text-emerald-300">
                  설치됨 · {env.version || '버전 확인됨'} ({env.agyPath})
                </div>
              {:else}
                <div class="text-xs text-slate-400">
                  PC에 agy가 설치되어 있지 않습니다. 버튼 한 번으로 공식 CLI를 자동 설치합니다.
                </div>
              {/if}
            </div>
          </div>

          {#if !env.installed}
            <div class="flex items-center gap-2">
              <button
                class="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-medium transition cursor-pointer"
                disabled={installing}
                onclick={handleAutoInstall}
              >
                {installing ? '설치 중...' : '지금 자동 설치'}
              </button>
              <button
                class="px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs transition cursor-pointer"
                disabled={installing}
                onclick={handlePickAgyExe}
              >
                직접 선택
              </button>
            </div>
          {/if}
        </div>

        {#if installLog}
          <pre class="mt-3 max-h-36 overflow-y-auto rounded-lg bg-slate-950/90 border border-slate-800 p-3 text-xs text-slate-300 whitespace-pre-wrap font-mono">{installLog}</pre>
        {/if}
      </div>

      <!-- Step 2: Google Login -->
      <div class="rounded-xl border {env.loggedIn ? 'border-emerald-500/40 bg-emerald-950/15' : 'border-slate-700/80 bg-slate-800/40'} p-4 {!env.installed ? 'opacity-60' : ''}">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold {env.loggedIn ? 'bg-emerald-500 text-slate-950' : 'bg-indigo-600 text-white'}">
              {env.loggedIn ? '✓' : '2'}
            </div>
            <div>
              <div class="font-semibold text-slate-100">Google 계정 로그인</div>
              {#if env.loggedIn}
                <div class="text-xs text-emerald-300">인증 완료 · 바로 대화를 시작할 수 있습니다.</div>
              {:else}
                <div class="text-xs text-slate-400">
                  브라우저에서 Google 계정으로 로그인하면 자동으로 연결됩니다.
                </div>
              {/if}
            </div>
          </div>

          {#if env.installed && !env.loggedIn}
            <button
              class="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-medium transition cursor-pointer"
              disabled={loggingIn}
              onclick={handleLogin}
            >
              {loggingIn ? '브라우저 로그인 대기 중...' : '브라우저로 로그인'}
            </button>
          {/if}
        </div>

        {#if loginLog}
          <pre class="mt-3 max-h-28 overflow-y-auto rounded-lg bg-slate-950/90 border border-slate-800 p-3 text-xs text-slate-300 whitespace-pre-wrap font-mono">{loginLog}</pre>
        {/if}
      </div>

      <!-- Step 3: Optional OpenAI Codex CLI -->
      <div class="rounded-xl border {codexReady ? 'border-emerald-500/40 bg-emerald-950/15' : 'border-slate-700/80 bg-slate-800/40'} p-4">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold {codexReady ? 'bg-emerald-500 text-slate-950' : 'bg-slate-700 text-emerald-300'}">
              {codexReady ? '✓' : '◈'}
            </div>
            <div>
              <div class="font-semibold text-slate-100">OpenAI Codex CLI <span class="text-[11px] font-normal text-slate-400">(선택 · 멀티 에이전트)</span></div>
              {#if codexReady}
                <div class="text-xs text-emerald-300">
                  설치 및 로그인 완료 · {codexEnv?.version || ''}
                </div>
              {:else if codexEnv?.installed}
                <div class="text-xs text-amber-300">
                  설치됨 ({codexEnv.version || codexEnv.codexPath}) · ChatGPT 계정 로그인이 필요합니다.
                </div>
              {:else}
                <div class="text-xs text-slate-400">
                  Codex 세션도 함께 쓰려면 원클릭으로 설치하고 로그인할 수 있습니다.
                </div>
              {/if}
            </div>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            {#if !codexEnv?.installed}
              <button
                class="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-medium transition cursor-pointer"
                disabled={codexInstalling}
                onclick={handleCodexInstall}
              >
                {codexInstalling ? '설치 중...' : 'Codex 자동 설치'}
              </button>
            {:else if !codexEnv?.loggedIn}
              <button
                class="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-medium transition cursor-pointer"
                disabled={codexLoggingIn}
                onclick={handleCodexLogin}
              >
                {codexLoggingIn ? '로그인 대기 중...' : 'ChatGPT 로그인'}
              </button>
            {/if}
          </div>
        </div>

        {#if codexLog}
          <pre class="mt-3 max-h-28 overflow-y-auto rounded-lg bg-slate-950/90 border border-slate-800 p-3 text-xs text-slate-300 whitespace-pre-wrap font-mono">{codexLog}</pre>
        {/if}
      </div>

      <!-- Step 4: Default Workspace -->
      <div class="rounded-xl border border-slate-700/80 bg-slate-800/40 p-4">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-7 h-7 rounded-full bg-slate-700 text-slate-200 flex items-center justify-center text-xs font-bold shrink-0">
              3
            </div>
            <div class="min-w-0">
              <div class="font-semibold text-slate-100">기본 작업 폴더</div>
              <div class="text-xs text-slate-400 truncate" title={selectedCwd}>
                {selectedCwd || env.defaultCwd}
              </div>
              <div class="text-[11px] text-slate-500 mt-0.5">
                기본값으로 Documents\velko\project 폴더가 자동 생성됩니다.
              </div>
            </div>
          </div>
          <button
            class="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-700/70 text-slate-200 text-xs shrink-0 transition cursor-pointer"
            onclick={handlePickWorkspace}
          >
            폴더 변경
          </button>
        </div>
      </div>
    </div>

    <!-- Footer Actions -->
    <div class="mt-6 flex items-center justify-between gap-3 pt-4 border-t border-slate-800">
      <div class="text-xs text-slate-500">
        포터블 데이터: <span class="text-slate-400 font-mono">{env.portableDataDir}</span>
      </div>

      <div class="flex items-center gap-2">
        <button
          class="px-3.5 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs transition cursor-pointer"
          onclick={onRefresh}
        >
          상태 새로고침
        </button>
        <button
          class="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-700 disabled:text-slate-400 text-white text-sm font-semibold shadow-lg shadow-indigo-600/20 transition cursor-pointer"
          disabled={!anyReady}
          onclick={handleStart}
        >
          Velko 시작하기 →
        </button>
      </div>
    </div>
  </div>
</div>
