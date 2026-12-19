/**
 * Steps for the guided tour of the Fang terminal UI.
 *
 * A step either points at something on screen (`target`, the closest thing a
 * terminal has to a selector: a short label the user can find) or just
 * narrates. Every step needs at least one of title, text or target, and a
 * preset picks a built-in list while custom steps come from the caller -
 * never both.
 */

export const TOUR_PRESETS = ['quick', 'full'] as const
export type TourPreset = (typeof TOUR_PRESETS)[number]

export type TourStep = {
  /** What to look for on screen, e.g. "the input box". */
  target?: string
  title?: string
  text?: string
}

export type TourParseResult =
  | { ok: true; steps: TourStep[]; preset: TourPreset | undefined }
  | { ok: false; error: string }

export const QUICK_TOUR: readonly TourStep[] = [
  {
    target: 'the input box',
    title: 'Prompt input',
    text: 'Type a request and press Enter. Shift+Enter adds a line; Esc interrupts a running turn.',
  },
  {
    target: 'the status line under the input',
    title: 'Spinner status',
    text: 'While Fang works, this line shows the current step, elapsed time and token counts. ↑ is what was sent, ↓ what came back.',
  },
  {
    target: 'the slash menu',
    title: 'Commands',
    text: 'Type / to list commands. /help explains them, /models switches the model and /verbose expands details.',
  },
  {
    target: 'the transcript above',
    title: 'Transcript',
    text: 'Tool calls, thinking and results stay in the transcript. ctrl+o opens the full transcript, where everything is expanded.',
  },
]

export const FULL_TOUR: readonly TourStep[] = [
  ...QUICK_TOUR,
  {
    target: 'the permission prompt',
    title: 'Permissions',
    text: 'Before a tool runs, Fang asks unless your rules allow it. "Allow always" saves a rule for this project.',
  },
  {
    target: 'the todo list',
    title: 'Tasks',
    text: 'For longer work Fang keeps a todo list; /tasks shows background tasks and their status.',
  },
  {
    target: 'the settings dialog',
    title: 'Settings',
    text: '/config opens settings: theme, model, permissions and more. Settings live under ~/.fang.',
  },
  {
    title: 'Getting around',
    text: 'That is the tour. Press /tour any time to see it again, or /tour full for every step.',
  },
]

export function presetSteps(preset: TourPreset): readonly TourStep[] {
  return preset === 'quick' ? QUICK_TOUR : FULL_TOUR
}

/**
 * Validate tour input. `preset` selects a built-in tour; `steps` a custom
 * one. Both together, an unknown preset, or a malformed step is an error the
 * caller shows instead of starting a broken tour.
 */
export function parseTourInput(input: {
  preset?: string
  steps?: unknown
}): TourParseResult {
  if (input.preset !== undefined && input.steps !== undefined) {
    return { ok: false, error: 'preset picks a built-in tour; pass steps or preset, not both.' }
  }
  if (input.preset !== undefined) {
    const preset = input.preset.trim().toLowerCase()
    if (!(TOUR_PRESETS as readonly string[]).includes(preset)) {
      return { ok: false, error: `preset must be one of: ${TOUR_PRESETS.join(', ')}.` }
    }
    return { ok: true, steps: [...presetSteps(preset as TourPreset)], preset: preset as TourPreset }
  }
  if (input.steps === undefined) {
    return { ok: true, steps: [...FULL_TOUR], preset: undefined }
  }
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    return { ok: false, error: 'steps must be a non-empty array.' }
  }
  const steps: TourStep[] = []
  for (let i = 0; i < input.steps.length; i++) {
    const raw = input.steps[i]
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { ok: false, error: `steps[${i}] must be an object.` }
    }
    const step = raw as Record<string, unknown>
    const title = typeof step.title === 'string' ? step.title : undefined
    const text = typeof step.text === 'string' ? step.text : undefined
    const target = typeof step.target === 'string' ? step.target : undefined
    if (!target && !title && !text) {
      return { ok: false, error: `steps[${i}] needs a target and/or title/text.` }
    }
    steps.push({ ...(target && { target }), ...(title && { title }), ...(text && { text }) })
  }
  return { ok: true, steps, preset: undefined }
}

/** Clamp a 0-indexed position into a non-empty step list. */
export function stepIndex(position: number | undefined, count: number): number {
  if (count <= 0) return 0
  const value = position ?? 0
  return Math.max(0, Math.min(count - 1, value))
}
