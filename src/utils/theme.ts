import chalk, { Chalk } from 'chalk'
import { env } from './env.js'

export type Theme = {
  autoAccept: string
  bashBorder: string
  claude: string
  claudeShimmer: string // Lighter version of claude color for shimmer effect
  claudeBlue_FOR_SYSTEM_SPINNER: string
  claudeBlueShimmer_FOR_SYSTEM_SPINNER: string
  permission: string
  permissionShimmer: string // Lighter version of permission color for shimmer effect
  planMode: string
  ide: string
  promptBorder: string
  promptBorderShimmer: string // Lighter version of promptBorder color for shimmer effect
  text: string
  inverseText: string
  inactive: string
  inactiveShimmer: string // Lighter version of inactive color for shimmer effect
  subtle: string
  suggestion: string
  remember: string
  background: string
  // Semantic colors
  success: string
  error: string
  warning: string
  merged: string
  warningShimmer: string // Lighter version of warning color for shimmer effect
  // Diff colors
  diffAdded: string
  diffRemoved: string
  diffAddedDimmed: string
  diffRemovedDimmed: string
  // Word-level diff highlighting
  diffAddedWord: string
  diffRemovedWord: string
  // Agent colors
  red_FOR_SUBAGENTS_ONLY: string
  blue_FOR_SUBAGENTS_ONLY: string
  green_FOR_SUBAGENTS_ONLY: string
  yellow_FOR_SUBAGENTS_ONLY: string
  purple_FOR_SUBAGENTS_ONLY: string
  orange_FOR_SUBAGENTS_ONLY: string
  pink_FOR_SUBAGENTS_ONLY: string
  cyan_FOR_SUBAGENTS_ONLY: string
  // Grove colors
  professionalBlue: string
  // Chrome colors
  chromeYellow: string
  // TUI V2 colors
  clawd_body: string
  clawd_background: string
  userMessageBackground: string
  userMessageBackgroundHover: string
  /** Message-actions selection. Cool shift toward `suggestion` blue; distinct from default AND userMessageBackground. */
  messageActionsBackground: string
  /** Text-selection highlight background (alt-screen mouse selection). Solid
   *  bg that REPLACES the cell's bg while preserving its fg — matches native
   *  terminal selection. Previously SGR-7 inverse (swapped fg/bg per cell),
   *  which fragmented badly over syntax highlighting. */
  selectionBg: string
  bashMessageBackgroundColor: string

  memoryBackgroundColor: string
  rate_limit_fill: string
  rate_limit_empty: string
  fastMode: string
  fastModeShimmer: string
  // Brief/assistant mode label colors
  briefLabelYou: string
  briefLabelClaude: string
  // Rainbow colors for ultrathink keyword highlighting
  rainbow_red: string
  rainbow_orange: string
  rainbow_yellow: string
  rainbow_green: string
  rainbow_blue: string
  rainbow_indigo: string
  rainbow_violet: string
  rainbow_red_shimmer: string
  rainbow_orange_shimmer: string
  rainbow_yellow_shimmer: string
  rainbow_green_shimmer: string
  rainbow_blue_shimmer: string
  rainbow_indigo_shimmer: string
  rainbow_violet_shimmer: string
}

export const THEME_NAMES = [
  'dark',
  'light',
  'light-daltonized',
  'dark-daltonized',
  'light-ansi',
  'dark-ansi',
] as const

/** A renderable theme. Always resolvable to a concrete color palette. */
export type ThemeName = (typeof THEME_NAMES)[number]

export const THEME_SETTINGS = ['auto', ...THEME_NAMES] as const

/**
 * A theme preference as stored in user config. `'auto'` follows the system
 * dark/light mode and is resolved to a ThemeName at runtime.
 */
export type ThemeSetting = (typeof THEME_SETTINGS)[number]

/**
 * Light theme using explicit RGB values to avoid inconsistencies
 * from users' custom terminal ANSI color definitions
 */
