<script lang="ts">
  interface Props {
    src: string | null;
    alt?: string;
    caption?: string | null;
    downloadName?: string | null;
    onClose: () => void;
  }

  let {
    src,
    alt = '이미지 미리보기',
    caption = null,
    downloadName = null,
    onClose
  }: Props = $props();

  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 8;

  let zoom = $state(1);
  let panX = $state(0);
  let panY = $state(0);
  let dragging = $state(false);
  let animateTransform = $state(false);
  let dragMoved = false;
  let pointerCaptured = false;
  let pointerDownOnBackdrop = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let panStartX = 0;
  let panStartY = 0;

  $effect(() => {
    void src;
    zoom = 1;
    panX = 0;
    panY = 0;
    dragging = false;
    animateTransform = false;
  });

  function clampZoom(next: number): number {
    return Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)) * 100) / 100;
  }

  function resetView() {
    animateTransform = true;
    zoom = 1;
    panX = 0;
    panY = 0;
  }

  function stepZoom(factor: number) {
    animateTransform = true;
    const next = clampZoom(zoom * factor);
    if (next === 1) {
      resetView();
    } else {
      zoom = next;
    }
  }

  function handleWheel(e: WheelEvent) {
    e.preventDefault();
    animateTransform = false;
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const prev = zoom;
    const next = clampZoom(prev * factor);
    if (next === prev) return;

    // 뷰포트 중심 대비 커서 오프셋을 기준으로 확대/축소
    const cx = e.clientX - window.innerWidth / 2;
    const cy = e.clientY - window.innerHeight / 2;
    const ratio = next / prev;
    panX = cx - (cx - panX) * ratio;
    panY = cy - (cy - panY) * ratio;
    zoom = next;
  }

  function handlePointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    animateTransform = false;
    dragging = true;
    dragMoved = false;
    pointerCaptured = false;
    pointerDownOnBackdrop = e.target === e.currentTarget;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    panStartX = panX;
    panStartY = panY;
  }

  function handlePointerMove(e: PointerEvent) {
    if (!dragging) return;
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;
    if (!dragMoved && Math.hypot(dx, dy) > 4) {
      dragMoved = true;
      if (!pointerCaptured) {
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          pointerCaptured = true;
        } catch {
          // ignore
        }
      }
    }
    if (!dragMoved) return;
    panX = panStartX + dx;
    panY = panStartY + dy;
  }

  function handlePointerUp(e: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    if (pointerCaptured) {
      pointerCaptured = false;
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (!src) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      stepZoom(1.25);
    } else if (e.key === '-') {
      e.preventDefault();
      stepZoom(1 / 1.25);
    } else if (e.key === '0') {
      e.preventDefault();
      resetView();
    }
  }

  function triggerDownload() {
    if (!src) return;
    const a = document.createElement('a');
    a.href = src;
    a.download = downloadName || 'velko-image.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if src}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 bg-black/88 backdrop-blur-sm flex flex-col select-none"
    onwheel={handleWheel}
  >
    <!-- Top Control Bar -->
    <div class="shrink-0 pl-4 pr-[144px] py-2.5 bg-slate-950/85 border-b border-slate-800/80 flex items-center justify-between gap-3 text-xs text-slate-200 z-10">
      <div class="min-w-0 truncate font-medium text-slate-300">
        {caption || alt}
      </div>

      <div class="flex items-center gap-1.5 shrink-0">
        <button
          class="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
          title="축소 (-)"
          onclick={() => stepZoom(1 / 1.25)}
        >
          −
        </button>
        <span class="w-12 text-center font-mono text-[11px] text-slate-300">
          {Math.round(zoom * 100)}%
        </span>
        <button
          class="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
          title="확대 (+)"
          onclick={() => stepZoom(1.25)}
        >
          +
        </button>
        <button
          class="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] cursor-pointer"
          title="화면 맞춤 (0)"
          onclick={resetView}
        >
          맞춤
        </button>
        <button
          class="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-indigo-300 text-[11px] cursor-pointer ml-1"
          title="이미지 저장"
          onclick={triggerDownload}
        >
          저장
        </button>
        <button
          class="px-2 py-1 rounded-md bg-slate-800 hover:bg-rose-900/70 text-slate-300 hover:text-white cursor-pointer ml-1"
          title="닫기 (Esc)"
          onclick={onClose}
        >
          ✕
        </button>
      </div>
    </div>

    <!-- Interactive Viewport -->
    <div
      class="flex-1 relative overflow-hidden flex items-center justify-center {dragging ? 'cursor-grabbing' : 'cursor-grab'}"
      onpointerdown={handlePointerDown}
      onpointermove={handlePointerMove}
      onpointerup={handlePointerUp}
      onpointercancel={handlePointerUp}
      onclick={(e) => {
        if (dragMoved) {
          dragMoved = false;
          return;
        }
        if (pointerDownOnBackdrop && e.target === e.currentTarget) onClose();
      }}
      ondblclick={(e) => {
        if (e.target === e.currentTarget) return;
        if (zoom === 1 && panX === 0 && panY === 0) {
          animateTransform = true;
          zoom = 2;
        } else {
          resetView();
        }
      }}
    >
      <img
        {src}
        {alt}
        draggable="false"
        style="transform: translate3d({panX}px, {panY}px, 0) scale({zoom}); transform-origin: center center;"
        class="max-w-[90vw] max-h-[84vh] object-contain rounded-lg shadow-2xl will-change-transform bg-slate-900/40 {animateTransform && !dragging
          ? 'transition-transform duration-150 ease-out'
          : 'transition-none'}"
      />
    </div>

    <!-- Subtle Footer Hint -->
    <div class="shrink-0 py-1.5 text-center text-[10px] text-slate-500 bg-slate-950/60">
      휠로 확대·축소 · 드래그로 이동 · 더블클릭 200% 토글 · + / − / 0 / Esc
    </div>
  </div>
{/if}
