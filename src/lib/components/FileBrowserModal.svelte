<script lang="ts">
  import hljs from 'highlight.js';
  import mermaid from 'mermaid';
  import type { FsEntry } from '@shared/types';
  import { renderMarkdown } from '../markdown';
  import { configureMermaidForTheme } from '../mermaidTheme';
  import { copySvgElementAsPng, downloadSvgElement, svgElementToDataUrl } from '../diagramUtils';
  import ImageLightbox from './ImageLightbox.svelte';

  interface Props {
    initialDir: string;
    initialFile?: string | null;
    onClose: () => void;
  }

  let { initialDir, initialFile = null, onClose }: Props = $props();

  let currentDir = $state('');
  let showHidden = $state(false);
  let entries = $state<FsEntry[]>([]);
  let selectedFile = $state<FsEntry | null>(null);
  let preview = $state<{
    kind: 'text' | 'image' | 'binary' | 'directory';
    content: string;
    size: number;
    truncated: boolean;
    mimeType: string;
  } | null>(null);
  let loading = $state(false);
  let mdRawMode = $state(false);
  let copiedFile = $state(false);
  let previewEl = $state<HTMLDivElement | null>(null);
  let lightbox = $state<{ src: string; caption?: string; downloadName?: string } | null>(null);

  const isMarkdownFile = $derived(
    Boolean(selectedFile && (selectedFile.ext === '.md' || selectedFile.ext === '.markdown'))
  );

  const EXT_TO_LANG: Record<string, string> = {
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.svelte': 'xml',
    '.html': 'xml',
    '.xml': 'xml',
    '.svg': 'xml',
    '.css': 'css',
    '.scss': 'scss',
    '.json': 'json',
    '.py': 'python',
    '.cs': 'csharp',
    '.go': 'go',
    '.rs': 'rust',
    '.java': 'java',
    '.kt': 'kotlin',
    '.c': 'c',
    '.cpp': 'cpp',
    '.h': 'cpp',
    '.sh': 'bash',
    '.bash': 'bash',
    '.ps1': 'powershell',
    '.yml': 'yaml',
    '.yaml': 'yaml',
    '.toml': 'ini',
    '.sql': 'sql',
    '.md': 'markdown',
    '.markdown': 'markdown'
  };

  const highlightedLines = $derived.by<string[]>(() => {
    if (!preview || preview.kind !== 'text' || !selectedFile) return [];
    if (isMarkdownFile && !mdRawMode) return [];
    const lang = EXT_TO_LANG[selectedFile.ext.toLowerCase()];
    try {
      const html =
        lang && hljs.getLanguage(lang)
          ? hljs.highlight(preview.content, { language: lang }).value
          : hljs.highlightAuto(preview.content.slice(0, 50_000)).value;
      return html.split(/\r?\n/);
    } catch {
      return preview.content.split(/\r?\n/).map((line) =>
        line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      );
    }
  });

  $effect(() => {
    if (!currentDir && initialDir) {
      void (async () => {
        await loadDir(initialDir);
        if (initialFile) {
          const normTarget = initialFile.toLowerCase().replace(/\//g, '\\');
          const found = entries.find((e) => e.path.toLowerCase().replace(/\//g, '\\') === normTarget);
          if (found) {
            await openEntry(found);
          } else {
            try {
              const name = initialFile.split(/[\\/]/).pop() || initialFile;
              const ext = name.includes('.') ? `.${name.split('.').pop()?.toLowerCase()}` : '';
              const p = await window.velko.readFilePreview(initialFile);
              selectedFile = { name, path: initialFile, isDir: false, size: p.size, mtimeMs: 0, ext };
              preview = p;
              mdRawMode = false;
            } catch {
              // ignore
            }
          }
        }
      })();
    }
  });

  $effect(() => {
    const _content = preview?.content;
    const _isMd = isMarkdownFile;
    const _raw = mdRawMode;
    void _content;
    if (_isMd && !_raw) {
      queueMicrotask(() => void renderMermaidInPreview());
    }
  });

  async function renderMermaidInPreview() {
    if (!previewEl) return;
    const nodes = previewEl.querySelectorAll<HTMLElement>('.mermaid-block[data-mermaid]');
    for (const el of nodes) {
      if (el.dataset.rendered === '1') continue;
      const code = decodeURIComponent(el.dataset.mermaid || '');
      try {
        configureMermaidForTheme();
        const id = `fb-mmd-${Math.random().toString(36).slice(2, 9)}`;
        const { svg } = await mermaid.render(id, code);
        el.innerHTML = svg;
        el.dataset.rendered = '1';
      } catch {
        el.innerHTML = `<pre class="text-xs text-rose-300">Mermaid 렌더링 실패</pre>`;
        el.dataset.rendered = '1';
      }
    }
  }

  function handlePreviewClick(e: MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const copyBtn = target.closest<HTMLButtonElement>('.velko-copy-btn');
    if (copyBtn) {
      const code = decodeURIComponent(copyBtn.dataset.copyCode || '');
      void navigator.clipboard.writeText(code);
      const prev = copyBtn.textContent;
      copyBtn.textContent = '복사됨!';
      setTimeout(() => (copyBtn.textContent = prev || '복사'), 1200);
      return;
    }

    const diagBtn = target.closest<HTMLButtonElement>('.velko-diagram-btn');
    if (diagBtn) {
      const card = diagBtn.closest<HTMLElement>('.velko-diagram-card');
      const action = diagBtn.dataset.diagramAction;
      const kind = card?.dataset.diagramKind || 'diagram';
      const svgEl = card?.querySelector<SVGSVGElement>('.velko-diagram-stage svg') || null;
      if (action === 'toggle-source' && card) {
        const srcEl = card.querySelector<HTMLElement>('.velko-diagram-source');
        if (srcEl) {
          srcEl.classList.toggle('hidden');
          diagBtn.textContent = srcEl.classList.contains('hidden') ? '원문' : '원문 닫기';
        }
      } else if (action === 'zoom' && svgEl) {
        lightbox = { src: svgElementToDataUrl(svgEl), caption: `${kind.toUpperCase()} 다이어그램`, downloadName: `velko-${kind}.svg` };
      } else if (action === 'copy-png' && svgEl) {
        const prev = diagBtn.textContent;
        diagBtn.textContent = '변환 중...';
        void copySvgElementAsPng(svgEl)
          .then((ok) => {
            diagBtn.textContent = ok ? '복사됨 ✓' : '복사 실패';
            setTimeout(() => (diagBtn.textContent = prev || 'PNG 복사'), 1400);
          })
          .catch(() => {
            diagBtn.textContent = '복사 실패';
            setTimeout(() => (diagBtn.textContent = prev || 'PNG 복사'), 1400);
          });
      } else if (action === 'save-svg' && svgEl) {
        downloadSvgElement(svgEl, `velko-${kind}-${Date.now()}.svg`);
      }
      return;
    }

    const diagStage = target.closest<HTMLElement>('.velko-diagram-stage');
    if (diagStage) {
      const card = diagStage.closest<HTMLElement>('.velko-diagram-card');
      const kind = card?.dataset.diagramKind || 'diagram';
      const svgEl = diagStage.querySelector<SVGSVGElement>('svg');
      if (svgEl) {
        lightbox = { src: svgElementToDataUrl(svgEl), caption: `${kind.toUpperCase()} 다이어그램`, downloadName: `velko-${kind}.svg` };
      }
      return;
    }

    const mdImg = target.closest<HTMLImageElement>('img.velko-md-img');
    if (mdImg && mdImg.src) {
      lightbox = { src: mdImg.src, caption: mdImg.alt || '이미지', downloadName: 'velko-image.png' };
    }
  }

  async function loadDir(dir: string) {
    loading = true;
    try {
      currentDir = dir;
      entries = await window.velko.listDirectory(dir, showHidden);
      selectedFile = null;
      preview = null;
      mdRawMode = false;
    } finally {
      loading = false;
    }
  }

  function goUp() {
    const cleaned = currentDir.replace(/[\\/]+$/, '');
    const idx = Math.max(cleaned.lastIndexOf('\\'), cleaned.lastIndexOf('/'));
    if (idx > 0) {
      const parent = cleaned.slice(0, idx) + (idx <= 2 ? '\\' : '');
      void loadDir(parent);
    }
  }

  async function openEntry(ent: FsEntry) {
    if (ent.isDir) {
      await loadDir(ent.path);
    } else {
      selectedFile = ent;
      mdRawMode = false;
      copiedFile = false;
      preview = await window.velko.readFilePreview(ent.path);
    }
  }

  function copyFileContent() {
    if (!preview || preview.kind !== 'text') return;
    void navigator.clipboard.writeText(preview.content);
    copiedFile = true;
    setTimeout(() => (copiedFile = false), 1400);
  }

  function formatSize(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div class="w-[92vw] max-w-[1680px] h-[90vh] rounded-2xl border border-slate-700 bg-slate-950 shadow-2xl flex flex-col overflow-hidden">
    <!-- Top bar -->
    <div class="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3">
      <div class="flex items-center gap-2 min-w-0">
        <button
          class="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
          onclick={goUp}
        >
          ↑ 상위
        </button>
        <span class="text-xs font-mono text-slate-300 truncate" title={currentDir}>{currentDir}</span>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <label class="flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer">
          <input
            type="checkbox"
            bind:checked={showHidden}
            onchange={() => loadDir(currentDir)}
          />
          숨김 파일
        </label>
        <button
          class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
          onclick={() => window.velko.openInExplorer(selectedFile ? selectedFile.path : currentDir)}
        >
          탐색기에서 열기
        </button>
        <button
          class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
          onclick={onClose}
        >
          닫기
        </button>
      </div>
    </div>

    <!-- Split Body -->
    <div class="flex-1 flex min-h-0">
      <!-- File List -->
      <div class="w-68 shrink-0 border-r border-slate-800 overflow-y-auto p-2 space-y-0.5">
        {#if loading}
          <div class="p-3 text-xs text-slate-500">불러오는 중...</div>
        {:else if entries.length === 0}
          <div class="p-3 text-xs text-slate-500">빈 폴더입니다.</div>
        {:else}
          {#each entries as ent (ent.path)}
            <button
              class="w-full px-2.5 py-1.5 rounded-lg text-left text-xs flex items-center justify-between gap-2 transition cursor-pointer {selectedFile?.path === ent.path
                ? 'bg-indigo-600/25 text-white'
                : 'text-slate-300 hover:bg-slate-900'}"
              onclick={() => openEntry(ent)}
            >
              <span class="truncate">{ent.isDir ? '📁' : '📄'} {ent.name}</span>
              {#if !ent.isDir}
                <span class="text-[10px] text-slate-500 shrink-0">{formatSize(ent.size)}</span>
              {/if}
            </button>
          {/each}
        {/if}
      </div>

      <!-- Preview Pane -->
      <div class="flex-1 flex flex-col min-w-0 bg-slate-900/40">
        {#if selectedFile && preview}
          <!-- File Preview Toolbar -->
          <div class="shrink-0 px-4 py-2 border-b border-slate-800/80 bg-slate-950/60 flex items-center justify-between gap-3 text-xs">
            <div class="flex items-center gap-2 min-w-0">
              <span class="font-medium text-slate-200 truncate" title={selectedFile.path}>{selectedFile.name}</span>
              <span class="text-[10px] text-slate-500 shrink-0">{formatSize(preview.size)}</span>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              {#if isMarkdownFile && preview.kind === 'text'}
                <button
                  class="px-2.5 py-1 rounded-md border text-[11px] cursor-pointer transition {mdRawMode
                    ? 'bg-indigo-600/25 border-indigo-500/40 text-indigo-200'
                    : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'}"
                  onclick={() => (mdRawMode = !mdRawMode)}
                >
                  {mdRawMode ? '렌더링 보기' : '원문 보기'}
                </button>
              {/if}
              {#if preview.kind === 'text'}
                <button
                  class="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                  onclick={copyFileContent}
                >
                  {copiedFile ? '복사됨 ✓' : '내용 복사'}
                </button>
              {:else if preview.kind === 'image'}
                <button
                  class="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-indigo-300 cursor-pointer"
                  onclick={() =>
                    preview &&
                    selectedFile &&
                    (lightbox = { src: preview.content, caption: selectedFile.name, downloadName: selectedFile.name })}
                >
                  크게 보기
                </button>
              {/if}
            </div>
          </div>
        {/if}

        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
        <div
          bind:this={previewEl}
          onclick={handlePreviewClick}
          class="flex-1 overflow-auto p-4"
        >
          {#if !selectedFile || !preview}
            <div class="h-full flex items-center justify-center text-xs text-slate-500">
              왼쪽에서 파일을 선택하면 미리보기가 표시됩니다.
            </div>
          {:else if preview.kind === 'image'}
            <div class="flex items-center justify-center min-h-full">
              <button
                type="button"
                class="cursor-zoom-in rounded-lg overflow-hidden border border-slate-800 hover:border-indigo-500/60 transition"
                title="클릭하여 확대 보기"
                onclick={() =>
                  preview &&
                  selectedFile &&
                  (lightbox = { src: preview.content, caption: selectedFile.name, downloadName: selectedFile.name })}
              >
                <img src={preview.content} alt={selectedFile.name} class="max-w-full max-h-[68vh] object-contain" />
              </button>
            </div>
          {:else if preview.kind === 'binary'}
            <div class="h-full flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
              <span>바이너리 파일은 미리보기를 지원하지 않습니다 ({formatSize(preview.size)}).</span>
              <button
                class="px-3 py-1.5 rounded bg-indigo-600 text-white cursor-pointer"
                onclick={() => selectedFile && window.velko.openInExplorer(selectedFile.path)}
              >
                탐색기에서 위치 열기
              </button>
            </div>
          {:else if isMarkdownFile && !mdRawMode}
            {#if preview.truncated}
              <div class="mb-2 text-xs text-amber-300">파일이 커서 앞 512KB만 표시합니다.</div>
            {/if}
            <div class="md-body text-sm text-slate-200">
              {@html renderMarkdown(preview.content, {
                cwd: selectedFile ? selectedFile.path.replace(/[\\/][^\\/]+$/, '') : currentDir || initialDir
              })}
            </div>
          {:else}
            {#if preview.truncated}
              <div class="mb-2 text-xs text-amber-300">파일이 커서 앞 512KB만 표시합니다.</div>
            {/if}
            <div class="rounded-xl border border-slate-800 bg-slate-950/90 overflow-x-auto">
              <table class="w-full border-collapse font-mono text-xs leading-relaxed">
                <tbody>
                  {#each highlightedLines as lineHtml, i}
                    <tr class="hover:bg-slate-900/70">
                      <td class="select-none text-right pr-3 pl-3 py-0 text-slate-600 border-r border-slate-800/80 w-10 align-top">
                        {i + 1}
                      </td>
                      <td class="pl-3 pr-4 py-0 text-slate-200 whitespace-pre">
                        {@html lineHtml || ' '}
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </div>
      </div>
    </div>
  </div>
</div>

<ImageLightbox
  src={lightbox?.src ?? null}
  caption={lightbox?.caption ?? null}
  downloadName={lightbox?.downloadName ?? null}
  onClose={() => (lightbox = null)}
/>