const lightTheme: Theme = {
  autoAccept: 'rgb(42,107,79)', // Jungle green (darkened for light bg)
  bashBorder: 'rgb(160,112,10)', // Mustard (darkened)
  claude: 'rgb(128,0,32)', // Burgundy
  claudeShimmer: 'rgb(168,40,70)', // Lighter burgundy for shimmer
  claudeBlue_FOR_SYSTEM_SPINNER: 'rgb(140,100,60)', // Warm brown
  claudeBlueShimmer_FOR_SYSTEM_SPINNER: 'rgb(170,130,90)', // Sand
  permission: 'rgb(146,104,10)', // Mustard (attention)
  permissionShimmer: 'rgb(176,134,30)',
  planMode: 'rgb(42,107,79)', // Jungle green
  ide: 'rgb(52,110,86)',
  promptBorder: 'rgb(166,123,91)', // Mid brown
  promptBorderShimmer: 'rgb(196,153,121)', // Sand
  text: 'rgb(30,27,24)', // Charcoal
  inverseText: 'rgb(236,224,208)', // Cream
  inactive: 'rgb(128,112,96)', // Muted brown
  inactiveShimmer: 'rgb(158,142,126)',
  subtle: 'rgb(170,150,128)', // Sand
  suggestion: 'rgb(36,92,64)', // Deep jungle
  remember: 'rgb(36,92,64)',
  background: 'rgb(212,160,23)', // Mustard
  success: 'rgb(36,110,72)', // Jungle green
  error: 'rgb(150,26,47)', // Deep burgundy
  warning: 'rgb(160,112,10)', // Dark mustard
  merged: 'rgb(36,92,64)',
  warningShimmer: 'rgb(190,142,40)',
  diffAdded: 'rgb(180,220,196)', // Light green wash
  diffRemoved: 'rgb(240,200,206)', // Light burgundy wash
  diffAddedDimmed: 'rgb(214,232,222)',
  diffRemovedDimmed: 'rgb(246,224,228)',
  diffAddedWord: 'rgb(42,120,80)',
  diffRemovedWord: 'rgb(176,52,74)',
  // Agent colors (darkened for light bg)
  red_FOR_SUBAGENTS_ONLY: 'rgb(168,34,56)',
  blue_FOR_SUBAGENTS_ONLY: 'rgb(70,110,92)',
  green_FOR_SUBAGENTS_ONLY: 'rgb(42,120,80)',
  yellow_FOR_SUBAGENTS_ONLY: 'rgb(166,118,8)',
  purple_FOR_SUBAGENTS_ONLY: 'rgb(128,74,94)',
  orange_FOR_SUBAGENTS_ONLY: 'rgb(166,92,34)',
  pink_FOR_SUBAGENTS_ONLY: 'rgb(168,72,94)',
  cyan_FOR_SUBAGENTS_ONLY: 'rgb(56,110,92)',
  // Grove colors
  professionalBlue: 'rgb(80,120,98)',
  // Chrome colors
  chromeYellow: 'rgb(196,142,10)',
  // TUI V2 colors
  clawd_body: 'rgb(128,0,32)',
  clawd_background: 'rgb(30,27,24)',
  userMessageBackground: 'rgb(238,231,220)', // Warm paper
  userMessageBackgroundHover: 'rgb(246,240,230)',
  messageActionsBackground: 'rgb(232,224,210)',
  selectionBg: 'rgb(206,222,210)', // Light jungle
  bashMessageBackgroundColor: 'rgb(244,238,228)',

  memoryBackgroundColor: 'rgb(236,242,232)',
  rate_limit_fill: 'rgb(212,160,23)',
  rate_limit_empty: 'rgb(196,180,158)',
  fastMode: 'rgb(128,0,32)',
  fastModeShimmer: 'rgb(168,40,70)',
  briefLabelYou: 'rgb(42,110,80)',
  briefLabelClaude: 'rgb(128,0,32)',
  rainbow_red: 'rgb(168,34,56)',
  rainbow_orange: 'rgb(166,92,34)',
  rainbow_yellow: 'rgb(166,118,8)',
  rainbow_green: 'rgb(42,120,80)',
  rainbow_blue: 'rgb(70,110,92)',
  rainbow_indigo: 'rgb(128,74,94)',
  rainbow_violet: 'rgb(150,80,110)',
  rainbow_red_shimmer: 'rgb(198,84,106)',
  rainbow_orange_shimmer: 'rgb(196,132,74)',
  rainbow_yellow_shimmer: 'rgb(196,158,48)',
  rainbow_green_shimmer: 'rgb(82,160,120)',
  rainbow_blue_shimmer: 'rgb(110,150,132)',
  rainbow_indigo_shimmer: 'rgb(168,114,134)',
  rainbow_violet_shimmer: 'rgb(190,120,150)',
}

