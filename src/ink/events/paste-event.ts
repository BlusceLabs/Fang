import { Event } from './event.js'

/**
 * Paste event. Fired when a bracketed-paste sequence completes, carrying the
 * pasted text. Bubbles from the focused node up through parentNode.
 */
export class PasteEvent extends Event {
  /** The pasted text. May be empty (e.g. a clipboard image paste on macOS). */
  readonly text: string

  constructor(text: string) {
    super()
    this.text = text
  }
}
