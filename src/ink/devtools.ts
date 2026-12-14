/**
 * Dev-only React DevTools bridge. Loaded dynamically from `reconciler.ts`
 * when NODE_ENV is 'development'. A no-op when react-devtools-core is not
 * installed.
 */
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const devtools = require('react-devtools-core') as {
    connectToDevTools?: (opts: Record<string, unknown>) => void
  }
  devtools.connectToDevTools?.({ host: 'localhost', port: 8097 })
} catch {
  // react-devtools-core not installed; debugging bridge disabled.
}

export {}
