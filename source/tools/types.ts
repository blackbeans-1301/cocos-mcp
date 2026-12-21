/**
 * Shared types for the MCP tool layer, plus the small argument helpers the tools
 * use. The registry uses hand-written JSON Schema. QuickJS is bundled separately.
 */
import type { Bridge } from '../bridge.js'

export interface JsonSchema {
  type: 'object'
  properties: Record<string, unknown>
  required?: string[]
  additionalProperties: false
}

export interface ToolContext {
  bridge: Bridge
  /** Per-client discovery preferences. Absent for stateless requests. */
  enabledGroups?: Set<string>
  fullResults?: boolean
  codeOnly?: boolean
  /** Prevent starting more steps of a workflow after its deadline. */
  checkDeadline?: () => void
}

export interface ToolDef {
  name: string
  description: string
  inputSchema: JsonSchema
  operation?: SceneOperation
  handler(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>
}

type Args = Record<string, unknown>
interface SceneOperation {
  method: string
  prepare(args: Args): Args
}

/** Both dispatch paths validate and normalize arguments with the same function. */
export const sceneOperation = (method: string, prepare: SceneOperation['prepare']): Pick<ToolDef, 'operation' | 'handler'> => ({
  operation: { method, prepare },
  handler: async (args, ctx) => {
    const result = await ctx.bridge.scene(method, [prepare(args)])
    if (method === 'setComponentProperties' && asObject(result)['ok'] === false) {
      throw new Error(String(asObject(result)['error']))
    }
    return result
  },
})

export const MODE = { type: 'string', enum: ['summary', 'full'] }
export const resultMode = (args: Args): Args => defined({ mode: optionalEnum(args, 'mode', ['summary', 'full']) })

export const projectionSchema = (fields: string[]) => ({
  fields: { type: 'array', items: { type: 'string', enum: fields }, minItems: 1, uniqueItems: true },
  countOnly: { type: 'boolean', description: 'Count every match, ignoring pagination.' },
})

export const projection = (args: Args, allowed: string[]) => {
  const fields = optionalArray(args, 'fields')
  if (fields && (!fields.length || new Set(fields).size !== fields.length ||
      fields.some(name => typeof name !== 'string' || !allowed.includes(name)))) {
    throw new ToolInputError(`Choose distinct fields from: ${allowed.join(', ')}.`)
  }
  return defined({ fields: fields as string[] | undefined, countOnly: optionalBoolean(args, 'countOnly') })
}

/**
 * Schema of a free-form JSON value. The explicit type list matters: some clients treat a property with no `type`
 * as a string and send `null` or `[1, 2]` as text.
 */
export const JSON_VALUE = {
  type: ['string', 'number', 'boolean', 'object', 'array', 'null'],
} as const

/** Bad tool input (missing field, wrong type) — mapped to JSON-RPC `-32602`. */
export class ToolInputError extends Error {}

export const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

export const requireString = (args: Record<string, unknown>, key: string): string => {
  const value = args[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ToolInputError(`"${key}" must be a non-empty string.`)
  }
  return value
}

export const optionalString = (args: Record<string, unknown>, key: string): string | undefined => {
  const value = args[key]
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new ToolInputError(`"${key}" must be a string.`)
  return value
}

export const optionalNumber = (args: Record<string, unknown>, key: string): number | undefined => {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ToolInputError(`"${key}" must be a finite number.`)
  }
  return value
}

export const optionalBoolean = (args: Record<string, unknown>, key: string): boolean | undefined => {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw new ToolInputError(`"${key}" must be a boolean.`)
  return value
}

/** Array output arg — returns `undefined` when absent so callers can keep defaults. */
export const optionalArray = (args: Record<string, unknown>, key: string): unknown[] | undefined => {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new ToolInputError(`"${key}" must be an array.`)
  return value
}

export const optionalObject = (args: Record<string, unknown>, key: string): Record<string, unknown> | undefined => {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new ToolInputError(`"${key}" must be an object.`)
  return value as Record<string, unknown>
}

/** Optional-enum guard; throws a readable error listing the allowed values. */
export const optionalEnum = <T extends string>(
  args: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
): T | undefined => {
  const value = args[key]
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new ToolInputError(`"${key}" must be one of: ${allowed.join(', ')}.`)
  }
  return value as T
}

/** Merge only the defined keys — `exactOptionalPropertyTypes` forbids explicit `undefined`. */
export const defined = <T extends Record<string, unknown>>(input: T): Partial<T> => {
  const out: Partial<T> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) (out as Record<string, unknown>)[key] = value
  }
  return out
}