/**
 * Light ANSI theme using only the 16 standard ANSI colors
 * for terminals without true color support
 */
const lightAnsiTheme: Theme = {
  autoAccept: 'ansi:green',
  bashBorder: 'ansi:yellow',
  claude: 'ansi:red',
  claudeShimmer: 'ansi:redBright',
  claudeBlue_FOR_SYSTEM_SPINNER: 'ansi:yellow',
  claudeBlueShimmer_FOR_SYSTEM_SPINNER: 'ansi:yellowBright',
  permission: 'ansi:yellow',
  permissionShimmer: 'ansi:yellowBright',
  planMode: 'ansi:green',
  ide: 'ansi:greenBright',
  promptBorder: 'ansi:yellow',
  promptBorderShimmer: 'ansi:yellowBright',
  text: 'ansi:black',
  inverseText: 'ansi:whiteBright',
  inactive: 'ansi:blackBright',
  inactiveShimmer: 'ansi:white',
  subtle: 'ansi:white',
  suggestion: 'ansi:green',
  remember: 'ansi:green',
  background: 'ansi:yellow',
  success: 'ansi:green',
  error: 'ansi:red',
  warning: 'ansi:yellow',
  merged: 'ansi:green',
  warningShimmer: 'ansi:yellowBright',
  diffAdded: 'ansi:green',
  diffRemoved: 'ansi:red',
  diffAddedDimmed: 'ansi:green',
  diffRemovedDimmed: 'ansi:red',
  diffAddedWord: 'ansi:greenBright',
  diffRemovedWord: 'ansi:redBright',
  // Agent colors
  red_FOR_SUBAGENTS_ONLY: 'ansi:red',
  blue_FOR_SUBAGENTS_ONLY: 'ansi:cyan',
  green_FOR_SUBAGENTS_ONLY: 'ansi:green',
  yellow_FOR_SUBAGENTS_ONLY: 'ansi:yellow',
  purple_FOR_SUBAGENTS_ONLY: 'ansi:magenta',
  orange_FOR_SUBAGENTS_ONLY: 'ansi:redBright',
  pink_FOR_SUBAGENTS_ONLY: 'ansi:magentaBright',
  cyan_FOR_SUBAGENTS_ONLY: 'ansi:cyanBright',
  // Grove colors
  professionalBlue: 'ansi:green',
  // Chrome colors
  chromeYellow: 'ansi:yellow',
  // TUI V2 colors
  clawd_body: 'ansi:red',
  clawd_background: 'ansi:black',
  userMessageBackground: 'ansi:white',
  userMessageBackgroundHover: 'ansi:whiteBright',
  messageActionsBackground: 'ansi:white',
  selectionBg: 'ansi:green',
  bashMessageBackgroundColor: 'ansi:whiteBright',

  memoryBackgroundColor: 'ansi:white',
  rate_limit_fill: 'ansi:yellow',
  rate_limit_empty: 'ansi:black',
  fastMode: 'ansi:red',
  fastModeShimmer: 'ansi:redBright',
  briefLabelYou: 'ansi:green',
  briefLabelClaude: 'ansi:red',
  rainbow_red: 'ansi:red',
  rainbow_orange: 'ansi:redBright',
  rainbow_yellow: 'ansi:yellow',
  rainbow_green: 'ansi:green',
  rainbow_blue: 'ansi:cyan',
  rainbow_indigo: 'ansi:blue',
  rainbow_violet: 'ansi:magenta',
  rainbow_red_shimmer: 'ansi:redBright',
  rainbow_orange_shimmer: 'ansi:yellow',
  rainbow_yellow_shimmer: 'ansi:yellowBright',
  rainbow_green_shimmer: 'ansi:greenBright',
  rainbow_blue_shimmer: 'ansi:cyanBright',
  rainbow_indigo_shimmer: 'ansi:blueBright',
  rainbow_violet_shimmer: 'ansi:magentaBright',
}

