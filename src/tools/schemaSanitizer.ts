/**
 * Sanitize tool JSON schemas for strict LLM backends.
 *
 * Providers disagree about what JSON Schema they accept: llama.cpp's grammar
 * converter fails on `{"type": "object"}` without `properties`, bare-string
 * schemas and `type` arrays; Anthropic rejects property keys outside
 * `^[a-zA-Z0-9_.-]{1,64}$` and nullable `anyOf` at the top of `input_schema`;
 * Fireworks rejects `default` beside `$ref`; Codex rejects top-level
 * combinators. The walk fixes only those shapes.
 *
 * Ported from NousResearch/hermes-agent (tools/schema_sanitizer.py), whose
 * const-union collapse is in turn from block/goose.
 */

const PROP_KEY_RE = /^[a-zA-Z0-9_.-]{1,64}$/
const PROP_KEY_BAD_CHARS = /[^a-zA-Z0-9_.-]/g
const UNION_KEYS = ['anyOf', 'oneOf'] as const
/** Copied onto a collapsed union's replacement. */
const UNION_META_KEYS = ['title', 'description', 'default', 'examples'] as const

type Json = unknown
type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function emptyObject(): JsonObject {
  return { type: 'object', properties: {}, required: [] }
}

/** Bottom-up map over a schema tree: lists and objects recurse, then `fn` sees each object. */
function rewrite(schema: Json, fn: (node: JsonObject) => Json): Json {
  if (Array.isArray(schema)) return schema.map(item => rewrite(item, fn))
  if (!isObject(schema)) return schema
  const mapped: JsonObject = {}
  for (const [key, value] of Object.entries(schema)) mapped[key] = rewrite(value, fn)
  return fn(mapped)
}

function clone<T>(value: T): T {
  return value === undefined ? value : (structuredClone(value) as T)
}

// ---------------------------------------------------------------------------
// Property keys
// ---------------------------------------------------------------------------

/** Deterministically map an arbitrary property key to a conforming one. */
export function sanitizePropertyKey(key: string): string {
  return key.replace(PROP_KEY_BAD_CHARS, '_').slice(0, 64) || 'param'
}

/**
 * `{originalKey: conformingKey}` for one properties object (identity entries
 * omitted). Deterministic (insertion order, numeric suffixes on collision) so
 * the model-visible schema and the dispatch-time reverse map agree.
 */
export function renamePropertyKeys(props: JsonObject): Record<string, string> {
  const renames: Record<string, string> = {}
  const taken = new Set(Object.keys(props).filter(key => PROP_KEY_RE.test(key)))
  for (const key of Object.keys(props)) {
    if (PROP_KEY_RE.test(key)) continue
    const base = sanitizePropertyKey(key)
    let candidate = base
    let i = 2
    while (taken.has(candidate)) {
      const suffix = `_${i}`
      candidate = base.slice(0, 64 - suffix.length) + suffix
      i++
    }
    taken.add(candidate)
    renames[key] = candidate
  }
  return renames
}

// ---------------------------------------------------------------------------
// Local $refs
// ---------------------------------------------------------------------------

const POINTER_INDEX = /^(?:0|[1-9][0-9]*)$/
const BAD_POINTER_ESCAPE = /~(?![01])/

/**
 * Follow a document-local `$ref` against `rootSchema` for dispatch-time
 * decisions (argument unrenaming). Remote, malformed or dangling refs come
 * back unchanged; sibling keywords are kept and the referenced schema wins
 * where they conflict.
 */
export function resolveLocalSchemaRef(
  schema: Json,
  rootSchema: Json,
  seenRefs: Set<string> = new Set(),
): Json {
  if (!isObject(schema) || !isObject(rootSchema)) return schema

  const ref = schema.$ref
  if (typeof ref !== 'string' || !ref.startsWith('#')) return schema
  // A $ref is a URI reference: percent-decode the fragment, then read it as
  // a JSON Pointer.
  const pointer = decodeURIComponent(ref.slice(1))
  if (pointer && !pointer.startsWith('/')) return schema // a plain-name anchor
  if (seenRefs.has(ref)) return schema

  let target: Json = rootSchema
  for (const rawToken of pointer.split('/').slice(1)) {
    if (BAD_POINTER_ESCAPE.test(rawToken)) return schema
    const token = rawToken.replaceAll('~1', '/').replaceAll('~0', '~')
    if (isObject(target) && token in target) {
      target = target[token]
    } else if (Array.isArray(target) && POINTER_INDEX.test(token) && Number(token) < target.length) {
      target = target[Number(token)]
    } else {
      return schema
    }
  }
  if (!isObject(target)) return schema

  const resolved = resolveLocalSchemaRef(target, rootSchema, new Set([...seenRefs, ref]))
  const siblings = Object.fromEntries(Object.entries(schema).filter(([key]) => key !== '$ref'))
  if (Object.keys(siblings).length === 0 || !isObject(resolved)) return resolved
  const combined: JsonObject = { ...resolved }
  for (const [key, value] of Object.entries(siblings)) {
    if (!(key in combined)) combined[key] = value
  }
  return combined
}

