/**
 * The dashboard's React app: sessions list, session detail and secret names.
 *
 * Routing is the URL hash (no router dependency); data comes from the
 * read-only JSON API in server.ts. Bundled by Bun from index.html - there is
 * no Vite or other build tool.
 */
import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { marked } from 'marked'
import xss from 'xss'
import { createTwoFilesPatch } from 'diff'
import {
  applyFontOverride,
  FONT_CHOICES,
  readStoredFont,
  storeFont,
  THEME_DEFAULT_FONT_ID,
} from './fonts'
import {
  applyTheme,
  nextTheme,
  readStoredTheme,
  storeTheme,
  type ThemeName,
} from './theme'

type SessionRow = {
  id: string
  title: string
  cwd?: string
  branch?: string
  tag?: string
  size: number
  createdAt?: number
  lastModified: number
}

type Stats = {
  sessions: number
  projects: number
  totalBytes: number
  lastActivity: number
}

type DetailMessage = {
  role: string
  text: string
  timestamp?: string
  sidechain?: boolean
}

type Detail = {
  id: string
  path: string
  total: number
  /** Start index of the returned window. */
  offset: number
  /** Page size of the returned window. */
  limit: number
  messages: DetailMessage[]
}

type SecretRow = { name: string; scope: string; updatedAt: number }

async function api<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string }
    throw new Error(body.error ?? response.statusText)
  }
  return (await response.json()) as T
}

