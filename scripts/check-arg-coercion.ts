#!/usr/bin/env bun
/**
 * Self-checks for tool-argument coercion (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-arg-coercion.ts
 */
import {
  coerceBoolean,
  coerceNumber,
  coerceToolArgs,
  exactInteger,
  normalizeJsonStringsForSchema,
  schemaAcceptsKind,
  schemaAllowsNull,
  unionBranchTypes,
} from '../src/tools/argCoercion.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const json = (value: unknown) => JSON.stringify(value)

// --- scalars ------------------------------------------------------------------
check('an integer string is parsed', coerceNumber('42') === 42)
check('a negative integer is parsed', coerceNumber('-7') === -7)
check('a float is parsed', coerceNumber('1.5') === 1.5)
check('an exponent integer stays exact', coerceNumber('1e3') === 1000)
check('a decimal integer literal is exact', coerceNumber('2.0') === 2)
check('a non-number is kept', coerceNumber('abc') === 'abc')
check('infinity is kept', coerceNumber('1e400') === '1e400')
check('a decimal under integer-only is kept', coerceNumber('1.5', true) === '1.5')
check(
  'a huge integer is kept as a string rather than rounded',
  coerceNumber('9007199254740993') === '9007199254740993',
  String(coerceNumber('9007199254740993')),
)
check('a safe integer at the boundary is parsed', coerceNumber(String(Number.MAX_SAFE_INTEGER)) === Number.MAX_SAFE_INTEGER)
check('exactInteger reads "1e3"', exactInteger('1e3') === 1000n)
check('exactInteger rejects "1.5"', exactInteger('1.5') === undefined)
check('exactInteger reads "0.000"', exactInteger('0.000') === 0n)

check('true is parsed', coerceBoolean(' TRUE ') === true)
check('false is parsed', coerceBoolean('false') === false)
check('other booleans are kept', coerceBoolean('yes') === 'yes')

// --- null handling --------------------------------------------------------------
check('an explicit null type allows null', schemaAllowsNull({ type: 'null' }))
check('a nullable type allows null', schemaAllowsNull({ type: ['string', 'null'] }))
check('a nullable hint allows null', schemaAllowsNull({ nullable: true }))
check('a nullable union allows null', schemaAllowsNull({ anyOf: [{ type: 'string' }, { type: 'null' }] }))
check('a plain string does not allow null', !schemaAllowsNull({ type: 'string' }))
check('"null" coerces only when allowed', coerceToolArgs({ x: 'null' }, { type: 'object', properties: { x: { type: 'string', nullable: true } } }).x === null)
check('"null" stays a string otherwise', coerceToolArgs({ x: 'null' }, { type: 'object', properties: { x: { type: 'string' } } }).x === 'null')

// --- unions ---------------------------------------------------------------------
check(
  'a type-less union yields its branch types',
  json(unionBranchTypes({ anyOf: [{ type: 'boolean' }, { type: 'array' }] }, {})) === json(['boolean', 'array']),
)
check(
  'one branch type is returned alone',
  unionBranchTypes({ anyOf: [{ type: 'boolean' }, { type: 'boolean' }] }, {}) === 'boolean',
)
check(
  'a string branch disables union coercion',
  unionBranchTypes({ anyOf: [{ type: 'boolean' }, { type: 'string' }] }, {}) === undefined,
)
check(
  'a union coerces like a type list',
  coerceToolArgs({ x: 'true' }, { type: 'object', properties: { x: { anyOf: [{ type: 'boolean' }, { type: 'array' }] } } }).x === true,
)

// --- containers -------------------------------------------------------------------
check('an array type is detected through anyOf', schemaAcceptsKind({ anyOf: [{ type: 'array' }] }, 'array', undefined))
check('a recursive union still finds its alternative', schemaAcceptsKind({ $ref: '#/d', anyOf: [{ type: 'string' }], type: undefined, allOf: [] } as never, 'string', { d: { $ref: '#/d' } }))

const nested = normalizeJsonStringsForSchema(
  { items: ['[1, 2]'] },
  { type: 'object', properties: { items: { type: 'array', items: { type: 'array' } } } },
) as { items: unknown[] }
check('nested JSON strings are parsed', Array.isArray(nested.items[0]), json(nested))

const untouched = { keep: '{"a": 1}' }
check(
  'a string field is not parsed',
  normalizeJsonStringsForSchema(untouched.keep, { type: 'string' }) === untouched.keep,
)
const sameObject = { a: 1 }
check(
  'no change returns the same object',
  normalizeJsonStringsForSchema(sameObject, { type: 'object', properties: { a: { type: 'number' } } }) === sameObject,
)

// --- whole args --------------------------------------------------------------------
const parameters = {
  type: 'object',
  properties: {
    count: { type: 'integer' },
    enabled: { type: 'boolean' },
    tags: { type: 'array', items: { type: 'string' } },
    config: { type: 'object', properties: { depth: { type: 'integer' } } },
    plain: { type: 'string' },
  },
}
const coerced = coerceToolArgs(
  {
    count: '3',
    enabled: 'false',
    tags: '["a","b"]',
    config: '{"depth":2}',
    plain: '42',
    unknown: 'true',
  },
  parameters,
)
check('integers coerce', coerced.count === 3)
check('booleans coerce', coerced.enabled === false)
check('JSON arrays coerce', Array.isArray(coerced.tags) && (coerced.tags as string[])[1] === 'b')
check('JSON objects parse with their native fields', (coerced.config as { depth: number }).depth === 2)
check('a string field keeps its number-looking value', coerced.plain === '42')
check('an unknown key is untouched', coerced.unknown === 'true')

const nestedScalar = coerceToolArgs({ config: '{"depth":"2"}' }, parameters)
check(
  'nested scalar strings stay conservative (as upstream)',
  (nestedScalar.config as { depth: unknown }).depth === '2',
)

const wrapped = coerceToolArgs({ tags: 'single' }, parameters)
check('a bare value is wrapped for an array schema', json(wrapped.tags) === json(['single']))

const kept = coerceToolArgs({ count: 'not a number' }, parameters)
check('an uncoercible value is kept', kept.count === 'not a number')

const noProps = coerceToolArgs({ a: '1' }, { type: 'object' })
check('a schema without properties leaves args alone', noProps.a === '1')

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