/**
 * Map sanitized keys in model-emitted args back to wire names.
 * `paramsSchema` is the ORIGINAL registry schema; recurses into objects and
 * array items, following local `$ref`s (the sanitizer renames keys inside
 * `$defs` too); unknown keys pass through.
 */
export function unrenameToolArgs(
  paramsSchema: Json,
  args: Json,
  rootSchema?: Json,
): Json {
  const root = rootSchema === undefined ? paramsSchema : rootSchema
  const schema = resolveLocalSchemaRef(paramsSchema, root)
  const props = isObject(schema) ? schema.properties : undefined
  if (!isObject(props) || !isObject(args)) return args
  const reverse: Record<string, string> = {}
  for (const [original, renamed] of Object.entries(renamePropertyKeys(props))) {
    reverse[renamed] = original
  }
  const out: JsonObject = {}
  for (const [key, value] of Object.entries(args)) {
    const original = reverse[key] ?? key
    const sub = isObject(props[original])
      ? resolveLocalSchemaRef(props[original], root)
      : {}
    let mapped: Json = value
    if (isObject(value) && sub) {
      mapped = unrenameToolArgs(sub, value, root)
    } else if (Array.isArray(value) && isObject(sub) && isObject(sub.items)) {
      mapped = value.map(item =>
        isObject(item) ? unrenameToolArgs(sub.items, item, root) : item,
      )
    }
    out[original] = mapped
  }
  return out
}

// ---------------------------------------------------------------------------
// Union collapsing
// ---------------------------------------------------------------------------

function isNullBranch(item: Json): boolean {
  return isObject(item) && item.type === 'null'
}

/** Copy outer-union metadata onto `replacement` where absent. */
function carryUnionMeta(
  outer: JsonObject,
  replacement: JsonObject,
  skipDefaultOnRef: boolean,
): void {
  for (const metaKey of UNION_META_KEYS) {
    if (
      metaKey in outer &&
      !(metaKey in replacement) &&
      !(skipDefaultOnRef && metaKey === 'default' && '$ref' in replacement)
    ) {
      replacement[metaKey] = outer[metaKey]
    }
  }
}

/**
 * Collapse `anyOf`/`oneOf` nullable unions (MCP/Pydantic optional fields) to
 * the single non-null branch: Anthropic rejects the null branch and
 * optionality already lives in the parent's `required`. Only when a null
 * branch was dropped AND exactly one non-null branch survives.
 * `keepNullableHint` sets `nullable: true` for runtime "null" coercion.
 */
export function stripNullableUnions(
  schema: Json,
  options: { keepNullableHint?: boolean } = {},
): Json {
  const keepNullableHint = options.keepNullableHint ?? true
  const collapse = (node: JsonObject): Json => {
    for (const key of UNION_KEYS) {
      const variants = node[key]
      if (!Array.isArray(variants)) continue
      const nonNull = variants.filter(item => !isNullBranch(item))
      if (nonNull.length === 1 && nonNull.length !== variants.length) {
        const replacement: JsonObject = isObject(nonNull[0]) ? clone(nonNull[0]) : {}
        if (keepNullableHint && replacement.nullable === undefined) {
          replacement.nullable = true
        }
        carryUnionMeta(node, replacement, true)
        return rewrite(replacement, collapse) // the survivor may itself be a union
      }
    }
    return node
  }
  return rewrite(schema, collapse)
}

function constBranchType(branch: Json): string | null {
  if (!isObject(branch) || !('const' in branch)) return null
  const allowed = new Set(['const', 'type', 'title', 'description'])
  if (Object.keys(branch).some(key => !allowed.has(key))) return null
  const value = branch.const
  const jsonType =
    typeof value === 'boolean'
      ? 'boolean'
      : typeof value === 'number'
        ? Number.isInteger(value)
          ? 'integer'
          : 'number'
        : typeof value === 'string'
          ? 'string'
          : undefined
  const declared = branch.type
  if (jsonType === undefined) return null
  return declared === undefined || declared === null || declared === jsonType
    ? jsonType
    : null
}

