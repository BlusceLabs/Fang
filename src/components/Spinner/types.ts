/** Types for the spinner components. */

/**
 * What the spinner is currently representing.
 * - 'requesting': waiting for the model/API to start responding
 * - 'responding': streaming a response
 * - 'thinking': extended thinking in progress
 * - 'tool-use': a tool is running
 * - 'tool-input': the model is streaming tool input
 */
export type SpinnerMode =
  | 'requesting'
  | 'responding'
  | 'thinking'
  | 'tool-use'
  | 'tool-input'

/** An RGB color used for shimmer/interpolation effects. */
export type RGBColor = {
  r: number
  g: number
  b: number
}
