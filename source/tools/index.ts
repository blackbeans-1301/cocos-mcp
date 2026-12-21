/**
 * Tool registry — the single list the MCP server advertises and dispatches to.
 */
import type { ToolContext, ToolDef } from './types.js'
import { isSceneRead } from '../bridge.js'
import { MODE, ToolInputError, asObject, optionalArray, optionalBoolean, optionalEnum } from './types.js'
import { editorTools } from './editor-tools.js'
import { sceneTools } from './scene-tools.js'
import { nodeTools } from './node-tools.js'
import { componentTools } from './component-tools.js'
import { prefabTools } from './prefab-tools.js'
import { assetTools } from './asset-tools.js'
import { scriptTools } from './script-tools.js'
import { buildTools } from './build-tools.js'
import { diagnosticsTools } from './diagnostics-tools.js'
import { codeAccessible, makeCodeTools } from './code-mode.js'

export { ToolInputError } from './types.js'
export type { ToolContext, ToolDef, JsonSchema } from './types.js'

const MAX_BATCH = 50

type Entry = { tool: string; ok: boolean; result?: unknown; error?: string }

// A single-key {"$ref":"0.uuid"} selects a field of an earlier successful result.
const hasRef = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(hasRef)
  const entries = Object.entries(value)
  return (entries.length === 1 && entries[0]?.[0] === '$ref') || entries.some(([, v]) => hasRef(v))
}

// Cap the aggregate expansion of repeated references. Never evaluate references in tool results.
const resolveRefs = (value: unknown, results: Entry[], budget: { remaining: number }): unknown => {
  if (Array.isArray(value)) return value.map(v => resolveRefs(v, results, budget))
  if (!value || typeof value !== 'object') return value
  const entries = Object.entries(value)
  if (entries.length === 1 && entries[0]?.[0] === '$ref') {
    const ref = entries[0][1]
    if (typeof ref !== 'string' || !/^(0|[1-9]\d*)(\.[^.]+)*$/.test(ref)) throw new ToolInputError('Expected a result reference like 0.uuid.')
    const [index, ...path] = ref.split('.')
    const entry = results[Number(index)]
    if (!entry?.ok) throw new ToolInputError(`Missing or failed earlier call: ${index}`)
    let selected = entry.result
    for (const key of path) {
      if (!selected || typeof selected !== 'object' || !Object.prototype.hasOwnProperty.call(selected, key) ||
          ['__proto__', 'prototype', 'constructor'].includes(key)) throw new ToolInputError(`Unknown result field: ${ref}`)
      selected = (selected as Record<string, unknown>)[key]
    }
    if (selected === undefined) throw new ToolInputError(`Missing result: ${ref}`)
    const json = JSON.stringify(selected)
    budget.remaining -= Buffer.byteLength(json)
    if (budget.remaining < 0) throw new ToolInputError('Batch references exceed 1 MiB.')
    return JSON.parse(json)
  }
  return Object.fromEntries(entries.map(([k, v]) => [k, resolveRefs(v, results, budget)]))
}

const toolArgs = (tool: ToolDef | undefined, args: unknown, ctx: ToolContext) => {
  const input = asObject(args)
  return ctx.fullResults && tool?.inputSchema.properties['mode'] === MODE && input['mode'] === undefined
    ? { ...input, mode: 'full' } : input
}