/**
 * Collapse `anyOf`/`oneOf` unions of same-typed consts (Rust/TS MCP servers
 * emit `{"anyOf": [{"const": "red"}, {"const": "green"}]}`) to `enum`. Only
 * when EVERY non-null branch is a pure `const` of one primitive type
 * (boolean never merges with integer); one `{"type": "null"}` branch is
 * tolerated as `nullable: true`. Branch order is kept, outer metadata is
 * carried, and the input is never mutated.
 */
export function collapseConstUnions(schema: Json): Json {
  const collapse = (node: JsonObject): Json => {
    for (const key of UNION_KEYS) {
      const variants = node[key]
      if (!Array.isArray(variants) || variants.length === 0) continue
      const nullBranches = variants.filter(item => isNullBranch(item) && !('const' in (item as JsonObject)))
      const constBranches = variants.filter(item => !nullBranches.includes(item))
      if (nullBranches.length > 1 || constBranches.length === 0) continue
      const branchTypes = new Set(constBranches.map(constBranchType))
      if (branchTypes.size !== 1 || branchTypes.has(null)) continue
      const replacement: JsonObject = {
        type: [...branchTypes][0],
        enum: constBranches.map(item => (item as JsonObject).const),
      }
      if (nullBranches.length > 0) replacement.nullable = true
      carryUnionMeta(node, replacement, false)
      return replacement
    }
    return node
  }
  return rewrite(schema, collapse)
}

// ---------------------------------------------------------------------------
// Node sanitizing
// ---------------------------------------------------------------------------

const BARE_TYPE_NAMES = new Set([
  'object', 'string', 'number', 'integer', 'boolean', 'array', 'null',
])
// Values that are NOT schemas (recursing would treat a required name like
// "path" as a bare schema).
const NON_SCHEMA_LIST_KEYS = new Set(['required', 'enum', 'examples', 'dependentRequired'])
const SCHEMA_MAP_KEYS = new Set(['properties', '$defs', 'definitions', 'patternProperties', 'dependentSchemas'])
const SCHEMA_CHILD_KEYS = new Set([
  'items', 'additionalItems', 'additionalProperties', 'unevaluatedItems', 'unevaluatedProperties',
  'contains', 'propertyNames', 'not', 'if', 'then', 'else', 'anyOf', 'oneOf', 'allOf', 'prefixItems',
])

/**
 * Normalize a `type: [...]` array into `out`. llama.cpp and Gemini reject
 * arrays: one non-null type becomes `type: X` (plus `nullable` if null was
 * present), several become an `anyOf` of single-type schemas so every branch
 * survives, and none falls back to `null` or object.
 */
function normalizeTypeArray(value: unknown[], out: JsonObject): void {
  const hasNull = value.includes('null')
  const nonNull = value.filter((t): t is string => typeof t === 'string' && t !== 'null')
  if (nonNull.length === 0) {
    out.type = hasNull ? 'null' : 'object'
    return
  }
  if (nonNull.length === 1) {
    out.type = nonNull[0]
  } else {
    out.anyOf = nonNull.map(t => ({ type: t }))
  }
  if (hasNull && out.nullable === undefined) out.nullable = true
}

/**
 * Recursively sanitize one JSON-Schema fragment: bare-string schemas become
 * `{type}`, object nodes gain `properties`, `type` arrays are normalized,
 * property keys are renamed to the provider-safe pattern, and `required`
 * follows (entries missing from `properties` are pruned).
 */
