<script lang="ts">
  import type { AgentType, Category, SearchHit, Session } from '@shared/types';
  import velkoIcon from '../../assets/velko-icon.png';

  interface Props {
    appVersion?: string;
    width?: number;
    sessions: Session[];
    categories: Category[];
    activeSessionId: string | null;
    searchQuery: string;
    searchHits: Map<string, SearchHit> | null;
    onSearchChange: (q: string) => void;
    onSelectSession: (id: string, messageId?: string, searchTerm?: string) => void;
    onNewSession: (categoryId?: string | null, agent?: AgentType) => void;
    onPinSession: (s: Session) => void;
    onArchiveSession: (s: Session) => void;
    onTrashSession: (s: Session) => void;
    onRestoreSession: (s: Session) => void;
    onPermanentDelete: (s: Session) => void;
    onEmptyTrash: () => void;
    onCreateCategory: (name: string) => void;
    onToggleCategory: (c: Category) => void;
    onDeleteCategory: (c: Category) => void;
    onMoveToCategory: (sessionId: string, categoryId: string | null) => void;
    onOpenUsage: () => void;
    onOpenSettings: () => void;
    onOpenShortcuts?: () => void;
    onCollapse?: () => void;
  }

  let {
    appVersion = '',
    width = 288,
    sessions,
    categories,
    activeSessionId,
    searchQuery,
    searchHits,
    onSearchChange,
    onSelectSession,
    onNewSession,
    onPinSession,
    onArchiveSession,
    onTrashSession,
    onRestoreSession,
    onPermanentDelete,
    onEmptyTrash,
    onCreateCategory,
    onToggleCategory,
    onDeleteCategory,
    onMoveToCategory,
    onOpenUsage,
    onOpenSettings,
    onOpenShortcuts,
    onCollapse
  }: Props = $props();

  let showArchived = $state(false);
  let showTrash = $state(false);
  let agentFilter = $state<'all' | AgentType>('all');
  let addingCat = $state(false);
  let newCatName = $state('');
  let draggingSessionId = $state<string | null>(null);
  let searchInputEl = $state<HTMLInputElement | null>(null);
  let newSessionMenuOpen = $state(false);
  let newSessionMenuEl = $state<HTMLDivElement | null>(null);

  export function focusSearch() {
    searchInputEl?.focus();
    searchInputEl?.select();
  }

  const filteredSessions = $derived.by(() => {
    let list = sessions;
    if (agentFilter !== 'all') {
      list = list.filter((s) => s.agent === agentFilter);
    }
    if (searchQuery.trim() && searchHits) {
      list = list.filter((s) => searchHits.has(s.id));
    }
    return list;
  });

  function splitHighlight(text: string, query: string): Array<{ text: string; hit: boolean }> {
    const q = query.trim();
    if (!q || !text) return [{ text, hit: false }];
    const lowerText = text.toLowerCase();
    const lowerQ = q.toLowerCase();
    const parts: Array<{ text: string; hit: boolean }> = [];
    let pos = 0;
    while (pos < text.length) {
      const idx = lowerText.indexOf(lowerQ, pos);
      if (idx === -1) {
        parts.push({ text: text.slice(pos), hit: false });
        break;
      }
      if (idx > pos) parts.push({ text: text.slice(pos, idx), hit: false });
      parts.push({ text: text.slice(idx, idx + q.length), hit: true });
      pos = idx + q.length;
    }
    return parts.length > 0 ? parts : [{ text, hit: false }];
  }

  const activeSessions = $derived(filteredSessions.filter((s) => !s.archived && !s.trashedAt));
  const archivedSessions = $derived(filteredSessions.filter((s) => s.archived && !s.trashedAt));
  const trashedSessions = $derived(sessions.filter((s) => s.trashedAt !== null));
  const uncategorized = $derived(activeSessions.filter((s) => !s.categoryId));

  function sessionsInCategory(catId: string): Session[] {
    return activeSessions.filter((s) => s.categoryId === catId);
  }

  function submitCategory() {
    if (newCatName.trim()) {
      onCreateCategory(newCatName.trim());
      newCatName = '';
    }
    addingCat = false;
  }

  let nowTick = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => {
      nowTick = Date.now();
    }, 60_000);
    return () => clearInterval(id);
  });

  function folderName(cwd: string): string {
    const cleaned = (cwd || '').replace(/[\\/]+$/, '');
    const parts = cleaned.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || cleaned || '-';
  }

  function formatRelativeTime(ts: number, nowMs: number): string {
    if (!ts) return '';
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
    if (diffSec < 60) return '방금';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}분 전`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}시간 전`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `${diffDay}일 전`;
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  const useNewSessionMenu = $derived(width < 240);
  const hideVersion = $derived(width < 278);

  $effect(() => {
    if (!useNewSessionMenu && newSessionMenuOpen) {
      newSessionMenuOpen = false;
    }
  });

  function handleWindowClick(e: MouseEvent) {
    if (!newSessionMenuOpen) return;
    const target = e.target as Node | null;
    if (newSessionMenuEl && target && newSessionMenuEl.contains(target)) return;
    newSessionMenuOpen = false;
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (newSessionMenuOpen && e.key === 'Escape') {
      newSessionMenuOpen = false;
    }
  }

  function pickNewSessionAgent(agent: AgentType) {
    newSessionMenuOpen = false;
    onNewSession(null, agent);
  }

  function handleDrop(e: DragEvent, catId: string | null) {
    e.preventDefault();
    if (draggingSessionId) {
      onMoveToCategory(draggingSessionId, catId);
      draggingSessionId = null;
    }
  }