/**
 * Dark ANSI theme using only the 16 standard ANSI colors
 * for terminals without true color support
 */
const darkAnsiTheme: Theme = {
  autoAccept: 'ansi:greenBright',
  bashBorder: 'ansi:yellow',
  claude: 'ansi:red',
  claudeShimmer: 'ansi:redBright',
  claudeBlue_FOR_SYSTEM_SPINNER: 'ansi:yellow',
  claudeBlueShimmer_FOR_SYSTEM_SPINNER: 'ansi:yellowBright',
  permission: 'ansi:yellowBright',
  permissionShimmer: 'ansi:yellow',
  planMode: 'ansi:green',
  ide: 'ansi:cyan',
  promptBorder: 'ansi:yellow',
  promptBorderShimmer: 'ansi:yellowBright',
  text: 'ansi:whiteBright',
  inverseText: 'ansi:black',
  inactive: 'ansi:white',
  inactiveShimmer: 'ansi:whiteBright',
  subtle: 'ansi:blackBright',
  suggestion: 'ansi:greenBright',
  remember: 'ansi:greenBright',
  background: 'ansi:yellow',
  success: 'ansi:greenBright',
  error: 'ansi:redBright',
  warning: 'ansi:yellowBright',
  merged: 'ansi:greenBright',
  warningShimmer: 'ansi:yellow',
  diffAdded: 'ansi:green',
  diffRemoved: 'ansi:red',
  diffAddedDimmed: 'ansi:green',
  diffRemovedDimmed: 'ansi:red',
  diffAddedWord: 'ansi:greenBright',
  diffRemovedWord: 'ansi:redBright',
  // Agent colors
  red_FOR_SUBAGENTS_ONLY: 'ansi:redBright',
  blue_FOR_SUBAGENTS_ONLY: 'ansi:cyan',
  green_FOR_SUBAGENTS_ONLY: 'ansi:greenBright',
  yellow_FOR_SUBAGENTS_ONLY: 'ansi:yellow',
  purple_FOR_SUBAGENTS_ONLY: 'ansi:magenta',
  orange_FOR_SUBAGENTS_ONLY: 'ansi:red',
  pink_FOR_SUBAGENTS_ONLY: 'ansi:magentaBright',
  cyan_FOR_SUBAGENTS_ONLY: 'ansi:cyanBright',
  // Grove colors
  professionalBlue: 'ansi:green',
  // Chrome colors
  chromeYellow: 'ansi:yellow',
  // TUI V2 colors
  clawd_body: 'ansi:redBright',
  clawd_background: 'ansi:black',
  userMessageBackground: 'ansi:blackBright',
  userMessageBackgroundHover: 'ansi:white',
  messageActionsBackground: 'ansi:blackBright',
  selectionBg: 'ansi:green',
  bashMessageBackgroundColor: 'ansi:black',

  memoryBackgroundColor: 'ansi:blackBright',
  rate_limit_fill: 'ansi:yellow',
  rate_limit_empty: 'ansi:white',
  fastMode: 'ansi:redBright',
  fastModeShimmer: 'ansi:red',
  briefLabelYou: 'ansi:greenBright',
  briefLabelClaude: 'ansi:redBright',
  rainbow_red: 'ansi:red',
  rainbow_orange: 'ansi:redBright',
  rainbow_yellow: 'ansi:yellow',
  rainbow_green: 'ansi:green',
  rainbow_blue: 'ansi:cyan',
  rainbow_indigo: 'ansi:blue',
  rainbow_violet: 'ansi:magenta',
  rainbow_red_shimmer: 'ansi:redBright',
  rainbow_orange_shimmer: 'ansi:yellow',
  rainbow_yellow_shimmer: 'ansi:yellowBright',
  rainbow_green_shimmer: 'ansi:greenBright',
  rainbow_blue_shimmer: 'ansi:cyanBright',
  rainbow_indigo_shimmer: 'ansi:blueBright',
  rainbow_violet_shimmer: 'ansi:magentaBright',
}

