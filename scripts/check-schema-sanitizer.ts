#!/usr/bin/env bun
/**
 * Self-checks for tool schema sanitizing (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-schema-sanitizer.ts
 */
import {
  collapseConstUnions,
  hasExternalRef,
  renamePropertyKeys,
  resolveLocalSchemaRef,
  sanitizeNode,
  sanitizePropertyKey,
  sanitizeToolParameters,
  sanitizeToolSchemas,
  schemaForLocalValidation,
  stripNullableUnions,
  stripPatternAndFormat,
  stripSlashEnum,
  unrenameToolArgs,
} from '../src/tools/schemaSanitizer.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- property keys ----------------------------------------------------------
check('a conforming key is unchanged', sanitizePropertyKey('file_path') === 'file_path')
check('a spaced key is mapped', sanitizePropertyKey('my key') === 'my_key')
check('a long key is capped at 64', sanitizePropertyKey('x'.repeat(80)).length === 64)
check('an empty key has a fallback', sanitizePropertyKey('') === 'param')

const renames = renamePropertyKeys({ ok: {}, 'bad key': {}, 'bad/key': {} })
check('only bad keys are renamed', renames['ok'] === undefined)
check('a bad key is renamed', renames['bad key'] === 'bad_key')
check('collisions get a suffix', renames['bad/key'] === 'bad_key_2')

// --- node sanitizing ----------------------------------------------------------
const bare = sanitizeNode('string')
check('a bare type becomes a schema', JSON.stringify(bare) === JSON.stringify({ type: 'string' }))
check('a bare object gains properties', JSON.stringify(sanitizeNode('object')) === JSON.stringify({ type: 'object', properties: {}, required: [] }))
check('an unknown bare string is permissive', JSON.stringify(sanitizeNode('nonsense')) === JSON.stringify({ type: 'object', properties: {}, required: [] }))

const typeArray = sanitizeNode({ type: ['number', 'string'] }) as Record<string, unknown>
check(
  'a multi-type array keeps every branch',
  JSON.stringify(typeArray.anyOf) === JSON.stringify([{ type: 'number' }, { type: 'string' }]),
)
const nullableType = sanitizeNode({ type: ['string', 'null'] }) as Record<string, unknown>
check('a nullable type keeps the hint', nullableType.type === 'string' && nullableType.nullable === true)

const objectNode = sanitizeNode({ type: 'object' }) as Record<string, unknown>
check('an object node always has properties and required', objectNode.properties !== undefined && Array.isArray(objectNode.required))

const renamed = sanitizeNode({
  type: 'object',
  required: ['bad key'],
  properties: { 'bad key': { type: 'string' } },
}) as Record<string, unknown>
check(
  'required follows renamed properties',
  (renamed.properties as Record<string, unknown>).bad_key !== undefined &&
    JSON.stringify(renamed.required) === JSON.stringify(['bad_key']),
)

const pruned = sanitizeNode({ type: 'object', required: ['missing', 'kept'], properties: { kept: {} } }) as Record<string, unknown>
check('required entries without a property are pruned', JSON.stringify(pruned.required) === JSON.stringify(['kept']))

const lifted = sanitizeNode({
  type: 'object',
  properties: { path: { type: 'string', required: true }, other: { type: 'string' } },
}) as Record<string, unknown>
check('a boolean required flag is lifted', JSON.stringify(lifted.required) === JSON.stringify(['path']))

const notSchemaList = sanitizeNode({ type: 'object', required: ['path'], properties: { path: {} } }) as Record<string, unknown>
check('required names are not treated as schemas', JSON.stringify(notSchemaList.required) === JSON.stringify(['path']))

const literal = sanitizeNode({ type: 'object', default: { anyOf: 'literal' }, properties: {} }) as Record<string, unknown>
check('defaults stay literal', JSON.stringify(literal.default) === JSON.stringify({ anyOf: 'literal' }))

// --- unions -------------------------------------------------------------------
const nullableUnion = stripNullableUnions({
  anyOf: [{ type: 'string' }, { type: 'null' }],
  description: 'a field',
})
check(
  'a nullable union collapses to its branch',
  JSON.stringify(nullableUnion) ===
    JSON.stringify({ type: 'string', nullable: true, description: 'a field' }),
)
const twoBranches = stripNullableUnions({ anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] })
check('a union with two survivors is kept', (twoBranches as Record<string, unknown>).anyOf !== undefined)

const constUnion = collapseConstUnions({ anyOf: [{ const: 'red' }, { const: 'green' }, { type: 'null' }] })
check(
  'a same-typed const union becomes an enum',
  JSON.stringify(constUnion) === JSON.stringify({ type: 'string', enum: ['red', 'green'], nullable: true }),
)
const mixedConsts = collapseConstUnions({ anyOf: [{ const: true }, { const: 1 }] })
check('booleans never merge with integers', (mixedConsts as Record<string, unknown>).anyOf !== undefined)
const untouched = { anyOf: [{ const: 'a' }] }
collapseConstUnions(untouched)
check('the input is never mutated', untouched.anyOf.length === 1)

