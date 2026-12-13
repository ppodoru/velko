export type ThemePreference = 'dark' | 'light' | 'system';

const STORAGE_KEY = 'velko.theme';

export function loadThemePreference(): ThemePreference {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'dark' || v === 'light' || v === 'system') return v;
  } catch {
    // ignore
  }
  return 'dark';
}

export function resolveTheme(pref: ThemePreference): 'dark' | 'light' {
  if (pref === 'light') return 'light';
  if (pref === 'dark') return 'dark';
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

export function applyTheme(pref: ThemePreference, persist = true): 'dark' | 'light' {
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, pref);
    } catch {
      // ignore
    }
  }
  const resolved = resolveTheme(pref);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('velko:theme-changed', { detail: resolved }));
    if (window.velko?.setTitleBarTheme) {
      void window.velko.setTitleBarTheme(resolved);
    }
  }
  return resolved;
}

export function initTheme(): () => void {
  const pref = loadThemePreference();
  applyTheme(pref, false);

  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  const onChange = () => {
    if (loadThemePreference() === 'system') {
      applyTheme('system', false);
    }
  };
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}