/**
 * Catches a render error in one view so the rest of the dashboard (nav,
 * theme) keeps working. Keyed by route at its call site, so navigating away
 * resets it.
 */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  render(): ReactNode {
    if (this.state.error !== null) {
      return (
        <div className="error">
          This view failed to render: {this.state.error.message}
          <div style={{ marginTop: 8 }}>
            <button onClick={() => this.setState({ error: null })}>Try again</button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

/**
 * Run `callback` every `intervalMs`, skipping ticks while the tab is hidden
 * and refreshing once as soon as it becomes visible again - a background tab
 * must not keep polling the server.
 */
function usePolling(callback: () => void, intervalMs: number): void {
  const latest = useRef(callback)
  latest.current = callback
  useEffect(() => {
    const tick = (): void => {
      if (!document.hidden) latest.current()
    }
    const timer = setInterval(tick, intervalMs)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [intervalMs])
}

/**
 * Props making a table row behave like a button (rows are not focusable or
 * keyboard-activatable on their own).
 */
function clickableRow(onActivate: () => void): {
  role: 'button'
  tabIndex: number
  onClick: () => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void
} {
  return {
    role: 'button',
    tabIndex: 0,
    onClick: onActivate,
    onKeyDown: event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        onActivate()
      }
    },
  }
}

type PaletteAction = { label: string; hint?: string; run: () => void }

/**
 * Ctrl/Cmd+K command palette: fuzzy-filter the actions and run one with
 * Enter (or click). Escape closes it.
 */
function CommandPalette({
  actions,
  onClose,
}: {
  actions: PaletteAction[]
  onClose: () => void
}) {
  const [filter, setFilter] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const matches = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    if (!needle) return actions
    return actions.filter(action =>
      `${action.label} ${action.hint ?? ''}`.toLowerCase().includes(needle),
    )
  }, [actions, filter])
  const active = Math.min(index, Math.max(matches.length - 1, 0))

  const run = (action: PaletteAction | undefined): void => {
    if (!action) return
    onClose()
    action.run()
  }

  return (
    <div className="palette-backdrop" onClick={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-label="Command palette"
        onClick={event => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          value={filter}
          placeholder="Jump to a view or run an action..."
          autoComplete="off"
          onChange={event => {
            setFilter(event.target.value)
            setIndex(0)
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault()
              onClose()
            } else if (event.key === 'ArrowDown') {
              event.preventDefault()
              setIndex(current => Math.min(current + 1, matches.length - 1))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setIndex(current => Math.max(current - 1, 0))
            } else if (event.key === 'Enter') {
              event.preventDefault()
              run(matches[active])
            }
          }}
        />
        <ul>
          {matches.length === 0 ? (
            <li className="dim">No matching action.</li>
          ) : (
            matches.map((action, position) => (
              <li
                key={action.label}
                className={position === active ? 'active' : ''}
                onMouseEnter={() => setIndex(position)}
                onClick={() => run(action)}
              >
                {action.label}
                {action.hint && <span className="dim"> {action.hint}</span>}
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${unit ? value.toFixed(1) : value} ${units[unit]}`
}

function formatAgo(timestamp?: number): string {
  if (!timestamp) return '-'
  const seconds = Math.max(0, (Date.now() - timestamp) / 1000)
  if (seconds < 60) return `${Math.round(seconds)}s ago`
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`
  return `${Math.round(seconds / 86400)}d ago`
}

type Route =
  | { view: 'sessions' }
  | { view: 'session'; id: string; around?: string }
  | { view: 'secrets' }
  | { view: 'logs' }
  | { view: 'search' }
  | { view: 'model' }
  | { view: 'chat' }

function parseRoute(): Route {
  const [name, ...rest] = window.location.hash.replace(/^#\/?/, '').split('/')
  if (name === 'session' && rest.length > 0) {
    // #/session/<id>/<messageId> opens around a search hit.
    const around = rest.length > 1 ? decodeURIComponent(rest.slice(1).join('/')) : undefined
    return { view: 'session', id: decodeURIComponent(rest[0]!), ...(around ? { around } : {}) }
  }
  if (name === 'secrets') return { view: 'secrets' }
  if (name === 'logs') return { view: 'logs' }
  if (name === 'search') return { view: 'search' }
  if (name === 'model') return { view: 'model' }
  if (name === 'chat') return { view: 'chat' }
  return { view: 'sessions' }
}

function useRoute(): Route {
  const [route, setRoute] = useState<Route>(parseRoute)
  useEffect(() => {
    const onChange = (): void => setRoute(parseRoute())
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}

function errorText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure)
}

type ToolResult = { name: string; text: string; input?: unknown }

type ChatEntry = {
  role: 'user' | 'assistant'
  text: string
  tools: string[]
  results: ToolResult[]
  /** Turn summary from the result event (turns, cost, duration). */
  meta?: string
}

const MAX_TOOL_RESULT_CHARS = 2_000

function clip(text: string): string {
  return text.length > MAX_TOOL_RESULT_CHARS
    ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}…`
    : text
}

/** Text of a stream-json tool_result content value. */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return clip(content)
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
    } else if (block && typeof block === 'object') {
      const item = block as { type?: string; text?: string }
      if (item.type === 'text' && item.text) parts.push(item.text)
    }
  }
  return clip(parts.join('\n'))
}

/**
 * Assistant text as sanitized HTML. `marked` does not sanitize and the text is
 * model output, so it always goes through `xss` (its default allowlist keeps
 * formatting and drops scripts, event handlers and javascript: URLs).
 */
function renderMarkdown(text: string): { __html: string } {
  const html = marked.parse(text, { async: false }) as string
  return { __html: xss(html) }
}

/**
 * One turn per request: the page sends a prompt, the server runs the real CLI
 * headless and relays its stream-json events, and the next turn resumes the
 * session id the result event named.
 */
const CHAT_STORAGE_KEY = 'fang-dashboard-chat'
const HISTORY_STORAGE_KEY = 'fang-dashboard-chat-history'
const MAX_PROMPT_HISTORY = 50
type PersistedChat = { entries: ChatEntry[]; sessionId: string | null }

/** Recent submitted prompts, newest last (empty when storage is unusable). */
function loadPromptHistory(): string[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

/** The last conversation, restored across reloads (empty when storage is unusable). */
function loadPersistedChat(): PersistedChat {
  try {
    const raw = window.localStorage.getItem(CHAT_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedChat>
      if (Array.isArray(parsed.entries)) {
        return {
          entries: parsed.entries as ChatEntry[],
          sessionId:
            typeof parsed.sessionId === 'string' ? parsed.sessionId : null,
        }
      }
    }
  } catch {
    // Corrupt or unavailable storage: start fresh.
  }
  return { entries: [], sessionId: null }
}

function ChatView() {
  const [restored] = useState(loadPersistedChat)
  const [entries, setEntries] = useState<ChatEntry[]>(restored.entries)
  const [input, setInput] = useState('')
  const [sessionId, setSessionId] = useState<string | null>(restored.sessionId)
  const [streaming, setStreaming] = useState<{
    text: string
    tools: string[]
    results: ToolResult[]
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)
  const bottom = useRef<HTMLDivElement | null>(null)
  /** The last submitted prompt, resent by Retry. */
  const lastPrompt = useRef('')
  /** Submitted prompts, newest last; -1 while composing a new one. */
  const historyRef = useRef<string[]>(loadPromptHistory())
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [copiedAt, setCopiedAt] = useState<number | null>(null)
  /** The active model route and the choices around it, shown in the header line. */
  const [modelRoute, setModelRoute] = useState('')
  const [modelChoices, setModelChoices] = useState<ModelState | null>(null)

  useEffect(() => {
    let alive = true
    api<ModelState>('/api/model')
      .then(next => {
        if (!alive) return
        setModelChoices(next)
        if (next.provider || next.model) {
          setModelRoute([next.provider, next.model].filter(Boolean).join('/'))
        }
      })
      .catch(() => {
        // The route line is informational; the chat works without it.
      })
    return () => {
      alive = false
    }
  }, [])

  /** Switch the route for new turns (same settings layer as the Model view). */
  const changeModel = async (value: string): Promise<void> => {
    const slash = value.indexOf('/')
    if (slash <= 0) return
    const provider = value.slice(0, slash)
    const model = value.slice(slash + 1)
    try {
      const response = await fetch('/api/model', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider, model }),
      })
      const payload = (await response.json()) as ModelState & { error?: string }
      if (!response.ok) throw new Error(payload.error ?? response.statusText)
      setModelChoices(payload)
      setModelRoute([payload.provider, payload.model].filter(Boolean).join('/'))
      setError(null)
    } catch (failure) {
      setError(errorText(failure))
    }
  }

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [entries, streaming])

  // Persist the conversation (bounded) so a reload resumes it.
  useEffect(() => {
    try {
      window.localStorage.setItem(
        CHAT_STORAGE_KEY,
        JSON.stringify({ entries: entries.slice(-200), sessionId }),
      )
    } catch {
      // Storage full or unavailable: the chat still works for this page.
    }
  }, [entries, sessionId])

  const send = async (promptOverride?: string): Promise<void> => {
    const prompt = (promptOverride ?? input).trim()
    if (!prompt || busy) return
    lastPrompt.current = prompt
    // Prompt history: skip a consecutive repeat, keep it bounded.
    const history = historyRef.current
    if (history[history.length - 1] !== prompt) {
      historyRef.current = [...history, prompt].slice(-MAX_PROMPT_HISTORY)
      try {
        window.localStorage.setItem(
          HISTORY_STORAGE_KEY,
          JSON.stringify(historyRef.current),
        )
      } catch {
        // Unavailable storage: history lasts for this page.
      }
    }
    setHistoryIndex(-1)
    if (promptOverride === undefined) setInput('')
    setError(null)
    setBusy(true)
    setEntries(previous => [
      ...previous,
      { role: 'user', text: prompt, tools: [], results: [] },
    ])
    const controller = new AbortController()
    abort.current = controller
    let text = ''
    // Live text deltas of the message being streamed. Kept apart from
    // ``text`` (complete messages) so the final message does not double-count
    // what was already shown, and reset when it arrives.
    let live = ''
    let tools: string[] = []
    let results: ToolResult[] = []
    let meta: string | undefined
    const callNames = new Map<string, string>()
    const callInputs = new Map<string, unknown>()
    const publish = (): void =>
      setStreaming({ text: text + live, tools: [...tools], results: [...results] })
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt, sessionId: sessionId ?? undefined }),
        signal: controller.signal,
      })
      if (!response.ok || response.body === null) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string
        }
        throw new Error(payload.error ?? response.statusText)
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          newline = buffer.indexOf('\n')
          if (!line) continue
          let event: {
            type?: string
            event?: {
              type?: string
              delta?: { type?: string; text?: string }
            }
            message?: {
              content?: Array<{
                type?: string
                text?: string
                name?: string
                id?: string
                input?: unknown
                tool_use_id?: string
                content?: unknown
              }>
            }
            session_id?: string
            total_cost_usd?: number
            num_turns?: number
            duration_ms?: number
            error?: string
          }
          try {
            event = JSON.parse(line) as typeof event
          } catch {
            continue
          }
          if (event.type === 'assistant') {
            for (const block of event.message?.content ?? []) {
              if (block.type === 'text' && block.text) {
                text += (text ? '\n' : '') + block.text
              } else if (block.type === 'tool_use' && block.name) {
                tools = [...tools, block.name]
                if (block.id) {
                  callNames.set(block.id, block.name)
                  callInputs.set(block.id, block.input)
                }
              }
              publish()
            }
            // The complete message supersedes its streamed deltas.
            live = ''
            publish()
          } else if (event.type === 'stream_event') {
            const delta = event.event?.delta
            if (
              event.event?.type === 'content_block_delta' &&
              delta?.type === 'text_delta' &&
              delta.text
            ) {
              live += delta.text
              publish()
            }
          } else if (event.type === 'user') {
            for (const block of event.message?.content ?? []) {
              if (block.type === 'tool_result' && block.tool_use_id) {
                results = [
                  ...results,
                  {
                    name: callNames.get(block.tool_use_id) ?? 'tool',
                    text: toolResultText(block.content),
                    input: callInputs.get(block.tool_use_id),
                  },
                ]
                publish()
              }
            }
          } else if (event.type === 'result') {
            if (typeof event.session_id === 'string') {
              setSessionId(event.session_id)
            }
            const summary: string[] = []
            if (typeof event.num_turns === 'number') {
              summary.push(
                `${event.num_turns} turn${event.num_turns === 1 ? '' : 's'}`,
              )
            }
            if (typeof event.total_cost_usd === 'number') {
              summary.push(`$${event.total_cost_usd.toFixed(4)}`)
            }
            if (typeof event.duration_ms === 'number') {
              summary.push(`${(event.duration_ms / 1000).toFixed(1)}s`)
            }
            if (summary.length > 0) meta = summary.join(' \u00b7 ')
          } else if (event.type === 'dashboard-error') {
            setError(event.error ?? 'the turn failed')
          }
        }
      }
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) {
        setError(errorText(failure))
      }
    } finally {
      // A stream cut before its final message keeps the deltas it showed.
      if (live) {
        text += live
      }
      if (text || tools.length > 0 || results.length > 0) {
        setEntries(previous => [
          ...previous,
          { role: 'assistant', text, tools, results, ...(meta ? { meta } : {}) },
        ])
      }
      setStreaming(null)
      setBusy(false)
      abort.current = null
    }
  }

  return (
    <>
      <h2 style={{ margin: '0 0 6px' }}>Chat</h2>
      <div className="meta">
        Each turn runs the real Fang CLI headless in this directory
        {sessionId ? (
          <>
            {' '}
            &middot; session{' '}
            <a href={`#/session/${encodeURIComponent(sessionId)}`}>
              {sessionId}
            </a>
          </>
        ) : null}
        {modelChoices ? (
          <>
            {' '}
            &middot; model{' '}
            <select
              value={modelRoute}
              title="Model for new turns"
              onChange={event => void changeModel(event.target.value)}
            >
              {!modelRoute && <option value="">default</option>}
              {[...new Set([
                modelRoute,
                ...modelChoices.favorites.map(ref => `${ref.providerId}/${ref.modelId}`),
                ...modelChoices.recent.map(ref => `${ref.providerId}/${ref.modelId}`),
              ])]
                .filter(Boolean)
                .map(route => (
                  <option key={route} value={route}>
                    {route}
                  </option>
                ))}
            </select>{' '}
            <a href="#/model" className="dim">manage</a>
          </>
        ) : modelRoute ? (
          <>
            {' '}
            &middot; model <b>{modelRoute}</b>
          </>
        ) : null}
        . It uses the same tools and permissions as a terminal session.
      </div>
      <div className="chat">
        {entries.length === 0 && streaming === null && (
          <div className="dim">Ask Fang something to start.</div>
        )}
        {entries.map((entry, index) => (
          <div key={index} className={`msg ${entry.role}`}>
            <div className="who">
              {entry.role}
              {entry.tools.length > 0 ? ` \u00b7 ${entry.tools.join(', ')}` : ''}
              {entry.meta ? ` \u00b7 ${entry.meta}` : ''}
              {entry.role === 'assistant' && entry.text && (
                <>
                  {' '}
                  <button
                    className="chip"
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(entry.text)
                        .then(() => {
                          setCopiedAt(index)
                          setTimeout(() => setCopiedAt(null), 1500)
                        })
                        .catch(() => setCopiedAt(null))
                    }}
                  >
                    {copiedAt === index ? 'Copied' : 'Copy'}
                  </button>
                </>
              )}
            </div>
            {entry.role === 'assistant' ? (
              <div
                className="md"
                // Sanitized by renderMarkdown before it reaches the DOM.
                dangerouslySetInnerHTML={renderMarkdown(entry.text)}
              />
            ) : (
              entry.text
            )}
            {entry.results.map((result, resultIndex) => (
              <details key={resultIndex} className="tool-result">
                <summary>{result.name}</summary>
                {isEditInput(result.input) && <DiffBlock input={result.input} />}
                <pre>{result.text}</pre>
              </details>
            ))}
          </div>
        ))}
        {streaming !== null && (
          <div className="msg assistant">
            <div className="who">
              assistant
              {streaming.tools.length > 0
                ? ` \u00b7 ${streaming.tools.join(', ')}`
                : ''}
            </div>
            {streaming.text ? (
              <div
                className="md"
                // Sanitized by renderMarkdown before it reaches the DOM.
                dangerouslySetInnerHTML={renderMarkdown(streaming.text)}
              />
            ) : (
              <span className="dim">working...</span>
            )}
            {streaming.results.map((result, resultIndex) => (
              <details key={resultIndex} className="tool-result">
                <summary>{result.name}</summary>
                {isEditInput(result.input) && <DiffBlock input={result.input} />}
                <pre>{result.text}</pre>
              </details>
            ))}
          </div>
        )}
        <div ref={bottom} />
      </div>
      {error && (
        <div className="error">
          {error}{' '}
          {lastPrompt.current !== '' && (
            <button
              className="chip"
              disabled={busy}
              onClick={() => void send(lastPrompt.current)}
            >
              Retry
            </button>
          )}
        </div>
      )}
      <div className="toolbar">
        <textarea
          className="composer"
          rows={2}
          value={input}
          onChange={event => {
            setInput(event.target.value)
            // Auto-grow up to a cap, then scroll inside the box.
            const element = event.target
            element.style.height = 'auto'
            element.style.height = `${Math.min(element.scrollHeight, 240)}px`
          }}
          onKeyDown={event => {
            // Enter sends, Shift+Enter is a newline.
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void send()
              return
            }
            // Up/Down walk the prompt history (only at the edges, so normal
            // editing inside a multi-line draft is untouched).
            const history = historyRef.current
            if (event.key === 'ArrowUp' && input === '' && history.length > 0) {
              event.preventDefault()
              const next = historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1)
              setHistoryIndex(next)
              setInput(history[next] ?? '')
            } else if (event.key === 'ArrowDown' && historyIndex >= 0) {
              event.preventDefault()
              const next = historyIndex + 1
              if (next >= history.length) {
                setHistoryIndex(-1)
                setInput('')
              } else {
                setHistoryIndex(next)
                setInput(history[next] ?? '')
              }
            }
          }}
          placeholder="Message Fang... (Shift+Enter for a new line)"
          disabled={busy}
        />
        {busy ? (
          <button onClick={() => abort.current?.abort()}>Stop</button>
        ) : (
          <button onClick={() => void send()} disabled={!input.trim()}>
            Send
          </button>
        )}
        <button
          onClick={() => {
            setEntries([])
            setSessionId(null)
            setError(null)
            setStreaming(null)
            try {
              window.localStorage.removeItem(CHAT_STORAGE_KEY)
            } catch {
              // Unavailable storage: nothing was persisted anyway.
            }
          }}
          disabled={busy}
        >
          New chat
        </button>
      </div>
    </>
  )
}