export function sanitizeNode(node: Json, path = '<schema>'): Json {
  if (typeof node === 'string') {
    if (BARE_TYPE_NAMES.has(node)) {
      return node === 'object' ? emptyObject() : { type: node }
    }
    return emptyObject()
  }
  if (Array.isArray(node)) return node.map((item, i) => sanitizeNode(item, `${path}[${i}]`))
  if (!isObject(node)) return node

  // Renames are computed up front so `required` remaps even when it comes
  // before `properties`.
  const propsIn = node.properties
  const propRenames = isObject(propsIn) ? renamePropertyKeys(propsIn) : {}

  const out: JsonObject = {}
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' && Array.isArray(value)) {
      normalizeTypeArray(value, out)
    } else if (SCHEMA_MAP_KEYS.has(key) && isObject(value)) {
      const renames = key === 'properties' ? propRenames : {}
      const mapped: JsonObject = {}
      for (const [k, v] of Object.entries(value)) {
        const renamed = renames[k] ?? k
        mapped[renamed] = sanitizeNode(v, `${path}.${key}.${renamed}`)
      }
      out[key] = mapped
    } else if (key === 'dependencies' && isObject(value)) {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([k, v]) => [
          k,
          isObject(v) ? sanitizeNode(v, `${path}.${key}.${k}`) : clone(v),
        ]),
      )
    } else if (key === 'items' || key === 'additionalProperties') {
      // Boolean additionalProperties is valid; boolean items is non-standard
      // but preserved.
      out[key] = typeof value === 'boolean' ? value : sanitizeNode(value, `${path}.${key}`)
    } else if (NON_SCHEMA_LIST_KEYS.has(key)) {
      if (key === 'required' && typeof value === 'boolean') continue // lifted below
      if (key === 'required' && Array.isArray(value) && Object.keys(propRenames).length > 0) {
        out[key] = value.map(r => (typeof r === 'string' ? (propRenames[r] ?? r) : r))
      } else {
        out[key] = Array.isArray(value) || isObject(value) ? clone(value) : value
      }
    } else if (SCHEMA_CHILD_KEYS.has(key)) {
      out[key] = sanitizeNode(value, `${path}.${key}`)
    } else {
      // Defaults, consts and extension metadata are literal data, not schemas.
      out[key] = clone(value)
    }
  }

  if (isObject(propsIn)) {
    const lifted = Object.entries(propsIn)
      .filter(([, v]) => isObject(v) && v.required === true)
      .map(([k]) => propRenames[k] ?? k)
    if (lifted.length > 0) {
      const required = Array.isArray(out.required) ? out.required : []
      out.required = [...required, ...lifted.filter(key => !required.includes(key))]
    }
  }

  if (out.type === 'object') {
    if (!isObject(out.properties)) out.properties = {}
    const properties = out.properties as JsonObject
    // Always emit a list: `required: []` is valid everywhere, while a missing
    // or non-list key reads as null on strict OpenAI-compatible proxies.
    out.required = Array.isArray(out.required)
      ? out.required.filter(r => typeof r === 'string' && r in properties)
      : []
  }
  return out
}

const REF_FORBIDDEN_SIBLINGS = new Set(['default']) // strict validators reject these beside $ref

/** Recursively drop forbidden siblings of `$ref` (Fireworks rejects `default` there). */
export function stripRefSiblings(node: Json): Json {
  return rewrite(node, out => {
    if ('$ref' in out) for (const key of REF_FORBIDDEN_SIBLINGS) delete out[key]
    return out
  })
}

// ---------------------------------------------------------------------------
// Local validation
// ---------------------------------------------------------------------------

/** Keywords whose values are instance data, not schemas. */
const SCHEMA_LITERAL_KEYS = new Set(['const', 'default', 'enum', 'example', 'examples'])

/**
 * A JSON-Schema-compatible copy that honors OpenAPI `nullable: true`, which
 * the coercion path accepts: a string type gains `null`, and a schema with no
 * `type` (a `$ref` or combinator) is wrapped so null stays an explicit
 * alternative while local refs still resolve from the root. Literal keywords
 * are copied byte-for-byte.
 */
export function schemaForLocalValidation(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(schemaForLocalValidation)
  if (!isObject(node)) return node
  const normalized: JsonObject = {}
  for (const [key, value] of Object.entries(node)) {
    if (key === 'nullable') continue
    normalized[key] = SCHEMA_LITERAL_KEYS.has(key) ? clone(value) : schemaForLocalValidation(value)
  }
  if (node.nullable !== true) return normalized
  let schemaType = normalized.type
  if (typeof schemaType === 'string') schemaType = [schemaType]
  if (Array.isArray(schemaType)) {
    if (!schemaType.includes('null')) normalized.type = [...schemaType, 'null']
    return normalized
  }
  return { anyOf: [normalized, { type: 'null' }] }
}

/**
 * True when the schema contains a non-local `$ref`: local validation must
 * never turn a call into an implicit network or file fetch. Callers then
 * fail open.
 */
export function hasExternalRef(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasExternalRef)
  if (!isObject(node)) return false
  const ref = node.$ref
  if (typeof ref === 'string' && !ref.startsWith('#')) return true
  return Object.entries(node).some(
    ([key, value]) => !SCHEMA_LITERAL_KEYS.has(key) && hasExternalRef(value),
  )
}

