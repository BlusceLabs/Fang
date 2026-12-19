/**
 * Argument-name checks for tool calls.
 *
 * A call that omits a required argument is refused before the handler runs,
 * naming the field. A call that carries a name the schema does not declare
 * still reaches the handler, and its result says which names were not
 * parameters. Open or union-shaped schemas are not judged: their
 * `properties` list is not a promise about what the handler accepts. A
 * schema that closes the object itself (`additionalProperties: false`) is
 * such a promise, so an undeclared name there is refused before the call.
 *
 * Ported from NousResearch/hermes-agent (tools/arg_validation.py).
 */

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Root keywords under which `properties`/`required` no longer enumerate the arguments. */
const OPEN_ROOT_KEYWORDS = ['anyOf', 'oneOf', 'allOf', '$ref', 'patternProperties'] as const

export type ArgCheckOptions = {
  /** The tool's name, used in messages. */
  toolName: string
  /**
   * True for Fang's own tools, whose schema enumerates their arguments. False
   * (the default) for third-party schemas from MCP servers or plugins.
   */
  builtin?: boolean
  /** Extra argument names the handler accepts though the schema doesn't declare them. */
  compatArgs?: readonly string[]
  /** Argument names the handler validates itself, so they aren't required here. */
  selfCheckedArgs?: readonly string[]
  /**
   * The schema actually served to the model when it differs from the
   * registered one. `null` means it could not be read, so no checks run.
   */
  servedSchema?: JsonObject | null
}

export type ArgCheckResult = {
  /** An error result to return instead of running the handler. */
  refusal?: string
  /** Argument names the schema does not declare. */
  unknown: string[]
  /** The declared argument names, for messages. */
  valid: string
}

/** The parameters when they enumerate a built-in tool's arguments, else undefined. */
function closedParameters(
  parameters: JsonObject,
  options: ArgCheckOptions,
): JsonObject | undefined {
  if (!options.builtin) return undefined
  const properties = parameters.properties
  if (!isObject(properties) || Object.keys(properties).length === 0) return undefined
  if (parameters.additionalProperties) return undefined
  if (OPEN_ROOT_KEYWORDS.some(key => key in parameters)) return undefined
  return parameters
}

/**
 * `parameters` as the model was served them: the served schema decides
 * `required`, and a name declared by either side counts as a parameter.
 */
function servedParameters(
  parameters: JsonObject,
  options: ArgCheckOptions,
): JsonObject | undefined {
  const served = options.servedSchema
  if (served === undefined) return parameters
  if (served === null || !isObject(served)) return undefined
  return {
    ...served,
    properties: {
      ...(isObject(parameters.properties) ? parameters.properties : {}),
      ...(isObject(served.properties) ? served.properties : {}),
    },
  }
}

function missingAndUnknown(
  parameters: JsonObject,
  args: Record<string, unknown>,
  options: ArgCheckOptions,
): { missing: string[]; unknown: string[] } {
  const properties = isObject(parameters.properties) ? parameters.properties : {}
  const compatArgs = options.compatArgs ?? []
  const selfChecked = options.selfCheckedArgs ?? []
  const unknown = Object.keys(args).filter(
    key => !(key in properties) && !compatArgs.includes(key),
  )
  // A compat argument marks a call shape the schema doesn't describe; the
  // handler owns it.
  if (Object.keys(args).some(key => compatArgs.includes(key))) {
    return { missing: [], unknown }
  }
  const required = Array.isArray(parameters.required) ? parameters.required : []
  const missing = required.filter(
    (key): key is string =>
      typeof key === 'string' && !(key in args) && !selfChecked.includes(key),
  )
  return { missing, unknown }
}

/** `key`, followed by its allowed values when the schema enumerates them. */
function withChoices(key: string, properties: JsonObject): string {
  const spec = properties[key]
  const choices = isObject(spec) ? spec.enum : undefined
  return Array.isArray(choices) && choices.length > 0
    ? `${key} (one of: ${choices.join(', ')})`
    : key
}

