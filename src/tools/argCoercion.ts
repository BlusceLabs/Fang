/**
 * Tool-argument type coercion: repair string-typed values the model emitted
 * against a tool's JSON Schema.
 *
 * Models emit "42" for integers, "true" for booleans, JSON-encoded strings for
 * arrays/objects (also nested inside containers), and bare scalars where an
 * array is expected (wrapped in a one-element list). Coercion is
 * schema-guided and conservative: the original is kept whenever a repair is
 * not unambiguous.
 *
 * Ported from NousResearch/hermes-agent (tools/arg_coercion.py), whose JSON
 * normalization is in turn from cline/cline. Pair it with
 * `unrenameToolArgs` from schemaSanitizer.ts when the model saw a sanitized
 * schema: call that first so keys are wire names.
 */

import { resolveLocalSchemaRef } from './schemaSanitizer.js'

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Coerce string-typed args to their JSON-Schema types; originals are kept
 * when a repair fails. `parameters` is the tool's input schema.
 */
export function coerceToolArgs(
  args: Record<string, unknown>,
  parameters: JsonObject,
): Record<string, unknown> {
  if (!args || !isObject(args)) return args
  const properties = parameters.properties
  if (!isObject(properties)) return args

  const out: Record<string, unknown> = { ...args }
  for (const [key, original] of Object.entries(out)) {
    const propSchema = properties[key]
    if (!isObject(propSchema)) continue
    const schema = resolveLocalSchemaRef(propSchema, parameters)
    if (!isObject(schema)) continue
    const expected =
      typeof schema.type === 'string' ||
      (Array.isArray(schema.type) && schema.type.every(t => typeof t === 'string'))
        ? (schema.type as string | string[])
        : unionBranchTypes(schema, parameters)
    let value = original

    // Bare non-list value for an array schema. Strings go through the value
    // coercer first so a JSON-encoded array is parsed and a nullable "null"
    // becomes null (not ["null"]). null itself is preserved: the tool's own
    // default handling decides between "omit" and "empty list".
    if (expected === 'array' && value !== null && value !== undefined && !Array.isArray(value)) {
      if (typeof value === 'string') {
        const coerced = coerceValue(value, expected, schema)
        if (coerced !== value) {
          out[key] = coerced
          continue
        }
        out[key] = [value]
        continue
      }
      out[key] = [value]
      continue
    }

    if (typeof value !== 'string') {
      // Native container: still normalize JSON-encoded elements/sub-fields.
      if (
        (expected === 'array' && Array.isArray(value)) ||
        (expected === 'object' && isObject(value))
      ) {
        out[key] = normalizeJsonStringsForSchema(value, schema, parameters)
      }
      continue
    }
    if (!expected && !schemaAllowsNull(schema)) continue
    const coerced = coerceValue(value, expected, schema)
    if (coerced !== value) {
      out[key] = Array.isArray(coerced) || isObject(coerced)
        ? normalizeJsonStringsForSchema(coerced, schema, parameters)
        : coerced
    }
  }
  return out
}

/**
 * Branch types of a type-less `anyOf`/`oneOf` property, as the equivalent
 * `type` list, so a union coerces like `type: [X, Y]`. Returns undefined
 * (leave the value alone) when a branch has no plain scalar type or any
 * branch accepts `string`: the string is then already valid.
 */
export function unionBranchTypes(
  schema: JsonObject,
  rootSchema: unknown,
): string | string[] | undefined {
  for (const unionKey of ['anyOf', 'oneOf'] as const) {
    const branches = schema[unionKey]
    if (!Array.isArray(branches) || branches.length === 0) continue
    const types: string[] = []
    for (const branch of branches) {
      const resolved = resolveLocalSchemaRef(branch, rootSchema)
      const branchType = isObject(resolved) ? resolved.type : undefined
      if (typeof branchType !== 'string' || branchType === 'string') return undefined
      types.push(branchType)
    }
    const unique = [...new Set(types)]
    return unique.length === 1 ? unique[0] : unique
  }
  return undefined
}

/**
 * True when `schema` permits JSON type `kind` via `type` or any
 * anyOf/oneOf/allOf branch. The seen set tracks one branch at a time so a
 * recursive union cannot hide its other alternatives.
 */
export function schemaAcceptsKind(
  schema: unknown,
  kind: string,
  rootSchema?: unknown,
  seenSchemaIds: Set<object> = new Set(),
): boolean {
  if (!isObject(schema)) return false
  if (seenSchemaIds.has(schema)) return false
  const seen = new Set(seenSchemaIds).add(schema)
  const root = rootSchema ?? schema
  const resolved = resolveLocalSchemaRef(schema, root)
  if (!isObject(resolved)) return false
  const type = resolved.type
  if (type === kind || (Array.isArray(type) && type.includes(kind))) return true
  return (['anyOf', 'oneOf', 'allOf'] as const).some(unionKey => {
    const branches = resolved[unionKey]
    return (
      Array.isArray(branches) &&
      branches.some(branch => schemaAcceptsKind(branch, kind, root, seen))
    )
  })
}

/**
 * Recursively parse JSON-encoded strings where the schema expects an
 * array/object. Schema-guided: a string is only parsed when its schema
 * position expects a container, so legitimate JSON-looking string fields
 * survive. Returns the same object when nothing changed.
 */
