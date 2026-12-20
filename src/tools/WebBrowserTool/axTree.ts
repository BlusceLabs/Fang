/**
 * Render a page's accessibility tree as one ordered, indexed list for the model.
 *
 * Each interactive element prints as `[id] role "name" = value states`, with
 * headings as `## heading` and visible text in page order. Ids are Chrome's
 * backend node ids, so an action can address exactly the element the model
 * saw. Ids new since the last render are marked `*`.
 *
 * Adapted from browser-use (browser_use/ax.py, `AxHelpers.state`), reduced to
 * the pure rendering: the CDP calls that collect frames and text are the
 * caller's.
 */

export const CONTROLS: ReadonlySet<string> = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option',
  'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'tab', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'treeitem',
])

/** Text inside these is one line; text across them is not joined. */
const BLOCKS: ReadonlySet<string> = new Set(['paragraph', 'listitem', 'row', 'LabelText'])

/** Inputs whose children are the browser's own widget parts. */
const NATIVE_INPUTS: ReadonlySet<string> = new Set(['Date', 'DateTime', 'InputTime'])

const NAME_CLIP = 150
const VALUE_CLIP = 100
const MAX_OPTIONS = 5

export type AxValue = { value?: unknown }

export type AxProperty = { name?: string; value?: AxValue }

/** One node of Chrome's accessibility tree (only the fields this renderer reads). */
export type AxNode = {
  nodeId: number
  ignored?: boolean
  role?: AxValue
  name?: AxValue
  value?: AxValue
  properties?: AxProperty[]
  backendDOMNodeId?: number
  childIds?: number[]
}

export type AxFrame = { url?: string; nodes: AxNode[] }

/** Id -> (shown role, name) for the ids a render printed. */
export type AxIdIndex = Map<number, readonly [string, string]>

export type RenderAxOptions = {
  /** Character budget; over it, the head and the last fifth of the lines are kept. */
  maxChars?: number
  /** Folded visible page text; when given, static text not in it is skipped. */
  visibleText?: string
  /** The previous render's ids, to mark new ones. */
  previousIds?: AxIdIndex
}

export type RenderAxResult = {
  lines: string[]
  ids: AxIdIndex
}

function axValue(entry: AxValue | undefined): unknown {
  return typeof entry === 'object' && entry !== null ? entry.value : undefined
}

function axProp(node: AxNode, name: string): unknown {
  for (const property of node.properties ?? []) {
    if (property.name === name) return axValue(property.value)
  }
  return undefined
}

/**
 * Text as the page shows it: runs of whitespace HTML collapses become one
 * space. Non-breaking spaces (U+00A0, U+202F) inside the text stay - a user
 * copying it gets them, and exact answers need them - but are trimmed at the
 * ends like all whitespace.
 */
export function normalizeAxText(value: unknown): string {
  const text = typeof value === 'boolean' ? String(value) : value == null ? '' : String(value)
  return text
    .replace(/[ \t\n\r\f\uFEFF]+/g, ' ')
    .trim()
}

/** For matching only, never printed: every whitespace run one space, lowercased. */
export function foldAxText(text: string): string {
  return text.replace(/[\s\uFEFF]+/g, ' ').toLowerCase()
}

