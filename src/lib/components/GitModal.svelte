<script lang="ts">
  import type { GitCommitInfo } from '@shared/types';

  interface Props {
    cwd: string;
    branch: string | null;
    onClose: () => void;
  }

  let { cwd, branch, onClose }: Props = $props();

  interface DiffLine {
    type: 'hunk' | 'add' | 'del' | 'ctx' | 'meta';
    oldNo: number | null;
    newNo: number | null;
    text: string;
  }

  interface ParsedDiffFile {
    id: string;
    oldPath: string;
    newPath: string;
    displayPath: string;
    status: 'added' | 'deleted' | 'renamed' | 'modified';
    isBinary: boolean;
    additions: number;
    deletions: number;
    lines: DiffLine[];
  }

  interface ParsedCommit {
    sha: string;
    author: string;
    date: string;
    subject: string;
    body: string;
    files: ParsedDiffFile[];
    totalAdditions: number;
    totalDeletions: number;
  }

  const WORKING_KEY = '__WORKING__';

  let commits = $state<GitCommitInfo[]>([]);
  let workingInfo = $state<{ hasChanges: boolean; changedCount: number; diff: string }>({
    hasChanges: false,
    changedCount: 0,
    diff: ''
  });
  let commitFilter = $state('');
  let selectedSha = $state<string | null>(null);
  let diffText = $state('');
  let loading = $state(true);
  let loadingDiff = $state(false);
  let rawMode = $state(false);
  let copiedSha = $state(false);
  let collapsedFiles = $state<Record<string, boolean>>({});
  let detailScrollEl = $state<HTMLDivElement | null>(null);

  const isWorkingSelected = $derived(selectedSha === WORKING_KEY);

  const filteredCommits = $derived.by(() => {
    const q = commitFilter.trim().toLowerCase();
    if (!q) return commits;
    return commits.filter(
      (c) =>
        c.subject.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q) ||
        c.shortSha.toLowerCase().includes(q) ||
        c.sha.toLowerCase().includes(q)
    );
  });

  function parseGitShow(raw: string): ParsedCommit | null {
    if (!raw || !raw.trim()) return null;
    const lines = raw.replace(/\r\n/g, '\n').split('\n');

    let sha = '';
    let author = '';
    let date = '';
    let subject = '';
    let body = '';
    let idx = 0;

    if (lines[0]?.startsWith('commit ')) {
      // Header lines (commit, Merge, Author, Date)
      while (idx < lines.length) {
        const line = lines[idx];
        if (line.startsWith('commit ')) {
          sha = line.slice(7).trim();
        } else if (line.startsWith('Author:')) {
          author = line.slice(7).trim();
        } else if (line.startsWith('Date:')) {
          date = line.slice(5).trim();
        } else if (line.trim() === '') {
          idx++;
          break;
        }
        idx++;
      }

      // Commit message lines (indented by 4 spaces)
      const msgLines: string[] = [];
      while (idx < lines.length) {
        const line = lines[idx];
        if (line.startsWith('diff --git ') || line === '---') break;
        if (line.startsWith('    ')) {
          msgLines.push(line.slice(4));
        } else if (line.trim() === '') {
          msgLines.push('');
        } else {
          break;
        }
        idx++;
      }
      const trimmedMsg = msgLines.join('\n').trim();
      const [subjectLine, ...restMsg] = trimmedMsg.split('\n');
      subject = subjectLine || '';
      body = restMsg.join('\n').trim();
    }

    // Jump to first `diff --git `
    while (idx < lines.length && !lines[idx].startsWith('diff --git ')) {
      idx++;
    }

    const files: ParsedDiffFile[] = [];
    let currentFile: ParsedDiffFile | null = null;
    let oldLine = 0;
    let newLine = 0;
    let inHunk = false;

    for (; idx < lines.length; idx++) {
      const line = lines[idx];
      if (line.startsWith('diff --git ')) {
        const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
        const oldPath = m ? m[1] : line.slice(11);
        const newPath = m ? m[2] : oldPath;
        currentFile = {
          id: `file-${files.length}`,
          oldPath,
          newPath,
          displayPath: oldPath === newPath ? newPath : `${oldPath} → ${newPath}`,
          status: oldPath === newPath ? 'modified' : 'renamed',
          isBinary: false,
          additions: 0,
          deletions: 0,
          lines: []
        };
        files.push(currentFile);
        inHunk = false;
        continue;
      }
      if (!currentFile) continue;

      if (!inHunk) {
        if (line.startsWith('new file mode')) {
          currentFile.status = 'added';
          continue;
        }
        if (line.startsWith('deleted file mode')) {
          currentFile.status = 'deleted';
          continue;
        }
        if (line.startsWith('rename from ') || line.startsWith('rename to ')) {
          currentFile.status = 'renamed';
          continue;
        }
        if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
          currentFile.isBinary = true;
          continue;
        }
        if (line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('similarity index') || line.startsWith('old mode') || line.startsWith('new mode')) {
          continue;
        }
      }

      if (line.startsWith('@@ ')) {
        const hm = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
        oldLine = hm ? Number(hm[1]) : 1;
        newLine = hm ? Number(hm[2]) : 1;
        inHunk = true;
        currentFile.lines.push({ type: 'hunk', oldNo: null, newNo: null, text: line });
        continue;
      }

      if (inHunk) {
        if (line.startsWith('+')) {
          currentFile.additions++;
          currentFile.lines.push({ type: 'add', oldNo: null, newNo: newLine++, text: line.slice(1) });
        } else if (line.startsWith('-')) {
          currentFile.deletions++;
          currentFile.lines.push({ type: 'del', oldNo: oldLine++, newNo: null, text: line.slice(1) });
        } else if (line.startsWith('\\')) {
          currentFile.lines.push({ type: 'meta', oldNo: null, newNo: null, text: line });
        } else {
          currentFile.lines.push({
            type: 'ctx',
            oldNo: oldLine++,
            newNo: newLine++,
            text: line.startsWith(' ') ? line.slice(1) : line
          });
        }
      }
    }

    const totalAdditions = files.reduce((acc, f) => acc + f.additions, 0);
    const totalDeletions = files.reduce((acc, f) => acc + f.deletions, 0);

    return {
      sha,
      author,
      date,
      subject,
      body,
      files,
      totalAdditions,
      totalDeletions
    };
  }

  const parsed = $derived.by(() => (loadingDiff ? null : parseGitShow(diffText)));
  const selectedCommitInfo = $derived(commits.find((c) => c.sha === selectedSha) ?? null);

  async function loadAll(preserveSelection = false) {
    loading = true;
    const [w, c] = await Promise.all([
      window.velko.getGitWorkingDiff(cwd),
      window.velko.getGitCommits(cwd)
    ]);
    workingInfo = w;
    commits = c;
    loading = false;

    if (preserveSelection && selectedSha) {
      if (selectedSha === WORKING_KEY) {
        if (w.hasChanges) {
          selectWorking();
          return;
        }
      } else if (c.some((x) => x.sha === selectedSha)) {
        await selectCommit(selectedSha);
        return;
      }
    }

    if (w.hasChanges) {
      selectWorking();
    } else if (c.length > 0) {
      await selectCommit(c[0].sha);
    } else {
      selectedSha = null;
      diffText = '';
    }
  }

  $effect(() => {
    void loadAll(false);
  });

  function selectWorking() {
    selectedSha = WORKING_KEY;
    loadingDiff = false;
    collapsedFiles = {};
    diffText = workingInfo.diff;
    if (detailScrollEl) detailScrollEl.scrollTop = 0;
  }

  async function selectCommit(sha: string) {
    selectedSha = sha;
    loadingDiff = true;
    collapsedFiles = {};
    diffText = '';
    diffText = await window.velko.getGitCommitDiff(cwd, sha);
    loadingDiff = false;
    if (detailScrollEl) detailScrollEl.scrollTop = 0;
  }

  function toggleFile(id: string) {
    collapsedFiles = { ...collapsedFiles, [id]: !collapsedFiles[id] };
  }

  function setAllCollapsed(collapsed: boolean) {
    if (!parsed) return;
    const next: Record<string, boolean> = {};
    for (const f of parsed.files) next[f.id] = collapsed;
    collapsedFiles = next;
  }

  function scrollToFile(id: string) {
    if (collapsedFiles[id]) {
      collapsedFiles = { ...collapsedFiles, [id]: false };
    }
    requestAnimationFrame(() => {
      const el = detailScrollEl?.querySelector<HTMLElement>(`[data-diff-file="${id}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  async function copySha(sha: string) {
    try {
      await navigator.clipboard.writeText(sha);
      copiedSha = true;
      setTimeout(() => (copiedSha = false), 1400);
    } catch {
      // ignore
    }
  }

  function statusBadge(status: ParsedDiffFile['status']): { letter: string; cls: string; title: string } {
    if (status === 'added') {
      return { letter: 'A', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40', title: '추가됨' };
    }
    if (status === 'deleted') {
      return { letter: 'D', cls: 'bg-rose-500/20 text-rose-300 border-rose-500/40', title: '삭제됨' };
    }
    if (status === 'renamed') {
      return { letter: 'R', cls: 'bg-purple-500/20 text-purple-300 border-purple-500/40', title: '이름 변경' };
    }
    return { letter: 'M', cls: 'bg-sky-500/20 text-sky-300 border-sky-500/40', title: '수정됨' };
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-5"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div class="w-[92vw] max-w-[1680px] h-[90vh] rounded-2xl border border-slate-700 bg-slate-950 shadow-2xl flex flex-col overflow-hidden">
    <!-- Top Bar -->
    <div class="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3">
      <div class="flex items-center gap-2 text-sm font-semibold text-slate-100 min-w-0">
        <span>⎇ Git 히스토리</span>
        {#if branch}
          <span class="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-500/30 text-xs text-emerald-300 font-mono">
            {branch}
          </span>
        {/if}
        <span class="text-xs text-slate-500 font-mono truncate">{cwd}</span>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <button
          class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-300 cursor-pointer disabled:opacity-50"
          disabled={loading}
          onclick={() => loadAll(true)}
          title="변경사항 및 커밋 목록 새로고침"
        >
          ↻ 새로고침
        </button>
        {#if parsed && parsed.files.length > 0 && !rawMode}
          <button
            class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-300 cursor-pointer"
            onclick={() => setAllCollapsed(false)}
          >
            모두 펼치기
          </button>
          <button
            class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-300 cursor-pointer"
            onclick={() => setAllCollapsed(true)}
          >
            모두 접기
          </button>
        {/if}
        <button
          class="px-2.5 py-1 rounded-lg border text-[11px] cursor-pointer transition {rawMode
            ? 'bg-indigo-600/25 border-indigo-500/50 text-indigo-200'
            : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-300'}"
          onclick={() => (rawMode = !rawMode)}
        >
          {rawMode ? '구조 보기' : '원문'}
        </button>
        <button
          class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
          onclick={onClose}
        >
          닫기
        </button>
      </div>
    </div>

    <div class="flex-1 flex min-h-0">
      <!-- Left: Commit List -->
      <div class="w-80 shrink-0 border-r border-slate-800 flex flex-col min-h-0 bg-slate-950">
        <div class="p-2 border-b border-slate-800/80">
          <input
            type="text"
            bind:value={commitFilter}
            placeholder="커밋 메시지 · 작성자 · SHA 필터..."
            class="w-full rounded-lg bg-slate-900 border border-slate-800 focus:border-indigo-500 focus:outline-none px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500"
          />
        </div>
        <div class="flex-1 overflow-y-auto p-2 space-y-1">
          {#if loading}
            <div class="p-3 text-xs text-slate-500">커밋 목록을 불러오는 중...</div>
          {:else}
            <!-- Working Tree Changes Item -->
            {#if workingInfo.hasChanges}
              <button
                class="w-full p-2.5 rounded-lg text-left transition cursor-pointer mb-1.5 {isWorkingSelected
                  ? 'bg-amber-500/20 border border-amber-400/50'
                  : 'bg-amber-950/25 hover:bg-amber-950/45 border border-amber-500/25'}"
                onclick={selectWorking}
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
                    <span class="w-2 h-2 rounded-full bg-amber-400"></span>
                    작업 중인 변경사항
                  </span>
                  <span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
                    {workingInfo.changedCount}개
                  </span>
                </div>
                <div class="mt-1 text-[10px] text-amber-300/75">커밋 전 수정 · 신규 파일 Diff</div>
              </button>
            {:else}
              <div class="px-2.5 py-1.5 mb-1 rounded-lg bg-slate-900/60 border border-slate-800/80 text-[11px] text-emerald-400/80 flex items-center gap-1.5">
                <span>✓</span>
                <span>작업 트리 깨끗함</span>
              </div>
            {/if}

            {#if filteredCommits.length === 0}
              <div class="p-3 text-xs text-slate-500">일치하는 커밋 내역이 없습니다.</div>
            {:else}
              {#each filteredCommits as c (c.sha)}
                <button
                  class="w-full p-2.5 rounded-lg text-left transition cursor-pointer {selectedSha === c.sha
                    ? 'bg-indigo-600/25 border border-indigo-500/40'
                    : 'hover:bg-slate-900 border border-transparent'}"
                  onclick={() => selectCommit(c.sha)}
                >
                  <div class="text-xs font-medium text-slate-100 line-clamp-2 leading-snug">{c.subject}</div>
                  <div class="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                    <span class="font-mono text-indigo-300">{c.shortSha}</span>
                    <span class="truncate ml-2">{c.author} · {c.date}</span>
                  </div>
                </button>
              {/each}
            {/if}
          {/if}
        </div>
      </div>

      <!-- Right: Structured Commit Detail & Colored Diff -->
      <div bind:this={detailScrollEl} class="flex-1 overflow-y-auto p-4 bg-slate-900/40 space-y-4 min-w-0">
        {#if loadingDiff}
          <div class="h-full flex items-center justify-center text-xs text-slate-400">
            커밋 상세를 불러오는 중...
          </div>
        {:else if !diffText}
          <div class="h-full flex items-center justify-center text-xs text-slate-500">
            커밋을 선택하세요.
          </div>
        {:else if rawMode || !parsed}
          <pre class="text-xs font-mono text-slate-200 whitespace-pre-wrap leading-relaxed bg-slate-950/80 border border-slate-800 rounded-xl p-4">{diffText}</pre>
        {:else}
          <!-- Commit / Working Tree Summary Header -->
          <div class="rounded-xl border {isWorkingSelected ? 'border-amber-500/35 bg-amber-950/15' : 'border-slate-800 bg-slate-950/90'} p-4 space-y-2.5">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0 flex-1">
                <h3 class="text-sm font-bold text-white leading-snug flex items-center gap-2">
                  {#if isWorkingSelected}
                    <span class="w-2.5 h-2.5 rounded-full bg-amber-400 shrink-0"></span>
                    <span>작업 중인 변경사항 (Uncommitted)</span>
                  {:else}
                    <span>{parsed.subject || selectedCommitInfo?.subject || '(제목 없음)'}</span>
                  {/if}
                </h3>
                {#if !isWorkingSelected && parsed.body}
                  <p class="mt-1.5 text-xs text-slate-400 whitespace-pre-wrap leading-relaxed">{parsed.body}</p>
                {/if}
              </div>
              {#if !isWorkingSelected && parsed.sha}
                <button
                  type="button"
                  class="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-[11px] font-mono text-indigo-300 shrink-0 cursor-pointer"
                  title="전체 SHA 복사: {parsed.sha}"
                  onclick={() => copySha(parsed.sha)}
                >
                  {copiedSha ? '복사됨!' : parsed.sha.slice(0, 10)}
                </button>
              {/if}
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-[11px] text-slate-400">
              <div class="flex items-center gap-2 min-w-0">
                {#if isWorkingSelected}
                  <span class="text-amber-300/90">스테이징 · 수정 · 신규 파일 통합 미리보기</span>
                {:else}
                  <span class="font-medium text-slate-300 truncate">{parsed.author || selectedCommitInfo?.author}</span>
                  <span class="text-slate-600">·</span>
                  <span class="text-slate-400">{parsed.date || selectedCommitInfo?.date}</span>
                {/if}
              </div>
              <div class="flex items-center gap-2 shrink-0 font-mono">
                <span class="text-slate-300">{parsed.files.length}개 파일</span>
                <span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">+{parsed.totalAdditions}</span>
                <span class="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300">-{parsed.totalDeletions}</span>
              </div>
            </div>
          </div>

          <!-- Changed Files Overview (Click to jump) -->
          {#if parsed.files.length > 0}
            <div class="rounded-xl border border-slate-800 bg-slate-950/75 overflow-hidden">
              <div class="px-3.5 py-2 border-b border-slate-800/80 text-[11px] font-semibold text-slate-400">
                변경된 파일 ({parsed.files.length})
              </div>
              <div class="divide-y divide-slate-800/60 max-h-48 overflow-y-auto">
                {#each parsed.files as f (f.id)}
                  {@const badge = statusBadge(f.status)}
                  {@const sum = Math.max(1, f.additions + f.deletions)}
                  {@const addPct = Math.round((f.additions / sum) * 100)}
                  <button
                    type="button"
                    class="w-full px-3.5 py-1.5 hover:bg-slate-900/90 flex items-center justify-between gap-3 text-left cursor-pointer transition"
                    onclick={() => scrollToFile(f.id)}
                  >
                    <div class="flex items-center gap-2 min-w-0">
                      <span
                        class="w-4 h-4 rounded border text-[9px] font-bold flex items-center justify-center shrink-0 {badge.cls}"
                        title={badge.title}
                      >
                        {badge.letter}
                      </span>
                      <span class="text-xs font-mono text-slate-200 truncate">{f.displayPath}</span>
                    </div>
                    <div class="flex items-center gap-2 shrink-0 font-mono text-[11px]">
                      {#if f.isBinary}
                        <span class="text-slate-500 text-[10px]">binary</span>
                      {:else}
                        {#if f.additions > 0}
                          <span class="text-emerald-400">+{f.additions}</span>
                        {/if}
                        {#if f.deletions > 0}
                          <span class="text-rose-400">-{f.deletions}</span>
                        {/if}
                        <div class="w-12 h-1.5 rounded-full bg-rose-500/60 overflow-hidden">
                          <div class="h-full bg-emerald-400" style="width: {addPct}%"></div>
                        </div>
                      {/if}
                    </div>
                  </button>
                {/each}
              </div>
            </div>
          {/if}

          <!-- Per-File Diff Cards -->
          <div class="space-y-3">
            {#each parsed.files as f (f.id)}
              {@const badge = statusBadge(f.status)}
              {@const isCollapsed = Boolean(collapsedFiles[f.id])}
              <div
                data-diff-file={f.id}
                class="rounded-xl border border-slate-800 bg-slate-950/90 overflow-hidden"
              >
                <!-- File Diff Header -->
                <button
                  type="button"
                  class="w-full px-3.5 py-2 bg-slate-900/95 hover:bg-slate-900 border-b border-slate-800/80 flex items-center justify-between gap-3 text-left cursor-pointer"
                  onclick={() => toggleFile(f.id)}
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="text-slate-500 text-[11px] w-3 shrink-0">{isCollapsed ? '▸' : '▾'}</span>
                    <span
                      class="w-4 h-4 rounded border text-[9px] font-bold flex items-center justify-center shrink-0 {badge.cls}"
                      title={badge.title}
                    >
                      {badge.letter}
                    </span>
                    <span class="text-xs font-mono text-slate-100 truncate">{f.displayPath}</span>
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0 font-mono text-[11px]">
                    {#if f.isBinary}
                      <span class="text-slate-500 text-[10px]">바이너리 파일</span>
                    {:else}
                      <span class="text-emerald-400">+{f.additions}</span>
                      <span class="text-rose-400">-{f.deletions}</span>
                    {/if}
                  </div>
                </button>

                {#if !isCollapsed}
                  {#if f.isBinary}
                    <div class="px-4 py-3 text-xs text-slate-500">바이너리 파일 변경사항은 미리보기를 지원하지 않습니다.</div>
                  {:else if f.lines.length === 0}
                    <div class="px-4 py-3 text-xs text-slate-500">텍스트 변경 내용이 없습니다 (권한 변경 또는 빈 파일).</div>
                  {:else}
                    <div class="overflow-x-auto">
                      <table class="w-full border-collapse font-mono text-[11.5px] leading-[1.55]">
                        <tbody>
                          {#each f.lines as dl}
                            {#if dl.type === 'hunk'}
                              <tr class="bg-sky-950/45 text-sky-300/90 border-y border-slate-800/60">
                                <td class="select-none px-2 py-0.5 text-right text-sky-400/50 w-10">···</td>
                                <td class="select-none px-2 py-0.5 text-right text-sky-400/50 w-10 border-r border-slate-800/70">···</td>
                                <td class="px-3 py-0.5 whitespace-pre">{dl.text}</td>
                              </tr>
                            {:else if dl.type === 'add'}
                              <tr class="bg-emerald-950/45 hover:bg-emerald-950/65">
                                <td class="select-none px-2 py-0 text-right text-slate-600 w-10"></td>
                                <td class="select-none px-2 py-0 text-right text-emerald-500/75 w-10 border-r border-emerald-500/25">{dl.newNo}</td>
                                <td class="px-3 py-0 text-emerald-200 whitespace-pre"><span class="select-none text-emerald-400 mr-1.5">+</span>{dl.text}</td>
                              </tr>
                            {:else if dl.type === 'del'}
                              <tr class="bg-rose-950/45 hover:bg-rose-950/65">
                                <td class="select-none px-2 py-0 text-right text-rose-500/75 w-10">{dl.oldNo}</td>
                                <td class="select-none px-2 py-0 text-right text-slate-600 w-10 border-r border-rose-500/25"></td>
                                <td class="px-3 py-0 text-rose-200 whitespace-pre"><span class="select-none text-rose-400 mr-1.5">-</span>{dl.text}</td>
                              </tr>
                            {:else if dl.type === 'meta'}
                              <tr class="bg-slate-900/60 text-slate-500">
                                <td colspan="2" class="border-r border-slate-800/70"></td>
                                <td class="px-3 py-0.5 italic text-[11px]">{dl.text}</td>
                              </tr>
                            {:else}
                              <tr class="hover:bg-slate-900/50">
                                <td class="select-none px-2 py-0 text-right text-slate-600 w-10">{dl.oldNo}</td>
                                <td class="select-none px-2 py-0 text-right text-slate-600 w-10 border-r border-slate-800/70">{dl.newNo}</td>
                                <td class="px-3 py-0 text-slate-300 whitespace-pre"><span class="select-none opacity-0 mr-1.5"> </span>{dl.text}</td>
                              </tr>
                            {/if}
                          {/each}
                        </tbody>
                      </table>
                    </div>
                  {/if}
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  </div>
</div>