/**
 * Light daltonized theme (color-blind friendly) using explicit RGB values
 * to avoid inconsistencies from users' custom terminal ANSI color definitions
 */
const lightDaltonizedTheme: Theme = {
  autoAccept: 'rgb(24,104,112)', // Teal (separates success from error for deuteranopia)
  bashBorder: 'rgb(160,112,10)', // Mustard
  claude: 'rgb(128,0,32)', // Burgundy
  claudeShimmer: 'rgb(168,40,70)',
  claudeBlue_FOR_SYSTEM_SPINNER: 'rgb(140,100,60)', // Warm brown
  claudeBlueShimmer_FOR_SYSTEM_SPINNER: 'rgb(170,130,90)',
  permission: 'rgb(146,104,10)', // Mustard
  permissionShimmer: 'rgb(176,134,30)',
  planMode: 'rgb(24,104,112)', // Teal
  ide: 'rgb(52,110,86)',
  promptBorder: 'rgb(166,123,91)',
  promptBorderShimmer: 'rgb(196,153,121)',
  text: 'rgb(30,27,24)', // Charcoal
  inverseText: 'rgb(236,224,208)',
  inactive: 'rgb(128,112,96)',
  inactiveShimmer: 'rgb(158,142,126)',
  subtle: 'rgb(170,150,128)',
  suggestion: 'rgb(24,104,112)', // Teal
  remember: 'rgb(24,104,112)',
  background: 'rgb(212,160,23)',
  success: 'rgb(24,104,112)', // Teal instead of green
  error: 'rgb(150,26,47)', // Deep burgundy
  warning: 'rgb(160,112,10)',
  merged: 'rgb(24,104,112)',
  warningShimmer: 'rgb(190,142,40)',
  diffAdded: 'rgb(196,226,230)', // Light teal wash
  diffRemoved: 'rgb(240,200,206)',
  diffAddedDimmed: 'rgb(220,238,240)',
  diffRemovedDimmed: 'rgb(246,224,228)',
  diffAddedWord: 'rgb(30,120,130)',
  diffRemovedWord: 'rgb(176,52,74)',
  // Agent colors (daltonism-friendly on light)
  red_FOR_SUBAGENTS_ONLY: 'rgb(168,34,56)',
  blue_FOR_SUBAGENTS_ONLY: 'rgb(24,104,112)',
  green_FOR_SUBAGENTS_ONLY: 'rgb(42,120,80)',
  yellow_FOR_SUBAGENTS_ONLY: 'rgb(166,118,8)',
  purple_FOR_SUBAGENTS_ONLY: 'rgb(128,74,94)',
  orange_FOR_SUBAGENTS_ONLY: 'rgb(166,92,34)',
  pink_FOR_SUBAGENTS_ONLY: 'rgb(168,72,94)',
  cyan_FOR_SUBAGENTS_ONLY: 'rgb(56,110,92)',
  // Grove colors
  professionalBlue: 'rgb(80,120,98)',
  // Chrome colors
  chromeYellow: 'rgb(196,142,10)',
  // TUI V2 colors
  clawd_body: 'rgb(128,0,32)',
  clawd_background: 'rgb(30,27,24)',
  userMessageBackground: 'rgb(238,231,220)',
  userMessageBackgroundHover: 'rgb(246,240,230)',
  messageActionsBackground: 'rgb(232,224,210)',
  selectionBg: 'rgb(206,222,210)',
  bashMessageBackgroundColor: 'rgb(244,238,228)',

  memoryBackgroundColor: 'rgb(236,242,232)',
  rate_limit_fill: 'rgb(212,160,23)',
  rate_limit_empty: 'rgb(196,180,158)',
  fastMode: 'rgb(128,0,32)',
  fastModeShimmer: 'rgb(168,40,70)',
  briefLabelYou: 'rgb(42,110,80)',
  briefLabelClaude: 'rgb(128,0,32)',
  rainbow_red: 'rgb(168,34,56)',
  rainbow_orange: 'rgb(166,92,34)',
  rainbow_yellow: 'rgb(166,118,8)',
  rainbow_green: 'rgb(24,104,112)',
  rainbow_blue: 'rgb(70,110,92)',
  rainbow_indigo: 'rgb(128,74,94)',
  rainbow_violet: 'rgb(150,80,110)',
  rainbow_red_shimmer: 'rgb(198,84,106)',
  rainbow_orange_shimmer: 'rgb(196,132,74)',
  rainbow_yellow_shimmer: 'rgb(196,158,48)',
  rainbow_green_shimmer: 'rgb(64,150,158)',
  rainbow_blue_shimmer: 'rgb(110,150,132)',
  rainbow_indigo_shimmer: 'rgb(168,114,134)',
  rainbow_violet_shimmer: 'rgb(190,120,150)',
}