export function clipAxText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** JSON string quoting that also escapes lone surrogates (invalid in UTF-8). */
export function quoteAxText(text: string): string {
  return JSON.stringify(text).replace(
    /[\uD800-\uDFFF]/g,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

/** What a console would write: lone surrogates become U+FFFD. */
export function wellFormedAxText(text: string): string {
  return text.replace(/[\uD800-\uDFFF]/g, '\uFFFD')
}

/** Render every frame; returns the lines and the id index for the next render. */
export function renderAxState(frames: AxFrame[], options: RenderAxOptions = {}): RenderAxResult {
  const maxChars = options.maxChars ?? 3000
  const visibleText = options.visibleText
  const previous = options.previousIds
  const ids: AxIdIndex = new Map()
  const lines: string[] = []
  let text: string[] = []

  const flush = (): void => {
    if (text.length > 0) {
      lines.push(text.join(' '))
      text = []
    }
  }

  for (const frame of frames) {
    const byId = new Map(frame.nodes.map(node => [node.nodeId, node]))
    const start = lines.length

    const walk = (node: AxNode | undefined, inside: string): void => {
      if (!node) return
      const role = String(axValue(node.role) ?? '')
      const name = normalizeAxText(axValue(node.name))
      const kids = node.childIds ?? []
      if (node.ignored) {
        for (const child of kids) walk(byId.get(child), inside)
        return
      }
      if (role === 'StaticText') {
        const folded = foldAxText(name)
        if (folded && !inside.includes(folded) && (visibleText === undefined || visibleText.includes(folded))) {
          text.push(name)
        }
        return
      }
      if (role === 'heading' && name) {
        flush()
        lines.push(`## ${name}`)
        for (const child of kids) walk(byId.get(child), foldAxText(name))
        return
      }
      const id = node.backendDOMNodeId
      // Focusable wrappers (tabindex=-1 dialogs, <main>) are only controls
      // when they carry a name, a value or editing.
      const focusable =
        Boolean(axProp(node, 'focusable')) &&
        role !== 'RootWebArea' &&
        Boolean(name || axValue(node.value) || axProp(node, 'editable'))
      if (!id || !(CONTROLS.has(role) || focusable)) {
        if (!BLOCKS.has(role)) {
          for (const child of kids) walk(byId.get(child), inside)
          return
        }
        flush()
        for (const child of kids) walk(byId.get(child), inside)
        flush()
        return
      }
      flush()
      const lastLine = lines.at(-1)
      if (lastLine && lastLine.toLowerCase() === name.toLowerCase()) {
        lines.pop() // its label, printed as its name
      }
      const value = normalizeAxText(axValue(node.value))
      const checked = axProp(node, 'checked')
      const expanded = axProp(node, 'expanded')
      const states = [
        checked === undefined ? '' : checked === 'false' ? 'unchecked' : 'checked',
        expanded === undefined ? '' : expanded ? 'expanded' : 'collapsed',
        axProp(node, 'selected') ? 'selected' : '',
        // Chrome flags aria-disabled too, but only native disabled stops
        // input: those are never focusable.
        axProp(node, 'disabled') && !axProp(node, 'focusable') ? 'disabled' : '',
        axProp(node, 'focused') ? 'focused' : '',
      ].filter(Boolean)

      // A native <select> keeps its options in a popup child: summarize
      // them instead of listing each.
      const popup = kids
        .map(child => byId.get(child))
        .find(child => child && axValue(child.role) === 'MenuListPopup')
      const collectOptions = (node: AxNode | undefined, options: string[]): void => {
        if (!node) return
        if (axValue(node.role) === 'option') {
          options.push(normalizeAxText(axValue(node.name)))
        } else {
          for (const child of node.childIds ?? []) collectOptions(byId.get(child), options)
        }
      }
      const options: string[] = []
      if (popup) collectOptions(popup, options)

      const shown = popup
        ? 'select'
        : role === 'button' && value
          ? 'file'
          : role === 'generic' && axProp(node, 'editable')
            ? 'textbox'
            : role
      ids.set(id, [shown, name])
      const more = options.length > MAX_OPTIONS ? ` | … ${options.length - MAX_OPTIONS} more` : ''
      lines.push(
        (previous && !previous.has(id) ? '*' : '') +
          `[${id}] ${shown}` +
          (name ? ` "${clipAxText(name, NAME_CLIP)}"` : '') +
          (value ? ` = ${quoteAxText(clipAxText(value, VALUE_CLIP))}` : '') +
          (states.length > 0 ? ` ${states.join(' ')}` : '') +
          (options.length > 0 ? `  options: ${options.slice(0, MAX_OPTIONS).join(' | ')}${more}` : ''),
      )
      if (popup || NATIVE_INPUTS.has(role)) return // the browser's own widget parts
      // Only what the line showed counts as said: text past the clipped
      // name still prints.
      const inner = foldAxText(`${inside} ${clipAxText(name, NAME_CLIP)} ${value}`)
      for (const child of kids) walk(byId.get(child), inner)
      flush()
    }

    walk(frame.nodes[0], '')
    flush()
    if (frame.url && lines.length > start) {
      lines.splice(start, 0, `--- frame ${frame.url} ---`)
    }
  }

  return { lines: fitLines(lines, maxChars), ids }
}

/** Over the budget, keep the top and the last fifth: a dialog's Submit is usually last. */
function fitLines(lines: string[], maxChars: number): string[] {
  const size = (subset: string[]): number =>
    subset.reduce((total, line) => total + line.length + 1, 0)
  if (size(lines) <= maxChars) return lines

  // Head: as many leading lines as fit in 80% of the budget.
  let head = 0
  let used = 0
  while (head < lines.length && used + lines[head]!.length + 1 <= maxChars * 0.8) {
    used += lines[head]!.length + 1
    head++
  }
  // Tail: as many trailing lines as the remaining budget holds (the marker
  // costs one line).
  let tail = 0
  let tailUsed = 0
  while (
    tail < lines.length - head &&
    tailUsed + lines[lines.length - tail - 1]!.length + 1 <= maxChars - used - 1
  ) {
    tailUsed += lines[lines.length - tail - 1]!.length + 1
    tail++
  }
  return [
    ...lines.slice(0, head),
    '…',
    ...(tail > 0 ? lines.slice(lines.length - tail) : []),
  ]
}