const TOP_LEVEL_FORBIDDEN_KEYS = ['allOf', 'anyOf', 'oneOf', 'enum', 'not'] as const
/**
 * Drop combinators from the TOP level only (Codex rejects them there). They
 * are usually conditional-required hints, so validity is unchanged; nested
 * ones stay.
 */
export function stripTopLevelCombinators(params: JsonObject): JsonObject {
  const out: JsonObject = { ...params }
  for (const key of TOP_LEVEL_FORBIDDEN_KEYS) delete out[key]
  return out
}

/**
 * Sanitize one tool's parameter schema and guarantee an object with
 * `properties` and a list `required` on top. The input is never mutated.
 */
export function sanitizeToolParameters(params: Json): JsonObject {
  if (!isObject(params)) return emptyObject()
  const sanitized = sanitizeNode(params)
  const top: JsonObject = isObject(sanitized) ? sanitized : {}
  top.type = 'object'
  if (!isObject(top.properties)) top.properties = {}
  if (!Array.isArray(top.required)) top.required = []
  // The recursive pass only handles array-form type unions; collapse anyOf
  // unions here, keeping `nullable` so null arguments still coerce.
  const collapsed = stripNullableUnions(top, { keepNullableHint: true })
  const withoutTop = stripTopLevelCombinators(
    isObject(collapsed) ? collapsed : top,
  )
  return stripRefSiblings(withoutTop) as JsonObject
}

/** OpenAI-format tool (`{function: {name, parameters}}`). */
export type OpenAITool = {
  function?: { name?: string; parameters?: unknown; [key: string]: unknown }
  [key: string]: unknown
}

/**
 * Deep-copied `tools` (OpenAI format) with sanitized parameter schemas; safe
 * to mutate.
 */
export function sanitizeToolSchemas(tools: OpenAITool[]): OpenAITool[] {
  return tools.map(tool => {
    const out: OpenAITool = clone(tool)
    const fn = out.function
    if (!isObject(fn)) return out
    fn.parameters = sanitizeToolParameters(fn.parameters)
    return out
  })
}

// ---------------------------------------------------------------------------
// Reactive strips - only after a backend rejects a schema
// ---------------------------------------------------------------------------

const STRIP_ON_RECOVERY_KEYS = ['pattern', 'format'] as const
const SCHEMA_MARKERS = ['type', 'anyOf', 'oneOf', 'allOf'] as const

/** Pre-order walk over every object node (yielded before its values, so it may be mutated). */
function* dictNodes(node: Json): Generator<JsonObject> {
  if (isObject(node)) yield node
  const children = isObject(node)
    ? Object.values(node)
    : Array.isArray(node)
      ? node
      : []
  for (const child of children) yield* dictNodes(child)
}

/** Apply `stripNode` (returning how many keywords it removed) to each tool's parameters. */
function reactiveStrip(
  tools: OpenAITool[],
  stripNode: (node: JsonObject) => number,
): { tools: OpenAITool[]; stripped: number } {
  let stripped = 0
  for (const tool of tools) {
    const fn = isObject(tool) ? tool.function : undefined
    let params = isObject(fn) ? fn.parameters : undefined
    if (!isObject(params) && isObject(tool)) params = tool.parameters
    if (isObject(params)) {
      for (const node of dictNodes(params)) stripped += stripNode(node)
    }
  }
  return { tools, stripped }
}

/**
 * Strip `pattern`/`format` in place - reactive, only after llama.cpp's
 * grammar converter rejected a schema (its regex engine is a small
 * ECMAScript subset). Only beside `type`/combinators, so a property *named*
 * `pattern` stays.
 */
export function stripPatternAndFormat(tools: OpenAITool[]): { tools: OpenAITool[]; stripped: number } {
  return reactiveStrip(tools, node => {
    if (!SCHEMA_MARKERS.some(marker => marker in node)) return 0
    let hits = 0
    for (const key of STRIP_ON_RECOVERY_KEYS) {
      if (key in node) {
        delete node[key]
        hits++
      }
    }
    return hits
  })
}

/**
 * Strip string `enum` keywords containing `/` in place: xAI's grammar
 * compiler rejects them (typically MCP enums of HuggingFace model IDs).
 */
export function stripSlashEnum(tools: OpenAITool[]): { tools: OpenAITool[]; stripped: number } {
  return reactiveStrip(tools, node => {
    const value = node.enum
    if (Array.isArray(value) && value.some(v => typeof v === 'string' && v.includes('/'))) {
      delete node.enum
      return 1
    }
    return 0
  })
}
