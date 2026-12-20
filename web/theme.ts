/**
 * Dashboard theme: a tiny catalog applied as a data attribute on <html>,
 * with the CSS variables for each theme in style.css.
 *
 * The stored choice is also read by an inline script in index.html before
 * the bundle loads, so a themed page never flashes the default palette
 * first - keep the storage key in sync with that snippet.
 */

export type ThemeName = 'dark' | 'light'

export const THEMES: readonly ThemeName[] = ['dark', 'light']

export const THEME_LABELS: Record<ThemeName, string> = {
  dark: 'Dark',
  light: 'Light',
}

/**
 * The dashboard palette per theme, mirrored from style.css (which owns the
 * pre-mount defaults). scripts/check-dashboard.ts keeps the two in sync and
 * asserts each palette stays legible.
 */
export type ThemeTokens = {
  bg: string
  panel: string
  panel2: string
  border: string
  text: string
  dim: string
  accent: string
  ok: string
  bad: string
  codeBg: string
}

export const THEME_TOKENS: Record<ThemeName, ThemeTokens> = {
  dark: {
    bg: '#12100d',
    panel: '#1c1915',
    panel2: '#241f19',
    border: '#2c2721',
    text: '#ece7dd',
    dim: '#9b9287',
    accent: '#e8a33d',
    ok: '#4fbf7a',
    bad: '#e05d5d',
    codeBg: '#0d0b09',
  },
  light: {
    bg: '#f7f3ec',
    panel: '#ffffff',
    panel2: '#f0e9dd',
    border: '#ddd3c2',
    text: '#2b2620',
    dim: '#6d6457',
    accent: '#a8641a',
    ok: '#1f7a46',
    bad: '#b02a2a',
    codeBg: '#efe8db',
  },
}

function relativeLuminance(hex: string): number {
  const value = hex.replace('#', '')
  const channel = (offset: number): number => {
    const c = parseInt(value.slice(offset, offset + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
}

/** WCAG 2.x contrast ratio between two `#rrggbb` colors (1..21). */
export function contrastRatio(a: string, b: string): number {
  const [lighter, darker] = [
    relativeLuminance(a),
    relativeLuminance(b),
  ].sort((x, y) => y - x)
  return (lighter! + 0.05) / (darker! + 0.05)
}

/** Shared with the pre-mount snippet in index.html. */
export const THEME_STORAGE_KEY = 'fang-dashboard-theme'

export function readStoredTheme(): ThemeName {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (stored === 'light' || stored === 'dark') return stored
  } catch {
    // localStorage can be unavailable (private browsing, embedded views).
  }
  // Nothing stored yet: follow the OS preference.
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches
      ? 'light'
      : 'dark'
  } catch {
    return 'dark'
  }
}

/** Apply a theme to the document (the CSS keys off `data-theme`). */
export function applyTheme(name: ThemeName): void {
  document.documentElement.dataset.theme = name
}

export function storeTheme(name: ThemeName): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, name)
  } catch {
    // Persistence is best-effort; the theme still applies for this page.
  }
}

/** The other theme, which is what a toggle switches to. */
export function nextTheme(name: ThemeName): ThemeName {
  return name === 'dark' ? 'light' : 'dark'
}
