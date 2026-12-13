import { marked } from 'marked';
import hljs from 'highlight.js';
import DOMPurify from 'dompurify';
import katex from 'katex';

interface MathToken {
  expr: string;
  display: boolean;
}

function normalizeFileHrefToPath(href: string): string | null {
  if (!href) return null;
  if (/^file:\/\//i.test(href)) {
    try {
      let decoded = decodeURIComponent(href.replace(/^file:\/\//i, ''));
      // file:///C:/... -> C:/...
      if (/^\/[a-zA-Z]:/.test(decoded)) decoded = decoded.slice(1);
      // Remove #L10-L20 fragment
      decoded = decoded.replace(/#.*$/, '');
      return decoded.replace(/\//g, '\\');
    } catch {
      return null;
    }
  }
  if (/^[a-zA-Z]:[\\/]/.test(href)) {
    return href.replace(/#.*$/, '').replace(/\//g, '\\');
  }
  return null;
}

const renderer = new marked.Renderer();

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildDiagramCardHtml(kind: 'mermaid' | 'svg', stageHtml: string, rawSource: string): string {
  const escapedSrc = escapeHtmlText(rawSource);
  return `<div class="velko-diagram-card my-2.5 rounded-xl border border-slate-700/70 bg-slate-900/75 overflow-hidden" data-diagram-kind="${kind}">
    <div class="flex items-center justify-between px-3 py-1.5 bg-slate-900 border-b border-slate-800 text-[10px] text-slate-400">
      <span class="font-mono uppercase tracking-wider text-slate-400">${kind}</span>
      <div class="flex items-center gap-1">
        <button type="button" class="velko-diagram-btn px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer" data-diagram-action="zoom">크게 보기</button>
        <button type="button" class="velko-diagram-btn px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer" data-diagram-action="toggle-source">원문</button>
        <button type="button" class="velko-diagram-btn px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer" data-diagram-action="copy-png">PNG 복사</button>
        <button type="button" class="velko-diagram-btn px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer" data-diagram-action="save-svg">SVG 저장</button>
      </div>
    </div>
    <div class="velko-diagram-stage p-3 overflow-x-auto cursor-zoom-in flex justify-center">${stageHtml}</div>
    <pre class="velko-diagram-source hidden !m-0 !rounded-none !border-0 border-t border-slate-800 text-xs"><code>${escapedSrc}</code></pre>
  </div>`;
}

renderer.code = ({ text, lang }) => {
  const normalizedLang = (lang || '').trim().toLowerCase();
  if (normalizedLang === 'mermaid') {
    const encoded = encodeURIComponent(text);
    const stage = `<div class="mermaid-block w-full flex justify-center" data-mermaid="${encoded}"><pre class="text-xs text-slate-400">Mermaid 다이어그램 렌더링 중...</pre></div>`;
    return buildDiagramCardHtml('mermaid', stage, text);
  }
  if (normalizedLang === 'svg' && /^<svg[\s>]/i.test(text.trim()) && /<\/svg>\s*$/i.test(text.trim())) {
    const encoded = encodeURIComponent(text.trim());
    const stage = `<div class="velko-svg-deferred w-full flex justify-center" data-svg="${encoded}"></div>`;
    return buildDiagramCardHtml('svg', stage, text);
  }
  if (normalizedLang === 'math' || normalizedLang === 'latex') {
    const encoded = encodeURIComponent(text.trim());
    return `<div class="katex-deferred-block" data-expr="${encoded}"></div>`;
  }
  const encodedRaw = encodeURIComponent(text);
  const highlighted =
    normalizedLang && hljs.getLanguage(normalizedLang)
      ? hljs.highlight(text, { language: normalizedLang }).value
      : hljs.highlightAuto(text).value;
  const langLabel = normalizedLang || 'code';
  return `<div class="velko-code-wrap relative group my-2">
    <div class="flex items-center justify-between px-3 py-1 bg-slate-900 border border-b-0 border-slate-800 rounded-t-lg text-[10px] text-slate-400 font-mono">
      <span>${langLabel}</span>
      <button type="button" class="velko-copy-btn px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer" data-copy-code="${encodedRaw}">복사</button>
    </div>
    <pre class="!mt-0 !rounded-t-none"><code class="hljs ${normalizedLang ? `language-${normalizedLang}` : ''}">${highlighted}</code></pre>
  </div>`;
};

renderer.image = ({ href, title, text }) => {
  const rawHref = (href || '').trim();
  const safeAlt = escapeHtmlText(text || '이미지');
  const titleAttr = title ? ` title="${escapeHtmlText(title)}"` : '';
  const isRemoteOrData = /^(https?:|data:|blob:|velko-file:)/i.test(rawHref);
  if (isRemoteOrData) {
    const safeHref = escapeHtmlText(rawHref);
    return `<img src="${safeHref}" alt="${safeAlt}"${titleAttr} class="velko-md-img cursor-zoom-in rounded-lg border border-slate-800 max-h-[420px] object-contain my-2" loading="lazy" />`;
  }
  const normalized = normalizeFileHrefToPath(rawHref) || rawHref;
  const encoded = encodeURIComponent(normalized);
  return `<img data-local-img="${encoded}" alt="${safeAlt}"${titleAttr} class="velko-md-img cursor-zoom-in rounded-lg border border-slate-800 max-h-[420px] object-contain my-2" loading="lazy" />`;
};

renderer.link = ({ href, title, tokens }) => {
  const text = marked.Parser.parseInline(tokens);
  const localPath = normalizeFileHrefToPath(href || '');
  if (localPath) {
    const enc = encodeURIComponent(localPath);
    return `<a href="#" class="velko-file-link border-b border-dashed border-sky-400/70 text-sky-300 hover:text-sky-200 no-underline cursor-pointer" data-file-path="${enc}" title="${localPath}">${text}</a>`;
  }
  const titleAttr = title ? ` title="${title}"` : '';
  return `<a href="${href}" target="_blank" rel="noopener noreferrer"${titleAttr}>${text}</a>`;
};

marked.setOptions({
  gfm: true,
  breaks: true,
  renderer
});

function extractMathTokens(src: string): { text: string; tokens: MathToken[] } {
  const tokens: MathToken[] = [];
  const codePlaceholders: string[] = [];

  // 1) 줄 단위로 CommonMark 펜스드 코드 블록(``` 또는 ~~~)만 정확히 마스킹
  const lines = src.split('\n');
  const outLines: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceBuf: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inFence) {
      const openMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
      if (openMatch) {
        const marker = openMatch[1];
        const ch = marker[0];
        // CommonMark: backtick info string cannot contain backticks
        const rest = line.slice(openMatch[0].length);
        if (ch !== '`' || !rest.includes('`')) {
          inFence = true;
          fenceChar = ch;
          fenceLen = marker.length;
          fenceBuf = [line];
          continue;
        }
      }
      outLines.push(line);
    } else {
      fenceBuf.push(line);
      const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*\\r?$`);
      if (closeRe.test(line)) {
        const idx = codePlaceholders.length;
        codePlaceholders.push(fenceBuf.join('\n'));
        outLines.push(`VKCODETOKEN${idx}END`);
        inFence = false;
        fenceBuf = [];
      }
    }
  }
  if (inFence && fenceBuf.length > 0) {
    const idx = codePlaceholders.length;
    codePlaceholders.push(fenceBuf.join('\n'));
    outLines.push(`VKCODETOKEN${idx}END`);
  }

  // 2) 펜스 바깥의 인라인 코드 스팬(`...`, ``...``) 마스킹
  let protectedText = outLines.join('\n').replace(/(`+)([^\n`]+?)\1/g, (match) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(match);
    return `VKCODETOKEN${idx}END`;
  });

  const pushMath = (expr: string, display: boolean): string => {
    const idx = tokens.length;
    tokens.push({ expr: expr.trim(), display });
    return display ? `\nVKMATHTOKEN${idx}END\n` : `VKMATHTOKEN${idx}END`;
  };

  protectedText = protectedText.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => pushMath(expr, true));
  protectedText = protectedText.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr: string) => pushMath(expr, true));
  protectedText = protectedText.replace(/\\\(([^\n]+?)\\\)/g, (_m, expr: string) => pushMath(expr, false));
  protectedText = protectedText.replace(/(?<!\\)\$([^\n$]+?)\$/g, (match, expr: string) => {
    if (/^\s*\d/.test(expr) && /\s/.test(expr) && !/[\\^_{}=+\-*/]/.test(expr)) return match;
    return pushMath(expr, false);
  });

  // CommonMark에서 문장부호와 한글 조사가 붙은 **...** (예: **"제목"**를, **(참고)**는) 보정
  protectedText = protectedText.replace(
    /(?<!\\)\*\*([^\s*](?:[^\n*]*?[^\s*])?)\*\*/g,
    (match, inner: string, offset: number, full: string) => {
      const prev = offset > 0 ? full[offset - 1] : '';
      const next = full[offset + match.length] ?? '';
      const punctRe = /["'“”‘’()[\]{}<>.,!?;:~·…\-—/]/;
      const wordRe = /[가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z0-9]/;
      const startsWithPunct = punctRe.test(inner[0] || '');
      const endsWithPunct = punctRe.test(inner[inner.length - 1] || '');
      if ((startsWithPunct && wordRe.test(prev)) || (endsWithPunct && wordRe.test(next))) {
        return `<strong>${inner}</strong>`;
      }
      return match;
    }
  );

  protectedText = protectedText.replace(/VKCODETOKEN(\d+)END/g, (_m, idxStr: string) => {
    return codePlaceholders[Number(idxStr)] ?? '';
  });

  return { text: protectedText, tokens };
}

function renderKatexHtml(expr: string, displayMode: boolean): string {
  try {
    const html = katex.renderToString(expr, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      output: 'html'
    });
    return displayMode ? `<div class="my-2.5 overflow-x-auto py-1">${html}</div>` : html;
  } catch {
    return expr;
  }
}

const ALERT_META: Record<string, { label: string; svg: string }> = {
  note: {
    label: 'Note',
    svg: '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/></svg>'
  },
  tip: {
    label: 'Tip',
    svg: '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z"/></svg>'
  },
  important: {
    label: 'Important',
    svg: '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"/></svg>'
  },
  warning: {
    label: 'Warning',
    svg: '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"/></svg>'
  },
  caution: {
    label: 'Caution',
    svg: '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/></svg>'
  }
};

function transformAlerts(html: string): string {
  return html.replace(
    /<blockquote>\s*<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:<br\s*\/?>|\s*)([\s\S]*?)<\/p>([\s\S]*?)<\/blockquote>/gi,
    (_m, type: string, firstPara: string, rest: string) => {
      const lower = type.toLowerCase();
      const meta = ALERT_META[lower];
      const label = meta?.label || type;
      return `<div class="md-alert md-alert-${lower}"><div class="md-alert-title"><span class="md-alert-icon" data-alert-icon="${lower}"></span><span>${label}</span></div><p>${firstPara}</p>${rest}</div>`;
    }
  );
}

/**
 * 완료된 어시스턴트 답변의 체크박스를 클릭 가능한 인터랙티브 체크박스로 변환
 */
function enhanceCheckboxes(
  html: string,
  messageId: string,
  interactive: boolean,
  overrides?: Record<string, { checked: boolean }>
): string {
  let idx = 0;
  return html.replace(/<input([^>]*type="checkbox"[^>]*)>/gi, (match, attrs: string) => {
    const currentIdx = idx++;
    const initialChecked = /\bchecked\b/i.test(attrs);
    const key = `${messageId}:${currentIdx}`;
    const effectiveChecked = overrides && key in overrides ? overrides[key].checked : initialChecked;

    if (!interactive) {
      return `<input type="checkbox" disabled ${effectiveChecked ? 'checked' : ''} class="mr-1.5 accent-indigo-500 align-middle" />`;
    }
    return `<input type="checkbox" data-velko-cb="1" data-msg-id="${messageId}" data-cb-idx="${currentIdx}" data-initial-checked="${initialChecked ? '1' : '0'}" ${effectiveChecked ? 'checked' : ''} class="mr-1.5 accent-indigo-500 align-middle cursor-pointer w-3.5 h-3.5" />`;
  });
}

export function renderMarkdown(
  raw: string,
  options?: {
    messageId?: string;
    interactiveCheckboxes?: boolean;
    checkboxOverrides?: Record<string, { checked: boolean }>;
    cwd?: string;
  }
): string {
  if (!raw) return '';

  const { text: withoutMath, tokens } = extractMathTokens(raw);
  const rawHtml = marked.parse(withoutMath) as string;
  const withAlerts = transformAlerts(rawHtml);

  let safeHtml = DOMPurify.sanitize(withAlerts, {
    ADD_ATTR: [
      'data-mermaid',
      'data-svg',
      'data-diagram-kind',
      'data-diagram-action',
      'data-expr',
      'data-file-path',
      'data-local-img',
      'data-alert-icon',
      'data-copy-code',
      'target',
      'rel',
      'type',
      'checked',
      'disabled',
      'loading',
      'align'
    ]
  });

  // GitHub Alert 아이콘 SVG 주입 (DOMPurify 이후 정적 안전 SVG 삽입)
  safeHtml = safeHtml.replace(
    /<span class="md-alert-icon" data-alert-icon="(note|tip|important|warning|caution)"><\/span>/gi,
    (_m, kind: string) => {
      const svg = ALERT_META[kind.toLowerCase()]?.svg || '';
      return `<span class="md-alert-icon">${svg}</span>`;
    }
  );

  // 로컬 이미지 경로(file://, C:\..., 상대경로)를 Electron velko-file:// 커스텀 프로토콜 URL로 변환
  const cwdParam = options?.cwd ? `&amp;cwd=${encodeURIComponent(options.cwd)}` : '';
  safeHtml = safeHtml.replace(
    /<img([^>]*?)\sdata-local-img="([^"]+)"([^>]*?)>/gi,
    (_m, before: string, encodedPath: string, after: string) =>
      `<img${before} src="velko-file://local?path=${encodedPath}${cwdParam}" data-local-img="${encodedPath}"${after}>`
  );

  if (options?.messageId) {
    safeHtml = enhanceCheckboxes(
      safeHtml,
      options.messageId,
      Boolean(options.interactiveCheckboxes),
      options.checkboxOverrides
    );
  }

  safeHtml = safeHtml.replace(/<p>\s*VKMATHTOKEN(\d+)END\s*<\/p>/g, (_m, idxStr: string) => {
    const tok = tokens[Number(idxStr)];
    return tok ? renderKatexHtml(tok.expr, tok.display) : '';
  });
  safeHtml = safeHtml.replace(/VKMATHTOKEN(\d+)END/g, (_m, idxStr: string) => {
    const tok = tokens[Number(idxStr)];
    return tok ? renderKatexHtml(tok.expr, tok.display) : '';
  });

  safeHtml = safeHtml.replace(
    /<div class="katex-deferred-block" data-expr="([^"]*)"><\/div>/g,
    (_m, encoded: string) => renderKatexHtml(decodeURIComponent(encoded), true)
  );

  // ```svg 블록: DOMPurify SVG 프로파일로 안전하게 정화 후 주입
  safeHtml = safeHtml.replace(
    /<div class="velko-svg-deferred w-full flex justify-center" data-svg="([^"]*)"><\/div>/g,
    (_m, encoded: string) => {
      try {
        const rawSvg = decodeURIComponent(encoded);
        const cleanSvg = DOMPurify.sanitize(rawSvg, {
          USE_PROFILES: { svg: true, svgFilters: true }
        });
        return `<div class="velko-svg-wrap w-full flex justify-center">${cleanSvg}</div>`;
      } catch {
        return '';
      }
    }
  );

  return safeHtml;
}