/** Only combine calls that can run in the scene process without changing undo semantics. */
const runCalls = async (calls: unknown[], ctx: ToolContext, stopOnError: boolean, summary: boolean, groupUndo: boolean): Promise<Entry[]> => {
  const steps = calls.map((raw) => {
    const call = asObject(raw)
    const tool = typeof call['tool'] === 'string' ? call['tool'] : ''
    const def = findTool(tool, ctx)
    return { tool, args: toolArgs(def, call['args'], ctx), operation: def?.operation }
  })
  const references = steps.some(step => hasRef(step.args))
  if (references && groupUndo) throw new ToolInputError('Batch result references require separate undo steps.')
  const canCombine = !references && steps.every(({ operation }) => operation && (groupUndo || isSceneRead(operation.method)))
  if (groupUndo && !canCombine) {
    throw new ToolInputError('groupUndo supports node_get/tree/find, component_list/get_property, node_set_transform and component_set_property/properties only.')
  }
  if (canCombine && (steps.length > 1 || groupUndo)) {
    // Prepare everything before crossing IPC. Never retry after dispatch, as a response may be lost after edits.
    const commands = steps.map(({ operation, args }) => {
      try {
        return { method: operation!.method, options: operation!.prepare(args) }
      } catch (err) {
        return { method: operation!.method, options: {}, error: err instanceof Error ? err.message : String(err) }
      }
    })
    const items = await ctx.bridge.scene('runBatch', [{ commands, stopOnError, summary }]) as Omit<Entry, 'tool'>[]
    return items.map((item, i) => ({ tool: steps[i]!.tool, ...item }))
  }
  const results: Entry[] = []
  const budget = { remaining: 1024 * 1024 }
  for (const { tool, args } of steps) {
    ctx.checkDeadline?.()
    try {
      if (tool === 'batch') throw new ToolInputError('batch cannot be nested.')
      if (tool === 'manage_tools' || tool === 'execute_code') throw new ToolInputError(`Call ${tool} outside batch.`)
      const outcome = await callTool(tool, references ? resolveRefs(args, results, budget) : args, ctx)
      results.push('toolError' in outcome ? { tool, ok: false, error: outcome.toolError } : { tool, ok: true, result: outcome.result })
    } catch (err) {
      results.push({ tool, ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    if (stopOnError && !results[results.length - 1]!.ok) break
  }
  return results
}

const batchTool: ToolDef = {
  name: 'batch',
  description: `Run up to ${MAX_BATCH} calls in order. Use summary for writes when no return values are needed. Each edit has its own undo unless grouped.`,
  inputSchema: {
    type: 'object',
    properties: {
      calls: {
        type: 'array',
        description: 'Ordered calls. Use {"$ref":"0.uuid"} for a prior result field with groupUndo off.',
        items: {
          type: 'object',
          properties: { tool: { type: 'string', description: 'Tool name.' }, args: { type: 'object', description: 'Tool arguments.' } },
          required: ['tool'],
          additionalProperties: false,
        },
      },
      stopOnError: { type: 'boolean', description: 'Stop at the first failing call (default true).' },
      responseMode: { type: 'string', enum: ['full', 'summary'], description: 'All results (default) or counts plus indexed errors.' },
      groupUndo: { type: 'boolean', description: 'One scene execution and undo for node_set_transform and component property writes. Supports node and component reads.' },
    },
    required: ['calls'],
    additionalProperties: false,
  },
  handler: async (args, ctx) => {
    const calls = optionalArray(args, 'calls')
    if (!calls || calls.length === 0) throw new ToolInputError('"calls" must be a non-empty array.')
    if (calls.length > MAX_BATCH) throw new ToolInputError(`At most ${MAX_BATCH} calls per batch.`)
    const summary = optionalEnum(args, 'responseMode', ['full', 'summary']) === 'summary'
    const stop = optionalBoolean(args, 'stopOnError') ?? true
    const results = await runCalls(calls, ctx, stop, summary, optionalBoolean(args, 'groupUndo') ?? false)
    const errors = results.flatMap((entry, index) => entry.ok ? [] : [{ index, ...entry }])
    const failed = errors.length
    const counts = { ok: !failed, completed: results.length - failed, failed, remaining: calls.length - results.length }
    if (summary && !failed) return counts
    return { ...counts, results: summary ? errors : results }
  },
}

const code = makeCodeTools(
  ctx => enabledTools(ctx).filter(t => !ctx.codeOnly || codeAccessible(t)),
  (name, args, ctx) => callTool(name, args, ctx),
)

const groups = {
  code,
  editor: editorTools, scene: sceneTools, node: nodeTools, component: componentTools,
  prefab: prefabTools, asset: assetTools, script: [...scriptTools, ...diagnosticsTools], build: buildTools,
}
const groupNames = Object.keys(groups)
const manageTools: ToolDef = {
  name: 'manage_tools',
  description: 'List groups, set visible groups for this session or reset to all. Refresh tools/list after changes.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'set', 'reset'] },
      groups: { type: 'array', items: { type: 'string', enum: groupNames } },
    },
    additionalProperties: false,
  },
  handler: async (args, ctx) => {
    const action = optionalEnum(args, 'action', ['list', 'set', 'reset']) ?? 'list'
    const enabled = ctx.enabledGroups
    if (action !== 'list') {
      if (!enabled) throw new ToolInputError('Group changes require an initialized MCP session.')
      const names = action === 'reset' ? groupNames : optionalArray(args, 'groups')
      if (!names || !names.every((name) => typeof name === 'string' && groupNames.includes(name))) {
        throw new ToolInputError(`Provide groups from: ${groupNames.join(', ')}.`)
      }
      enabled.clear()
      for (const name of names) enabled.add(name as string)
    }
    return { enabled: [...(enabled ?? groupNames)], available: groupNames, toolCount: visibleTools(ctx).length }
  },
}

const core = [batchTool, manageTools]
export const TOOLS: ToolDef[] = [...Object.values(groups).flat(), ...core]
const enabledTools = ({ enabledGroups }: ToolContext): ToolDef[] =>
  enabledGroups ? [...Object.entries(groups).flatMap(([name, tools]) => enabledGroups.has(name) ? tools : []), ...core] : TOOLS
export const visibleTools = (ctx: ToolContext): ToolDef[] =>
  ctx.codeOnly ? [...code, manageTools] : enabledTools(ctx)

export const createToolSession = (ctx: ToolContext, query: URLSearchParams): ToolContext => {
  const selected = query.get('groups')?.split(',') ?? ctx.enabledGroups ?? groupNames
  for (const name of selected) {
    if (!groupNames.includes(name)) throw new ToolInputError(`Unknown tool group "${name}".`)
  }
  const profile = query.get('profile')
  if (profile && profile !== 'code' && profile !== 'default') throw new ToolInputError('Expected profile=code or default.')
  return { ...ctx, enabledGroups: new Set(selected), fullResults: query.get('mode') === 'full' || !!ctx.fullResults, codeOnly: profile === 'code' }
}

// Duplicate names would make tools/list ambiguous and the bug hard to see; fail loud at load.
{
  const seen = new Set<string>()
  for (const tool of TOOLS) {
    if (seen.has(tool.name)) throw new Error(`Duplicate MCP tool name: ${tool.name}`)
    seen.add(tool.name)
  }
}

const groupFor = new Map(Object.entries(groups).flatMap(([group, tools]) => tools.map(tool => [tool.name, group] as const)))
export const findTool = (name: string, ctx?: ToolContext): ToolDef | undefined => {
  const group = groupFor.get(name)
  if (group && ctx?.enabledGroups && !ctx.enabledGroups.has(group) && !(ctx.codeOnly && group === 'code')) return undefined
  return TOOLS.find((tool) => tool.name === name)
}

/**
 * Run a tool. Bad input (`ToolInputError`) is thrown so the protocol layer can
 * answer `-32602`; a tool that fails while running (editor error, bad editor
 * build) is returned as `toolError` so it becomes a tool result with
 * `isError: true` — the MCP convention for business errors.
 */
export const callTool = async (
  name: string,
  args: unknown,
  ctx: ToolContext,
): Promise<{ result: unknown } | { toolError: string }> => {
  const tool = findTool(name, ctx)
  if (!tool) throw new ToolInputError(`Unknown tool: ${name}`)
  try {
    return { result: await tool.handler(toolArgs(tool, args, ctx), ctx) }
  } catch (err) {
    if (err instanceof ToolInputError) throw err
    return { toolError: err instanceof Error ? err.message : String(err) }
  }
}