/**
 * Fang's original (default) theme: charcoal canvas, burgundy ink, jungle
 * green and mustard accents with warm brown chrome. Explicit RGB values avoid
 * inconsistencies from users' custom terminal ANSI color definitions.
 *
 * Each of the five brand colors owns one functional family:
 * - charcoal black: background / canvas
 * - burgundy: identity, errors, removed diffs
 * - jungle green: success, suggestions, added diffs
 * - mustard yellow: attention (permissions, warnings, spinner)
 * - browns: structure (borders, inactive text, subtle tints)
 */
const darkTheme: Theme = {
  autoAccept: 'rgb(95,175,130)', // Jungle green
  bashBorder: 'rgb(212,160,23)', // Mustard
  claude: 'rgb(192,64,96)', // Burgundy (lightened for dark bg)
  claudeShimmer: 'rgb(220,104,136)', // Lighter burgundy for shimmer
  claudeBlue_FOR_SYSTEM_SPINNER: 'rgb(166,123,91)', // Warm brown
  claudeBlueShimmer_FOR_SYSTEM_SPINNER: 'rgb(210,180,140)', // Sand
  permission: 'rgb(232,185,58)', // Mustard (attention)
  permissionShimmer: 'rgb(242,208,107)', // Lighter mustard
  planMode: 'rgb(95,175,130)', // Jungle green
  ide: 'rgb(78,150,110)', // Muted jungle
  promptBorder: 'rgb(107,74,43)', // Dark brown
  promptBorderShimmer: 'rgb(166,123,91)', // Mid brown
  text: 'rgb(236,224,208)', // Warm cream
  inverseText: 'rgb(30,27,24)', // Charcoal
  inactive: 'rgb(128,112,96)', // Muted brown
  inactiveShimmer: 'rgb(158,142,126)',
  subtle: 'rgb(82,68,54)', // Dark brown
  suggestion: 'rgb(95,175,130)', // Jungle green
  remember: 'rgb(95,175,130)',
  background: 'rgb(212,160,23)', // Mustard (spinner dot)
  success: 'rgb(95,175,130)',
  error: 'rgb(208,72,104)', // Bright burgundy family
  warning: 'rgb(232,185,58)',
  merged: 'rgb(95,175,130)',
  warningShimmer: 'rgb(242,208,107)',
  // Diff colors: dark tinted washes with bright accents
  diffAdded: 'rgb(42,88,63)',
  diffRemoved: 'rgb(96,32,44)',
  diffAddedDimmed: 'rgb(58,82,66)',
  diffRemovedDimmed: 'rgb(84,60,64)',
  diffAddedWord: 'rgb(95,175,130)',
  diffRemovedWord: 'rgb(208,72,104)',
  // Agent colors: the palette plus 4 derived hues
  red_FOR_SUBAGENTS_ONLY: 'rgb(208,72,104)',
  blue_FOR_SUBAGENTS_ONLY: 'rgb(120,160,140)',
  green_FOR_SUBAGENTS_ONLY: 'rgb(95,175,130)',
  yellow_FOR_SUBAGENTS_ONLY: 'rgb(232,185,58)',
  purple_FOR_SUBAGENTS_ONLY: 'rgb(170,120,140)',
  orange_FOR_SUBAGENTS_ONLY: 'rgb(196,132,74)',
  pink_FOR_SUBAGENTS_ONLY: 'rgb(196,120,140)',
  cyan_FOR_SUBAGENTS_ONLY: 'rgb(130,170,150)',
  // Grove colors
  professionalBlue: 'rgb(106,155,130)',
  // Chrome colors
  chromeYellow: 'rgb(232,185,58)',
  // TUI V2 colors
  clawd_body: 'rgb(192,64,96)',
  clawd_background: 'rgb(30,27,24)', // Charcoal
  userMessageBackground: 'rgb(42,38,33)',
  userMessageBackgroundHover: 'rgb(54,49,42)',
  messageActionsBackground: 'rgb(50,46,38)',
  selectionBg: 'rgb(46,74,58)', // Dark jungle
  bashMessageBackgroundColor: 'rgb(38,34,29)',

  memoryBackgroundColor: 'rgb(40,38,32)',
  rate_limit_fill: 'rgb(212,160,23)',
  rate_limit_empty: 'rgb(74,60,44)',
  fastMode: 'rgb(192,64,96)',
  fastModeShimmer: 'rgb(220,104,136)',
  briefLabelYou: 'rgb(95,175,130)',
  briefLabelClaude: 'rgb(192,64,96)',
  rainbow_red: 'rgb(192,64,96)',
  rainbow_orange: 'rgb(196,132,74)',
  rainbow_yellow: 'rgb(232,185,58)',
  rainbow_green: 'rgb(95,175,130)',
  rainbow_blue: 'rgb(120,160,140)',
  rainbow_indigo: 'rgb(170,120,140)',
  rainbow_violet: 'rgb(196,120,140)',
  rainbow_red_shimmer: 'rgb(220,104,136)',
  rainbow_orange_shimmer: 'rgb(216,164,106)',
  rainbow_yellow_shimmer: 'rgb(242,208,107)',
  rainbow_green_shimmer: 'rgb(127,201,160)',
  rainbow_blue_shimmer: 'rgb(150,190,170)',
  rainbow_indigo_shimmer: 'rgb(200,150,170)',
  rainbow_violet_shimmer: 'rgb(216,150,170)',
}

