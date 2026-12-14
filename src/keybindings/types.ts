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
 * The namespace matches the context family the action belongs to.
 */
export type KeybindingAction = `${string}:${string}`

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

/**
 * A block of bindings for one context, as stored in keybindings.json.
 * Keys are keystroke/chord strings, values are action names.
 */
export type KeybindingBlock = {
  context: KeybindingContextName
  bindings: Record<string, KeybindingAction>
}

/** A binding after parsing: chord + action + context. */
export type ParsedBinding = {
  chord: Chord
  action: KeybindingAction
  context: KeybindingContextName
}
