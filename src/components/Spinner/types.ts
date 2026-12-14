/** Types for the spinner components. */

/**
 * What the spinner is currently representing.
 * - 'requesting': waiting for the model/API to start responding
 * - 'responding': streaming a response
 * - 'thinking': extended thinking in progress
 * - 'tool-use': a tool is running
 */
export type SpinnerMode = 'requesting' | 'responding' | 'thinking' | 'tool-use'

/** An RGB color used for shimmer/interpolation effects. */
export type RGBColor = {
  r: number
  g: number
  b: number
}
