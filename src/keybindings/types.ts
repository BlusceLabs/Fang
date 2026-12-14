/**
 * Types for the keybinding system.
 */

/**
 * A single parsed keystroke, e.g. ctrl+shift+k.
 * `key` is a normalized key name ('a', 'escape', 'enter', 'up', ...).
 */
export type ParsedKeystroke = {
  key: string
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  super: boolean
}

/** A sequence of keystrokes that must be pressed in order, e.g. ctrl+k ctrl+s. */
export type Chord = ParsedKeystroke[]

/**
 * A namespaced action name such as 'app:interrupt' or 'chat:submit'.
 * Actions are validated at runtime, so this stays a plain string.
 */
export type KeybindingAction = string

/** UI context in which a keybinding is active. */
export type KeybindingContextName =
  | 'Global'
  | 'Chat'
  | 'Autocomplete'
  | 'Confirmation'
  | 'Help'
  | 'Transcript'
  | 'HistorySearch'
  | 'Task'
  | 'ThemePicker'
  | 'Settings'
  | 'Tabs'
  | 'Attachments'
  | 'Footer'
  | 'MessageSelector'
  | 'MessageActions'
  | 'DiffDialog'
  | 'ModelPicker'
  | 'Select'
  | 'Plugin'
  | 'Scroll'

/**
 * A block of bindings for one context, as stored in keybindings.json.
 * Keys are keystroke/chord strings, values are action names (null unbinds).
 */
export type KeybindingBlock = {
  context: KeybindingContextName
  bindings: Record<string, KeybindingAction | null>
}

/** A binding after parsing: chord + action + context. */
export type ParsedBinding = {
  chord: Chord
  action: KeybindingAction | null
  context: KeybindingContextName
}
