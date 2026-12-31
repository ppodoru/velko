<script lang="ts">
  interface Props {
    onClose: () => void;
  }

  let { onClose }: Props = $props();

  interface ShortcutRow {
    label: string;
    combos: string[][];
  }

  interface ShortcutGroup {
    title: string;
    rows: ShortcutRow[];
  }

  const leftGroups: ShortcutGroup[] = [
    {
      title: '검색 / 탐색',
      rows: [
        { label: '새 세션 만들기', combos: [['N'], ['Ctrl', 'N']] },
        { label: '사이드바 검색에 포커스', combos: [['K'], ['Ctrl', 'K']] },
        { label: '사이드바 접기 / 펼치기', combos: [['Ctrl', 'B']] },
        { label: '이전 세션으로 이동', combos: [['Shift', 'Ctrl', '↑']] },
        { label: '다음 세션으로 이동', combos: [['Shift', 'Ctrl', '↓']] },
        { label: '검색 / 입력창 포커스 해제 · 모달 닫기', combos: [['Esc']] }
      ]
    },
    {
      title: '입력',
      rows: [
        { label: '채팅 입력창 포커스', combos: [['Space'], ['Ctrl', 'Space']] },
        { label: '전송 중지', combos: [['Ctrl', 'Shift', 'S']] },
        { label: '설정창 열기', combos: [['Ctrl', ',']] }
      ]
    },
    {
      title: '메시지 입력',
      rows: [
        { label: '전송 (응답 중이면 대기열에 적재)', combos: [['Enter']] },
        { label: '줄바꿈', combos: [['Shift', 'Enter']] },
        { label: '이전 메시지 불러오기 (첫 줄에서)', combos: [['↑']] },
        { label: '다음 메시지 / 입력 내용 복원 (끝 줄에서)', combos: [['↓']] },
        { label: '포커스 해제', combos: [['Esc']] }
      ]
    }
  ];

  const rightGroups: ShortcutGroup[] = [
    {
      title: '메시지 스크롤',
      rows: [
        { label: '한 줄 스크롤 (입력창 포커스 없을 때)', combos: [['↑'], ['↓']] },
        { label: '한 줄 위로 스크롤 (항상)', combos: [['Alt', '↑']] },
        { label: '한 줄 아래로 스크롤 (항상)', combos: [['Alt', '↓']] },
        { label: '위로 페이지 스크롤 (입력창 비어있을 때)', combos: [['PageUp']] },
        { label: '아래로 페이지 스크롤 (입력창 비어있을 때)', combos: [['PageDown']] },
        { label: '맨 위로 이동 (입력창 비어있을 때)', combos: [['Home']] },
        { label: '맨 아래로 이동 (입력창 비어있을 때)', combos: [['End']] }
      ]
    },
    {
      title: '세션 관리',
      rows: [
        { label: '현재 세션 핀 고정 / 해제', combos: [['Insert']] },
        { label: '현재 세션 보관 / 보관 해제 (입력창 밖에서)', combos: [['Delete'], ['Shift', 'Backspace']] },
        { label: '현재 세션 휴지통 이동 (입력창 밖에서)', combos: [['Ctrl', 'Delete'], ['Ctrl', 'Backspace']] }
      ]
    },
    {
      title: '작업 폴더',
      rows: [
        { label: '작업 폴더 변경 (대화 시작 전 세션에서)', combos: [['>'], ['W'], ['Ctrl', '.']] }
      ]
    },
    {
      title: '기타',
      rows: [
        { label: '링크를 반대 방식(외부 ↔ 내장 창)으로 열기', combos: [['Shift', '클릭']] },
        { label: '이 단축키 안내 열기', combos: [['?'], ['H'], ['Ctrl', '/']] }
      ]
    }
  ];
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-6"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div class="w-full max-w-4xl max-h-[86vh] rounded-2xl border border-slate-700 bg-slate-950 shadow-2xl flex flex-col overflow-hidden">
    <!-- Header -->
    <div class="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
      <h2 class="text-base font-bold text-white">⌨ 키보드 단축키</h2>
      <button
        class="px-2.5 py-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 text-sm cursor-pointer"
        onclick={onClose}
        aria-label="닫기"
      >
        ✕
      </button>
    </div>

    <!-- Body (2 Columns) -->
    <div class="flex-1 overflow-y-auto p-5 grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6">
      <div class="space-y-6">
        {#each leftGroups as group}
          <section>
            <h3 class="text-xs font-semibold text-slate-400 mb-2.5">{group.title}</h3>
            <div class="space-y-2">
              {#each group.rows as row}
                <div class="flex items-center justify-between gap-3 text-xs">
                  <span class="text-slate-200 leading-snug">{row.label}</span>
                  <div class="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                    {#each row.combos as combo, ci}
                      {#if ci > 0}
                        <span class="text-slate-600 text-[10px] px-0.5">/</span>
                      {/if}
                      <span class="inline-flex items-center gap-0.5">
                        {#each combo as key, ki}
                          {#if ki > 0}
                            <span class="text-slate-500 text-[10px]">+</span>
                          {/if}
                          <kbd class="px-1.5 py-0.5 rounded-md bg-slate-900 border border-slate-700/90 text-[11px] font-mono text-slate-200 shadow-xs">
                            {key}
                          </kbd>
                        {/each}
                      </span>
                    {/each}
                  </div>
                </div>
              {/each}
            </div>
          </section>
        {/each}
      </div>

      <div class="space-y-6">
        {#each rightGroups as group}
          <section>
            <h3 class="text-xs font-semibold text-slate-400 mb-2.5">{group.title}</h3>
            <div class="space-y-2">
              {#each group.rows as row}
                <div class="flex items-center justify-between gap-3 text-xs">
                  <span class="text-slate-200 leading-snug">{row.label}</span>
                  <div class="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                    {#each row.combos as combo, ci}
                      {#if ci > 0}
                        <span class="text-slate-600 text-[10px] px-0.5">/</span>
                      {/if}
                      <span class="inline-flex items-center gap-0.5">
                        {#each combo as key, ki}
                          {#if ki > 0}
                            <span class="text-slate-500 text-[10px]">+</span>
                          {/if}
                          <kbd class="px-1.5 py-0.5 rounded-md bg-slate-900 border border-slate-700/90 text-[11px] font-mono text-slate-200 shadow-xs">
                            {key}
                          </kbd>
                        {/each}
                      </span>
                    {/each}
                  </div>
                </div>
              {/each}
            </div>
          </section>
        {/each}
      </div>
    </div>

    <!-- Footer Note -->
    <div class="px-5 py-3 border-t border-slate-800 bg-slate-900/50 text-[11px] text-slate-400 leading-relaxed">
      입력 영역(텍스트 박스 등) 안에서는 문자 단축키(<code class="text-slate-300">?</code>, <code class="text-slate-300">h</code>, <code class="text-slate-300">n</code>, <code class="text-slate-300">k</code> 등)가 무시됩니다.
      <code class="text-slate-300">Ctrl+*</code> 조합은 입력 중에도 동작합니다.
      <code class="text-slate-300">PageUp</code>/<code class="text-slate-300">PageDown</code>/<code class="text-slate-300">Home</code>/<code class="text-slate-300">End</code>는 입력창이 비어있거나 포커스가 없을 때만 스크롤에 사용됩니다.
    </div>
  </div>
</div>
