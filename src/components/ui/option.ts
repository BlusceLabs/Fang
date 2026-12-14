import type { ReactNode } from 'react'

/** An entry rendered by the Select component. */
export type Option = {
  /** Text shown for the option. */
  label: ReactNode
  /** Value reported when the option is selected. */
  value: string
  /** Optional secondary description shown next to the label. */
  description?: string
  /** Render the description dimmed. */
  dimDescription?: boolean
  /** Whether the option can be selected. */
  disabled?: boolean
}