/**
 * Refusal for names a third-party schema that closes the object
 * (`additionalProperties: false`) does not declare. MCP servers backed by
 * zod/pydantic advertise that form yet strip unknown keys at parse time, so a
 * wrapped or misspelled call came back as a default success and the model
 * kept the shape all session. Built-in tools keep the warn-and-run contract.
 */
function closedSchemaRefusal(
  parameters: JsonObject,
  args: unknown,
  options: ArgCheckOptions,
): string | undefined {
  if (options.builtin || !isObject(args)) return undefined
  const properties = parameters.properties ?? {}
  if (!isObject(properties)) return undefined
  if (
    parameters.additionalProperties !== false ||
    OPEN_ROOT_KEYWORDS.some(key => key in parameters)
  ) {
    return undefined
  }
  let known = properties
  let unknown = Object.keys(args).filter(key => !(key in known))
  if (unknown.length > 0 && options.servedSchema !== undefined) {
    // A name the served schema adds was offered to the model: never refuse it.
    const served = servedParameters(parameters, options)
    if (
      served === undefined ||
      (served.additionalProperties ?? false) !== false ||
      OPEN_ROOT_KEYWORDS.some(key => key in served)
    ) {
      return undefined
    }
    known = isObject(served.properties) ? served.properties : {}
    unknown = unknown.filter(key => !(key in known))
  }
  if (unknown.length === 0) return undefined
  const valid = Object.keys(known).join(', ') || 'none'
  const unwrap = unknown.includes('arguments')
    ? ' Do not wrap the arguments in an "arguments" field (that shape is only for tool_call); pass each one at the top level.'
    : ''
  return `${unknown.join(', ')}: not a parameter of ${options.toolName}. The tool was NOT invoked. Valid parameters: ${valid}.${unwrap}`
}

/**
 * `(refusal, unknown, valid)` for one call: `refusal` is the error result to
 * return instead of running the handler, `unknown` the argument names the
 * schema doesn't declare, `valid` the declared ones.
 */
export function checkToolArgs(
  parameters: JsonObject | undefined,
  args: unknown,
  options: ArgCheckOptions,
): ArgCheckResult {
  if (parameters === undefined) return { unknown: [], valid: '' }

  const closed = closedSchemaRefusal(parameters, args, options)
  if (closed !== undefined) return { refusal: closed, unknown: [], valid: '' }

  const params = closedParameters(parameters, options)
  if (params === undefined || !isObject(args)) return { unknown: [], valid: '' }

  let { missing, unknown } = missingAndUnknown(params, args, options)
  // The registered schema settles the common case; only a finding pays for
  // reading the served one.
  if ((missing.length > 0 || unknown.length > 0) && options.servedSchema !== undefined) {
    const served = servedParameters(params, options)
    if (served === undefined) return { unknown: [], valid: '' }
    ;({ missing, unknown } = missingAndUnknown(served, args, options))
    params.properties = served.properties
  }

  const properties = isObject(params.properties) ? params.properties : {}
  const valid = Object.keys(properties).join(', ')
  if (missing.length > 0) {
    return {
      refusal:
        `${options.toolName} is missing required argument(s): ` +
        `${missing.map(key => withChoices(key, properties)).join(', ')}. ` +
        `The tool was NOT invoked. Valid parameters: ${valid}.`,
      unknown: [],
      valid,
    }
  }
  return { unknown, valid }
}

/**
 * Name `unknown` in the `_warning` of a JSON-object result; any other result
 * is returned unchanged.
 */
export function flagUnknownArgs(
  result: string,
  toolName: string,
  unknown: readonly string[],
  valid: string,
): string {
  if (unknown.length === 0) return result
  let payload: unknown
  try {
    payload = JSON.parse(result)
  } catch {
    return result
  }
  if (!isObject(payload)) return result
  const warning = `${unknown.join(', ')}: not a parameter of ${toolName} and was probably ignored. Valid parameters: ${valid}.`
  const previous = payload._warning
  if (previous !== undefined) {
    // A structured warning is the tool's own; a repeat means the call was
    // checked twice, so don't duplicate it.
    if (typeof previous !== 'string' || previous.includes(warning)) return result
  }
  payload._warning = previous ? `${previous as string}\n${warning}` : warning
  return JSON.stringify(payload)
}
