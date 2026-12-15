// Global type augmentations for the ink rendering layer.

import type * as React from 'react'
import type { DOMElement } from './dom.js'

/** Props shared by the host elements the ink reconciler renders. */
type InkElementProps = {
  children?: React.ReactNode
  ref?: React.Ref<DOMElement>
  style?: Record<string, unknown>
  [key: string]: unknown
}

declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicAttributes {
      [key: string]: unknown
    }
    // Custom ink elements rendered outside the normal component tree.
    interface IntrinsicElements {
      'ink-box': InkElementProps
      'ink-text': InkElementProps
      'ink-link': InkElementProps
      'ink-raw-ansi': InkElementProps
    }
  }
}

export {}
