/**
 * One deprecation warning per process for compatibility shims.
 *
 * A process that started on an older release may import an old module path
 * after an update; the first import warns, later ones stay quiet. The warning
 * is emitted per old path, so each stand-in name reports itself once.
 */

const warned = new Set<string>()

/**
 * Warn that `oldPath` is deprecated. `removeAfter` is the version that removes
 * it, `replacement` the module to import instead.
 *
 * Set FANG_SUPPRESS_DEPRECATIONS=1 to silence compatibility warnings.
 */
export function warnDeprecatedShim(
  oldPath: string,
  removeAfter: string | null,
  replacement?: string,
): void {
  if (process.env.FANG_SUPPRESS_DEPRECATIONS || warned.has(oldPath)) {
    return
  }
  warned.add(oldPath)
  process.emitWarning(
    `${oldPath} is deprecated${removeAfter ? ` and is removed in ${removeAfter}` : ''}; ` +
      `import the new module instead${replacement ? ` (${replacement})` : ''}.`,
    'DeprecationWarning',
  )
}