/**
 * Dark daltonized theme (color-blind friendly) using explicit RGB values
 * to avoid inconsistencies from users' custom terminal ANSI color definitions
 */
const darkDaltonizedTheme: Theme = {
  autoAccept: 'rgb(110,200,190)', // Teal (separates success from error)
  bashBorder: 'rgb(212,160,23)', // Mustard
  claude: 'rgb(192,64,96)', // Burgundy (lightened for dark bg)
  claudeShimmer: 'rgb(220,104,136)',
  claudeBlue_FOR_SYSTEM_SPINNER: 'rgb(166,123,91)', // Warm brown
  claudeBlueShimmer_FOR_SYSTEM_SPINNER: 'rgb(210,180,140)',
  permission: 'rgb(232,185,58)', // Mustard
  permissionShimmer: 'rgb(242,208,107)',
  planMode: 'rgb(110,200,190)', // Teal
  ide: 'rgb(78,150,110)',
  promptBorder: 'rgb(107,74,43)',
  promptBorderShimmer: 'rgb(166,123,91)',
  text: 'rgb(236,224,208)', // Cream
  inverseText: 'rgb(30,27,24)',
  inactive: 'rgb(128,112,96)',
  inactiveShimmer: 'rgb(158,142,126)',
  subtle: 'rgb(82,68,54)',
  suggestion: 'rgb(110,200,190)', // Teal
  remember: 'rgb(110,200,190)',
  background: 'rgb(212,160,23)',
  success: 'rgb(110,200,190)', // Teal instead of green
  error: 'rgb(224,96,112)', // Bright burgundy
  warning: 'rgb(232,185,58)',
  merged: 'rgb(110,200,190)',
  warningShimmer: 'rgb(242,208,107)',
  diffAdded: 'rgb(32,88,84)', // Dark teal
  diffRemoved: 'rgb(96,32,44)', // Dark burgundy
  diffAddedDimmed: 'rgb(52,74,72)',
  diffRemovedDimmed: 'rgb(84,60,64)',
  diffAddedWord: 'rgb(110,200,190)',
  diffRemovedWord: 'rgb(224,96,112)',
  // Agent colors (daltonism-friendly, dark)
  red_FOR_SUBAGENTS_ONLY: 'rgb(224,96,112)',
  blue_FOR_SUBAGENTS_ONLY: 'rgb(110,200,190)',
  green_FOR_SUBAGENTS_ONLY: 'rgb(127,201,160)',
  yellow_FOR_SUBAGENTS_ONLY: 'rgb(232,185,58)',
  purple_FOR_SUBAGENTS_ONLY: 'rgb(170,120,140)',
  orange_FOR_SUBAGENTS_ONLY: 'rgb(196,132,74)',
  pink_FOR_SUBAGENTS_ONLY: 'rgb(196,120,140)',
  cyan_FOR_SUBAGENTS_ONLY: 'rgb(130,170,150)',
  // Grove colors
  professionalBlue: 'rgb(106,155,130)',
  // Chrome colors
  chromeYellow: 'rgb(232,185,58)',
  // TUI V2 colors
  clawd_body: 'rgb(192,64,96)',
  clawd_background: 'rgb(30,27,24)',
  userMessageBackground: 'rgb(42,38,33)',
  userMessageBackgroundHover: 'rgb(54,49,42)',
  messageActionsBackground: 'rgb(50,46,38)',
  selectionBg: 'rgb(40,72,68)', // Dark teal
  bashMessageBackgroundColor: 'rgb(38,34,29)',

  memoryBackgroundColor: 'rgb(40,38,32)',
  rate_limit_fill: 'rgb(212,160,23)',
  rate_limit_empty: 'rgb(74,60,44)',
  fastMode: 'rgb(192,64,96)',
  fastModeShimmer: 'rgb(220,104,136)',
  briefLabelYou: 'rgb(110,200,190)',
  briefLabelClaude: 'rgb(192,64,96)',
  rainbow_red: 'rgb(192,64,96)',
  rainbow_orange: 'rgb(196,132,74)',
  rainbow_yellow: 'rgb(232,185,58)',
  rainbow_green: 'rgb(110,200,190)',
  rainbow_blue: 'rgb(130,170,150)',
  rainbow_indigo: 'rgb(170,120,140)',
  rainbow_violet: 'rgb(196,120,140)',
  rainbow_red_shimmer: 'rgb(220,104,136)',
  rainbow_orange_shimmer: 'rgb(216,164,106)',
  rainbow_yellow_shimmer: 'rgb(242,208,107)',
  rainbow_green_shimmer: 'rgb(150,220,210)',
  rainbow_blue_shimmer: 'rgb(160,200,180)',
  rainbow_indigo_shimmer: 'rgb(200,150,170)',
  rainbow_violet_shimmer: 'rgb(216,150,170)',
}

