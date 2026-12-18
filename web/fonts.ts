/**
 * Curated UI-font catalog for the dashboard font override.
 *
 * The override is an independent layer on top of the theme: the theme still
 * ships its own default, but a picked font persists across theme switches.
 * "Theme default" clears the override.
 *
 * Why a curated catalog instead of free text: whatever stack is chosen is
 * written straight into the page's CSS, so an arbitrary user-supplied value
 * would be a self-XSS footgun. The set is fixed - and, unlike the original
 * catalog, system stacks only: this dashboard is local and never fetches a
 * font from the network.
 */

export type FontCategory = 'sans' | 'serif' | 'mono'

export interface FontChoice {
  /** Stable id persisted in localStorage. */
  id: string
  /** Human-readable label shown in the picker. */
  label: string
  /** Rough grouping for the picker. */
  category: FontCategory
  /** CSS font-family stack applied to the UI font. */
  stack: string
}

/** Sentinel id meaning "no override - use the theme's font". */
export const THEME_DEFAULT_FONT_ID = 'theme'

/** Shared with the picker; the stored value is validated against this catalog. */
export const FONT_STORAGE_KEY = 'fang-dashboard-font'

const SYSTEM_SANS =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
const SYSTEM_SERIF = 'Georgia, Cambria, "Times New Roman", Times, serif'
const SYSTEM_MONO =
  'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace'

/**
 * The curated set. Order is the display order. Every stack ends in a system
 * fallback, and none loads a webfont.
 */
export const FONT_CHOICES: FontChoice[] = [
  { id: 'system-sans', label: 'System Sans', category: 'sans', stack: SYSTEM_SANS },
  { id: 'system-serif', label: 'System Serif', category: 'serif', stack: SYSTEM_SERIF },
  { id: 'system-mono', label: 'System Mono', category: 'mono', stack: SYSTEM_MONO },
]

const FONT_BY_ID: Record<string, FontChoice> = Object.fromEntries(
  FONT_CHOICES.map(choice => [choice.id, choice]),
)

/**
 * Look up a font choice by id. Undefined for the theme-default sentinel and
 * for any unknown id.
 */
export function getFontChoice(
  id: string | null | undefined,
): FontChoice | undefined {
  if (!id || id === THEME_DEFAULT_FONT_ID) return undefined
  return FONT_BY_ID[id]
}

/** Whether an id refers to a real catalog font (vs. theme-default/unknown). */
export function isOverrideFont(id: string | null | undefined): boolean {
  return getFontChoice(id) !== undefined
}

export function readStoredFont(): string {
  try {
    const stored = window.localStorage.getItem(FONT_STORAGE_KEY)
    return stored && getFontChoice(stored) ? stored : THEME_DEFAULT_FONT_ID
  } catch {
    return THEME_DEFAULT_FONT_ID
  }
}

export function storeFont(id: string): void {
  try {
    window.localStorage.setItem(FONT_STORAGE_KEY, id)
  } catch {
    // Persistence is best-effort; the font still applies for this page.
  }
}

/** Write the chosen stack onto :root (cleared for the theme default). */
export function applyFontOverride(id: string | null | undefined): void {
  const choice = getFontChoice(id)
  const root = document.documentElement
  if (!choice) {
    root.style.removeProperty('--font-ui')
    return
  }
  root.style.setProperty('--font-ui', choice.stack)
}
