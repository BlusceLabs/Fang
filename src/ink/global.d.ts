// Global type augmentations for the ink rendering layer.

declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicAttributes {
      [key: string]: unknown
    }
  }
}

export {}
