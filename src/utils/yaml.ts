/**
 * Shared YAML policy for config, manifests and frontmatter.
 *
 * The document is YAML 1.2 core under both runtimes (Bun's parser is 1.2):
 * `on`/`off`/`yes`/`no` stay strings, so config values keep their spelling.
 * There is no second parser tier on purpose.
 *
 * Uses Bun.YAML (built-in, zero-cost) when running under Bun, otherwise falls
 * back to the `yaml` npm package. The package is lazy-required inside the
 * non-Bun branch so native Bun builds never load the ~270KB yaml parser.
 */

export function parseYaml(input: string): unknown {
  if (typeof Bun !== 'undefined') {
    return Bun.YAML.parse(input)
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('yaml') as typeof import('yaml')).parse(input)
}

/**
 * Read a top-level scalar exactly as written, without YAML type coercion:
 * `version: 1.10` is `"1.10"` where parseYaml yields the number `1.1`. For
 * fields whose spelling is the meaning (manifest and frontmatter versions).
 *
 * The last duplicate wins, matching YAML mapping semantics. Returns undefined
 * when the key is absent, empty, or not a single-line scalar.
 */
export function readYamlScalarText(
  input: string,
  key: string,
): string | undefined {
  // Column-0 key only: nested keys are indented.
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`^${escaped}:[ \\t]*(.*)$`, 'gm')
  let raw: string | undefined
  for (let match = pattern.exec(input); match; match = pattern.exec(input)) {
    raw = match[1] ?? ''
  }
  if (raw === undefined) {
    return undefined
  }

  let value = raw.trim()
  if (value === '' || value === '~' || /^null$/i.test(value)) {
    return undefined
  }
  // Block scalars and flow collections are not plain scalars.
  if (/^[|>]/.test(value) || /^[[{]/.test(value)) {
    return undefined
  }

  const quote = value[0]
  if (quote === '"' || quote === "'") {
    // Find the closing quote, stepping over escapes: \" in double quotes and
    // the doubled '' in single quotes.
    let end = 1
    while (end < value.length) {
      const char = value[end]
      if (quote === '"' && char === '\\') {
        end += 2
        continue
      }
      if (char === quote) {
        if (quote === "'" && value[end + 1] === "'") {
          end += 2
          continue
        }
        break
      }
      end++
    }
    if (end >= value.length) {
      return undefined
    }
    const inner = value.slice(1, end)
    return quote === '"'
      ? inner.replace(/\\(["\\])/g, '$1')
      : inner.replace(/''/g, "'")
  }

  // Unquoted: ' #' starts a comment.
  const comment = value.search(/\s#/)
  if (comment !== -1) {
    value = value.slice(0, comment).trim()
  }
  return value || undefined
}