export function getTheme(themeName: ThemeName): Theme {
  switch (themeName) {
    case 'light':
      return lightTheme
    case 'light-ansi':
      return lightAnsiTheme
    case 'dark-ansi':
      return darkAnsiTheme
    case 'light-daltonized':
      return lightDaltonizedTheme
    case 'dark-daltonized':
      return darkDaltonizedTheme
    default:
      return darkTheme
  }
}

// Create a chalk instance with 256-color level for Apple Terminal
// Apple Terminal doesn't handle 24-bit color escape sequences well
const chalkForChart =
  env.terminal === 'Apple_Terminal'
    ? new Chalk({ level: 2 }) // 256 colors
    : chalk

/**
 * Converts a theme color to an ANSI escape sequence for use with asciichart.
 * Uses chalk to generate the escape codes, with 256-color mode for Apple Terminal.
 */
export function themeColorToAnsi(themeColor: string): string {
  const rgbMatch = themeColor.match(/rgb\(\s?(\d+),\s?(\d+),\s?(\d+)\s?\)/)
  if (rgbMatch) {
    const r = parseInt(rgbMatch[1]!, 10)
    const g = parseInt(rgbMatch[2]!, 10)
    const b = parseInt(rgbMatch[3]!, 10)
    // Use chalk.rgb which auto-converts to 256 colors when level is 2
    // Extract just the opening escape sequence by using a marker
    const colored = chalkForChart.rgb(r, g, b)('X')
    return colored.slice(0, colored.indexOf('X'))
  }
  // Fallback to magenta if parsing fails
  return '\x1b[35m'
}