export function normalizeJsonStringsForSchema(
  value: unknown,
  schema: unknown,
  rootSchema?: unknown,
): unknown {
  if (!isObject(schema)) return value
  const root = rootSchema ?? schema
  const resolved = resolveLocalSchemaRef(schema, root)
  if (!isObject(resolved)) return value

  if (typeof value === 'string') {
    const trimmed = value.trim()
    const expectsArray = schemaAcceptsKind(resolved, 'array', root)
    const expectsObject = schemaAcceptsKind(resolved, 'object', root)
    if (!((expectsArray && trimmed.startsWith('[')) || (expectsObject && trimmed.startsWith('{')))) {
      return value
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return value
    }
    if (!((Array.isArray(parsed) && expectsArray) || (isObject(parsed) && expectsObject))) {
      return value
    }
    value = parsed
  }

  if (Array.isArray(value)) {
    const itemsSchema = resolved.items
    if (!isObject(itemsSchema)) return value
    let changed = false
    const out = value.map(item => {
      const next = normalizeJsonStringsForSchema(item, itemsSchema, root)
      if (next !== item) changed = true
      return next
    })
    return changed ? out : value
  }

  if (isObject(value)) {
    const props = resolved.properties
    if (!isObject(props)) return value
    let changed = false
    const out: JsonObject = { ...value }
    for (const [key, propSchema] of Object.entries(props)) {
      if (key in value && isObject(propSchema)) {
        const next = normalizeJsonStringsForSchema(value[key], propSchema, root)
        if (next !== value[key]) {
          out[key] = next
          changed = true
        }
      }
    }
    return changed ? out : value
  }

  return value
}

/** Coerce a string to `expectedType` (a name or a list of them); original on failure. */
export function coerceValue(
  value: string,
  expectedType: string | string[] | undefined,
  schema?: unknown,
): unknown {
  if (schemaAllowsNull(schema) && value.trim().toLowerCase() === 'null') {
    return null
  }

  if (Array.isArray(expectedType)) {
    for (const type of expectedType) {
      const coerced = coerceValue(value, type, schema)
      if (coerced !== value) return coerced
    }
    return value
  }

  switch (expectedType) {
    case 'integer':
      return coerceNumber(value, true)
    case 'number':
      return coerceNumber(value, false)
    case 'boolean':
      return coerceBoolean(value)
    case 'array':
      return coerceJson(value, Array.isArray)
    case 'object':
      return coerceJson(value, isObject)
    case 'null':
      return value.trim().toLowerCase() === 'null' ? null : value
    default:
      return value
  }
}

/** True when a JSON Schema fragment explicitly permits null. */
export function schemaAllowsNull(schema: unknown): boolean {
  if (!isObject(schema)) return false
  const type = schema.type
  if (type === 'null' || (Array.isArray(type) && type.includes('null'))) return true
  if (schema.nullable === true) return true
  return (['anyOf', 'oneOf'] as const).some(unionKey => {
    const variants = schema[unionKey]
    return (
      Array.isArray(variants) &&
      variants.some(variant => isObject(variant) && variant.type === 'null')
    )
  })
}

/** JSON-parse `value` when it matches `accepts`; the original string otherwise. */
export function coerceJson(
  value: string,
  accepts: (parsed: unknown) => boolean,
): unknown {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return value
  }
  return accepts(parsed) ? parsed : value
}

/**
 * Parse `value` as a number; the original string on failure, inf/nan, or a
 * decimal when `integerOnly`.
 *
 * Exact integers beyond the double range cannot be represented as a JSON
 * number, so they keep the original string rather than silently rounding -
 * the conservative choice the coercion layer documents. (The upstream
 * implementation returns a Python int, which has no precision limit.)
 */
export function coerceNumber(value: string, integerOnly = false): number | string {
  const trimmed = value.trim()
  if (/^[+-]?\d+$/.test(trimmed)) {
    const exact = BigInt(trimmed)
    if (isSafeInteger(exact)) return Number(exact)
    // Out of the safe range: a JSON number would round it silently.
    return value
  }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return value
  if (Number.isInteger(parsed)) {
    const exact = exactInteger(trimmed)
    if (exact !== undefined) {
      if (isSafeInteger(exact)) return Number(exact)
      return integerOnly ? value : parsed
    }
  }
  return integerOnly ? value : parsed
}

function isSafeInteger(value: bigint): boolean {
  return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
}

/** The exact integer `value` spells ("1e3", "2.0"), or undefined when it is not one. */
export function exactInteger(value: string): bigint | undefined {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value.trim())
  if (!match) return undefined
  const [, sign, integerPart, fraction = '', exponent = '0'] = match
  const digits = integerPart! + fraction
  const scale = Number(exponent) - fraction.length
  if (scale >= 0) return BigInt(`${sign}${digits}${'0'.repeat(scale)}`)
  const cut = digits.length + scale
  if (cut < 0) return /[1-9]/.test(digits) ? undefined : 0n
  const whole = digits.slice(0, cut)
  const rest = digits.slice(cut)
  if (/[1-9]/.test(rest)) return undefined
  return BigInt(`${sign}${whole || '0'}`)
}

/** Parse "true"/"false" (case-insensitive); the original string otherwise. */
export function coerceBoolean(value: string): boolean | string {
  const normalized = value.trim().toLowerCase()
  if (normalized === 'true') return true
  if (normalized === 'false') return false
  return value
}
