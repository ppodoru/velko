<script lang="ts">
  import type { AgyUsageItem, UsageReport } from '@shared/types';
  import { formatResetAbsolute, formatResetLong } from '../quotaFormat';

  interface Props {
    agyUsage: AgyUsageItem[];
    codexUsage: AgyUsageItem[];
    onRefreshQuota?: () => Promise<void> | void;
    onClose: () => void;
  }

  let { agyUsage, codexUsage, onRefreshQuota, onClose }: Props = $props();

  let daysBack = $state(30);
  let report = $state<UsageReport | null>(null);
  let refreshingQuota = $state(false);
  let hoveredDayIdx = $state<number | null>(null);

  $effect(() => {
    const d = daysBack;
    void (async () => {
      report = await window.velko.getUsageReport(d);
      hoveredDayIdx = null;
    })();
  });

  async function handleRefreshQuota() {
    if (!onRefreshQuota || refreshingQuota) return;
    refreshingQuota = true;
    try {
      await onRefreshQuota();
    } finally {
      refreshingQuota = false;
    }
  }

  function fmt(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(n);
  }

  function localizeLimitName(name: string): string {
    const low = name.toLowerCase();
    if (low.includes('five hour') || low.includes('5h') || low.includes('5시간')) return '5시간 한도';
    if (low.includes('weekly') || low.includes('7d') || low.includes('주간') || low.includes('7일')) return '주간 한도';
    return name;
  }

  function limitSortOrder(name: string): number {
    const low = name.toLowerCase();
    if (low.includes('five hour') || low.includes('5h') || low.includes('5시간')) return 1;
    if (low.includes('weekly') || low.includes('7d') || low.includes('주간') || low.includes('7일')) return 2;
    return 3;
  }

  function quotaBarColor(pct: number): string {
    if (pct >= 50) return 'bg-emerald-500';
    if (pct >= 20) return 'bg-amber-400';
    return 'bg-rose-500';
  }

  function quotaTextColor(pct: number): string {
    if (pct >= 50) return 'text-emerald-300';
    if (pct >= 20) return 'text-amber-300';
    return 'text-rose-400';
  }

  interface QuotaGroupCard {
    group: string;
    isCodex: boolean;
    items: AgyUsageItem[];
  }

  const quotaGroups = $derived.by<QuotaGroupCard[]>(() => {
    const map = new Map<string, QuotaGroupCard>();
    for (const u of [...agyUsage, ...codexUsage]) {
      const existing = map.get(u.group);
      if (existing) {
        existing.items.push(u);
      } else {
        map.set(u.group, {
          group: u.group,
          isCodex: u.group.startsWith('Codex'),
          items: [u]
        });
      }
    }
    for (const card of map.values()) {
      card.items.sort((a, b) => limitSortOrder(a.limitName) - limitSortOrder(b.limitName));
    }
    return Array.from(map.values());
  });

  function formatModelDisplay(model: string): { label: string; isCodex: boolean; isLegacyDefault: boolean } {
    if (model === 'default') return { label: 'Antigravity 기본 (이전 기록)', isCodex: false, isLegacyDefault: true };
    if (model === 'codex-default') return { label: 'Codex 기본 (이전 기록)', isCodex: true, isLegacyDefault: true };
    const low = model.toLowerCase();
    const isCodex = low.includes('codex') || (low.startsWith('gpt-') && !low.includes('oss')) || low.startsWith('o1') || low.startsWith('o3') || low.startsWith('o4');
    return { label: model, isCodex, isLegacyDefault: false };
  }

  const maxDayTokens = $derived.by(() => {
    if (!report || report.days.length === 0) return 1;
    return Math.max(1, ...report.days.map((d) => d.inputTokens + d.outputTokens));
  });

  const totalModelTokens = $derived.by(() => {
    if (!report) return 1;
    return Math.max(1, report.totals.inputTokens + report.totals.outputTokens);
  });

  const hoveredDay = $derived.by(() => {
    if (!report || hoveredDayIdx === null) return null;
    return report.days[hoveredDayIdx] ?? null;
  });

  function exportCsv() {
    if (!report) return;
    const header = 'date,turns,input_tokens,output_tokens,cache_read_tokens,thinking_tokens\n';
    const rows = report.days
      .map((d) => `${d.day},${d.turns},${d.inputTokens},${d.outputTokens},${d.cacheReadTokens},${d.thinkingTokens}`)
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `velko-usage-${daysBack}d.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-6"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div class="w-full max-w-4xl max-h-[88vh] rounded-2xl border border-slate-700 bg-slate-950 shadow-2xl flex flex-col overflow-hidden">
    <!-- Header -->
    <div class="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
      <div class="flex items-center gap-3">
        <h2 class="text-base font-bold text-white">📊 사용량 보고서</h2>
        <div class="flex gap-1 bg-slate-900 p-0.5 rounded-lg border border-slate-800">
          {#each [7, 30, 90] as d}
            <button
              class="px-2.5 py-1 rounded-md text-xs cursor-pointer transition-colors {daysBack === d
                ? 'bg-indigo-600 text-white font-medium'
                : 'text-slate-400 hover:text-slate-200'}"
              onclick={() => (daysBack = d)}
            >
              {d}일
            </button>
          {/each}
        </div>
      </div>

      <div class="flex items-center gap-2">
        {#if onRefreshQuota}
          <button
            class="px-2.5 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-300 cursor-pointer disabled:opacity-50"
            disabled={refreshingQuota}
            onclick={handleRefreshQuota}
            title="실시간 쿼터 다시 조회"
          >
            {refreshingQuota ? '조회 중...' : '↻ 쿼터 새로고침'}
          </button>
        {/if}
        <button
          class="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-300 cursor-pointer"
          onclick={exportCsv}
        >
          CSV 내보내기
        </button>
        <button
          class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
          onclick={onClose}
        >
          닫기
        </button>
      </div>
    </div>

    <div class="flex-1 overflow-y-auto p-5 space-y-5">
      <!-- Live agy & codex quota (grouped by model family / provider) -->
      {#if quotaGroups.length > 0}
        <div>
          <div class="flex items-center justify-between mb-2.5">
            <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-400">
              계정 실시간 쿼터 (Antigravity · Codex)
            </h3>
            <span class="text-[10px] text-slate-500">잔여량 기준</span>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
            {#each quotaGroups as card}
              <div class="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5 flex flex-col gap-3">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-semibold text-slate-200 truncate">{card.group}</span>
                  <span
                    class="text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 {card.isCodex
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-indigo-500/20 text-indigo-300'}"
                  >
                    {card.isCodex ? 'CDX' : 'AGY'}
                  </span>
                </div>

                <div class="space-y-3">
                  {#each card.items as u}
                    {@const pct = Math.max(0, Math.min(100, u.remainingPercent))}
                    <div>
                      <div class="flex items-baseline justify-between gap-2 mb-1">
                        <span class="text-[11px] text-slate-400">{localizeLimitName(u.limitName)}</span>
                        <span class="text-sm font-bold tabular-nums {quotaTextColor(pct)}">{pct}%</span>
                      </div>
                      <div class="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                        <div
                          class="h-full rounded-full transition-all duration-300 {quotaBarColor(pct)}"
                          style="width: {pct}%"
                        ></div>
                      </div>
                      {#if u.resetAt}
                        <div class="text-[10px] text-slate-400 mt-1 flex items-center justify-between gap-1">
                          <span class="truncate">{formatResetAbsolute(u.resetAt)}</span>
                          <span class="text-slate-500 shrink-0">{formatResetLong(u.resetAt)}</span>
                        </div>
                      {:else}
                        <div class="text-[10px] text-slate-600 mt-1">미사용 (리셋 대기 없음)</div>
                      {/if}
                    </div>
                  {/each}
                </div>
              </div>
            {/each}
          </div>
        </div>
      {/if}

      {#if report}
        {@const grandTotal = report.totals.inputTokens + report.totals.outputTokens}
        {@const avgPerTurn = report.totals.turns > 0 ? Math.round(grandTotal / report.totals.turns) : 0}
        <!-- Summary Cards -->
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
            <div class="text-xs text-slate-400">총 턴 / 세션</div>
            <div class="mt-1 text-xl font-bold text-white tabular-nums">
              {report.totals.turns}
              <span class="text-xs font-normal text-slate-400">/ {report.totals.sessions}세션</span>
            </div>
            <div class="text-[10px] text-slate-500 mt-1">턴당 평균 {fmt(avgPerTurn)} 토큰</div>
          </div>
          <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
            <div class="text-xs text-slate-400">입력 토큰</div>
            <div class="mt-1 text-xl font-bold text-sky-300 tabular-nums">{fmt(report.totals.inputTokens)}</div>
            <div class="text-[10px] text-slate-500 mt-1">입출력 합계 {fmt(grandTotal)}</div>
          </div>
          <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
            <div class="text-xs text-slate-400">출력 토큰</div>
            <div class="mt-1 text-xl font-bold text-emerald-300 tabular-nums">{fmt(report.totals.outputTokens)}</div>
            <div class="text-[10px] text-slate-500 mt-1">
              {#if report.totals.thinkingTokens > 0}
                사고 토큰 {fmt(report.totals.thinkingTokens)}
              {:else}
                출력 비중 {grandTotal > 0 ? Math.round((report.totals.outputTokens / grandTotal) * 100) : 0}%
              {/if}
            </div>
          </div>
          <div class="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
            <div class="text-xs text-slate-400">캐시 적중률</div>
            <div class="mt-1 text-xl font-bold text-amber-300 tabular-nums">{report.totals.cacheHitRate}%</div>
            <div class="text-[10px] text-slate-500 mt-1">캐시 읽기 {fmt(report.totals.cacheReadTokens)}</div>
          </div>
        </div>

        <!-- Daily Stacked Bar Chart -->
        <div class="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div class="flex items-center justify-between gap-2 mb-3 h-7">
            <div class="flex items-center gap-3 shrink-0">
              <span class="text-xs font-semibold text-slate-200">일별 토큰 사용량</span>
              <div class="flex items-center gap-2.5 text-[10px] text-slate-400">
                <span class="flex items-center gap-1">
                  <span class="w-2 h-2 rounded-sm bg-sky-400 inline-block"></span>입력
                </span>
                <span class="flex items-center gap-1">
                  <span class="w-2 h-2 rounded-sm bg-emerald-400 inline-block"></span>출력
                </span>
              </div>
            </div>

            {#if hoveredDay}
              {@const hDenom = hoveredDay.inputTokens + hoveredDay.cacheReadTokens}
              {@const hHit = hDenom > 0 ? Math.round((hoveredDay.cacheReadTokens / hDenom) * 1000) / 10 : 0}
              <div class="h-7 min-w-0 max-w-[65%] overflow-hidden whitespace-nowrap text-[11px] bg-slate-900 border border-slate-700/80 rounded-lg px-2.5 flex items-center gap-2.5 text-slate-300">
                <span class="shrink-0 font-semibold text-white">{hoveredDay.day}</span>
                <span class="shrink-0">{hoveredDay.turns}턴</span>
                <span class="min-w-0 truncate text-sky-300">IN {fmt(hoveredDay.inputTokens)}</span>
                <span class="min-w-0 truncate text-emerald-300">OUT {fmt(hoveredDay.outputTokens)}</span>
                <span class="min-w-0 truncate text-amber-300">캐시 {fmt(hoveredDay.cacheReadTokens)} ({hHit}%)</span>
              </div>
            {:else}
              <span class="text-[10px] text-slate-500 truncate">막대에 마우스를 올리면 상세 수치가 표시됩니다</span>
            {/if}
          </div>

          {#if report.days.length === 0}
            <div class="py-10 text-center text-xs text-slate-500">아직 기록된 사용량이 없습니다.</div>
          {:else}
            {@const chartHeight = 148}
            {@const plotTop = 20}
            {@const plotBottom = 122}
            {@const plotH = plotBottom - plotTop}
            {@const colW = Math.max(44, Math.min(72, Math.floor(720 / Math.max(1, report.days.length))))}
            {@const barW = Math.min(34, Math.max(18, colW - 18))}
            {@const svgW = Math.max(640, 56 + report.days.length * colW + 16)}
            <div class="overflow-x-auto">
              <svg width={svgW} height={chartHeight} class="block">
                <!-- Y-axis gridlines -->
                {#each [0, 0.5, 1] as ratio}
                  {@const gy = plotBottom - Math.round(plotH * ratio)}
                  <line
                    x1="46"
                    y1={gy}
                    x2={svgW - 8}
                    y2={gy}
                    stroke="#1e293b"
                    stroke-dasharray={ratio === 0 ? undefined : '3 3'}
                  />
                  <text x="40" y={gy + 3} text-anchor="end" fill="#64748b" font-size="9">
                    {ratio === 0 ? '0' : fmt(Math.round(maxDayTokens * ratio))}
                  </text>
                {/each}

                {#each report.days as d, i}
                  {@const total = d.inputTokens + d.outputTokens}
                  {@const totalH = Math.max(4, Math.round((total / maxDayTokens) * plotH))}
                  {@const outH = total > 0 ? Math.max(d.outputTokens > 0 ? 2 : 0, Math.round((d.outputTokens / total) * totalH)) : 0}
                  {@const inH = Math.max(0, totalH - outH)}
                  {@const cx = 56 + i * colW + Math.floor(colW / 2)}
                  {@const bx = cx - Math.floor(barW / 2)}
                  {@const topY = plotBottom - totalH}
                  {@const isHover = hoveredDayIdx === i}
                  <!-- svelte-ignore a11y_no_static_element_interactions -->
                  <g
                    class="cursor-pointer"
                    onmouseenter={() => (hoveredDayIdx = i)}
                    onmouseleave={() => {
                      if (hoveredDayIdx === i) hoveredDayIdx = null;
                    }}
                  >
                    <!-- Invisible hover hit area -->
                    <rect
                      x={56 + i * colW}
                      y={plotTop - 10}
                      width={colW}
                      height={plotH + 34}
                      fill={isHover ? 'rgba(99, 102, 241, 0.08)' : 'transparent'}
                      rx="6"
                    />
                    <!-- Output segment (top) -->
                    {#if outH > 0}
                      <rect
                        x={bx}
                        y={topY}
                        width={barW}
                        height={outH}
                        rx="3"
                        fill={isHover ? '#6ee7b7' : '#34d399'}
                      />
                    {/if}
                    <!-- Input segment (bottom) -->
                    {#if inH > 0}
                      <rect
                        x={bx}
                        y={topY + outH}
                        width={barW}
                        height={inH}
                        rx="3"
                        fill={isHover ? '#7dd3fc' : '#38bdf8'}
                      />
                    {/if}
                    <!-- Top value label -->
                    <text
                      x={cx}
                      y={Math.max(11, topY - 5)}
                      text-anchor="middle"
                      fill={isHover ? '#f8fafc' : '#94a3b8'}
                      font-size="9"
                      font-weight={isHover ? '600' : '400'}
                    >
                      {fmt(total)}
                    </text>
                    <!-- X-axis date & turn count -->
                    <text x={cx} y={plotBottom + 14} text-anchor="middle" fill={isHover ? '#e2e8f0' : '#94a3b8'} font-size="9">
                      {d.day.slice(5)}
                    </text>
                    <text x={cx} y={plotBottom + 24} text-anchor="middle" fill="#64748b" font-size="8">
                      {d.turns}턴
                    </text>
                  </g>
                {/each}
              </svg>
            </div>
          {/if}
        </div>

        <!-- By Model Table -->
        <div class="rounded-xl border border-slate-800 bg-slate-900/50 overflow-hidden">
          <div class="px-3.5 py-2.5 border-b border-slate-800/80 flex items-center justify-between">
            <span class="text-xs font-semibold text-slate-200">모델별 사용량</span>
            <span class="text-[10px] text-slate-500">최근 {daysBack}일 기준</span>
          </div>
          {#if report.byModel.length === 0}
            <div class="py-6 text-center text-xs text-slate-500">기록된 모델 사용량이 없습니다.</div>
          {:else}
            <table class="w-full text-xs text-left">
              <thead class="bg-slate-900/80 text-slate-400">
                <tr>
                  <th class="px-3.5 py-2">모델</th>
                  <th class="px-3.5 py-2 w-32">비중</th>
                  <th class="px-3.5 py-2 text-right">턴</th>
                  <th class="px-3.5 py-2 text-right">입력</th>
                  <th class="px-3.5 py-2 text-right">출력</th>
                  <th class="px-3.5 py-2 text-right">캐시 읽기</th>
                  <th class="px-3.5 py-2 text-right">캐시 적중</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-800/70 text-slate-200">
                {#each report.byModel as m}
                  {@const info = formatModelDisplay(m.model)}
                  {@const share = Math.round(((m.inputTokens + m.outputTokens) / totalModelTokens) * 100)}
                  {@const denom = m.inputTokens + m.cacheReadTokens}
                  {@const hitRate = denom > 0 ? Math.round((m.cacheReadTokens / denom) * 1000) / 10 : 0}
                  <tr class="hover:bg-slate-900/60">
                    <td class="px-3.5 py-2.5">
                      <div class="flex items-center gap-2">
                        <span
                          class="text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 {info.isCodex
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-indigo-500/20 text-indigo-300'}"
                        >
                          {info.isCodex ? 'CDX' : 'AGY'}
                        </span>
                        <span
                          class={info.isLegacyDefault ? 'text-slate-400 italic' : 'font-mono text-slate-100'}
                          title={info.isLegacyDefault
                            ? '실제 모델명을 기록하기 전에 저장된 턴입니다. 이후 턴은 실제 모델명으로 기록됩니다.'
                            : m.model}
                        >
                          {info.label}
                        </span>
                      </div>
                    </td>
                    <td class="px-3.5 py-2.5">
                      <div class="flex items-center gap-2">
                        <div class="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            class="h-full rounded-full {info.isCodex ? 'bg-emerald-500' : 'bg-indigo-500'}"
                            style="width: {Math.max(2, share)}%"
                          ></div>
                        </div>
                        <span class="text-[10px] text-slate-400 w-7 text-right tabular-nums">{share}%</span>
                      </div>
                    </td>
                    <td class="px-3.5 py-2.5 text-right tabular-nums">{m.turns}</td>
                    <td class="px-3.5 py-2.5 text-right tabular-nums text-sky-300">{fmt(m.inputTokens)}</td>
                    <td class="px-3.5 py-2.5 text-right tabular-nums text-emerald-300">{fmt(m.outputTokens)}</td>
                    <td class="px-3.5 py-2.5 text-right tabular-nums text-slate-300">{fmt(m.cacheReadTokens)}</td>
                    <td class="px-3.5 py-2.5 text-right tabular-nums text-amber-300">{hitRate}%</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</div>
