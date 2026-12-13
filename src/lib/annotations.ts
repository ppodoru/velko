export type AnnotationKind = 'agree' | 'disagree' | 'question';

export interface TextAnnotation {
  id: string;
  messageId: string;
  kind: AnnotationKind;
  quote: string;
  note: string;
  createdAt: number;
}

export interface CheckboxSelection {
  key: string; // `${messageId}:${cbIdx}`
  messageId: string;
  cbIdx: number;
  label: string;
  checked: boolean;
  initialChecked: boolean;
}

export interface SessionAnnotations {
  items: TextAnnotation[];
  checkboxes: Record<string, CheckboxSelection>;
  updatedAt: number;
}

const STORAGE_PREFIX = 'velko:annotations:';

export function loadSessionAnnotations(sessionId: string): SessionAnnotations {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${sessionId}`);
    if (!raw) return { items: [], checkboxes: {}, updatedAt: Date.now() };
    const parsed = JSON.parse(raw) as Partial<SessionAnnotations>;
    return {
      items: Array.isArray(parsed.items) ? parsed.items : [],
      checkboxes: parsed.checkboxes && typeof parsed.checkboxes === 'object' ? parsed.checkboxes : {},
      updatedAt: Number(parsed.updatedAt || Date.now())
    };
  } catch {
    return { items: [], checkboxes: {}, updatedAt: Date.now() };
  }
}

export function saveSessionAnnotations(sessionId: string, data: SessionAnnotations): void {
  try {
    const payload: SessionAnnotations = { ...data, updatedAt: Date.now() };
    if (payload.items.length === 0 && Object.keys(payload.checkboxes).length === 0) {
      localStorage.removeItem(`${STORAGE_PREFIX}${sessionId}`);
    } else {
      localStorage.setItem(`${STORAGE_PREFIX}${sessionId}`, JSON.stringify(payload));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function clearSessionAnnotations(sessionId: string): void {
  try {
    localStorage.removeItem(`${STORAGE_PREFIX}${sessionId}`);
  } catch {
    // ignore
  }
}

export function buildAnnotatedPrompt(
  userText: string,
  annotations: SessionAnnotations
): string {
  const activeChecks = Object.values(annotations.checkboxes).filter(
    (c) => c.checked !== c.initialChecked
  );

  if (annotations.items.length === 0 && activeChecks.length === 0) {
    return userText;
  }

  // 슬래시 명령어에는 표기를 붙이지 않음
  if (userText.trim().startsWith('/')) {
    return userText;
  }

  const sections: string[] = [];

  if (annotations.items.length > 0) {
    const usedKinds = new Set(annotations.items.map((a) => a.kind));
    const hints: string[] = [];
    if (usedKinds.has('agree')) hints.push('✓ 동의: 유지/진행');
    if (usedKinds.has('disagree')) hints.push('✗ 이의: 수정/재검토 필요');
    if (usedKinds.has('question')) hints.push('? 질문: 근거 확인 및 답변 필요');

    const lines = annotations.items.map((a) => {
      const tag = a.kind === 'agree' ? '✓ 동의' : a.kind === 'disagree' ? '✗ 이의' : '? 질문';
      const quoteShort = a.quote.replace(/\s+/g, ' ').trim().slice(0, 220);
      const memoPart = a.note.trim() ? `\n  메모: ${a.note.trim()}` : '';
      return `- [${tag}] "${quoteShort}"${memoPart}`;
    });

    sections.push(`[이전 답변 표기 (${hints.join(' · ')})]\n${lines.join('\n')}`);
  }

  if (activeChecks.length > 0) {
    const lines = activeChecks.map((c) => `- ${c.checked ? '☑' : '☐'} ${c.label}`);
    sections.push(`[체크 선택 (☑ 고름 · ☐ 안 고름)]\n${lines.join('\n')}`);
  }

  const prefix = sections.join('\n\n');
  const trimmed = userText.trim();
  return trimmed ? `${prefix}\n\n${trimmed}` : `${prefix}\n\n위 표기 및 선택 사항을 반영해 이어서 진행해 주세요.`;
}

/**
 * 완료된 어시스턴트 답변 DOM(.md-body) 내부에서 표기된 인용구를 찾아
 * 종류별 밑줄(<mark class="velko-ann ...">)을 입힌다.
 */
export function applyAnnotationHighlights(
  root: HTMLElement,
  items: TextAnnotation[]
): void {
  // 1) 기존 mark 언래핑
  const existing = root.querySelectorAll('mark.velko-ann');
  for (const mark of existing) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
    parent.normalize();
  }

  if (items.length === 0) return;

  // 2) 각 표기 항목을 텍스트 노드에서 찾아 하이라이트
  for (const item of items) {
    const needle = item.quote.trim();
    if (needle.length < 2) continue;

    // 텍스트 노드 수집 (코드 블록 복사 버튼 등 제외)
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('button, .velko-code-wrap > div:first-child, .katex, .mermaid-block, svg, mark.velko-ann')) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue && node.nodeValue.length > 0
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      }
    });

    const textNodes: Text[] = [];
    let cur = walker.nextNode();
    while (cur) {
      textNodes.push(cur as Text);
      cur = walker.nextNode();
    }

    // 전체 텍스트 오프셋 맵 구성 (<strong>, <code>, 체크리스트 등 여러 노드에 걸친 문장도 완벽 매칭)
    let fullText = '';
    const segments: Array<{ node: Text; start: number; end: number }> = [];
    for (const tn of textNodes) {
      const val = tn.nodeValue || '';
      const start = fullText.length;
      fullText += val;
      segments.push({ node: tn, start, end: fullText.length });
    }

    let matchStart = fullText.indexOf(needle);
    let matchLen = needle.length;

    // 줄바꿈/다중 공백/수식(.katex) 경계 걸침 보정
    if (matchStart < 0) {
      const firstLine = needle.split(/\r?\n/)[0].trim();
      if (firstLine.length >= 2) {
        matchStart = fullText.indexOf(firstLine);
        matchLen = firstLine.length;
      }
      // 수식(.katex) 등 제외 노드 텍스트가 끝에 살짝 섞인 경우 가장 긴 일치 접두사 탐색
      if (matchStart < 0 && firstLine.length >= 4) {
        const minLen = Math.max(3, Math.floor(firstLine.length * 0.4));
        for (let len = firstLine.length - 1; len >= minLen; len--) {
          const sub = firstLine.slice(0, len).trimEnd();
          if (sub.length < minLen) break;
          const idx = fullText.indexOf(sub);
          if (idx >= 0) {
            matchStart = idx;
            matchLen = sub.length;
            break;
          }
        }
      }
    }

    if (matchStart < 0) continue;
    const matchEnd = matchStart + matchLen;

    // 겹치는 모든 텍스트 노드 조각을 뒤에서부터 안전하게 <mark>로 감쌈
    const overlapping = segments.filter((s) => s.end > matchStart && s.start < matchEnd);
    for (let i = overlapping.length - 1; i >= 0; i--) {
      const seg = overlapping[i];
      const localStart = Math.max(0, matchStart - seg.start);
      const localEnd = Math.min(seg.node.nodeValue?.length ?? 0, matchEnd - seg.start);
      if (localEnd <= localStart) continue;
      try {
        const range = document.createRange();
        range.setStart(seg.node, localStart);
        range.setEnd(seg.node, localEnd);
        const mark = document.createElement('mark');
        mark.className = `velko-ann velko-ann-${item.kind}`;
        mark.dataset.annId = item.id;
        range.surroundContents(mark);
      } catch {
        // ignore edge-case DOM split failures
      }
    }
  }
}
