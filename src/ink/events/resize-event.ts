import { Event } from './event.js'

/**
 * Resize event. Fired when the terminal is resized so layout-only components
 * can react without polling the terminal size.
 */
export class ResizeEvent extends Event {
  /** New terminal width in columns. */
  readonly columns: number
  /** New terminal height in rows. */
  readonly rows: number

  constructor(columns: number, rows: number) {
    super()
    this.columns = columns
    this.rows = rows
  }
}