const SECTION_LABELS: Record<string, string> = {
  sessions: 'Sessions',
  session: 'Session',
  secrets: 'Secrets',
  logs: 'Logs',
  search: 'Search',
  model: 'Model',
  chat: 'Chat',
}

const NAV_LINKS: Array<{
  view: 'sessions' | 'search' | 'secrets' | 'logs' | 'model' | 'chat'
  label: string
}> = [
  { view: 'sessions', label: 'Sessions' },
  { view: 'search', label: 'Search' },
  { view: 'secrets', label: 'Secrets' },
  { view: 'logs', label: 'Logs' },
  { view: 'model', label: 'Model' },
  { view: 'chat', label: 'Chat' },
]

export function App() {
  const route = useRoute()
  const [health, setHealth] = useState<{ version: string; home?: string } | null>(null)
  const [online, setOnline] = useState<boolean | null>(null)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [theme, setTheme] = useState<ThemeName>(readStoredTheme)
  const [fontId, setFontId] = useState<string>(readStoredFont)

  useEffect(() => {
    applyTheme(theme)
  }, [theme])
  useEffect(() => {
    applyFontOverride(fontId)
  }, [fontId])
  const toggleTheme = useCallback(() => {
    setTheme(current => {
      const next = nextTheme(current)
      storeTheme(next)
      return next
    })
  }, [])

  // Ctrl/Cmd+K opens the palette from anywhere.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(current => !current)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const paletteActions: PaletteAction[] = [
    ...NAV_LINKS.map(link => ({
      label: `Go to ${link.label}`,
      run: () => {
        window.location.hash = `#/${link.view}`
      },
    })),
    { label: 'Toggle theme', hint: `(${nextTheme(theme)})`, run: toggleTheme },
    {
      label: 'Reload data',
      run: () => window.dispatchEvent(new Event('hashchange')),
    },
  ]

  useEffect(() => {
    let alive = true
    api<{ ok: boolean; version: string }>('/api/health')
      .then(next => {
        if (!alive) return
        setHealth(next)
        setOnline(true)
      })
      .catch(() => {
        if (alive) setOnline(false)
      })
    return () => {
      alive = false
    }
  }, [])

  // The drawer closes on Escape, locks the page behind it, and disappears
  // once the window grows past the mobile breakpoint into the desktop sidebar.
  useEffect(() => {
    if (!mobileOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMobileOpen(false)
    }
    document.addEventListener('keydown', onKey)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previous
    }
  }, [mobileOpen])
  useEffect(() => {
    const media = window.matchMedia('(min-width: 641px)')
    const onChange = (event: MediaQueryListEvent): void => {
      if (event.matches) setMobileOpen(false)
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  const active = route.view === 'session' ? 'sessions' : route.view
  const status =
    online === null ? 'API status unknown' : online ? 'API online' : 'API offline'

  return (
    <>
      <header>
        <button
          className="icon menu-button"
          aria-label="Open navigation"
          aria-expanded={mobileOpen}
          aria-controls="app-nav"
          onClick={() => setMobileOpen(true)}
        >
          {'\u2630'}
        </button>
        <h1>
          <b>Fang</b> dashboard
        </h1>
        <span className="dim">/ {SECTION_LABELS[active] ?? active}</span>
        <span className="dim" title={health?.home ?? undefined}>
          {health ? `v${health.version}` : ''}
        </span>
        <span className="spacer" />
        <button
          className="icon theme-button"
          onClick={toggleTheme}
          title={`Switch to ${nextTheme(theme)} theme`}
          aria-label={`Switch to ${nextTheme(theme)} theme`}
        >
          {theme}
        </button>
        <span
          className={`dot ${online === null ? '' : online ? 'ok' : 'bad'}`}
          title={status}
          role="status"
          aria-label={status}
        />
      </header>
      {mobileOpen && (
        <div
          className="backdrop"
          aria-hidden
          onClick={() => setMobileOpen(false)}
        />
      )}
      <div className="shell">
        <nav
          id="app-nav"
          className={mobileOpen ? 'open' : ''}
          aria-label="Dashboard sections"
        >
          {NAV_LINKS.map(link => (
            <a
              key={link.view}
              href={`#/${link.view}`}
              className={active === link.view ? 'active' : ''}
              aria-current={active === link.view ? 'page' : undefined}
              onClick={() => setMobileOpen(false)}
            >
              {link.label}
            </a>
          ))}
          <div className="nav-settings">
            <label className="dim" htmlFor="font-choice">
              Font
            </label>
            <select
              id="font-choice"
              value={fontId}
              onChange={event => {
                const next = event.target.value
                setFontId(next)
                storeFont(next)
              }}
            >
              <option value={THEME_DEFAULT_FONT_ID}>Theme default</option>
              {FONT_CHOICES.map(choice => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
          </div>
        </nav>
        <main>
          <ErrorBoundary key={`${route.view}:${route.view === 'session' ? route.id : ''}`}>
          {route.view === 'sessions' && <SessionsView />}
          {route.view === 'session' && (
            // Keyed: switching sessions resets the paging window.
            <SessionDetail
              key={`${route.id}:${route.around ?? ''}`}
              id={route.id}
              around={route.around}
            />
          )}
          {route.view === 'secrets' && <SecretsView />}
          {route.view === 'logs' && <LogsView />}
          {route.view === 'search' && <SearchView />}
          {route.view === 'model' && <ModelView />}
          {/* Kept mounted: navigating away (e.g. to the session it named) must
              not drop the conversation or an in-flight turn. */}
          <div hidden={route.view !== 'chat'}>
            <ChatView />
          </div>
          </ErrorBoundary>
        </main>
      </div>
      {paletteOpen && (
        <CommandPalette
          actions={paletteActions}
          onClose={() => setPaletteOpen(false)}
        />
      )}
    </>
  )
}

type SortKey = 'updated' | 'size' | 'title'

function SessionsView() {
  const [stats, setStats] = useState<Stats | null>(null)
  const [payload, setPayload] = useState<{
    total: number
    sessions: SessionRow[]
  } | null>(null)
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [sort, setSort] = useState<SortKey>('updated')
  const [error, setError] = useState<string | null>(null)
  const filterRef = useRef<HTMLInputElement | null>(null)

  // "/" jumps to the filter, Escape clears it (only while this view is shown).
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true
      if (event.key === '/' && !typing) {
        event.preventDefault()
        filterRef.current?.focus()
      } else if (event.key === 'Escape' && target === filterRef.current) {
        setQuery('')
        filterRef.current?.blur()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), 150)
    return () => clearTimeout(timer)
  }, [query])

  const load = useCallback(async () => {
    try {
      const [nextStats, nextPayload] = await Promise.all([
        api<Stats>('/api/stats'),
        api<{ total: number; sessions: SessionRow[] }>(
          `/api/sessions?limit=200${debounced ? `&q=${encodeURIComponent(debounced)}` : ''}`,
        ),
      ])
      setStats(nextStats)
      setPayload(nextPayload)
      setError(null)
    } catch (failure) {
      setError(errorText(failure))
    }
  }, [debounced])

  useEffect(() => {
    void load()
  }, [load])
  usePolling(() => {
    void load()
  }, 5000)

  const sorted = useMemo(() => {
    const copy = [...(payload?.sessions ?? [])]
    if (sort === 'size') copy.sort((a, b) => b.size - a.size)
    else if (sort === 'title') copy.sort((a, b) => a.title.localeCompare(b.title))
    else copy.sort((a, b) => b.lastModified - a.lastModified)
    return copy
  }, [payload, sort])

  return (
    <>
      <section className="cards">
        <div className="card">
          <div className="label">Sessions</div>
          <div className="value">{stats?.sessions ?? '-'}</div>
        </div>
        <div className="card">
          <div className="label">Projects</div>
          <div className="value">{stats?.projects ?? '-'}</div>
        </div>
        <div className="card">
          <div className="label">Total size</div>
          <div className="value">{stats ? formatBytes(stats.totalBytes) : '-'}</div>
        </div>
        <div className="card">
          <div className="label">Last activity</div>
          <div className="value">{stats ? formatAgo(stats.lastActivity) : '-'}</div>
        </div>
      </section>
      <div className="toolbar">
        <input
          ref={filterRef}
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="Filter by title, project, branch or id...  ( / )"
          autoComplete="off"
        />
        <select
          value={sort}
          onChange={event => setSort(event.target.value as SortKey)}
          title="Sort"
        >
          <option value="updated">Updated</option>
          <option value="size">Size</option>
          <option value="title">Title</option>
        </select>
        <button onClick={() => void load()}>Refresh</button>
        <span className="dim">
          {payload
            ? `${payload.total} session${payload.total === 1 ? '' : 's'}`
            : ''}
        </span>
      </div>
      {error && <div className="error">Could not load sessions: {error}</div>}
      <table>
        <thead>
          <tr>
            <th>Title</th>
            <th>Project</th>
            <th>Branch</th>
            <th>Tag</th>
            <th>Updated</th>
            <th>Size</th>
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 ? (
            <tr>
              <td colSpan={6} className="dim">
                {payload ? 'No sessions yet.' : 'Loading...'}
              </td>
            </tr>
          ) : (
            sorted.map(session => (
              <tr
                key={session.id}
                {...clickableRow(() => {
                  window.location.hash = `#/session/${encodeURIComponent(session.id)}`
                })}
              >
                <td>{session.title}</td>
                <td>
                  {session.cwd ? (
                    <button
                      className="link"
                      title="Filter by this project"
                      onClick={event => {
                        event.stopPropagation()
                        setQuery(session.cwd ?? '')
                      }}
                    >
                      {session.cwd}
                    </button>
                  ) : (
                    '-'
                  )}
                </td>
                <td>{session.branch ?? '-'}</td>
                <td>{session.tag ?? '-'}</td>
                <td>{formatAgo(session.lastModified)}</td>
                <td>{formatBytes(session.size)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </>
  )
}

function SessionDetail({ id, around }: { id: string; around?: string }) {
  const [detail, setDetail] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  // null = the latest page (or the page around `around`); a number = the window starting there.
  const [offset, setOffset] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let alive = true
    setError(null)
    const query =
      offset !== null
        ? `?offset=${offset}`
        : around
          ? `?around=${encodeURIComponent(around)}`
          : ''
    api<Detail>(`/api/sessions/${encodeURIComponent(id)}${query}`)
      .then(next => {
        if (alive) setDetail(next)
      })
      .catch(failure => {
        if (alive) setError(errorText(failure))
      })
    return () => {
      alive = false
    }
  }, [id, offset])

  const resumeCommand = `fang --resume ${id}`
  const copyResume = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(resumeCommand)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  return (
    <>
      <a className="back" href="#/sessions">
        &larr; Sessions
      </a>
      <h2 style={{ margin: '0 0 6px' }}>{id}</h2>
      <div className="toolbar">
        <button className="chip" onClick={() => void copyResume()}>
          {copied ? 'Copied' : 'Copy resume command'}
        </button>
        <a className="chip" href={`/api/sessions/${encodeURIComponent(id)}/export`} download>
          Download transcript
        </a>
        {detail && detail.offset > 0 && (
          <button
            onClick={() =>
              setOffset(Math.max(0, detail.offset - detail.limit))
            }
          >
            Load earlier
          </button>
        )}
        {offset !== null && (
          <button onClick={() => setOffset(null)}>Latest</button>
        )}
      </div>
      {detail && (
        <div className="meta">
          <b>{detail.path}</b> &middot; {detail.total} message
          {detail.total === 1 ? '' : 's'}
        </div>
      )}
      {error && (
        <div className="error">Could not load the transcript: {error}</div>
      )}
      {!detail && !error && <div className="dim">Loading transcript...</div>}
      {detail && detail.messages.length < detail.total && (
        <div className="dim" style={{ marginBottom: 10 }}>
          Showing messages {detail.offset + 1}-
          {detail.offset + detail.messages.length} of {detail.total}.
        </div>
      )}
      {detail?.messages.map((message, index) => (
        <div
          key={index}
          className={`msg ${message.role}${message.sidechain ? ' sidechain' : ''}`}
        >
          <div className="who">
            {message.role}
            {message.sidechain ? ' (sidechain)' : ''}
            {message.timestamp
              ? ` \u00b7 ${new Date(message.timestamp).toLocaleString()}`
              : ''}
          </div>
          {message.role === 'assistant' ? (
            <div
              className="md"
              // Sanitized by renderMarkdown before it reaches the DOM.
              dangerouslySetInnerHTML={renderMarkdown(message.text)}
            />
          ) : (
            message.text
          )}
        </div>
      ))}
    </>
  )
}

type LogRow = { name: string; size: number; modified: number }

/**
 * The tail's lines matching `filter` (case-insensitive), or the whole tail
 * when the filter is empty; null passes through as "not loaded yet".
 */
function filteredTail(tail: string | null, filter: string): string | null {
  if (tail === null || !filter.trim()) return tail
  const needle = filter.trim().toLowerCase()
  return tail
    .split('\n')
    .filter(line => line.toLowerCase().includes(needle))
    .join('\n')
}

function LogsView() {
  const [logs, setLogs] = useState<LogRow[] | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [tail, setTail] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [wrap, setWrap] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const tailRef = useRef<HTMLPreElement | null>(null)

  // Keep the newest line in view as the tail grows.
  useEffect(() => {
    const element = tailRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [tail, filter])

  useEffect(() => {
    let alive = true
    api<{ logs: LogRow[] }>('/api/logs')
      .then(payload => {
        if (alive) setLogs(payload.logs)
      })
      .catch(failure => {
        if (alive) setError(errorText(failure))
      })
    return () => {
      alive = false
    }
  }, [])

  // Refresh the selected tail while it is open.
  const loadTail = useCallback((): void => {
    if (selected === null) return
    api<{ text: string }>(`/api/logs/${encodeURIComponent(selected)}`)
      .then(payload => setTail(payload.text))
      .catch(failure => setError(errorText(failure)))
  }, [selected])
  useEffect(() => {
    if (selected === null) {
      setTail(null)
      return
    }
    loadTail()
  }, [selected, loadTail])
  usePolling(loadTail, 5000)

  return (
    <>
      <h2 style={{ margin: '0 0 6px' }}>Logs</h2>
      <div className="meta">
        Debug logs from this Fang home. Tails are redacted and refresh every
        5s.
      </div>
      {error && <div className="error">{error}</div>}
      <table>
        <thead>
          <tr>
            <th>Log</th>
            <th>Updated</th>
            <th>Size</th>
          </tr>
        </thead>
        <tbody>
          {logs === null ? (
            <tr>
              <td colSpan={3} className="dim">Loading...</td>
            </tr>
          ) : logs.length === 0 ? (
            <tr>
              <td colSpan={3} className="dim">No debug logs yet.</td>
            </tr>
          ) : (
            logs.map(log => (
              <tr
                key={log.name}
                className={log.name === selected ? 'selected' : ''}
                {...clickableRow(() =>
                  setSelected(current => (current === log.name ? null : log.name)),
                )}
              >
                <td>{log.name}</td>
                <td>{formatAgo(log.modified)}</td>
                <td>{formatBytes(log.size)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      {selected !== null && (
        <>
          <div className="toolbar" style={{ marginTop: 16 }}>
            <span className="meta" style={{ margin: 0 }}>{selected}</span>
            <input
              value={filter}
              onChange={event => setFilter(event.target.value)}
              placeholder="Filter lines..."
              autoComplete="off"
            />
            {filter && (
              <button className="chip" onClick={() => setFilter('')}>
                Clear
              </button>
            )}
            <a
              className="chip"
              href={`/api/logs/${encodeURIComponent(selected)}/export`}
              download
            >
              Download log
            </a>
            <button className="chip" onClick={() => setWrap(current => !current)}>
              Wrap: {wrap ? 'on' : 'off'}
            </button>
          </div>
          <pre className={wrap ? 'log-tail' : 'log-tail nowrap'} ref={tailRef}>
            {filteredTail(tail, filter) ?? 'Loading...'}
          </pre>
        </>
      )}
    </>
  )
}

type SearchMatch = { type: string; snippet: string; messageId?: string }
type SearchHit = {
  sessionId: string
  title: string
  directory: string
  updated: string
  matches: SearchMatch[]
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * `text` with every occurrence of the query's terms wrapped in `<mark>`.
 * Operators and prefix markers are ignored, so `foo "bar baz" -qux AND y`
 * highlights foo, bar, baz, qux and y.
 */
function highlightTerms(text: string, query: string): ReactNode {
  const terms = query
    .split(/\s+/)
    .map(term => term.replace(/["()*]/g, '').replace(/^-/, ''))
    .filter(term => term && !/^(AND|OR|NOT)$/i.test(term))
  if (terms.length === 0 || !text) return text
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi')
  const lowered = new Set(terms.map(term => term.toLowerCase()))
  return text
    .split(pattern)
    .map((part, index) =>
      lowered.has(part.toLowerCase()) ? <mark key={index}>{part}</mark> : part,
    )
}

function SearchView() {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [nextOffset, setNextOffset] = useState<number | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** Fetch one page; `append` adds it to the current hits (Load more). */
  const run = useCallback(
    async (text: string, offset: number, append: boolean): Promise<void> => {
      setBusy(true)
      try {
        const payload = await api<{ results: SearchHit[]; next?: number }>(
          `/api/search?q=${encodeURIComponent(text)}&limit=20${offset ? `&offset=${offset}` : ''}`,
        )
        setHits(previous =>
          append && previous !== null
            ? [...previous, ...payload.results]
            : payload.results,
        )
        setNextOffset(typeof payload.next === 'number' ? payload.next : undefined)
        setError(null)
      } catch (failure) {
        setError(errorText(failure))
      } finally {
        setBusy(false)
      }
    },
    [],
  )

  useEffect(() => {
    const text = query.trim()
    if (!text) {
      setHits(null)
      setNextOffset(undefined)
      return
    }
    const timer = setTimeout(() => void run(text, 0, false), 300)
    return () => clearTimeout(timer)
  }, [query, run])

  return (
    <>
      <h2 style={{ margin: '0 0 6px' }}>Search</h2>
      <div className="meta">
        Full-text search across every session's transcript, using Fang's own
        search engine. Supports words, &quot;phrases&quot;, AND/OR/NOT and
        prefix*.
      </div>
      <div className="toolbar">
        <input
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="Search transcripts..."
          autoComplete="off"
        />
        <span className="dim">
          {busy ? 'searching...' : hits === null ? '' : `${hits.length} result${hits.length === 1 ? '' : 's'}`}
        </span>
      </div>
      {error && <div className="error">{error}</div>}
      {hits === null ? (
        <div className="dim">Type to search.</div>
      ) : hits.length === 0 && !busy ? (
        <div className="dim">No matches.</div>
      ) : (
        hits.map((hit, index) => (
          <div
            key={`${hit.sessionId}:${index}`}
            className="hit"
            role="button"
            tabIndex={0}
            onClick={() => {
              window.location.hash = `#/session/${encodeURIComponent(hit.sessionId)}`
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                window.location.hash = `#/session/${encodeURIComponent(hit.sessionId)}`
              }
            }}
          >
            <div className="hit-title">{hit.title || hit.sessionId}</div>
            <div className="dim">{hit.directory}</div>
            {hit.matches.map((match, matchIndex) => {
              const openAt = (): void => {
                if (!match.messageId) return
                window.location.hash = `#/session/${encodeURIComponent(hit.sessionId)}/${encodeURIComponent(match.messageId)}`
              }
              return (
                <div
                  key={matchIndex}
                  className={`snippet${match.messageId ? ' snippet-link' : ''}`}
                  role={match.messageId ? 'button' : undefined}
                  tabIndex={match.messageId ? 0 : undefined}
                  title={match.messageId ? 'Open at this message' : undefined}
                  onClick={event => {
                    if (!match.messageId) return
                    event.stopPropagation()
                    openAt()
                  }}
                  onKeyDown={event => {
                    if (match.messageId && (event.key === 'Enter' || event.key === ' ')) {
                      event.preventDefault()
                      event.stopPropagation()
                      openAt()
                    }
                  }}
                >
                  <span className="dim">{match.type}: </span>
                  {highlightTerms(match.snippet, query)}
                </div>
              )
            })}
          </div>
        ))
      )}
      {nextOffset !== undefined && (
        <button
          disabled={busy}
          onClick={() => void run(query.trim(), nextOffset, true)}
        >
          Load more
        </button>
      )}
    </>
  )
}

type ModelRef = { providerId: string; modelId: string }
type ModelState = {
  provider: string
  model: string
  baseUrl: string
  recent: ModelRef[]
  favorites: ModelRef[]
}

/**
 * The model route: read the active provider/model/base URL and change them.
 *
 * Writes go through the same settings layer as the CLI's /model (never a
 * second config path); provider credentials are deliberately not editable
 * here - they stay in the CLI or the secret store.
 */
function ModelView() {
  const [state, setState] = useState<ModelState | null>(null)
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null)

  const adopt = useCallback((next: ModelState): void => {
    setState(next)
    setProvider(next.provider)
    setModel(next.model)
    setBaseUrl(next.baseUrl)
  }, [])

  useEffect(() => {
    let alive = true
    api<ModelState>('/api/model')
      .then(next => {
        if (alive) adopt(next)
      })
      .catch(failure => {
        if (alive) setMessage({ tone: 'bad', text: errorText(failure) })
      })
    return () => {
      alive = false
    }
  }, [adopt])

  const save = async (patch: {
    provider?: string
    model?: string
    baseUrl?: string
  }): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const response = await fetch('/api/model', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      })
      const payload = (await response.json()) as ModelState & { error?: string }
      if (!response.ok) throw new Error(payload.error ?? response.statusText)
      adopt(payload)
      setMessage({ tone: 'ok', text: 'Saved. New Fang processes start with this.' })
    } catch (failure) {
      setMessage({ tone: 'bad', text: errorText(failure) })
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (ref: ModelRef): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const response = await fetch('/api/model/favorite', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: ref.providerId, model: ref.modelId }),
      })
      const payload = (await response.json()) as ModelState & { error?: string }
      if (!response.ok) throw new Error(payload.error ?? response.statusText)
      adopt(payload)
    } catch (failure) {
      setMessage({ tone: 'bad', text: errorText(failure) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <h2 style={{ margin: '0 0 6px' }}>Model</h2>
      <div className="meta">
        The route new Fang processes start with - the same setting as
        <code> /model</code>. Provider credentials stay in the CLI or the
        secret store and are never edited here.
      </div>
      {state && (
        <div className="meta">
          Active: <b>{state.provider || 'default provider'}</b> &middot;{' '}
          <b>{state.model || 'default model'}</b>
          {state.baseUrl ? ` \u00b7 ${state.baseUrl}` : ''}
        </div>
      )}
      <div className="form">
        <label>
          <span className="dim">Provider</span>
          <input
            value={provider}
            onChange={event => setProvider(event.target.value)}
            placeholder="auto"
            autoComplete="off"
          />
        </label>
        <label>
          <span className="dim">Model</span>
          <input
            value={model}
            onChange={event => setModel(event.target.value)}
            placeholder="provider/model"
            autoComplete="off"
          />
        </label>
        <label>
          <span className="dim">Base URL</span>
          <input
            value={baseUrl}
            onChange={event => setBaseUrl(event.target.value)}
            placeholder="https://..."
            autoComplete="off"
          />
        </label>
        <div>
          <button
            disabled={busy}
            onClick={() => void save({ provider, model, baseUrl })}
          >
            Save
          </button>{' '}
          <button
            className="chip"
            disabled={busy || !provider || !model}
            onClick={() => void toggle({ providerId: provider, modelId: model })}
          >
            ☆ Favorite this model
          </button>
        </div>
      </div>
      {message && (
        <div className={message.tone === 'ok' ? 'dim' : 'error'}>{message.text}</div>
      )}
      {state && state.favorites.length > 0 && (
        <>
          <div className="meta" style={{ marginTop: 16 }}>Favorites</div>
          {state.favorites.map(ref => (
            <button
              key={`fav:${ref.providerId}/${ref.modelId}`}
              className="chip"
              disabled={busy}
              title="Remove from favorites"
              onClick={() => void toggle(ref)}
            >
              ★ {ref.providerId}/{ref.modelId}
            </button>
          ))}
        </>
      )}
      {state && state.recent.length > 0 && (
        <>
          <div className="meta" style={{ marginTop: 16 }}>Recent models</div>
          {state.recent.map(ref => (
            <button
              key={`${ref.providerId}/${ref.modelId}`}
              className="chip"
              disabled={busy}
              onClick={() =>
                void save({ provider: ref.providerId, model: ref.modelId })
              }
            >
              {ref.providerId}/{ref.modelId}
            </button>
          ))}
        </>
      )}
    </>
  )
}

type EditInput = {
  file_path?: string
  old_string?: string
  new_string?: string
  content?: string
}

/** True for a file-edit tool input worth diffing (Edit's old/new, Write's content). */
function isEditInput(input: unknown): input is EditInput {
  return (
    !!input &&
    typeof input === 'object' &&
    ('old_string' in input || 'content' in input)
  )
}

const MAX_DIFF_CHARS = 4_000

/** A unified diff of the edit, capped: the tool result already names the file. */
function editDiff(input: EditInput): string {
  const file = input.file_path ?? 'file'
  const before = typeof input.old_string === 'string' ? input.old_string : ''
  const after =
    typeof input.new_string === 'string'
      ? input.new_string
      : typeof input.content === 'string'
        ? input.content
        : ''
  const patch = createTwoFilesPatch(file, file, before, after, '', '', {
    context: 2,
  })
  return patch.length > MAX_DIFF_CHARS
    ? `${patch.slice(0, MAX_DIFF_CHARS)}\n[... diff truncated ...]`
    : patch
}

/** One diff line, colored by its prefix. */
function DiffBlock({ input }: { input: EditInput }) {
  return (
    <pre className="diff">
      {editDiff(input)
        .split('\n')
        .map((line, index) => (
          <div
            key={index}
            className={
              line.startsWith('+') && !line.startsWith('+++')
                ? 'add'
                : line.startsWith('-') && !line.startsWith('---')
                  ? 'del'
                  : undefined
            }
          >
            {line || ' '}
          </div>
        ))}
    </pre>
  )
}

function SecretsView() {
  const [secrets, setSecrets] = useState<SecretRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    api<{ secrets: SecretRow[] }>('/api/secrets')
      .then(payload => {
        if (alive) setSecrets(payload.secrets)
      })
      .catch(failure => {
        if (alive) setError(errorText(failure))
      })
    return () => {
      alive = false
    }
  }, [])

  return (
    <>
      <h2 style={{ margin: '0 0 6px' }}>Secrets</h2>
      <div className="meta">
        Names and scopes only. Values are never sent to the page or written to
        logs.
      </div>
      {error && <div className="error">Could not load secrets: {error}</div>}
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Scope</th>
            <th>Updated</th>
          </tr>
        </thead>
        <tbody>
          {secrets === null ? (
            <tr>
              <td colSpan={3} className="dim">
                Loading...
              </td>
            </tr>
          ) : secrets.length === 0 ? (
            <tr>
              <td colSpan={3} className="dim">
                No secrets stored.
              </td>
            </tr>
          ) : (
            secrets.map(secret => (
              <tr key={`${secret.scope}:${secret.name}`}>
                <td>{secret.name}</td>
                <td>{secret.scope}</td>
                <td>{formatAgo(secret.updatedAt)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </>
  )
}
