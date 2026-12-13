import mermaid from 'mermaid';

export function getResolvedTheme(): 'dark' | 'light' {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light') {
    return 'light';
  }
  return 'dark';
}

export function configureMermaidForTheme(theme: 'dark' | 'light' = getResolvedTheme()): void {
  const fontFamily = "'Segoe UI Variable', 'Segoe UI', 'Malgun Gothic', system-ui, sans-serif";

  if (theme === 'light') {
    // GitHub Light와 동일한 기본 Mermaid 팔레트
    mermaid.initialize({
      startOnLoad: false,
      theme: 'default',
      securityLevel: 'strict',
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      fontFamily,
      themeVariables: {
        fontFamily,
        fontSize: '13px',
        edgeLabelBackground: '#ffffff'
      },
      themeCSS: '.edgeLabel rect.background { opacity: 1; }'
    });
    return;
  }

  // GitHub Dark 스타일의 선명한 컬러 팔레트
  mermaid.initialize({
    startOnLoad: false,
    theme: 'base',
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    fontFamily,
    themeVariables: {
      darkMode: true,
      fontFamily,
      fontSize: '13px',
      background: '#0d1117',
      mainBkg: '#1c2433',
      primaryColor: '#1f2a40',
      primaryTextColor: '#f0f6fc',
      primaryBorderColor: '#58a6ff',
      secondaryColor: '#231e38',
      secondaryTextColor: '#e6edf3',
      secondaryBorderColor: '#a371f7',
      tertiaryColor: '#162823',
      tertiaryTextColor: '#e6edf3',
      tertiaryBorderColor: '#3fb950',
      lineColor: '#79c0ff',
      textColor: '#e6edf3',
      edgeLabelBackground: '#161b22',
      clusterBkg: '#111827',
      clusterBorder: '#3b4a62',
      titleColor: '#f0f6fc',
      nodeBorder: '#58a6ff',
      defaultLinkColor: '#79c0ff',
      actorBkg: '#1f2a40',
      actorBorder: '#58a6ff',
      actorTextColor: '#f0f6fc',
      actorLineColor: '#475569',
      signalColor: '#e6edf3',
      signalTextColor: '#e6edf3',
      labelBoxBkgColor: '#161b22',
      labelBoxBorderColor: '#3b4a62',
      labelTextColor: '#e6edf3',
      loopTextColor: '#79c0ff',
      noteBkgColor: '#1c2d42',
      noteBorderColor: '#58a6ff',
      noteTextColor: '#e6edf3',
      activationBkgColor: '#263859',
      activationBorderColor: '#79c0ff',
      sectionBkgColor: '#161b22',
      altSectionBkgColor: '#1c2433',
      gridColor: '#30363d',
      taskBkgColor: '#2563eb',
      taskBorderColor: '#60a5fa',
      taskTextColor: '#f8fafc',
      activeTaskBkgColor: '#059669',
      activeTaskBorderColor: '#34d399',
      doneTaskBkgColor: '#334155',
      doneTaskBorderColor: '#64748b',
      pie1: '#58a6ff',
      pie2: '#3fb950',
      pie3: '#a371f7',
      pie4: '#d29922',
      pie5: '#f85149',
      pie6: '#39c5cf',
      pie7: '#db61a2',
      pie8: '#f0883e',
      pieStrokeColor: '#0d1117',
      pieSectionTextColor: '#0d1117',
      pieLegendTextColor: '#e6edf3',
      pieTitleTextColor: '#f0f6fc'
    },
    themeCSS: '.edgeLabel rect.background { opacity: 1; }'
  });
}