</script>

<svelte:window onclick={handleWindowClick} onkeydown={handleWindowKeydown} />

<aside
  style="width: {width}px"
  class="shrink-0 h-full flex flex-col border-r border-slate-800/90 bg-slate-950 select-none"
>
  <!-- Top Bar (Integrated Titlebar) -->
  <div class="velko-drag h-12 px-2.5 flex items-center justify-between gap-1.5 border-b border-slate-800/80 shrink-0">
    <div class="flex items-center gap-1.5 min-w-0 overflow-hidden">
      <img src={velkoIcon} alt="Velko" class="w-7 h-7 rounded-lg shadow-sm shrink-0" />
      <div class="flex items-baseline gap-1 min-w-0 overflow-hidden">
        <span class="font-bold text-[15px] text-slate-100 tracking-tight truncate">Velko</span>
        {#if appVersion && !hideVersion}
          <span class="text-[10px] text-slate-500 font-mono shrink-0">v{appVersion}</span>
        {/if}
      </div>
    </div>
    <div class="flex items-center gap-1 shrink-0">
      {#if useNewSessionMenu}
        <div class="relative velko-no-drag" bind:this={newSessionMenuEl}>
          <button
            type="button"
            class="px-2 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium transition cursor-pointer whitespace-nowrap flex items-center gap-1"
            title="새 세션 만들기 (Ctrl+N)"
            aria-expanded={newSessionMenuOpen}
            aria-haspopup="menu"
            onclick={() => (newSessionMenuOpen = !newSessionMenuOpen)}
          >
            <span>+ 새 세션</span>
            <span class="text-[9px] opacity-80">▾</span>
          </button>
          {#if newSessionMenuOpen}
            <div
              role="menu"
              class="absolute right-0 top-full mt-1.5 w-44 rounded-xl border border-slate-700/90 bg-slate-900 shadow-2xl p-1 z-50"
            >
              <button
                type="button"
                role="menuitem"
                class="w-full px-2.5 py-2 rounded-lg text-left text-xs text-slate-100 hover:bg-indigo-600/25 flex items-center justify-between gap-2 transition cursor-pointer"
                onclick={() => pickNewSessionAgent('antigravity')}
              >
                <span class="flex items-center gap-1.5 font-medium">
                  <span class="text-indigo-400">✦</span>
                  <span>Antigravity</span>
                </span>
                <span class="text-[10px] text-slate-500 font-mono">Ctrl+N</span>
              </button>
              <button
                type="button"
                role="menuitem"
                class="w-full px-2.5 py-2 rounded-lg text-left text-xs text-slate-100 hover:bg-emerald-600/25 flex items-center justify-between gap-2 transition cursor-pointer"
                onclick={() => pickNewSessionAgent('codex')}
              >
                <span class="flex items-center gap-1.5 font-medium">
                  <span class="text-emerald-400">◈</span>
                  <span>Codex</span>
                </span>
              </button>
            </div>
          {/if}
        </div>
      {:else}
        <button
          class="px-1.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium transition cursor-pointer whitespace-nowrap"
          title="새 Antigravity 세션 (Ctrl+N)"
          onclick={() => onNewSession(null, 'antigravity')}
        >
          + AGY
        </button>
        <button
          class="px-1.5 py-1.5 rounded-lg bg-emerald-700/80 hover:bg-emerald-600 text-white text-[11px] font-medium transition cursor-pointer whitespace-nowrap"
          title="새 Codex 세션"
          onclick={() => onNewSession(null, 'codex')}
        >
          + Codex
        </button>
      {/if}
      {#if onCollapse}
        <button
          class="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/90 transition cursor-pointer"
          title="사이드바 접기 (Ctrl+B)"
          aria-label="사이드바 접기"
          onclick={onCollapse}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
            <line x1="6" y1="2.5" x2="6" y2="13.5" />
            <polyline points="10.5 6 8.5 8 10.5 10" />
          </svg>
        </button>
      {/if}
    </div>
  </div>

  <!-- Search + Category Add -->
  <div class="p-2.5 space-y-2 border-b border-slate-800/60">
    <div class="relative">
      <input
        bind:this={searchInputEl}
        type="text"
        value={searchQuery}
        oninput={(e) => onSearchChange((e.target as HTMLInputElement).value)}
        placeholder="세션 · 대화 검색 (Ctrl+K)"
        class="w-full rounded-lg bg-slate-900 border border-slate-800 focus:border-indigo-500 focus:outline-none px-3 py-1.5 text-xs text-slate-200 placeholder-slate-500"
      />
      {#if searchQuery}
        <button
          class="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 text-xs cursor-pointer"
          onclick={() => onSearchChange('')}
        >
          ✕
        </button>
      {/if}
    </div>

    <div class="flex items-center justify-between px-1">
      <div class="flex items-center gap-1">
        {#each [['all', '전체'], ['antigravity', 'AGY'], ['codex', 'Codex']] as [val, label]}
          <button
            class="px-1.5 py-0.5 rounded text-[10px] cursor-pointer {agentFilter === val
              ? 'bg-slate-800 text-white font-semibold'
              : 'text-slate-500 hover:text-slate-300'}"
            onclick={() => (agentFilter = val as 'all' | AgentType)}
          >
            {label}
          </button>
        {/each}
      </div>
      <button
        class="text-[11px] text-slate-400 hover:text-indigo-300 cursor-pointer"
        onclick={() => (addingCat = !addingCat)}
      >
        + 카테고리
      </button>
    </div>

    {#if addingCat}
      <form class="flex gap-1" onsubmit={(e) => { e.preventDefault(); submitCategory(); }}>
        <input
          type="text"
          bind:value={newCatName}
          placeholder="카테고리 이름"
          class="flex-1 rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
        />
        <button type="submit" class="px-2 py-1 rounded bg-indigo-600 text-white text-xs cursor-pointer">추가</button>
      </form>
    {/if}
  </div>

  <!-- Session Lists -->
  <div class="flex-1 overflow-y-auto px-2 py-2 space-y-3">
    <!-- Custom Categories -->
    {#each categories as cat (cat.id)}
      {@const items = sessionsInCategory(cat.id)}
      {@const isExpanded = !cat.collapsed || Boolean(searchQuery.trim()) || items.some((s) => s.id === activeSessionId)}
      <div
        role="region"
        aria-label={cat.name}
        ondragover={(e) => e.preventDefault()}
        ondrop={(e) => handleDrop(e, cat.id)}
        class="rounded-lg"
      >
        <div class="group flex items-center justify-between px-1.5 py-1 text-xs text-slate-400 hover:text-slate-200">
          <button
            class="flex items-center gap-1.5 font-medium truncate cursor-pointer"
            onclick={() => onToggleCategory(cat)}
          >
            <span class="text-[10px]">{isExpanded ? '▾' : '▸'}</span>
            <span class="truncate">{cat.name}</span>
            <span class="text-[10px] text-slate-500">({items.length})</span>
          </button>
          <div class="hidden group-hover:flex items-center gap-1">
            <button
              class="text-[11px] px-1 hover:text-indigo-300 cursor-pointer"
              title="이 카테고리에 새 세션"
              onclick={() => onNewSession(cat.id)}
            >+</button>
            <button
              class="text-[11px] px-1 hover:text-rose-400 cursor-pointer"
              title="카테고리 삭제"
              onclick={() => onDeleteCategory(cat)}
            >✕</button>
          </div>
        </div>

        {#if isExpanded}
          <div class="space-y-0.5 mt-0.5">
            {#each items as s (s.id)}
              {@render sessionRow(s, false)}
            {/each}
          </div>
        {/if}
      </div>
    {/each}

    <!-- Default Sessions -->
    <div
      role="region"
      aria-label="기본 세션"
      ondragover={(e) => e.preventDefault()}
      ondrop={(e) => handleDrop(e, null)}
    >
      {#if categories.length > 0}
        <div class="px-1.5 py-1 text-[11px] font-medium text-slate-500">세션 ({uncategorized.length})</div>
      {/if}
      <div class="space-y-0.5">
        {#each uncategorized as s (s.id)}
          {@render sessionRow(s, false)}
        {/each}
      </div>
    </div>

    <!-- Archived -->
    {#if archivedSessions.length > 0}
      <div class="pt-2 border-t border-slate-800/70">
        <button
          class="w-full flex items-center justify-between px-1.5 py-1 text-xs text-slate-500 hover:text-slate-300 cursor-pointer"
          onclick={() => (showArchived = !showArchived)}
        >
          <span>{showArchived ? '▾' : '▸'} 보관함 ({archivedSessions.length})</span>
        </button>
        {#if showArchived}
          <div class="space-y-0.5 mt-0.5">
            {#each archivedSessions as s (s.id)}
              {@render sessionRow(s, false)}
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <!-- Trash -->
    {#if trashedSessions.length > 0}
      <div class="pt-2 border-t border-slate-800/70">
        <div class="flex items-center justify-between px-1.5 py-1">
          <button
            class="text-xs text-slate-500 hover:text-slate-300 cursor-pointer"
            onclick={() => (showTrash = !showTrash)}
          >
            {showTrash ? '▾' : '▸'} 휴지통 ({trashedSessions.length})
          </button>
          {#if showTrash}
            <button
              class="text-[11px] text-rose-400 hover:text-rose-300 cursor-pointer"
              onclick={onEmptyTrash}
            >
              비우기
            </button>
          {/if}
        </div>
        {#if showTrash}
          <div class="space-y-0.5 mt-0.5">
            {#each trashedSessions as s (s.id)}
              {@render sessionRow(s, true)}
            {/each}
          </div>
        {/if}
      </div>
    {/if}
  </div>

  <!-- Bottom Bar -->
  <div class="sidebar-bottom-bar p-2.5 border-t border-slate-800/80 flex items-center justify-between gap-2 bg-slate-950/90">
    <button
      class="flex-1 py-1.5 px-2.5 rounded-lg border border-slate-800 hover:bg-slate-900 text-xs text-slate-300 flex items-center justify-center transition cursor-pointer"
      onclick={onOpenUsage}
      title="사용량 보고서"
      aria-label="사용량 보고서"
    >
      <span>📊</span>
      <span class="sidebar-bottom-label">사용량</span>
    </button>
    <button
      class="flex-1 py-1.5 px-2.5 rounded-lg border border-slate-800 hover:bg-slate-900 text-xs text-slate-300 flex items-center justify-center gap-1.5 transition cursor-pointer"
      onclick={onOpenSettings}
    >
      <span>⚙</span>
      <span class="sidebar-bottom-label">설정</span>
    </button>
    {#if onOpenShortcuts}
      <button
        class="py-1.5 px-2.5 rounded-lg border border-slate-800 hover:bg-slate-900 text-xs text-slate-400 hover:text-slate-100 font-mono transition cursor-pointer shrink-0"
        title="키보드 단축키 (? / Ctrl+/)"
        aria-label="키보드 단축키"
        onclick={onOpenShortcuts}
      >
        ?
      </button>
    {/if}
  </div>
</aside>

{#snippet sessionRow(s: Session, isTrashed: boolean)}
  {@const qTrim = searchQuery.trim()}
  {@const hit = qTrim && searchHits ? searchHits.get(s.id) ?? null : null}
  {@const firstMsgId = hit?.messages[0]?.messageId}
  <div
    draggable={!isTrashed}
    ondragstart={() => (draggingSessionId = s.id)}
    class="group relative flex flex-col gap-1 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition {activeSessionId === s.id
      ? 'bg-indigo-600/20 text-white border border-indigo-500/40'
      : 'text-slate-300 hover:bg-slate-900 border border-transparent'}"
    onclick={() => onSelectSession(s.id, firstMsgId, qTrim || undefined)}
    onkeydown={(e) => { if (e.key === 'Enter') onSelectSession(s.id, firstMsgId, qTrim || undefined); }}
    role="button"
    tabindex="0"
    title="#{s.seq} {s.title}&#10;{s.cwd}"
  >
    <!-- 1행: 제목 + 상태점 + 마지막 활동 시간 -->
    <div class="flex items-center justify-between gap-2 min-w-0">
      <div class="flex items-center gap-1.5 min-w-0 flex-1">
        {#if s.pinned && !isTrashed}
          <span class="text-[10px] text-amber-400 shrink-0" title="핀 고정">📌</span>
        {/if}
        <span class="truncate text-[13px] leading-tight {s.unread ? 'font-semibold text-white' : 'font-medium text-slate-200'}">
          {#if qTrim}
            {#each splitHighlight(s.title, qTrim) as seg}
              {#if seg.hit}<mark class="bg-amber-400/35 text-amber-100 rounded px-0.5">{seg.text}</mark>{:else}{seg.text}{/if}
            {/each}
          {:else}
            {s.title}
          {/if}
        </span>
        {#if s.cronEnabled && !isTrashed}
          <span class="text-[10px] text-slate-400 shrink-0" title="예약 실행 활성">⏰</span>
        {/if}
        {#if s.runState === 'running' || s.runState === 'spawning'}
          <span class="w-2 h-2 rounded-full bg-sky-400 animate-pulse shrink-0" title="응답 중"></span>
        {:else if s.unread && !isTrashed}
          <span class="w-2 h-2 rounded-full bg-rose-500 shrink-0" title="읽지 않은 응답"></span>
        {/if}
      </div>
      <span class="text-[10px] text-slate-500 shrink-0 group-hover:opacity-0 transition-opacity">
        {formatRelativeTime(s.lastActiveAt || s.createdAt, nowTick)}
      </span>
    </div>

    <!-- 2행: 작업 폴더 + 세션 번호 + 에이전트 배지 -->
    <div class="flex items-center justify-between gap-2 min-w-0 text-[11px] text-slate-500">
      <div class="flex items-center gap-1.5 min-w-0">
        <span class="truncate" title={s.cwd}>📁 {folderName(s.cwd)}</span>
        <span class="opacity-50">·</span>
        <span class="font-mono text-[10px] shrink-0 {hit?.seqMatched ? 'bg-amber-400/30 text-amber-200 rounded px-1' : ''}">#{s.seq}</span>
      </div>
      <span
        class="text-[9px] px-1.5 py-0.2 rounded font-semibold shrink-0 {s.agent === 'codex'
          ? 'bg-emerald-950/80 text-emerald-300 border border-emerald-500/30'
          : 'bg-indigo-950/80 text-indigo-300 border border-indigo-500/30'}"
      >
        {s.agent === 'codex' ? 'CDX' : 'AGY'}
      </span>
    </div>

    <!-- 검색 매칭 대화 스니펫 미리보기 -->
    {#if hit && hit.messages.length > 0 && !isTrashed}
      <div
        class="mt-1 pt-1.5 border-t border-slate-800/80 space-y-1"
        onclick={(e) => e.stopPropagation()}
        onkeydown={(e) => e.stopPropagation()}
        role="group"
      >
        {#each hit.messages as m (m.messageId)}
          <button
            type="button"
            class="w-full text-left px-1.5 py-1 rounded bg-slate-900/90 hover:bg-slate-800 border border-slate-800/80 hover:border-amber-400/40 transition cursor-pointer flex items-start gap-1.5"
            title="클릭하여 해당 대화 위치로 이동"
            onclick={() => onSelectSession(s.id, m.messageId, qTrim)}
          >
            <span
              class="text-[9px] font-semibold px-1 py-0.5 rounded shrink-0 mt-0.5 {m.role === 'user'
                ? 'bg-indigo-500/20 text-indigo-300'
                : 'bg-slate-700/80 text-slate-300'}"
            >
              {m.role === 'user' ? '나' : 'AI'}
            </span>
            <span class="text-[11px] text-slate-300 leading-snug line-clamp-2 break-all">
              {#each splitHighlight(m.snippet, qTrim) as seg}
                {#if seg.hit}<mark class="bg-amber-400/35 text-amber-100 rounded px-0.5">{seg.text}</mark>{:else}{seg.text}{/if}
              {/each}
            </span>
          </button>
        {/each}
        {#if hit.matchCount > hit.messages.length}
          <div class="text-[10px] text-slate-500 pl-1">
            +{hit.matchCount - hit.messages.length}건 더 일치
          </div>
        {/if}
      </div>
    {/if}

    <!-- Hover Actions -->
    <div
      class="hidden group-hover:flex items-center gap-0.5 bg-slate-900/95 border border-slate-700/80 rounded px-1 py-0.5 absolute top-1.5 right-1.5 shadow"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => e.stopPropagation()}
      role="group"
    >
      {#if isTrashed}
        <button
          class="px-1 py-0.5 hover:text-emerald-400 text-[11px] cursor-pointer"
          title="복원"
          onclick={() => onRestoreSession(s)}
        >↩</button>
        <button
          class="px-1 py-0.5 hover:text-rose-400 text-[11px] cursor-pointer"
          title="영구 삭제"
          onclick={() => onPermanentDelete(s)}
        >🗑</button>
      {:else}
        <button
          class="px-1 py-0.5 hover:text-amber-300 text-[11px] cursor-pointer"
          title={s.pinned ? '핀 해제' : '핀 고정'}
          onclick={() => onPinSession(s)}
        >📌</button>
        <button
          class="px-1 py-0.5 hover:text-sky-300 text-[11px] cursor-pointer"
          title={s.archived ? '보관 해제' : '보관'}
          onclick={() => onArchiveSession(s)}
        >📦</button>
        <button
          class="px-1 py-0.5 hover:text-rose-400 text-[11px] cursor-pointer"
          title="휴지통으로 이동"
          onclick={() => onTrashSession(s)}
        >✕</button>
      {/if}
    </div>
  </div>
{/snippet}