// --- whole tool parameters ----------------------------------------------------
const params = sanitizeToolParameters({
  type: 'object',
  anyOf: [{ required: ['a'] }],
  properties: {
    mode: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    ref: { $ref: '#/$defs/X', default: 'x' },
  },
  $defs: { X: { type: 'object', properties: { 'bad key': {} } } },
}) as Record<string, unknown>
check('the top level is an object', params.type === 'object')
check('top-level combinators are stripped', params.anyOf === undefined)
check('default is stripped beside $ref', ((params.properties as Record<string, JsonObjectLike>).ref!).default === undefined)
check(
  'nullable unions collapse in place',
  ((params.properties as Record<string, Record<string, unknown>>).mode!).nullable === true,
)
check(
  '$defs properties are renamed too',
  (params.$defs as Record<string, Record<string, unknown>>).X !== undefined &&
    ((params.$defs as Record<string, { properties: Record<string, unknown> }>).X!.properties['bad key']) === undefined,
)

const wrapped = sanitizeToolSchemas([{ function: { name: 'x', parameters: 'string' } }])
check('a non-object schema becomes the minimal one', JSON.stringify(wrapped[0]!.function!.parameters) === JSON.stringify({ type: 'object', properties: {}, required: [] }))
const original = { function: { name: 'y', parameters: { type: 'object', properties: { 'a b': {} } } } }
sanitizeToolSchemas([original])
check('the input tool is not mutated', original.function.parameters.properties['a b'] !== undefined)

// --- unrename round trip --------------------------------------------------------
const originalSchema = {
  type: 'object',
  properties: { 'bad key': { type: 'object', properties: { 'also bad': { type: 'string' } } } },
}
const sanitized = sanitizeToolParameters(originalSchema) as Record<string, unknown>
const roundTrip = unrenameToolArgs(originalSchema, {
  bad_key: { also_bad: 'v' },
}) as Record<string, Record<string, unknown>>
check(
  'sanitized argument keys map back to wire names',
  roundTrip['bad key']?.['also bad'] === 'v',
  JSON.stringify(roundTrip),
)
check('the sanitized schema really used the renamed keys', JSON.stringify(sanitized).includes('bad_key'))

const viaRef = unrenameToolArgs(
  { $ref: '#/$defs/Args' },
  { bad_key: 1 },
  { $defs: { Args: { type: 'object', properties: { 'bad key': { type: 'number' } } } } },
) as Record<string, unknown>
check('a local $ref is followed', viaRef['bad key'] === 1)
check(
  'a dangling $ref passes through',
  JSON.stringify(unrenameToolArgs({ $ref: '#/$defs/Nope' }, { x: 1 }, { $defs: {} })) === JSON.stringify({ x: 1 }),
)
check(
  'a remote $ref passes through',
  JSON.stringify(resolveLocalSchemaRef({ $ref: 'https://x/y' }, {})) === JSON.stringify({ $ref: 'https://x/y' }),
)

// --- local validation -----------------------------------------------------------
const nullableString = schemaForLocalValidation({ type: 'string', nullable: true }) as Record<string, unknown>
check(
  'nullable adds null to a string type',
  JSON.stringify(nullableString.type) === JSON.stringify(['string', 'null']),
)
check('the nullable marker is removed', nullableString.nullable === undefined)
const nullableRef = schemaForLocalValidation({ $ref: '#/x', nullable: true }) as Record<string, unknown>
check(
  'nullable on a typeless schema wraps it',
  JSON.stringify(nullableRef.anyOf) === JSON.stringify([{ $ref: '#/x' }, { type: 'null' }]),
)
const literalSchema = schemaForLocalValidation({ enum: [{ nullable: true }], nullable: true }) as {
  anyOf: Array<{ enum: unknown[] }>
}
check(
  'literal keywords are copied untouched',
  JSON.stringify(literalSchema.anyOf[0]!.enum) === JSON.stringify([{ nullable: true }]),
)
check(
  'a non-nullable schema is unchanged',
  JSON.stringify(schemaForLocalValidation({ type: 'string' })) === JSON.stringify({ type: 'string' }),
)

check('a local $ref is not external', !hasExternalRef({ $ref: '#/$defs/X' }))
check('a remote $ref is external', hasExternalRef({ $ref: 'https://x/y' }))
check('a nested remote $ref is external', hasExternalRef({ properties: { a: { items: { $ref: 'https://x/y' } } } }))
check('a $ref inside a literal is not external', !hasExternalRef({ default: { $ref: 'https://x/y' } }))

// --- reactive strips ------------------------------------------------------------
const reactiveTool = {
  function: {
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', pattern: '^a', format: 'uri' },
        enum: { type: 'string', enum: ['org/model', 'plain'] },
        ok: { type: 'string', enum: ['plain'] },
      },
    },
  },
}
const stripped = stripPatternAndFormat(structuredClone([reactiveTool]))
check('pattern/format are stripped beside a schema marker', stripped.stripped === 2)
const sameTool = structuredClone([reactiveTool])
const slash = stripSlashEnum(sameTool)
check('a slash enum is stripped', slash.stripped === 1)
check(
  'a plain enum is kept',
  (sameTool[0]!.function!.parameters as Record<string, Record<string, Record<string, unknown>>>).properties.ok!.enum !== undefined,
)
check(
  'a property named pattern is kept',
  (sameTool[0]!.function!.parameters as Record<string, Record<string, unknown>>).properties.pattern !== undefined,
)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')

type JsonObjectLike = Record<string, unknown>
