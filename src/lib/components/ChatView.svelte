<script lang="ts">
  import mermaid from 'mermaid';
  import type {
    AgyModelInfo,
    AgyUsageItem,
    AppConfig,
    AttachmentMeta,
    ChatMessage,
    ContentBlock,
    FsEntry,
    GitStatusInfo,
    InterSessionBlock,
    QueuedPrompt,
    Session,
    ToolBlock
  } from '@shared/types';
  import { renderMarkdown } from '../markdown';
  import { configureMermaidForTheme } from '../mermaidTheme';
  import { copySvgElementAsPng, downloadSvgElement, svgElementToDataUrl } from '../diagramUtils';
  import ImageLightbox from './ImageLightbox.svelte';
  import InterSessionCard from './InterSessionCard.svelte';
  import {
    formatResetAbsolute,
    formatResetLong,
    formatResetShort,
    shortLimitLabel
  } from '../quotaFormat';
  import {
    applyAnnotationHighlights,
    buildAnnotatedPrompt,
    clearSessionAnnotations,
    loadSessionAnnotations,
    saveSessionAnnotations,
    type AnnotationKind,
    type SessionAnnotations,
    type TextAnnotation
  } from '../annotations';

  interface Props {
    session: Session;
    allSessions: Session[];
    config: AppConfig | null;
    models: AgyModelInfo[];
    codexModels: AgyModelInfo[];
    messages: ChatMessage[];
    queue: QueuedPrompt[];
    gitStatus: GitStatusInfo | null;
    agyUsage: AgyUsageItem[];
    codexUsage: AgyUsageItem[];
    onSend: (content: string, attachments: AttachmentMeta[]) => Promise<void>;
    onStop: () => Promise<void>;
    onCancelQueue: (queueId: string) => Promise<void>;
    onChangeCwd: () => Promise<void>;
    onSetCwd?: (dir: string) => Promise<void>;
    recentCwds?: string[];
    onRemoveRecentCwd?: (dir: string) => void;
    onOpenFiles: (filePath?: string | null) => void;
    onOpenGit: () => void;
    onOpenSettings: (tab?: 'session' | 'cron' | 'velko' | 'agents') => void;
    onSelectSessionBySeq?: (seq: number, hintText?: string) => void;
    highlightTarget?: {
      sessionId: string;
      messageId?: string;
      hintText?: string;
      searchTerm?: string;
      token: number;
    } | null;
    sidebarVisible?: boolean;
    onToggleSidebar?: () => void;
  }

  let {
    session,
    allSessions,
    config,
    models,
    codexModels,
    messages,
    queue,
    gitStatus,
    agyUsage,
    codexUsage,
    onSend,
    onStop,
    onCancelQueue,
    onChangeCwd,
    onSetCwd,
    recentCwds = [],
    onRemoveRecentCwd,
    onOpenFiles,
    onOpenGit,
    onOpenSettings,
    onSelectSessionBySeq,
    highlightTarget = null,
    sidebarVisible = true,
    onToggleSidebar
  }: Props = $props();

  let inputText = $state('');
  let pendingAttachments = $state<AttachmentMeta[]>([]);
  let scrollContainer = $state<HTMLDivElement | null>(null);
  let textareaEl = $state<HTMLTextAreaElement | null>(null);
  let autoStick = $state(true);
  const MESSAGE_PAGE_SIZE = 50;
  let visibleCount = $state(MESSAGE_PAGE_SIZE);
  let loadingOlder = false;

  const hiddenCount = $derived(Math.max(0, messages.length - visibleCount));
  const visibleMessages = $derived(hiddenCount > 0 ? messages.slice(hiddenCount) : messages);

  function loadOlderMessages() {
    if (hiddenCount <= 0 || loadingOlder || !scrollContainer) return;
    loadingOlder = true;
    const prevHeight = scrollContainer.scrollHeight;
    const prevTop = scrollContainer.scrollTop;
    visibleCount = Math.min(messages.length, visibleCount + MESSAGE_PAGE_SIZE);
    requestAnimationFrame(() => {
      if (scrollContainer) {
        const diff = scrollContainer.scrollHeight - prevHeight;
        if (diff > 0) scrollContainer.scrollTop = prevTop + diff;
      }
      loadingOlder = false;
    });
  }

  let highlightedMsgId = $state<string | null>(null);
  let lastHighlightToken = 0;
  let searchMarkTimer: ReturnType<typeof setTimeout> | null = null;

  function clearSearchMarks() {
    if (!scrollContainer) return;
    const marks = scrollContainer.querySelectorAll<HTMLElement>('mark.velko-search-mark');
    for (const mark of marks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
      parent.normalize();
    }
  }

  function applySearchMarks(container: HTMLElement, term: string): HTMLElement | null {
    const needle = term.trim().toLowerCase();
    if (!needle) return null;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parentEl = node.parentElement;
      if (!parentEl) continue;
      if (parentEl.closest('svg, style, script, button, mark.velko-search-mark')) continue;
      if ((node.nodeValue || '').toLowerCase().includes(needle)) {
        textNodes.push(node as Text);
      }
    }

    let firstMark: HTMLElement | null = null;
    for (const textNode of textNodes) {
      const text = textNode.nodeValue || '';
      const lower = text.toLowerCase();
      let pos = 0;
      const frag = document.createDocumentFragment();
      while (pos < text.length) {
        const idx = lower.indexOf(needle, pos);
        if (idx === -1) {
          frag.appendChild(document.createTextNode(text.slice(pos)));
          break;
        }
        if (idx > pos) {
          frag.appendChild(document.createTextNode(text.slice(pos, idx)));
        }
        const mark = document.createElement('mark');
        mark.className = 'velko-search-mark bg-amber-400/35 text-amber-100 rounded px-0.5 ring-1 ring-amber-400/60';
        mark.textContent = text.slice(idx, idx + term.trim().length);
        if (!firstMark) firstMark = mark;
        frag.appendChild(mark);
        pos = idx + term.trim().length;
      }
      textNode.parentNode?.replaceChild(frag, textNode);
    }
    return firstMark;
  }

  $effect(() => {
    const target = highlightTarget;
    if (!target || target.token === lastHighlightToken) return;
    if (target.sessionId !== session.id || messages.length === 0) return;
    // 이전 세션의 messages 배열이 잠깐 남아 있는 상태에서는 대기
    if (messages[0]?.sessionId !== session.id) return;

    let matchedId: string | null = null;
    if (target.messageId && messages.some((m) => m.id === target.messageId)) {
      matchedId = target.messageId;
    } else if (target.hintText) {
      const fullClean = target.hintText.replace(/\s+/g, ' ').trim();
      const needle = fullClean.slice(0, 30);
      if (needle) {
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i];
          const hay = (
            m.content +
            ' ' +
            (m.blocks || [])
              .map((b) =>
                b.type === 'inter_session'
                  ? `${b.requestText} ${b.replyText}`
                  : b.type === 'tool'
                    ? `${JSON.stringify(b.parameters || {})} ${b.output || ''}`
                    : ''
              )
              .join(' ')
          ).replace(/\s+/g, ' ');
          if (hay.includes(needle)) {
            matchedId = m.id;
            break;
          }
        }
      }

      // 텍스트 일부가 이스케이프 등으로 살짝 다를 경우 가장 최근 inter_session 메시지로 fallback
      if (!matchedId) {
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i];
          const hasInter =
            m.source === 'inter_session' ||
            (m.blocks || []).some(
              (b) => b.type === 'inter_session' || (b.type === 'tool' && extractInterSessionFromTool(b) !== null)
            );
          if (hasInter) {
            matchedId = m.id;
            break;
          }
        }
      }
    }

    lastHighlightToken = target.token;
    if (!matchedId) return;

    const matchedIdx = messages.findIndex((m) => m.id === matchedId);
    if (matchedIdx >= 0 && matchedIdx < messages.length - visibleCount) {
      visibleCount = Math.min(messages.length, messages.length - matchedIdx + 10);
    }

    autoStick = false;
    highlightedMsgId = matchedId;
    const targetMsgId = matchedId;
    const searchTerm = target.searchTerm?.trim() || '';
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        clearSearchMarks();
        const el = scrollContainer?.querySelector<HTMLElement>(`[data-msg-row-id="${targetMsgId}"]`);
        if (!el) return;
        const firstMark = searchTerm ? applySearchMarks(el, searchTerm) : null;
        (firstMark || el).scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (firstMark) {
          if (searchMarkTimer) clearTimeout(searchMarkTimer);
          searchMarkTimer = setTimeout(() => {
            clearSearchMarks();
          }, 6000);
        }
      });
    });
    setTimeout(() => {
      if (highlightedMsgId === targetMsgId) highlightedMsgId = null;
    }, 3000);
  });
  let lightbox = $state<{ src: string; caption?: string; downloadName?: string } | null>(null);

  function openLightbox(src: string | null | undefined, caption?: string, downloadName?: string) {
    if (!src) return;
    lightbox = { src, caption, downloadName };
  }
  let expandedToolGroups = $state<Record<string, boolean>>({});
  let expandedTools = $state<Record<string, boolean>>({});
  let isDragOver = $state(false);

  // ===== Annotations & Checkboxes =====
  let annotations = $state<SessionAnnotations>({ items: [], checkboxes: {}, updatedAt: Date.now() });
  let showAnnotationDrawer = $state(false);
  let annotationDrawerTab = $state<'list' | 'preview'>('list');
  let selectionToolbar = $state<{
    messageId: string;
    quote: string;
    x: number;
    y: number;
  } | null>(null);
  let editingMemo = $state<{
    id: string;
    kind: AnnotationKind;
    quote: string;
    note: string;
    x: number;
    y: number;
  } | null>(null);
  let hoveredAnnotation = $state<{
    item: TextAnnotation;
    x: number;
    y: number;
  } | null>(null);
  let annHoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
  let annHoverOpenTimer: ReturnType<typeof setTimeout> | null = null;

  $effect(() => {
    annotations = loadSessionAnnotations(session.id);
    selectionToolbar = null;
    editingMemo = null;
    showAnnotationDrawer = false;
  });

  const activeCheckboxChanges = $derived(
    Object.values(annotations.checkboxes).filter((c) => c.checked !== c.initialChecked)
  );
  const totalAnnotationCount = $derived(annotations.items.length + activeCheckboxChanges.length);

  const isDefaultModel = $derived(!session.model);
  const resolvedModelId = $derived.by(() => {
    if (session.model) return session.model;
    if (session.agent === 'codex') {
      return codexModels[0]?.id || 'gpt-5.4';
    }
    return config?.defaultModel || models[0]?.id || 'default';
  });

  const isDefaultEffort = $derived(!session.effort);
  const resolvedEffort = $derived.by(() => {
    if (session.effort) return session.effort;
    if (config?.defaultEffort) return config.defaultEffort;
    return session.agent === 'codex' ? 'medium' : 'auto';
  });

  function pickAgyGroupUsage(list: AgyUsageItem[], modelId: string | null): AgyUsageItem[] {
    if (list.length === 0) return [];
    const m = (modelId || '').toLowerCase();
    const isClaudeOrGpt = /claude|gpt|sonnet|opus|haiku|o1|o3|o4/.test(m);
    const groupMatched = list.filter((u) => {
      const g = u.group.toLowerCase();
      return isClaudeOrGpt ? /claude|gpt/.test(g) : /gemini/.test(g);
    });
    const pool = groupMatched.length > 0 ? groupMatched : list;
    return [...pool].sort((a, b) => {
      const a5 = shortLimitLabel(a.limitName) === '5h' ? 0 : 1;
      const b5 = shortLimitLabel(b.limitName) === '5h' ? 0 : 1;
      return a5 - b5;
    });
  }

  function formatUsageBadgeText(items: AgyUsageItem[]): string {
    return items
      .slice(0, 2)
      .map((u) => {
        const label = shortLimitLabel(u.limitName);
        const rel = formatResetShort(u.resetAt);
        return `${label} ${u.remainingPercent}%${rel ? ` (${rel})` : ''}`;
      })
      .join(' · ');
  }

  function formatUsageTooltip(items: AgyUsageItem[]): string {
    return items
      .map((u) => {
        const label = shortLimitLabel(u.limitName);
        const abs = formatResetAbsolute(u.resetAt);
        const longRel = formatResetLong(u.resetAt);
        const resetPart = abs ? ` · 리셋 ${abs}${longRel ? ` (${longRel})` : ''}` : '';
        return `${u.group} · ${label}: ${u.remainingPercent}% 남음${resetPart}`;
      })
      .join('\n');
  }

  // ===== File Link Hover Preview =====
  let hoverPreview = $state<{
    filePath: string;
    x: number;
    y: number;
    loading: boolean;
    kind: 'text' | 'image' | 'binary' | 'directory' | 'error';
    content: string;
  } | null>(null);
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;

  // ===== @ File Mention Autocomplete =====
  let cwdEntries = $state<FsEntry[]>([]);
  let lastLoadedCwd = '';

  $effect(() => {
    if (session.cwd && session.cwd !== lastLoadedCwd) {
      lastLoadedCwd = session.cwd;
      void window.velko.listDirectory(session.cwd, false).then((list) => {
        cwdEntries = list;
      });
    }
  });

  const atFileMatches = $derived.by(() => {
    const m = inputText.match(/(?:^|\s)@([^\s]*)$/);
    if (!m) return [];
    const q = m[1].toLowerCase();
    return cwdEntries
      .filter((e) => !q || e.name.toLowerCase().includes(q))
      .slice(0, 8);
  });

  const SLASH_COMMANDS = [
    { cmd: '/cron ', desc: '에이전트에게 예약 실행(Cron) 조회·설정·수정 요청' },
    { cmd: '/title', desc: '대화 내용으로 제목 자동 생성 (또는 /title 새 제목)' },
    { cmd: '/new-cli', desc: '인계 메모 작성 후 새 CLI 세션으로 전환' },
    { cmd: '/import #', desc: '다른 세션(#N)의 최근 대화를 참고 맥락으로 가져오기' },
    { cmd: '/connect #', desc: '다른 세션(#N)에 질문 보내고 답변 받기' }
  ];

  const slashMatches = $derived.by(() => {
    if (!inputText.startsWith('/') || inputText.includes(' ') || inputText.includes('\n')) return [];
    const q = inputText.toLowerCase();
    return SLASH_COMMANDS.filter((c) => c.cmd.toLowerCase().startsWith(q) || q === '/');
  });

  const hashSessionMatches = $derived.by(() => {
    const m = inputText.match(/(?:^|\s)#(\S*)$/);
    if (!m) return [];
    const q = m[1].toLowerCase();
    return allSessions
      .filter((s) => !s.trashedAt && s.id !== session.id)
      .filter((s) => !q || String(s.seq).includes(q) || s.title.toLowerCase().includes(q))
      .slice(0, 8);
  });

  // ===== Autocomplete Popup Keyboard Navigation =====
  let acIndex = $state(0);
  let acDismissedText = $state<string | null>(null);

  const activePopup = $derived.by<null | { kind: 'hash' | 'at' | 'slash'; count: number }>(() => {
    if (acDismissedText !== null && acDismissedText === inputText) return null;
    if (hashSessionMatches.length > 0) return { kind: 'hash', count: hashSessionMatches.length };
    if (atFileMatches.length > 0) return { kind: 'at', count: atFileMatches.length };
    if (slashMatches.length > 0) return { kind: 'slash', count: slashMatches.length };
    return null;
  });

  $effect(() => {
    const kind = activePopup?.kind ?? null;
    const count = activePopup?.count ?? 0;
    void kind;
    if (count === 0) {
      acIndex = 0;
    } else if (acIndex >= count) {
      acIndex = 0;
    }
  });

  function applyActiveAutocomplete(): boolean {
    if (!activePopup) return false;
    const idx = Math.min(acIndex, activePopup.count - 1);
    if (activePopup.kind === 'hash') {
      const target = hashSessionMatches[idx];
      if (target) {
        applyHashSession(target.seq);
        acIndex = 0;
        return true;
      }
    } else if (activePopup.kind === 'at') {
      const target = atFileMatches[idx];
      if (target) {
        applyAtFile(target);
        acIndex = 0;
        return true;
      }
    } else if (activePopup.kind === 'slash') {
      const target = slashMatches[idx];
      if (target) {
        applySlash(target.cmd);
        acIndex = 0;
        return true;
      }
    }
    return false;
  }

  const isRunning = $derived(session.runState === 'running' || session.runState === 'spawning');
  const isTrashed = $derived(session.trashedAt !== null);

  configureMermaidForTheme();

  $effect(() => {
    const onThemeChange = () => {
      configureMermaidForTheme();
      if (!scrollContainer) return;
      const nodes = scrollContainer.querySelectorAll<HTMLElement>('.mermaid-block[data-mermaid]');
      for (const el of nodes) {
        delete el.dataset.rendered;
      }
      void renderMermaidBlocks();
    };
    window.addEventListener('velko:theme-changed', onThemeChange);
    return () => window.removeEventListener('velko:theme-changed', onThemeChange);
  });

  $effect(() => {
    const _count = messages.length;
    const _lastLen = messages[messages.length - 1]?.content.length ?? 0;
    const _annItems = annotations.items;
    void _count;
    void _lastLen;

    queueMicrotask(() => {
      if (autoStick && scrollContainer) {
        scrollContainer.scrollTop = scrollContainer.scrollHeight;
      }
      void renderMermaidBlocks();
      applyAllAnnotationMarks(_annItems);
    });
  });

  function applyAllAnnotationMarks(items: TextAnnotation[]) {
    if (!scrollContainer) return;
    const bodies = scrollContainer.querySelectorAll<HTMLElement>('.md-body[data-assistant-msg-id]');
    for (const body of bodies) {
      if (body.dataset.streaming === '1') continue;
      const msgId = body.dataset.assistantMsgId;
      if (!msgId) continue;
      const msgItems = items.filter((a) => a.messageId === msgId);
      applyAnnotationHighlights(body, msgItems);
    }
  }

  type HeaderDisplayBlock =
    | { kind: 'thinking'; text: string; key: string }
    | { kind: 'tool_group'; tools: ToolBlock[]; key: string };

  type BodyDisplaySegment =
    | { kind: 'text'; text: string; key: string }
    | { kind: 'inter_session'; block: InterSessionBlock; key: string };

  function extractInterSessionFromTool(tool: ToolBlock): InterSessionBlock | null {
    const params = tool.parameters || {};
    const cmdText = String(
      params.CommandLine ?? params.command ?? params.cmd ?? params.input ?? ''
    );
    if (!/VELKO_TOOL|velko-tool\.ps1/i.test(cmdText)) return null;
    const m = cmdText.match(/send-session\s+#?(\d+)\s+(?:"([\s\S]*?)"|'([\s\S]*?)'|(\S+))/i);
    if (!m) return null;

    const targetSeq = Number.parseInt(m[1], 10);
    const requestText = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    const targetSession = allSessions.find((s) => s.seq === targetSeq);
    let targetTitle = targetSession?.title || '';
    let replyText = '';

    if (tool.output) {
      let jsonStr = tool.output.trim();
      const firstBrace = jsonStr.indexOf('{');
      const lastBrace = jsonStr.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        jsonStr = jsonStr.slice(firstBrace, lastBrace + 1);
      }
      try {
        const parsed = JSON.parse(jsonStr) as {
          ok?: boolean;
          reply?: string;
          targetTitle?: string;
          error?: string;
        };
        if (parsed.targetTitle) targetTitle = parsed.targetTitle;
        if (parsed.reply) {
          replyText = parsed.reply;
        } else if (parsed.error) {
          replyText = parsed.error;
        } else if (parsed.ok) {
          replyText = `세션 #${targetSeq} 에 메시지가 전달되었습니다. (#${targetSeq} 이동 버튼으로 응답을 확인하세요)`;
        }
      } catch {
        replyText = tool.output.trim();
      }
    } else if (tool.error) {
      replyText = tool.error;
    }

    return {
      type: 'inter_session',
      targetSeq,
      targetTitle,
      requestText,
      replyText,
      status: tool.state === 'active' ? 'waiting' : tool.state === 'error' ? 'error' : 'done',
      durationSeconds: tool.durationSeconds
    };
  }

  function parseIncomingInterSession(content: string): { fromSeq: number | null; fromTitle: string; body: string } {
    const m1 = content.match(/^\[세션\s+#(\d+)\s+"([^"]*)"\s*의\s*질문\]\s*\r?\n?([\s\S]*)$/);
    if (m1) {
      return { fromSeq: Number(m1[1]), fromTitle: m1[2], body: m1[3] };
    }
    const m2 = content.match(/^\[세션\s+#(\d+)\s*에서\s*전달된\s*메시지\]\s*\r?\n?([\s\S]*)$/);
    if (m2) {
      const seq = Number(m2[1]);
      const found = allSessions.find((s) => s.seq === seq);
      return { fromSeq: seq, fromTitle: found?.title || '', body: m2[2] };
    }
    return { fromSeq: null, fromTitle: '', body: content };
  }

  function groupDisplayBlocks(
    msgId: string,
    blocks: ContentBlock[]
  ): { headerBlocks: HeaderDisplayBlock[]; bodySegments: BodyDisplaySegment[]; hasInterSession: boolean } {
    const headerBlocks: HeaderDisplayBlock[] = [];
    const bodySegments: BodyDisplaySegment[] = [];
    let currentTools: ToolBlock[] = [];
    let currentTexts: string[] = [];

    const hasInterSession = blocks.some(
      (b) => b.type === 'inter_session' || (b.type === 'tool' && extractInterSessionFromTool(b) !== null)
    );

    const flushTools = () => {
      if (currentTools.length > 0) {
        headerBlocks.push({
          kind: 'tool_group',
          tools: currentTools,
          key: `${msgId}-tg-${headerBlocks.length}`
        });
        currentTools = [];
      }
    };

    const flushText = () => {
      const merged = currentTexts.join('\n\n').trim();
      if (merged) {
        bodySegments.push({
          kind: 'text',
          text: merged,
          key: `${msgId}-txt-${bodySegments.length}`
        });
      }
      currentTexts = [];
    };

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.type === 'inter_session') {
        flushText();
        bodySegments.push({ kind: 'inter_session', block: b, key: `${msgId}-is-${i}` });
      } else if (b.type === 'tool') {
        const extracted = extractInterSessionFromTool(b);
        if (extracted) {
          flushText();
          bodySegments.push({ kind: 'inter_session', block: extracted, key: `${msgId}-ist-${i}` });
        } else {
          currentTools.push(b);
        }
      } else if (b.type === 'thinking' && b.text.trim()) {
        flushTools();
        headerBlocks.push({ kind: 'thinking', text: b.text, key: `${msgId}-th-${i}` });
      } else if (b.type === 'text' && b.text.trim()) {
        currentTexts.push(b.text);
      }
    }
    flushTools();
    flushText();
    return { headerBlocks, bodySegments, hasInterSession };
  }

  async function renderMermaidBlocks() {
    if (!scrollContainer) return;
    const nodes = scrollContainer.querySelectorAll<HTMLElement>('.mermaid-block[data-mermaid]');
    let configured = false;
    for (const el of nodes) {
      if (el.dataset.rendered === '1') continue;
      if (!configured) {
        configureMermaidForTheme();
        configured = true;
      }
      const code = decodeURIComponent(el.dataset.mermaid || '');
      try {
        const id = `mmd-${Math.random().toString(36).slice(2, 9)}`;
        const { svg } = await mermaid.render(id, code);
        el.innerHTML = svg;
        el.dataset.rendered = '1';
      } catch {
        el.innerHTML = `<pre class="text-xs text-amber-300 whitespace-pre-wrap">${code}</pre>`;
        el.dataset.rendered = '1';
      }
    }
  }

  let floatingDate = $state('');
  let floatingDateVisible = $state(false);
  let floatingDateTimer: ReturnType<typeof setTimeout> | null = null;

  $effect(() => {
    void session.id;
    visibleCount = MESSAGE_PAGE_SIZE;
    loadingOlder = false;
    floatingDate = '';
    floatingDateVisible = false;
    if (floatingDateTimer) {
      clearTimeout(floatingDateTimer);
      floatingDateTimer = null;
    }
  });

  function getDateKey(ts: number): string {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function formatFullDateDivider(ts: number): string {
    const d = new Date(ts);
    const now = new Date();
    const days = ['일', '월', '화', '수', '목', '금', '토'];
    const md = `${d.getMonth() + 1}월 ${d.getDate()}일 (${days[d.getDay()]})`;
    return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}년 ${md}`;
  }

  function formatDateBadge(ts: number): string {
    const d = new Date(ts);
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const msgStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((todayStart - msgStart) / 86_400_000);
    if (diffDays === 0) return '오늘';
    if (diffDays === 1) return '어제';
    const days = ['일', '월', '화', '수', '목', '금', '토'];
    const md = `${d.getMonth() + 1}. ${d.getDate()}. (${days[d.getDay()]})`;
    if (d.getFullYear() === now.getFullYear()) return md;
    return `${String(d.getFullYear()).slice(-2)}. ${md}`;
  }

  function handleScroll() {
    if (!scrollContainer) return;
    const dist = scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight;
    autoStick = dist < 80;
    selectionToolbar = null;

    if (hiddenCount > 0 && scrollContainer.scrollTop < 160) {
      loadOlderMessages();
    }

    if (scrollContainer.scrollHeight > scrollContainer.clientHeight + 40) {
      const topY = scrollContainer.getBoundingClientRect().top + 16;
      const rows = scrollContainer.querySelectorAll<HTMLElement>('[data-msg-date]');
      let found = '';
      for (const el of rows) {
        const rect = el.getBoundingClientRect();
        if (rect.bottom >= topY) {
          found = el.dataset.msgDate || '';
          break;
        }
      }
      if (found) {
        floatingDate = found;
        floatingDateVisible = true;
        if (floatingDateTimer) clearTimeout(floatingDateTimer);
        floatingDateTimer = setTimeout(() => {
          floatingDateVisible = false;
        }, 1200);
      }
    }
  }

  export function focusInput() {
    textareaEl?.focus();
  }

  export function isInputEmpty(): boolean {
    return inputText.length === 0;
  }

  export function scrollByLine(dir: -1 | 1) {
    if (!scrollContainer) return;
    scrollContainer.scrollBy({ top: dir * 64, behavior: 'smooth' });
  }

  export function scrollByPage(dir: -1 | 1) {
    if (!scrollContainer) return;
    const step = Math.max(120, Math.round(scrollContainer.clientHeight * 0.85));
    scrollContainer.scrollBy({ top: dir * step, behavior: 'smooth' });
  }

  export function scrollToTop() {
    if (!scrollContainer) return;
    autoStick = false;
    scrollContainer.scrollTo({ top: 0, behavior: 'smooth' });
  }

  export function scrollToBottom() {
    if (!scrollContainer) return;
    autoStick = true;
    scrollContainer.scrollTop = scrollContainer.scrollHeight;
  }

  // ===== Input History Navigation (↑ / ↓) =====
  let localSentHistory = $state<string[]>([]);
  let historyCursor = $state(-1);
  let historyDraft = $state('');

  const inputHistory = $derived.by(() => {
    const out: string[] = [];
    const pushUnique = (txt: string) => {
      const t = txt.trim();
      if (!t) return;
      if (out[out.length - 1] !== t) out.push(t);
    };
    for (let i = localSentHistory.length - 1; i >= 0; i--) {
      pushUnique(localSentHistory[i]);
    }
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'user' && m.source === 'user' && m.content) {
        pushUnique(m.content);
      }
    }
    return out;
  });

  $effect(() => {
    void session.id;
    historyCursor = -1;
    historyDraft = '';
    localSentHistory = [];
  });

  function resizeTextarea() {
    if (!textareaEl) return;
    textareaEl.style.height = 'auto';
    textareaEl.style.height = `${Math.min(textareaEl.scrollHeight, 160)}px`;
  }

  async function handleSubmit() {
    if (isTrashed) return;
    const text = inputText.trim();
    if (!text && pendingAttachments.length === 0 && totalAnnotationCount === 0) return;

    if (text) {
      localSentHistory = [...localSentHistory, text];
    }
    historyCursor = -1;
    historyDraft = '';

    const isSlashCmd = text.startsWith('/');
    const finalContent = isSlashCmd ? text : buildAnnotatedPrompt(text, annotations);
    const shouldClearAnnotations = !isSlashCmd && totalAnnotationCount > 0;

    const toSendAtts: AttachmentMeta[] = pendingAttachments.map((a) => ({
      id: a.id,
      name: a.name,
      mimeType: a.mimeType,
      size: a.size,
      path: a.path,
      isImage: a.isImage,
      previewDataUrl: a.previewDataUrl
    }));
    inputText = '';
    pendingAttachments = [];
    if (textareaEl) textareaEl.style.height = 'auto';
    autoStick = true;

    await onSend(finalContent, toSendAtts);

    if (shouldClearAnnotations) {
      annotations = { items: [], checkboxes: {}, updatedAt: Date.now() };
      clearSessionAnnotations(session.id);
      showAnnotationDrawer = false;
    }
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.isComposing) return;

    if (activePopup) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        acIndex = (acIndex + 1) % activePopup.count;
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        acIndex = (acIndex - 1 + activePopup.count) % activePopup.count;
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        applyActiveAutocomplete();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        acDismissedText = inputText;
        return;
      }
    }

    // 입력 히스토리 탐색 (↑: 첫 줄에 있을 때 이전 입력, ↓: 마지막 줄에 있을 때 다음 입력)
    if (e.key === 'ArrowUp' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const el = textareaEl;
      const onFirstLine = !el || !inputText.slice(0, el.selectionStart).includes('\n');
      if (onFirstLine && inputHistory.length > 0) {
        const nextIdx = historyCursor + 1;
        if (nextIdx < inputHistory.length) {
          e.preventDefault();
          if (historyCursor === -1) historyDraft = inputText;
          historyCursor = nextIdx;
          inputText = inputHistory[historyCursor];
          queueMicrotask(() => {
            resizeTextarea();
            if (textareaEl) {
              const len = textareaEl.value.length;
              textareaEl.setSelectionRange(len, len);
            }
          });
          return;
        }
      }
    } else if (e.key === 'ArrowDown' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && historyCursor >= 0) {
      const el = textareaEl;
      const onLastLine = !el || !inputText.slice(el.selectionEnd).includes('\n');
      if (onLastLine) {
        e.preventDefault();
        const nextIdx = historyCursor - 1;
        historyCursor = nextIdx;
        inputText = nextIdx < 0 ? historyDraft : inputHistory[nextIdx];
        queueMicrotask(() => {
          resizeTextarea();
          if (textareaEl) {
            const len = textareaEl.value.length;
            textareaEl.setSelectionRange(len, len);
          }
        });
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  }

  // ===== Selection -> Annotation Toolbar =====
  function handleMessageMouseUp(e: MouseEvent) {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      selectionToolbar = null;
      return;
    }
    const quote = sel.toString().trim();
    if (quote.length < 2) {
      selectionToolbar = null;
      return;
    }

    const anchorEl =
      sel.anchorNode instanceof HTMLElement ? sel.anchorNode : sel.anchorNode?.parentElement;
    const mdRoot = anchorEl?.closest<HTMLElement>('.md-body[data-assistant-msg-id]');
    if (!mdRoot) {
      selectionToolbar = null;
      return;
    }
    const msgId = mdRoot.dataset.assistantMsgId;
    if (!msgId || mdRoot.dataset.streaming === '1') {
      selectionToolbar = null;
      return;
    }

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    selectionToolbar = {
      messageId: msgId,
      quote: quote.slice(0, 300),
      x: Math.min(window.innerWidth - 220, Math.max(16, rect.left + rect.width / 2 - 90)),
      y: Math.max(56, rect.top - 44)
    };
    void e;
  }

  function createAnnotation(kind: AnnotationKind) {
    if (!selectionToolbar) return;
    const tb = selectionToolbar;
    selectionToolbar = null;
    window.getSelection()?.removeAllRanges();

    // 같은 메시지의 동일 인용구가 이미 있으면 중복 추가 대신 기존 표기를 갱신/편집
    const existing = annotations.items.find(
      (a) => a.messageId === tb.messageId && a.quote.trim() === tb.quote.trim()
    );
    if (existing) {
      annotations = {
        ...annotations,
        items: annotations.items.map((a) => (a.id === existing.id ? { ...a, kind } : a))
      };
      saveSessionAnnotations(session.id, annotations);
      editingMemo = {
        id: existing.id,
        kind,
        quote: existing.quote,
        note: existing.note,
        x: Math.min(window.innerWidth - 330, Math.max(16, tb.x)),
        y: Math.min(window.innerHeight - 150, tb.y + 48)
      };
      return;
    }

    const newItem: TextAnnotation = {
      id: Math.random().toString(36).slice(2, 10),
      messageId: tb.messageId,
      kind,
      quote: tb.quote,
      note: '',
      createdAt: Date.now()
    };
    annotations = {
      ...annotations,
      items: [...annotations.items, newItem]
    };
    saveSessionAnnotations(session.id, annotations);
    editingMemo = {
      id: newItem.id,
      kind: newItem.kind,
      quote: newItem.quote,
      note: '',
      x: Math.min(window.innerWidth - 330, Math.max(16, tb.x)),
      y: Math.min(window.innerHeight - 150, tb.y + 48)
    };
  }

  function updateAnnotationMemo(id: string, note: string) {
    annotations = {
      ...annotations,
      items: annotations.items.map((a) => (a.id === id ? { ...a, note } : a))
    };
    saveSessionAnnotations(session.id, annotations);
  }

  function removeAnnotation(id: string) {
    annotations = {
      ...annotations,
      items: annotations.items.filter((a) => a.id !== id)
    };
    saveSessionAnnotations(session.id, annotations);
    if (editingMemo?.id === id) editingMemo = null;
    if (hoveredAnnotation?.item.id === id) hoveredAnnotation = null;
  }

  function removeCheckboxChange(key: string) {
    const next = { ...annotations.checkboxes };
    delete next[key];
    annotations = { ...annotations, checkboxes: next };
    saveSessionAnnotations(session.id, annotations);
  }

  function clearAllAnnotations() {
    annotations = { items: [], checkboxes: {}, updatedAt: Date.now() };
    clearSessionAnnotations(session.id);
    showAnnotationDrawer = false;
    editingMemo = null;
  }

  // ===== Delegated Click & Hover inside Markdown =====
  function handleMessageAreaClick(e: MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // 0) 표기 밑줄 클릭 -> 바로 아래 인라인 메모 팝오버 열기
    const annMark = target.closest<HTMLElement>('mark.velko-ann');
    if (annMark) {
      const annId = annMark.dataset.annId;
      const found = annotations.items.find((a) => a.id === annId);
      if (found) {
        const rect = annMark.getBoundingClientRect();
        hoveredAnnotation = null;
        editingMemo = {
          id: found.id,
          kind: found.kind,
          quote: found.quote,
          note: found.note,
          x: Math.min(window.innerWidth - 330, Math.max(16, rect.left)),
          y: Math.min(window.innerHeight - 150, rect.bottom + 8)
        };
      }
      return;
    }

    // 1-a) Mermaid / SVG 다이어그램 액션 버튼 (크게 보기 · 원문 · PNG 복사 · SVG 저장)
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
        openLightbox(svgElementToDataUrl(svgEl), `${kind.toUpperCase()} 다이어그램`, `velko-${kind}.svg`);
      } else if (action === 'copy-png' && svgEl) {
        const prev = diagBtn.textContent;
        diagBtn.textContent = '변환 중...';
        void copySvgElementAsPng(svgEl)
          .then((ok) => {
            diagBtn.textContent = ok ? '복사됨 ✓' : '복사 실패';
            setTimeout(() => {
              diagBtn.textContent = prev || 'PNG 복사';
            }, 1400);
          })
          .catch(() => {
            diagBtn.textContent = '복사 실패';
            setTimeout(() => {
              diagBtn.textContent = prev || 'PNG 복사';
            }, 1400);
          });
      } else if (action === 'save-svg' && svgEl) {
        downloadSvgElement(svgEl, `velko-${kind}-${Date.now()}.svg`);
      }
      return;
    }

    // 1-b) Mermaid / SVG 다이어그램 본문 클릭 -> 라이트박스 크게 보기
    const diagStage = target.closest<HTMLElement>('.velko-diagram-stage');
    if (diagStage) {
      const card = diagStage.closest<HTMLElement>('.velko-diagram-card');
      const kind = card?.dataset.diagramKind || 'diagram';
      const svgEl = diagStage.querySelector<SVGSVGElement>('svg');
      if (svgEl) {
        openLightbox(svgElementToDataUrl(svgEl), `${kind.toUpperCase()} 다이어그램`, `velko-${kind}.svg`);
      }
      return;
    }

    // 1-c) 마크다운 응답 내 이미지 클릭 -> 라이트박스 크게 보기
    const mdImg = target.closest<HTMLImageElement>('img.velko-md-img');
    if (mdImg && mdImg.src) {
      openLightbox(mdImg.src, mdImg.alt || '응답 이미지', 'velko-image.png');
      return;
    }

    // 1) 코드 블록 복사 버튼
    const copyBtn = target.closest<HTMLButtonElement>('.velko-copy-btn');
    if (copyBtn) {
      const code = decodeURIComponent(copyBtn.dataset.copyCode || '');
      void navigator.clipboard.writeText(code);
      const prev = copyBtn.textContent;
      copyBtn.textContent = '복사됨!';
      setTimeout(() => {
        copyBtn.textContent = prev || '복사';
      }, 1200);
      return;
    }

    // 2) 로컬 파일 링크 클릭 -> 파일 브라우저 바로 연결
    const fileLink = target.closest<HTMLElement>('.velko-file-link');
    if (fileLink) {
      e.preventDefault();
      const filePath = decodeURIComponent(fileLink.dataset.filePath || '');
      hoverPreview = null;
      if (filePath) onOpenFiles(filePath);
      return;
    }

    // 3) 인터랙티브 체크박스 클릭
    const cb = target.closest<HTMLInputElement>('input[data-velko-cb="1"]');
    if (cb) {
      const msgId = cb.dataset.msgId || '';
      const cbIdx = Number(cb.dataset.cbIdx || 0);
      const initialChecked = cb.dataset.initialChecked === '1';
      const checked = cb.checked;
      const li = cb.closest('li');
      const label = (li?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160) || `항목 #${cbIdx + 1}`;
      const key = `${msgId}:${cbIdx}`;
      const nextMap = { ...annotations.checkboxes };
      if (checked === initialChecked) {
        delete nextMap[key];
      } else {
        nextMap[key] = { key, messageId: msgId, cbIdx, label, checked, initialChecked };
      }
      annotations = { ...annotations, checkboxes: nextMap };
      saveSessionAnnotations(session.id, annotations);
    }
  }

  function handleMessageAreaMouseOver(e: MouseEvent) {
    const target = e.target as HTMLElement | null;

    // 1) 표기 밑줄 마우스 오버 -> 메모가 있을 때만 밑줄 바로 아래에 간략 팝오버 표시
    const annMark = target?.closest<HTMLElement>('mark.velko-ann');
    if (annMark) {
      const annId = annMark.dataset.annId;
      const found = annotations.items.find((a) => a.id === annId);
      if (found && found.note.trim()) {
        if (annHoverCloseTimer) {
          clearTimeout(annHoverCloseTimer);
          annHoverCloseTimer = null;
        }
        // 이미 같은 항목이 열려 있으면 유지
        if (hoveredAnnotation?.item.id === found.id) return;

        const rect = annMark.getBoundingClientRect();
        const openNow = () => {
          const belowY = rect.bottom + 4;
          const placeY = belowY + 100 > window.innerHeight ? Math.max(56, rect.top - 96) : belowY;
          hoveredAnnotation = {
            item: found,
            x: Math.min(window.innerWidth - 340, Math.max(16, rect.left)),
            y: placeY
          };
        };

        // 다른 팝오버가 이미 열려 있을 때 스쳐 지나가며 바뀌는 현상 방지 (200ms 디바운스)
        if (annHoverOpenTimer) clearTimeout(annHoverOpenTimer);
        if (hoveredAnnotation) {
          annHoverOpenTimer = setTimeout(openNow, 200);
        } else {
          openNow();
        }
      }
      return;
    }

    // 2) 로컬 파일 링크 마우스 오버 -> 미리보기 카드
    const fileLink = target?.closest<HTMLElement>('.velko-file-link');
    if (!fileLink) return;
    const filePath = decodeURIComponent(fileLink.dataset.filePath || '');
    if (!filePath) return;

    if (hoverTimer) clearTimeout(hoverTimer);
    const rect = fileLink.getBoundingClientRect();
    hoverTimer = setTimeout(async () => {
      hoverPreview = {
        filePath,
        x: Math.min(window.innerWidth - 420, Math.max(16, rect.left)),
        y: Math.min(window.innerHeight - 280, rect.bottom + 8),
        loading: true,
        kind: 'text',
        content: ''
      };
      try {
        const res = await window.velko.readFilePreview(filePath);
        if (hoverPreview?.filePath !== filePath) return;
        const snippet =
          res.kind === 'text'
            ? res.content.split(/\r?\n/).slice(0, 18).join('\n')
            : res.content;
        hoverPreview = {
          ...hoverPreview,
          loading: false,
          kind: res.kind,
          content: snippet
        };
      } catch {
        if (hoverPreview?.filePath === filePath) {
          hoverPreview = { ...hoverPreview, loading: false, kind: 'error', content: '파일을 읽을 수 없습니다.' };
        }
      }
    }, 320);
  }

  function handleMessageAreaMouseOut(e: MouseEvent) {
    const target = e.target as HTMLElement | null;

    if (target?.closest('mark.velko-ann')) {
      if (annHoverOpenTimer) {
        clearTimeout(annHoverOpenTimer);
        annHoverOpenTimer = null;
      }
      hoveredAnnotation = null;
      return;
    }

    if (!target?.closest('.velko-file-link')) return;
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    setTimeout(() => {
      hoverPreview = null;
    }, 180);
  }

  async function saveBlobAsAttachment(file: File) {
    if (file.size > 50 * 1024 * 1024) {
      alert('첨부 파일은 50MB 이하만 지원합니다.');
      return;
    }
    const base64Data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const comma = res.indexOf(',');
        resolve(comma >= 0 ? res.slice(comma + 1) : res);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const meta = await window.velko.saveAttachment({
      sessionId: session.id,
      name: file.name || `붙여넣기-${Date.now()}.png`,
      mimeType: file.type || 'application/octet-stream',
      base64Data
    });
    pendingAttachments = [...pendingAttachments, meta];
  }

  async function handlePaste(e: ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;

    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          await saveBlobAsAttachment(file);
          return;
        }
      }
    }

    const plain = e.clipboardData?.getData('text/plain') || '';
    if (plain.length > 100 * 1024) {
      e.preventDefault();
      const blob = new File([plain], `pasted-${Date.now()}.txt`, { type: 'text/plain' });
      await saveBlobAsAttachment(blob);
    }
  }

  async function handleDropFiles(e: DragEvent) {
    e.preventDefault();
    isDragOver = false;
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    for (const file of Array.from(files).slice(0, 10)) {
      await saveBlobAsAttachment(file);
    }
  }

  function applyHashSession(seq: number) {
    inputText = inputText.replace(/#\S*$/, `#${seq} `);
    acDismissedText = null;
    acIndex = 0;
    textareaEl?.focus();
  }

  function applyAtFile(ent: FsEntry) {
    inputText = inputText.replace(/@[^\s]*$/, `${ent.name}${ent.isDir ? '\\' : ' '}`);
    acDismissedText = null;
    acIndex = 0;
    textareaEl?.focus();
  }

  function applySlash(cmd: string) {
    inputText = cmd;
    acIndex = 0;
    // 공백이 없는 완성 명령(/new-cli)도 선택 직후 팝업을 닫아 바로 Enter 전송이 가능하도록 처리
    acDismissedText = cmd.endsWith('#') ? null : cmd;
    textareaEl?.focus();
  }


  function formatTokens(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(n);
  }

  function normalizeCwdKey(p: string): string {
    return p.trim().replace(/[\\/]+$/, '').toLowerCase();
  }

  const quickCwdItems = $derived.by(() => {
    const items: Array<{ path: string; inUse: boolean }> = [];
    const seen = new Set<string>();
    const push = (p: string | null | undefined, inUse: boolean) => {
      if (!p || !p.trim()) return;
      const clean = p.trim();
      const key = normalizeCwdKey(clean);
      if (seen.has(key)) return;
      seen.add(key);
      items.push({ path: clean, inUse });
    };

    // 1) 현재 세션들에서 사용 중인 프로젝트 폴더 (최근 활동 순)
    const sortedSessions = [...allSessions]
      .filter((s) => !s.trashedAt)
      .sort((a, b) => (b.lastActiveAt || b.createdAt) - (a.lastActiveAt || a.createdAt));
    for (const s of sortedSessions) {
      push(s.cwd, true);
    }

    // 2) 현재 세션이 없더라도 최근에 선택/사용했던 폴더
    for (const dir of recentCwds) {
      push(dir, false);
    }

    // 3) 현재 세션 cwd 및 기본 폴더 보장
    push(session.cwd, true);
    if (config?.defaultCwd) push(config.defaultCwd, false);

    // 같은 마지막 폴더명이 2개 이상이면 상위 폴더명까지 붙여 구분
    const baseCounts = new Map<string, number>();
    for (const it of items) {
      const segs = it.path.split(/[\\/]/).filter(Boolean);
      const base = (segs[segs.length - 1] || it.path).toLowerCase();
      baseCounts.set(base, (baseCounts.get(base) || 0) + 1);
    }

    return items.slice(0, 10).map((it) => {
      const segs = it.path.split(/[\\/]/).filter(Boolean);
      const base = segs[segs.length - 1] || it.path;
      const dup = (baseCounts.get(base.toLowerCase()) || 0) > 1;
      const label = dup && segs.length >= 2 ? `${segs[segs.length - 2]}/${base}` : base;
      return { ...it, label };
    });
  });

  function formatTime(ts: number): string {
    const d = new Date(ts);
    const h24 = d.getHours();
    const ampm = h24 < 12 ? '오전' : '오후';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${ampm} ${h12}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function toggleToolGroup(key: string) {
    expandedToolGroups = { ...expandedToolGroups, [key]: !expandedToolGroups[key] };
  }

  function toggleTool(key: string) {
    expandedTools = { ...expandedTools, [key]: !expandedTools[key] };
  }
</script>

<div
  class="flex-1 h-full flex flex-col bg-slate-900/40 relative min-w-0"
  ondragover={(e) => { e.preventDefault(); isDragOver = true; }}
  ondragleave={() => (isDragOver = false)}
  ondrop={handleDropFiles}
  role="main"
>
  {#if isDragOver}
    <div class="absolute inset-0 z-40 bg-indigo-950/75 border-2 border-dashed border-indigo-400 flex items-center justify-center pointer-events-none">
      <div class="text-lg font-semibold text-indigo-200">파일을 여기에 놓아 첨부하세요</div>
    </div>
  {/if}

  <!-- Header (Integrated Titlebar) -->
  <header class="velko-drag shrink-0 h-12 pl-3.5 pr-[144px] border-b border-slate-800/90 bg-slate-950 flex items-center justify-between gap-2 overflow-hidden">
    <div class="flex items-center gap-2 min-w-0 flex-initial select-none">
      {#if !sidebarVisible && onToggleSidebar}
        <button
          class="p-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-slate-300 hover:text-white transition shrink-0 cursor-pointer"
          title="사이드바 펼치기 (Ctrl+B)"
          aria-label="사이드바 펼치기"
          onclick={onToggleSidebar}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
            <line x1="6" y1="2.5" x2="6" y2="13.5" />
            <polyline points="8.5 6 10.5 8 8.5 10" />
          </svg>
        </button>
      {/if}

      <span class="px-1.5 py-0.5 rounded bg-slate-800 text-[11px] font-mono text-indigo-300 shrink-0 select-none">
        #{session.seq}
      </span>

      <span
        class="px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 {session.agent === 'codex'
          ? 'bg-emerald-950/70 text-emerald-300 border border-emerald-500/35'
          : 'bg-indigo-950/70 text-indigo-300 border border-indigo-500/35'}"
      >
        {session.agent === 'codex' ? '◈ Codex' : '✦ Antigravity'}
      </span>

      <h2 class="font-semibold text-sm text-slate-100 truncate min-w-[3.5rem] max-w-[16rem] shrink" title={session.title}>
        {session.title}
      </h2>

      <!-- CWD Chip -->
      <button
        class="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 hover:border-slate-700 text-[11px] text-slate-400 hover:text-slate-200 truncate min-w-[2.5rem] max-w-[160px] shrink transition cursor-pointer"
        title="작업 폴더: {session.cwd} (클릭: 파일 브라우저)"
        onclick={() => onOpenFiles(null)}
      >
        📁 {session.cwd.split(/[\\/]/).filter(Boolean).pop() || session.cwd}
      </button>

      {#if messages.length === 0}
        <button
          class="px-1.5 py-0.5 rounded text-[11px] text-indigo-400 hover:bg-indigo-500/15 shrink-0 whitespace-nowrap cursor-pointer"
          title="작업 폴더 변경"
          onclick={onChangeCwd}
        >
          변경
        </button>
      {/if}

      <!-- Git Chip -->
      {#if gitStatus?.isGitRepo}
        <button
          class="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 hover:border-indigo-500/50 text-[11px] text-emerald-300 flex items-center gap-1 min-w-[2.5rem] max-w-[140px] shrink transition cursor-pointer"
          title="Git 커밋 히스토리 보기"
          onclick={onOpenGit}
        >
          <span class="truncate">⎇ {gitStatus.branch}</span>
          {#if gitStatus.ahead > 0}
            <span class="text-sky-400 shrink-0">↑{gitStatus.ahead}</span>
          {/if}
          {#if gitStatus.behind > 0}
            <span class="text-amber-400 shrink-0">↓{gitStatus.behind}</span>
          {/if}
          {#if gitStatus.dirtyCount > 0}
            <span class="text-rose-400 shrink-0">*{gitStatus.dirtyCount}</span>
          {/if}
        </button>
      {/if}
    </div>

    <!-- Right Badges -->
    <div class="flex items-center gap-1.5 min-w-0 shrink-[3] text-[11px] select-none">
      {#if session.agent === 'antigravity' && agyUsage.length > 0}
        {@const groupItems = pickAgyGroupUsage(agyUsage, resolvedModelId)}
        <span
          class="velko-no-drag px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 text-slate-300 truncate min-w-0 shrink-[2]"
          title={formatUsageTooltip(agyUsage)}
        >
          ⚡ {formatUsageBadgeText(groupItems)}
        </span>
      {:else if session.agent === 'codex' && codexUsage.length > 0}
        <span
          class="velko-no-drag px-2 py-0.5 rounded-md bg-slate-900 border border-emerald-500/30 text-emerald-300 truncate min-w-0 shrink-[2]"
          title={formatUsageTooltip(codexUsage)}
        >
          ⚡ {formatUsageBadgeText(codexUsage)}
        </span>
      {/if}

      <button
        class="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 hover:border-indigo-500/50 text-slate-300 cursor-pointer truncate min-w-0 shrink"
        title={`모델: ${resolvedModelId}${isDefaultModel ? ' (기본 설정)' : ''}\nEffort: ${resolvedEffort}${isDefaultEffort ? ' (기본 설정)' : ''}\n모드: ${session.mode}\n(* 표시는 기본 설정 사용 중 · 클릭하여 변경)`}
        onclick={() => onOpenSettings('session')}
      >
        {resolvedModelId}{isDefaultModel ? '*' : ''} · {resolvedEffort}{isDefaultEffort ? '*' : ''} · {session.mode}
      </button>

      <button
        class="px-2 py-0.5 rounded-md border {session.cronEnabled
          ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'} cursor-pointer shrink-0 whitespace-nowrap"
        title="예약 실행(Cron) 설정"
        onclick={() => onOpenSettings('cron')}
      >
        ⏰ {session.cronEnabled ? '예약 켬' : '예약'}
      </button>
    </div>
  </header>

  {#if isTrashed}
    <div class="bg-amber-950/50 border-b border-amber-500/30 px-4 py-2 text-xs text-amber-200">
      이 세션은 휴지통에 있어 읽기 전용입니다. 대화를 이어가려면 사이드바 휴지통에서 복원해주세요.
    </div>
  {/if}

  <!-- Messages Stream Wrapper (for floating scroll date badge) -->
  <div class="flex-1 relative min-h-0 flex flex-col">
    {#if floatingDate}
      <div
        class="pointer-events-none absolute right-5 top-3 z-20 px-3 py-1.5 rounded-full bg-slate-800/85 border border-slate-700/80 text-xs text-slate-200 shadow-lg backdrop-blur-sm transition-opacity duration-300 {floatingDateVisible
          ? 'opacity-50'
          : 'opacity-0'}"
      >
        {floatingDate}
      </div>
    {/if}

  <!-- Messages Stream -->
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions a11y_mouse_events_have_key_events -->
  <div
    bind:this={scrollContainer}
    onscroll={handleScroll}
    onmouseup={handleMessageMouseUp}
    onclick={handleMessageAreaClick}
    onmouseover={handleMessageAreaMouseOver}
    onmouseout={handleMessageAreaMouseOut}
    class="flex-1 overflow-y-auto px-5 py-5 space-y-5"
  >
    {#if messages.length === 0}
      <div class="h-full flex flex-col items-center justify-center text-center text-slate-400 max-w-xl mx-auto px-4">
        <div class="w-12 h-12 rounded-2xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-2xl mb-4">
          ✦
        </div>
        <h3 class="text-base font-semibold text-slate-200 mb-1">Velko에서 대화를 시작하세요</h3>
        <p class="text-xs text-slate-500 leading-relaxed mb-5">
          현재 작업 폴더 <span class="font-mono text-slate-300">{session.cwd}</span> 에서 코드 분석, 파일 수정, 명령 실행을 바로 수행할 수 있습니다.
        </p>

        <!-- 작업 폴더 빠른 선택 -->
        {#if !isTrashed && onSetCwd}
          <div class="w-full rounded-xl border border-slate-800/90 bg-slate-950/60 p-3.5 mb-5 text-left">
            <div class="flex items-center justify-between gap-2 mb-2.5">
              <span class="text-[11px] font-semibold text-slate-300">📁 작업 폴더 빠른 선택</span>
              <span class="text-[10px] text-slate-500">대화 시작 전 클릭하여 바로 변경</span>
            </div>
            <div class="flex flex-wrap gap-1.5">
              {#each quickCwdItems as item (item.path)}
                {@const isCurrent = normalizeCwdKey(item.path) === normalizeCwdKey(session.cwd)}
                <div
                  class="group inline-flex items-center rounded-lg border text-xs transition {isCurrent
                    ? 'bg-indigo-600/25 border-indigo-500/60 text-indigo-200 font-medium'
                    : 'bg-slate-900/80 border-slate-800 hover:border-slate-600 text-slate-300 hover:text-white'}"
                >
                  <button
                    type="button"
                    class="px-2.5 py-1.5 flex items-center gap-1.5 cursor-pointer"
                    title="{item.path}{item.inUse ? ' (사용 중)' : ' (최근 사용)'}"
                    onclick={() => onSetCwd(item.path)}
                  >
                    {#if isCurrent}
                      <span class="text-indigo-300 text-[11px]">✓</span>
                    {:else}
                      <span class="text-[11px] opacity-70">{item.inUse ? '📁' : '🕘'}</span>
                    {/if}
                    <span class="max-w-[180px] truncate">{item.label}</span>
                  </button>
                  {#if !item.inUse && !isCurrent && onRemoveRecentCwd}
                    <button
                      type="button"
                      class="pr-2 pl-0.5 py-1.5 text-[10px] text-slate-500 hover:text-rose-400 cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity"
                      title="최근 목록에서 제거"
                      onclick={(e) => {
                        e.stopPropagation();
                        onRemoveRecentCwd(item.path);
                      }}
                    >
                      ✕
                    </button>
                  {/if}
                </div>
              {/each}
              <button
                type="button"
                class="px-2.5 py-1.5 rounded-lg border border-dashed border-slate-700 hover:border-indigo-400/70 bg-slate-900/40 hover:bg-slate-800/70 text-xs text-slate-300 hover:text-indigo-200 transition cursor-pointer"
                onclick={onChangeCwd}
              >
                + 직접 폴더 선택…
              </button>
            </div>
          </div>
        {/if}

        <div class="flex flex-wrap justify-center gap-1.5 text-[11px]">
          <span class="px-2 py-1 rounded bg-slate-800/80 text-slate-300">@파일명</span>
          <span class="px-2 py-1 rounded bg-slate-800/80 text-slate-300">#세션</span>
          <span class="px-2 py-1 rounded bg-slate-800/80 text-slate-300">/cron</span>
          <span class="px-2 py-1 rounded bg-slate-800/80 text-slate-300">/new-cli</span>
          <span class="px-2 py-1 rounded bg-slate-800/80 text-slate-300">/import #N</span>
          <span class="px-2 py-1 rounded bg-slate-800/80 text-slate-300">/connect #N 질문</span>
        </div>
      </div>
    {:else}
      {#if hiddenCount > 0}
        <div class="flex justify-center py-1">
          <button
            type="button"
            class="px-3 py-1 rounded-full bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 text-[11px] text-slate-400 hover:text-slate-200 transition cursor-pointer"
            onclick={loadOlderMessages}
          >
            ↑ 이전 대화 {hiddenCount}개 더 보기
          </button>
        </div>
      {/if}
      {#each visibleMessages as msg, visIndex (msg.id)}
        {@const absIndex = hiddenCount + visIndex}
        {@const prevMsg = absIndex > 0 ? messages[absIndex - 1] : null}
        {@const showDateDivider = !prevMsg || getDateKey(prevMsg.createdAt) !== getDateKey(msg.createdAt)}
        {@const isStreamingMsg = isRunning && absIndex === messages.length - 1 && msg.role === 'assistant'}
        {#if showDateDivider}
          <div class="flex items-center gap-3 py-1 select-none" data-msg-date={formatDateBadge(msg.createdAt)}>
            <div class="flex-1 h-px bg-slate-800/90"></div>
            <span class="px-2.5 py-0.5 rounded-full bg-slate-900/90 border border-slate-800 text-[11px] font-medium text-slate-400">
              {formatFullDateDivider(msg.createdAt)}
            </span>
            <div class="flex-1 h-px bg-slate-800/90"></div>
          </div>
        {/if}
        {#if msg.role === 'system'}
          <div class="flex justify-center" data-msg-date={formatDateBadge(msg.createdAt)}>
            <div class="px-3 py-1 rounded-full bg-slate-800/70 border border-slate-700/60 text-[11px] text-slate-400">
              {msg.content}
            </div>
          </div>
        {:else if msg.role === 'user'}
          {@const incoming = msg.source === 'inter_session' ? parseIncomingInterSession(msg.content) : null}
          <div class="flex justify-end" data-msg-row-id={msg.id} data-msg-date={formatDateBadge(msg.createdAt)}>
            <div class="max-w-[82%] rounded-2xl rounded-tr-sm px-4 py-3 text-slate-100 text-sm transition-shadow {incoming
              ? 'bg-sky-950/50 border border-sky-500/40'
              : 'bg-indigo-600/25 border border-indigo-500/35'} {highlightedMsgId === msg.id ? 'ring-2 ring-sky-400 shadow-lg shadow-sky-500/20' : ''}">
              {#if msg.source === 'cron'}
                <div class="text-[10px] font-semibold text-indigo-300 mb-1">⏰ 예약 실행</div>
              {:else if incoming}
                <div class="flex items-center justify-between gap-2 mb-1.5">
                  {#if incoming.fromSeq != null}
                    <button
                      type="button"
                      class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/20 border border-sky-500/30 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/30 cursor-pointer"
                      title="세션 #{incoming.fromSeq} 으로 이동"
                      onclick={() => incoming.fromSeq != null && onSelectSessionBySeq?.(incoming.fromSeq, incoming.body)}
                    >
                      ↘ #{incoming.fromSeq}{incoming.fromTitle ? ` · ${incoming.fromTitle}` : ''} 에서
                    </button>
                  {:else}
                    <span class="text-[10px] font-semibold text-sky-300">⇄ 세션 간 요청</span>
                  {/if}
                </div>
              {/if}

              {#if msg.attachments.length > 0}
                <div class="flex flex-wrap gap-2 mb-2">
                  {#each msg.attachments as att (att.id)}
                    {#if att.isImage && att.previewDataUrl}
                      <button
                        class="rounded-lg overflow-hidden border border-slate-700 hover:border-indigo-400 cursor-pointer"
                        onclick={() => openLightbox(att.previewDataUrl, att.name, att.name)}
                      >
                        <img src={att.previewDataUrl} alt={att.name} class="w-20 h-20 object-cover" />
                      </button>
                    {:else}
                      <button
                        type="button"
                        class="px-2.5 py-1 rounded-lg bg-slate-900/80 border border-slate-700 hover:border-indigo-400 hover:bg-slate-800/90 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer transition"
                        title="{att.name} 미리보기"
                        onclick={() => onOpenFiles(att.path)}
                      >
                        <span>📎</span>
                        <span class="max-w-[200px] truncate">{att.name}</span>
                      </button>
                    {/if}
                  {/each}
                </div>
              {/if}

              <div class="whitespace-pre-wrap leading-relaxed">{incoming ? incoming.body : msg.content}</div>
              <div class="mt-1 text-right text-[10px] text-slate-400">{formatTime(msg.createdAt)}</div>
            </div>
          </div>
        {:else}
          <!-- Assistant Message -->
          {@const groupedInfo = groupDisplayBlocks(msg.id, msg.blocks || [])}
          <div class="flex justify-start" data-msg-row-id={msg.id} data-msg-date={formatDateBadge(msg.createdAt)}>
            <div class="w-full max-w-[92%] space-y-2 rounded-2xl transition-shadow {highlightedMsgId === msg.id ? 'ring-2 ring-sky-400 p-1 shadow-lg shadow-sky-500/20' : ''}">
              <!-- 생각 과정 및 일반 도구 호출은 항상 말풍선 위에 모아서 전체 상세 표시 -->
              {#each groupedInfo.headerBlocks as g (g.key)}
                {#if g.kind === 'thinking'}
                  <details class="rounded-lg border border-slate-800 bg-slate-950/60 text-xs">
                    <summary class="px-3 py-1.5 text-slate-400 cursor-pointer select-none hover:text-slate-200">
                      💭 생각 과정
                    </summary>
                    <div class="px-3 pb-2.5 pt-1 text-slate-400 whitespace-pre-wrap border-t border-slate-800/70">
                      {g.text}
                    </div>
                  </details>
                {:else if g.kind === 'tool_group'}
                  {@const activeTool = g.tools.find((t) => t.state === 'active')}
                  {@const errorCount = g.tools.filter((t) => t.state === 'error').length}
                  {@const totalDur = g.tools.reduce((acc, t) => acc + (t.durationSeconds || 0), 0)}
                  {@const isGroupOpen = Boolean(expandedToolGroups[g.key])}
                  <div class="rounded-lg border border-slate-800/90 bg-slate-950/65 text-xs overflow-hidden">
                    <button
                      class="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-slate-900/80 cursor-pointer"
                      onclick={() => toggleToolGroup(g.key)}
                    >
                      <div class="flex items-center gap-2 min-w-0">
                        {#if activeTool}
                          <span class="text-sky-400 animate-pulse">●</span>
                          <span class="text-slate-200 font-medium truncate">
                            {activeTool.name} 실행 중...
                          </span>
                          <span class="text-slate-500 text-[11px]">(도구 {g.tools.length}개)</span>
                        {:else}
                          <span class={errorCount > 0 ? 'text-amber-400' : 'text-emerald-400'}>
                            {errorCount > 0 ? '⚠' : '✓'}
                          </span>
                          <span class="text-slate-300 font-medium">
                            도구 {g.tools.length}개 사용됨
                          </span>
                          <span class="text-slate-500 truncate text-[11px] font-mono">
                            {g.tools.slice(0, 3).map((t) => t.name).join(', ')}{g.tools.length > 3 ? ` 외 ${g.tools.length - 3}건` : ''}
                          </span>
                        {/if}
                      </div>
                      <span class="text-[11px] text-slate-500 shrink-0">
                        {totalDur > 0 ? `${totalDur.toFixed(1)}s` : ''} {isGroupOpen ? '▾' : '▸'}
                      </span>
                    </button>

                    {#if isGroupOpen}
                      <div class="border-t border-slate-800/80 divide-y divide-slate-800/60 bg-slate-950/90">
                        {#each g.tools as tool, tIdx (`${g.key}-${tIdx}`)}
                          {@const toolKey = `${g.key}-item-${tIdx}`}
                          <div>
                            <button
                              class="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-slate-900/70 cursor-pointer"
                              onclick={() => toggleTool(toolKey)}
                            >
                              <div class="flex items-center gap-2 min-w-0">
                                <span class="{tool.state === 'active' ? 'text-sky-400 animate-pulse' : tool.state === 'error' ? 'text-rose-400' : 'text-emerald-400'}">
                                  {tool.state === 'active' ? '●' : tool.state === 'error' ? '✕' : '✓'}
                                </span>
                                <span class="font-mono text-slate-200">{tool.name}</span>
                                {#if tool.parameters}
                                  <span class="text-slate-500 truncate max-w-md font-mono text-[11px]">
                                    {JSON.stringify(tool.parameters)}
                                  </span>
                                {/if}
                              </div>
                              <span class="text-[11px] text-slate-500 shrink-0">
                                {tool.durationSeconds != null ? `${tool.durationSeconds.toFixed(1)}s` : tool.state === 'active' ? '실행 중' : ''}
                                {expandedTools[toolKey] ? ' ▾' : ' ▸'}
                              </span>
                            </button>

                            {#if expandedTools[toolKey]}
                              <div class="px-3 py-2 border-t border-slate-800/70 space-y-2 bg-slate-950">
                                {#if tool.parameters}
                                  <div>
                                    <div class="text-[10px] uppercase text-slate-500 mb-0.5">Parameters</div>
                                    <pre class="text-[11px] text-slate-300 overflow-x-auto whitespace-pre-wrap">{JSON.stringify(tool.parameters, null, 2)}</pre>
                                  </div>
                                {/if}
                                {#if tool.output}
                                  <div>
                                    <div class="text-[10px] uppercase text-slate-500 mb-0.5">Output</div>
                                    <pre class="text-[11px] text-slate-300 max-h-56 overflow-auto whitespace-pre-wrap">{tool.output}</pre>
                                  </div>
                                {/if}
                                {#if tool.error}
                                  <div class="text-rose-400 whitespace-pre-wrap">{tool.error}</div>
                                {/if}
                              </div>
                            {/if}
                          </div>
                        {/each}
                      </div>
                    {/if}
                  </div>
                {/if}
              {/each}

              <!-- Assistant Response Body (텍스트와 세션 간 대화 카드를 발생 순서대로 인라인 배치) -->
              <div class="rounded-2xl rounded-tl-sm px-4 py-3 bg-slate-950/75 border border-slate-800/90 text-slate-100 text-sm space-y-3">
                {#if groupedInfo.hasInterSession}
                  {#each groupedInfo.bodySegments as seg (seg.key)}
                    {#if seg.kind === 'inter_session'}
                      {@const liveTarget = allSessions.find((s) => s.seq === seg.block.targetSeq)}
                      <InterSessionCard
                        block={seg.block}
                        liveTitle={liveTarget?.title || ''}
                        onJumpToSession={onSelectSessionBySeq}
                      />
                    {:else}
                      <div
                        class="md-body"
                        data-assistant-msg-id={msg.id}
                        data-streaming={isStreamingMsg ? '1' : '0'}
                      >
                        {@html renderMarkdown(seg.text, {
                          messageId: msg.id,
                          interactiveCheckboxes: !isStreamingMsg && !isTrashed,
                          checkboxOverrides: annotations.checkboxes,
                          cwd: session.cwd
                        })}
                      </div>
                    {/if}
                  {/each}
                  {#if isStreamingMsg}
                    <div class="flex items-center gap-2 text-xs text-slate-400 py-1">
                      <span class="w-2 h-2 rounded-full bg-indigo-400 animate-ping"></span>
                      <span>응답을 생성하고 있습니다...</span>
                    </div>
                  {/if}
                {:else if msg.content}
                  <div
                    class="md-body"
                    data-assistant-msg-id={msg.id}
                    data-streaming={isStreamingMsg ? '1' : '0'}
                  >
                    {@html renderMarkdown(msg.content, {
                      messageId: msg.id,
                      interactiveCheckboxes: !isStreamingMsg && !isTrashed,
                      checkboxOverrides: annotations.checkboxes,
                      cwd: session.cwd
                    })}
                  </div>
                {:else if isStreamingMsg}
                  <div class="flex items-center gap-2 text-xs text-slate-400 py-1">
                    <span class="w-2 h-2 rounded-full bg-indigo-400 animate-ping"></span>
                    <span>응답을 생성하고 있습니다...</span>
                  </div>
                {/if}

                <div class="mt-2 flex items-center justify-end gap-2.5 text-[10px] text-slate-500">
                  {#if msg.usage}
                    <span>
                      IN {formatTokens(msg.usage.inputTokens)} · OUT {formatTokens(msg.usage.outputTokens)}
                      {#if msg.usage.cacheReadTokens > 0}
                        · 캐시 {Math.round((msg.usage.cacheReadTokens / Math.max(1, msg.usage.inputTokens + msg.usage.cacheReadTokens)) * 100)}%
                      {/if}
                      · {msg.usage.durationSeconds.toFixed(1)}s
                    </span>
                  {/if}
                  <span>{formatTime(msg.createdAt)}</span>
                </div>
              </div>
            </div>
          </div>
        {/if}
      {/each}
    {/if}
  </div>

    <!-- Scroll To Bottom Button (입력창 바로 위 우측 하단) -->
    {#if !autoStick}
      <button
        class="absolute right-5 bottom-3 z-20 px-3 py-1.5 rounded-full bg-slate-800/85 hover:bg-slate-700 border border-slate-700/80 text-xs text-slate-200 shadow-lg backdrop-blur-sm opacity-45 hover:opacity-100 transition-opacity duration-150 cursor-pointer"
        onclick={scrollToBottom}
      >
        ↓ 맨 아래로
      </button>
    {/if}
  </div>

  <!-- Floating Selection Annotation Toolbar -->
  {#if selectionToolbar}
    <div
      class="fixed z-40 flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900/95 px-2 py-1.5 shadow-2xl text-xs"
      style="left: {selectionToolbar.x}px; top: {selectionToolbar.y}px;"
    >
      <button
        class="px-2 py-1 rounded-lg hover:bg-emerald-500/20 text-emerald-300 font-medium cursor-pointer"
        onclick={() => createAnnotation('agree')}
      >
        ✓ 동의
      </button>
      <button
        class="px-2 py-1 rounded-lg hover:bg-rose-500/20 text-rose-300 font-medium cursor-pointer"
        onclick={() => createAnnotation('disagree')}
      >
        ✗ 이의
      </button>
      <button
        class="px-2 py-1 rounded-lg hover:bg-sky-500/20 text-sky-300 font-medium cursor-pointer"
        onclick={() => createAnnotation('question')}
      >
        ? 질문
      </button>
    </div>
  {/if}

  <!-- Compact Read-Only Hovered Annotation Memo Tooltip -->
  {#if hoveredAnnotation && !editingMemo}
    <div
      class="fixed z-40 max-w-xs rounded-lg border border-slate-700/90 bg-slate-900/95 shadow-xl px-2.5 py-1.5 text-xs pointer-events-none"
      style="left: {hoveredAnnotation.x}px; top: {hoveredAnnotation.y}px;"
    >
      <div class="flex items-start gap-1.5">
        <span class="font-semibold shrink-0 {hoveredAnnotation.item.kind === 'agree' ? 'text-emerald-300' : hoveredAnnotation.item.kind === 'disagree' ? 'text-rose-300' : 'text-sky-300'}">
          {hoveredAnnotation.item.kind === 'agree' ? '✓' : hoveredAnnotation.item.kind === 'disagree' ? '✗' : '?'}
        </span>
        <span class="text-slate-200 whitespace-pre-wrap leading-snug">{hoveredAnnotation.item.note}</span>
      </div>
    </div>
  {/if}

  <!-- Inline Floating Memo Editor Popover -->
  {#if editingMemo}
    <!-- Transparent backdrop to close on outside click -->
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div
      class="fixed inset-0 z-40"
      onclick={() => (editingMemo = null)}
    ></div>

    <div
      class="fixed z-50 w-80 rounded-xl border border-slate-700 bg-slate-900/98 p-2.5 shadow-2xl space-y-1.5"
      style="left: {editingMemo.x}px; top: {editingMemo.y}px;"
    >
      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] font-semibold {editingMemo.kind === 'agree' ? 'text-emerald-300' : editingMemo.kind === 'disagree' ? 'text-rose-300' : 'text-sky-300'}">
          {editingMemo.kind === 'agree' ? '✓ 동의 메모' : editingMemo.kind === 'disagree' ? '✗ 이의 메모' : '? 질문 메모'}
        </span>
        <button
          class="text-[11px] text-slate-400 hover:text-rose-400 px-1 cursor-pointer"
          title="이 표기 삭제"
          onclick={() => editingMemo && removeAnnotation(editingMemo.id)}
        >
          ✕
        </button>
      </div>
      <!-- svelte-ignore a11y_autofocus -->
      <textarea
        rows={Math.min(Math.max(1, editingMemo.note.split('\n').length), 5)}
        autofocus
        value={editingMemo.note}
        oninput={(e) => {
          const el = e.target as HTMLTextAreaElement;
          el.style.height = 'auto';
          el.style.height = `${Math.min(el.scrollHeight, 110)}px`;
          if (editingMemo) {
            editingMemo = { ...editingMemo, note: el.value };
            updateAnnotationMemo(editingMemo.id, el.value);
          }
        }}
        onkeydown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            editingMemo = null;
          } else if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            editingMemo = null;
          }
        }}
        placeholder="메모 입력 (Enter/Esc 닫기 · Shift+Enter 줄바꿈)"
        class="w-full resize-none rounded-lg bg-slate-950 border border-slate-700 focus:border-indigo-500 focus:outline-none px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 leading-snug overflow-y-auto"
      ></textarea>
    </div>
  {/if}

  <!-- File Link Hover Preview Card -->
  {#if hoverPreview}
    <div
      class="fixed z-40 w-[400px] max-h-64 rounded-xl border border-slate-700 bg-slate-950/95 shadow-2xl overflow-hidden pointer-events-none"
      style="left: {hoverPreview.x}px; top: {hoverPreview.y}px;"
    >
      <div class="px-3 py-1.5 bg-slate-900 border-b border-slate-800 text-[11px] font-mono text-sky-300 truncate">
        {hoverPreview.kind === 'directory' ? '📁' : '📄'} {hoverPreview.filePath}
      </div>
      <div class="p-2.5 text-[11px] max-h-52 overflow-hidden">
        {#if hoverPreview.loading}
          <span class="text-slate-500">미리보기 불러오는 중...</span>
        {:else if hoverPreview.kind === 'image'}
          <img src={hoverPreview.content} alt="미리보기" class="max-h-44 rounded mx-auto" />
        {:else if hoverPreview.kind === 'binary'}
          <span class="text-slate-400">바이너리 파일 (클릭해 파일 브라우저에서 열기)</span>
        {:else if hoverPreview.kind === 'directory'}
          <pre class="font-mono text-slate-300 whitespace-pre-wrap leading-relaxed">{hoverPreview.content}</pre>
        {:else}
          <pre class="font-mono text-slate-300 whitespace-pre-wrap leading-relaxed">{hoverPreview.content}</pre>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Queue Bar -->
  {#if queue.length > 0}
    <div class="px-4 py-2 border-t border-slate-800 bg-slate-950/90 space-y-1">
      <div class="text-[11px] font-medium text-amber-300">대기 중인 메시지 ({queue.length})</div>
      {#each queue as item (item.id)}
        <div class="flex items-center justify-between gap-2 text-xs bg-slate-900 rounded px-2.5 py-1 border border-slate-800">
          <span class="truncate text-slate-300">{item.content}</span>
          <button
            class="text-rose-400 hover:text-rose-300 text-[11px] shrink-0 cursor-pointer"
            onclick={() => onCancelQueue(item.id)}
          >
            취소
          </button>
        </div>
      {/each}
    </div>
  {/if}

  <!-- Composer -->
  <div class="shrink-0 p-3 border-t border-slate-800/90 bg-slate-950/90 relative">
    <!-- Annotations Summary Chip & Drawer -->
    {#if totalAnnotationCount > 0}
      <div class="mb-2">
        <div class="flex items-center gap-2">
          <button
            class="px-2.5 py-1 rounded-full bg-indigo-600/25 border border-indigo-500/50 text-xs text-indigo-200 hover:bg-indigo-600/35 cursor-pointer"
            onclick={() => (showAnnotationDrawer = !showAnnotationDrawer)}
          >
            📝 표기 · 체크 {totalAnnotationCount}개 {showAnnotationDrawer ? '▾' : '▸'}
          </button>
          <button
            class="text-[11px] text-slate-400 hover:text-rose-300 cursor-pointer"
            onclick={clearAllAnnotations}
          >
            모두 지우기
          </button>
        </div>

        {#if showAnnotationDrawer}
          <div class="mt-2 rounded-xl border border-slate-800 bg-slate-900/90 p-2.5 space-y-2 text-xs">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <div class="flex items-center gap-1">
                <button
                  class="px-2 py-0.5 rounded text-[11px] cursor-pointer {annotationDrawerTab === 'list'
                    ? 'bg-indigo-600/30 text-indigo-200 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'}"
                  onclick={() => (annotationDrawerTab = 'list')}
                >
                  목록 ({totalAnnotationCount})
                </button>
                <button
                  class="px-2 py-0.5 rounded text-[11px] cursor-pointer {annotationDrawerTab === 'preview'
                    ? 'bg-indigo-600/30 text-indigo-200 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'}"
                  onclick={() => (annotationDrawerTab = 'preview')}
                >
                  보낼 내용 미리보기
                </button>
              </div>
              <span class="text-[10px] text-slate-500">전송 시 표기는 자동 초기화됩니다</span>
            </div>

            {#if annotationDrawerTab === 'preview'}
              <pre class="max-h-48 overflow-y-auto rounded-lg bg-slate-950 border border-slate-800 p-2.5 text-[11px] font-mono text-slate-200 whitespace-pre-wrap leading-relaxed">{buildAnnotatedPrompt(inputText, annotations)}</pre>
            {:else}
              <div class="max-h-44 overflow-y-auto space-y-1.5">
            {#each annotations.items as item (item.id)}
              <div class="flex items-start justify-between gap-2 rounded-lg bg-slate-950/70 px-2.5 py-1.5 border border-slate-800/80">
                <button
                  class="text-left flex-1 min-w-0 cursor-pointer"
                  onclick={(e) => {
                    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    editingMemo = {
                      id: item.id,
                      kind: item.kind,
                      quote: item.quote,
                      note: item.note,
                      x: Math.min(window.innerWidth - 330, Math.max(16, rect.left)),
                      y: Math.max(56, rect.top - 96)
                    };
                  }}
                >
                  <span class="{item.kind === 'agree' ? 'text-emerald-300' : item.kind === 'disagree' ? 'text-rose-300' : 'text-sky-300'} font-semibold mr-1.5">
                    {item.kind === 'agree' ? '✓ 동의' : item.kind === 'disagree' ? '✗ 이의' : '? 질문'}
                  </span>
                  <span class="text-slate-300 truncate">"{item.quote}"</span>
                  {#if item.note}
                    <div class="text-slate-400 text-[11px] mt-0.5">↳ {item.note}</div>
                  {/if}
                </button>
                <button
                  class="text-slate-500 hover:text-rose-400 shrink-0 cursor-pointer"
                  onclick={() => removeAnnotation(item.id)}
                >✕</button>
              </div>
            {/each}

            {#each activeCheckboxChanges as cb (cb.key)}
              <div class="flex items-center justify-between gap-2 rounded-lg bg-slate-950/70 px-2.5 py-1.5 border border-slate-800/80">
                <div class="truncate text-slate-300">
                  <span class="text-indigo-300 mr-1.5">{cb.checked ? '☑' : '☐'}</span>
                  <span>{cb.label}</span>
                </div>
                <button
                  class="text-slate-500 hover:text-rose-400 shrink-0 cursor-pointer"
                  onclick={() => removeCheckboxChange(cb.key)}
                >✕</button>
              </div>
            {/each}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    <!-- Slash Autocomplete -->
    {#if activePopup?.kind === 'slash'}
      <div class="absolute left-3 right-3 bottom-full mb-1.5 rounded-xl border border-slate-700 bg-slate-900 shadow-xl p-1.5 z-30">
        <div class="px-2 py-1 flex items-center justify-between text-[10px] text-slate-500">
          <span>슬래시 명령어</span>
          <span>↑↓ 선택 · Tab/Enter 적용 · Esc 닫기</span>
        </div>
        {#each slashMatches as item, idx}
          <button
            class="w-full px-3 py-1.5 rounded-lg text-left flex items-center justify-between gap-3 text-xs cursor-pointer {acIndex === idx
              ? 'bg-indigo-600/25 text-white'
              : 'hover:bg-slate-800'}"
            onmouseenter={() => (acIndex = idx)}
            onclick={() => applySlash(item.cmd)}
          >
            <span class="font-mono font-semibold text-indigo-300">{item.cmd}</span>
            <span class="text-slate-400 truncate">{item.desc}</span>
          </button>
        {/each}
      </div>
    {/if}

    <!-- @ File Autocomplete -->
    {#if activePopup?.kind === 'at'}
      <div class="absolute left-3 right-3 bottom-full mb-1.5 rounded-xl border border-slate-700 bg-slate-900 shadow-xl p-1.5 z-30">
        <div class="px-2 py-1 flex items-center justify-between text-[10px] text-slate-500">
          <span>작업 폴더 파일 멘션 (@)</span>
          <span>↑↓ 선택 · Tab/Enter 적용 · Esc 닫기</span>
        </div>
        {#each atFileMatches as ent, idx (ent.path)}
          <button
            class="w-full px-3 py-1.5 rounded-lg text-left flex items-center gap-2 text-xs cursor-pointer {acIndex === idx
              ? 'bg-indigo-600/25 text-white'
              : 'hover:bg-slate-800'}"
            onmouseenter={() => (acIndex = idx)}
            onclick={() => applyAtFile(ent)}
          >
            <span>{ent.isDir ? '📁' : '📄'}</span>
            <span class="text-slate-200 truncate">{ent.name}</span>
          </button>
        {/each}
      </div>
    {/if}

    <!-- # Session Autocomplete -->
    {#if activePopup?.kind === 'hash'}
      <div class="absolute left-3 right-3 bottom-full mb-1.5 rounded-xl border border-slate-700 bg-slate-900 shadow-xl p-1.5 z-30">
        <div class="px-2 py-1 flex items-center justify-between text-[10px] text-slate-500">
          <span>세션 선택 (#)</span>
          <span>↑↓ 선택 · Tab/Enter 적용 · Esc 닫기</span>
        </div>
        {#each hashSessionMatches as s, idx (s.id)}
          <button
            class="w-full px-3 py-1.5 rounded-lg text-left flex items-center gap-2 text-xs cursor-pointer {acIndex === idx
              ? 'bg-indigo-600/25 text-white'
              : 'hover:bg-slate-800'}"
            onmouseenter={() => (acIndex = idx)}
            onclick={() => applyHashSession(s.seq)}
          >
            <span class="font-mono text-indigo-300">#{s.seq}</span>
            <span class="text-slate-200 truncate">{s.title}</span>
          </button>
        {/each}
      </div>
    {/if}

    <!-- Pending Attachments -->
    {#if pendingAttachments.length > 0}
      <div class="flex flex-wrap gap-2 mb-2">
        {#each pendingAttachments as att (att.id)}
          <div class="flex items-center gap-1 rounded-lg bg-slate-900 border border-slate-700 hover:border-indigo-500/60 text-xs text-slate-200 transition overflow-hidden">
            <button
              type="button"
              class="flex items-center gap-1.5 pl-2 pr-1 py-1 hover:bg-slate-800/80 cursor-pointer text-left"
              title="{att.name} 미리보기"
              onclick={() => {
                if (att.isImage && att.previewDataUrl) {
                  openLightbox(att.previewDataUrl, att.name, att.name);
                } else {
                  onOpenFiles(att.path);
                }
              }}
            >
              {#if att.isImage && att.previewDataUrl}
                <img src={att.previewDataUrl} alt={att.name} class="w-5 h-5 rounded object-cover" />
              {:else}
                <span>📎</span>
              {/if}
              <span class="max-w-[160px] truncate">{att.name}</span>
            </button>
            <button
              type="button"
              class="text-slate-400 hover:text-rose-400 pr-2 pl-1 py-1 cursor-pointer"
              title="첨부 제거"
              onclick={() => (pendingAttachments = pendingAttachments.filter((a) => a.id !== att.id))}
            >✕</button>
          </div>
        {/each}
      </div>
    {/if}

    <div class="flex items-end gap-2">
      <label
        class="p-2.5 rounded-xl border border-slate-800 hover:bg-slate-900 text-slate-400 hover:text-slate-200 cursor-pointer shrink-0 transition"
        title="파일 첨부"
      >
        📎
        <input
          type="file"
          multiple
          class="hidden"
          disabled={isTrashed}
          onchange={async (e) => {
            const files = (e.target as HTMLInputElement).files;
            if (!files) return;
            for (const f of Array.from(files).slice(0, 10)) {
              await saveBlobAsAttachment(f);
            }
            (e.target as HTMLInputElement).value = '';
          }}
        />
      </label>

      <textarea
        bind:this={textareaEl}
        bind:value={inputText}
        oninput={() => {
          historyCursor = -1;
          resizeTextarea();
        }}
        onkeydown={handleKeyDown}
        onpaste={handlePaste}
        disabled={isTrashed}
        rows={1}
        placeholder={isTrashed
          ? '휴지통 세션입니다.'
          : totalAnnotationCount > 0
            ? '표기/체크 항목만 바로 보내거나 추가 메시지를 입력하세요...'
            : isRunning
              ? '응답 중입니다. 다음 메시지를 미리 입력해 대기열에 넣을 수 있습니다...'
              : '메시지를 입력하세요... (Enter 전송 · @ 파일 · # 세션 · / 명령어)'}
        class="flex-1 resize-none rounded-xl bg-slate-900 border border-slate-800 focus:border-indigo-500 focus:outline-none px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 max-h-40"
      ></textarea>

      {#if isRunning && !inputText.trim() && pendingAttachments.length === 0 && totalAnnotationCount === 0}
        <button
          class="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-medium shrink-0 transition cursor-pointer"
          onclick={onStop}
        >
          ⏹ 중지
        </button>
      {:else}
        <button
          class="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 text-white text-sm font-medium shrink-0 transition cursor-pointer"
          disabled={isTrashed || (!inputText.trim() && pendingAttachments.length === 0 && totalAnnotationCount === 0)}
          onclick={handleSubmit}
        >
          {isRunning ? '대기 추가' : '전송'}
        </button>
      {/if}
    </div>
  </div>
</div>

<!-- Image / Diagram Lightbox (확대·축소·드래그 이동·저장) -->
<ImageLightbox
  src={lightbox?.src ?? null}
  caption={lightbox?.caption ?? null}
  downloadName={lightbox?.downloadName ?? null}
  onClose={() => (lightbox = null)}
/>
