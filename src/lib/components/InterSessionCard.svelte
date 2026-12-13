<script lang="ts">
  import type { InterSessionBlock } from '@shared/types';
  import { renderMarkdown } from '../markdown';

  interface Props {
    block: InterSessionBlock;
    liveTitle?: string;
    onJumpToSession?: (seq: number, hintText?: string) => void;
  }

  let { block, liveTitle = '', onJumpToSession }: Props = $props();

  let expanded = $state(false);
  let copiedReq = $state(false);
  let copiedRep = $state(false);
  let elapsedSec = $state(0);

  $effect(() => {
    if (block.status !== 'waiting') return;
    const start = Date.now();
    elapsedSec = 0;
    const id = setInterval(() => {
      elapsedSec = Math.max(0, Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(id);
  });

  const TONES = [
    { border: 'border-indigo-500/40', bg: 'bg-indigo-950/35', badge: 'bg-indigo-500/20 text-indigo-300' },
    { border: 'border-emerald-500/40', bg: 'bg-emerald-950/35', badge: 'bg-emerald-500/20 text-emerald-300' },
    { border: 'border-sky-500/40', bg: 'bg-sky-950/35', badge: 'bg-sky-500/20 text-sky-300' },
    { border: 'border-amber-500/40', bg: 'bg-amber-950/30', badge: 'bg-amber-500/20 text-amber-300' },
    { border: 'border-rose-500/40', bg: 'bg-rose-950/30', badge: 'bg-rose-500/20 text-rose-300' },
    { border: 'border-violet-500/40', bg: 'bg-violet-950/35', badge: 'bg-violet-500/20 text-violet-300' }
  ];

  const tone = $derived(TONES[Math.abs(block.targetSeq || 0) % TONES.length]);
  const displayTitle = $derived((liveTitle || block.targetTitle || '').trim());

  function compactPreview(text: string): string {
    const clean = text
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/[>#*_~|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return clean.length > 110 ? `${clean.slice(0, 110)}…` : clean;
  }

  function formatDuration(sec?: number): string {
    if (sec == null) return '';
    const s = Math.max(0, Math.round(sec));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
  }

  function copyText(text: string, which: 'req' | 'rep') {
    void navigator.clipboard.writeText(text);
    if (which === 'req') {
      copiedReq = true;
      setTimeout(() => (copiedReq = false), 1200);
    } else {
      copiedRep = true;
      setTimeout(() => (copiedRep = false), 1200);
    }
  }
</script>

<div class="rounded-xl border {tone.border} {tone.bg} overflow-hidden text-xs">
  <!-- Header -->
  <div
    class="px-3 py-2 flex items-center justify-between gap-2 cursor-pointer hover:bg-white/[0.03] transition"
    onclick={() => (expanded = !expanded)}
    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); expanded = !expanded; } }}
    role="button"
    tabindex="0"
  >
    <div class="flex items-center gap-2 min-w-0">
      <span class="px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold shrink-0 {tone.badge}">
        ⇄ #{block.targetSeq}
      </span>
      <span class="font-medium text-slate-200 truncate">
        {displayTitle ? `${displayTitle} 와 대화` : `세션 #${block.targetSeq} 와 대화`}
      </span>
      {#if block.status === 'waiting'}
        <span class="text-[10px] text-sky-300 animate-pulse shrink-0">응답 대기 중 ({elapsedSec}s)</span>
      {:else if block.status === 'error'}
        <span class="text-[10px] text-rose-300 shrink-0">오류</span>
      {:else if block.durationSeconds != null}
        <span class="text-[10px] text-slate-400 shrink-0">{formatDuration(block.durationSeconds)}</span>
      {/if}
    </div>

    <div class="flex items-center gap-1.5 shrink-0">
      {#if onJumpToSession}
        <button
          type="button"
          class="px-2 py-0.5 rounded bg-slate-900/80 border border-slate-700/80 hover:border-indigo-400 text-[10px] text-slate-300 hover:text-white cursor-pointer"
          title="세션 #{block.targetSeq} 으로 이동"
          onclick={(e) => {
            e.stopPropagation();
            onJumpToSession(block.targetSeq, block.requestText);
          }}
        >
          #{block.targetSeq} 이동
        </button>
      {/if}
      <span class="text-slate-400 text-[11px]">{expanded ? '▾' : '▸'}</span>
    </div>
  </div>

  <!-- Compact preview when collapsed -->
  {#if !expanded}
    <div class="px-3 pb-2.5 text-[11px] text-slate-400 truncate">
      {#if block.status === 'waiting'}
        질문: {compactPreview(block.requestText)}
      {:else}
        {compactPreview(block.replyText || block.requestText)}
      {/if}
    </div>
  {:else}
    <!-- Expanded Request + Reply -->
    <div class="border-t border-slate-800/80 px-3 py-2.5 space-y-3 bg-slate-950/50">
      <div class="space-y-1">
        <div class="flex items-center justify-between text-[10px] text-slate-400">
          <span class="font-semibold text-slate-300">↗ 보낸 질문</span>
          {#if block.requestText}
            <button
              type="button"
              class="text-slate-400 hover:text-slate-200 cursor-pointer"
              onclick={() => copyText(block.requestText, 'req')}
            >
              {copiedReq ? '복사됨 ✓' : '복사'}
            </button>
          {/if}
        </div>
        <div class="rounded-lg bg-slate-900/80 border border-slate-800 px-2.5 py-2 text-xs text-slate-200 whitespace-pre-wrap leading-relaxed">
          {block.requestText || '(내용 없음)'}
        </div>
      </div>

      <div class="space-y-1">
        <div class="flex items-center justify-between text-[10px] text-slate-400">
          <span class="font-semibold text-slate-300">↙ #{block.targetSeq} 응답</span>
          {#if block.replyText}
            <button
              type="button"
              class="text-slate-400 hover:text-slate-200 cursor-pointer"
              onclick={() => copyText(block.replyText, 'rep')}
            >
              {copiedRep ? '복사됨 ✓' : '복사'}
            </button>
          {/if}
        </div>
        <div class="rounded-lg bg-slate-900/80 border border-slate-800 px-3 py-2 text-xs text-slate-100">
          {#if block.status === 'waiting'}
            <span class="text-slate-400">답변을 기다리고 있습니다...</span>
          {:else}
            <div class="md-body">
              {@html renderMarkdown(block.replyText || '(응답 없음)')}
            </div>
          {/if}
        </div>
      </div>
    </div>
  {/if}
</div>
