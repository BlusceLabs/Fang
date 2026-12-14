/**
 * Cursor position and visibility for a rendered frame.
 * Coordinates are 0-indexed terminal cells.
 */
export type Cursor = {
  /** Column of the cursor. */
  x: number
  /** Row of the cursor. */
  y: number
  /** Whether the terminal cursor should be shown for this frame. */
  visible: boolean
}
