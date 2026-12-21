/**
 * Component tools — call the scene script. A component is addressed by its node
 * (`uuid`/`path`) plus its class name (`type`); `index` picks among several
 * components of the same class on one node.
 */
import type { ToolDef, ToolContext } from './types.js'
import { defined, JSON_VALUE, MODE, resultMode, sceneOperation, optionalArray, optionalNumber, optionalString, requireString, ToolInputError } from './types.js'

const ref = (args: Record<string, unknown>): Record<string, unknown> =>
  defined({
    uuid: optionalString(args, 'uuid'),
    path: optionalString(args, 'path'),
    type: optionalString(args, 'type'),
    index: optionalNumber(args, 'index'),
  })

const call = (ctx: ToolContext, method: string, arg: Record<string, unknown>): Promise<unknown> =>
  ctx.bridge.scene(method, [arg])

const TARGET = {
  uuid: { type: 'string' },
  path: { type: 'string' },
  type: { type: 'string', description: 'Class, e.g. cc.Sprite.' },
  index: { type: 'number', default: 0 },
} as const

const PROPERTY = { type: 'string', description: 'Name or path like skins.1.skinName.' } as const

type Json = Record<string, unknown>
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** An editor dump entry (`{name, value, type, ...}`) — what each field of a nested `@ccclass` value is made of. */
const isDumpEntry = (value: unknown): value is Json => isJson(value) && 'value' in value && 'type' in value

/** One value from the editor's component dump, in the same JSON shape component_set_property accepts. */
const dumpValue = (entry: Json): unknown => {
  const value = entry['value']
  const extendsList = Array.isArray(entry['extends']) ? (entry['extends'] as string[]) : []
  if (isJson(value) && typeof value['uuid'] === 'string') {
    // An empty reference slot: null is what component_set_property takes to clear it.
    if (value['uuid'] === '' && (entry['type'] === 'cc.Node' || extendsList.includes('cc.Asset') || extendsList.includes('cc.Component'))) return null
    if (entry['type'] === 'cc.Node') return { $node: value['uuid'] }
    if (extendsList.includes('cc.Asset')) return { $asset: value['uuid'] }
    if (extendsList.includes('cc.Component')) return { $component: { node: value['uuid'], type: entry['type'] } }
  }
  // A nested `@ccclass` object: every field is itself a dump entry.
  if (isJson(value) && Object.keys(value).length > 0 && Object.values(value).every(isDumpEntry)) {
    return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, dumpProperty(name, inner as Json)['value']]))
  }
  return value ?? null
}

/** Flatten one property of the editor's `query-component` dump (arrays hold one such entry per element). */
export const dumpProperty = (name: string, entry: Json): Json => {
  const isArray = entry['isArray'] === true && Array.isArray(entry['value'])
  const enumList = Array.isArray(entry['enumList']) ? (entry['enumList'] as Json[]) : []
  return {
    name,
    type: entry['type'],
    // Array elements carry their own `value`/`type` but not `extends`; they inherit it from the property.
    value: isArray
      ? (entry['value'] as unknown[]).map((element) => dumpValue({ type: entry['type'], extends: entry['extends'], ...(isJson(element) ? element : { value: element }) }))
      : dumpValue(entry),
    ...(isArray ? { array: true } : {}),
    ...(entry['readonly'] === true ? { readonly: true } : {}),
    ...(enumList.length ? { enum: enumList.slice(0, 40).map((item) => ({ name: item['name'], value: item['value'] })) } : {}),
    ...(typeof entry['tooltip'] === 'string' && entry['tooltip'] ? { tooltip: entry['tooltip'] } : {}),
  }
}

/** Filter the inspector dump before expanding arrays or reading any property values. */
const inspect = async (args: Json, ctx: ToolContext) => {
  const type = requireString(args, 'type')
  const node = (await call(ctx, 'getNode', defined({ uuid: optionalString(args, 'uuid'), path: optionalString(args, 'path') }))) as { uuid: string; path: string }
  const dump = (await ctx.bridge.request('scene', 'query-node', node.uuid)) as { __comps__?: Json[] } | null
  const index = optionalNumber(args, 'index') ?? 0
  const chosen = dump?.__comps__?.filter(comp => comp.type === type)[index]
  if (!chosen) throw new Error(`Node "${node.path}" has no component of type "${type}"${index ? ` at index ${index}` : ''}.`)
  const data = chosen.value as Record<string, Json> | undefined
  const component = (await ctx.bridge.request('scene', 'query-component', data?.uuid?.value)) as { value?: Record<string, Json> } | null
  if (!component?.value) throw new Error(`Cannot inspect "${type}" on "${node.path}".`)
  const fields = Object.entries(component.value).filter(([name, entry]) =>
    isJson(entry) && (args.all === true || (entry.visible !== false && !name.startsWith('_'))))
  return { node: node.path, type, index, enabled: data?.enabled?.value ?? true, fields }
}

const inspectorNames = new Map([['Number', 'number'], ['Float', 'number'], ['Integer', 'number'], ['Boolean', 'boolean'], ['String', 'string']])
const inspectorType = (entry: Json): string => {
  const raw = String(entry.type ?? 'unknown')
  const values = Array.isArray(entry.enumList) ? entry.enumList.filter(isJson).map(item => item.value)
    .filter(value => typeof value === 'number' || typeof value === 'string') : []
  const type = values.length && values.length <= 40 ? values.map(value => JSON.stringify(value)).join(' | ')
    : inspectorNames.get(raw) ?? (raw === 'Enum' ? 'number' : /^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(raw) ? raw : 'unknown')
  return entry.isArray ? `Array<${type}>` : type
}

const inspectSchema = {
  type: 'object' as const,
  properties: { ...TARGET, all: { type: 'boolean', description: 'Include hidden/internal fields.' } },
  required: ['type'],
  additionalProperties: false as const,
}

export const componentTools: ToolDef[] = [
  {
    name: 'component_schema',
    description: 'Get TypeScript properties of one attached component, including enums and readonly flags, without values.',
    inputSchema: inspectSchema,
    handler: async (args, ctx) => {
      const { type, fields } = await inspect(args, ctx)
      const members = fields.map(([name, field]) =>
        `${field.readonly ? 'readonly ' : ''}${JSON.stringify(name)}: ${inspectorType(field)}`)
      return { type, definition: `type Properties = { ${members.join(', ')} }` }
    },
  },
  {
    name: 'component_dump',
    description:
      'Inspect component properties, types, values, enum choices and read-only flags.',
    inputSchema: inspectSchema,
    handler: async (args, ctx) => {
      const { fields, ...target } = await inspect(args, ctx)
      return { ...target, properties: fields.map(([name, entry]) => dumpProperty(name, entry)) }
    },
  },
  {
    name: 'component_list',
    description: 'List the components on a node (class name + enabled).',
    inputSchema: {
      type: 'object',
      properties: { uuid: TARGET.uuid, path: TARGET.path },
      additionalProperties: false,
    },
    ...sceneOperation('listComponents', (args) => defined({ uuid: optionalString(args, 'uuid'), path: optionalString(args, 'path') })),
  },
  {
    name: 'component_add',
    description: 'Add a component to a node by class name. If the node already has that class the reply says `alreadyPresent` instead of failing.',
    inputSchema: {
      type: 'object',
      properties: { uuid: TARGET.uuid, path: TARGET.path, type: TARGET.type, mode: MODE },
      required: ['type'],
      additionalProperties: false,
    },
    handler: (args, ctx) =>
      call(ctx, 'addComponent', defined({ ...resultMode(args), uuid: optionalString(args, 'uuid'), path: optionalString(args, 'path'), type: requireString(args, 'type') })),
  },
  {
    name: 'component_remove',
    description: 'Remove a component from a node.',
    inputSchema: {
      type: 'object',
      properties: { ...TARGET, mode: MODE },
      required: ['type'],
      additionalProperties: false,
    },
    handler: (args, ctx) => call(ctx, 'removeComponent', { ...resultMode(args), ...ref(args), type: requireString(args, 'type') }),
  },
  {
    name: 'component_get_property',
    description: 'Read one component property.',
    inputSchema: {
      type: 'object',
      properties: { ...TARGET, property: PROPERTY },
      required: ['type', 'property'],
      additionalProperties: false,
    },
    ...sceneOperation('getComponentProperty', (args) => ({ ...ref(args), type: requireString(args, 'type'), property: requireString(args, 'property') })),
  },
  {
    name: 'component_set_properties',
    description:
      'Set multiple properties in one undo step. Stops on error and reports applied names.',
    inputSchema: {
      type: 'object',
      properties: { ...TARGET, properties: { type: 'object', description: 'Map of property name to value.' } },
      required: ['type', 'properties'],
      additionalProperties: false,
    },
    ...sceneOperation('setComponentProperties', (args) => {
      const properties = args['properties']
      if (!isJson(properties) || Object.keys(properties).length === 0) throw new ToolInputError('"properties" must be a non-empty object.')
      return { ...ref(args), type: requireString(args, 'type'), properties }
    }),
  },
  {
    name: 'component_set_property',
    description:
      'Set one property of a component. Engine value types are built from JSON: Vec3/Vec2/Quat from [x,y,z]/… or {x,y,z}; Color from "#rrggbb" or [r,g,b,a]; Size from [w,h]. Object references: {\"$asset\": uuid|db://url} (sub-assets like a SpriteFrame are \"<imageUuid>@f9941\"), {\"$node\": uuid|path}, {\"$component\": {\"node\": uuid|path, \"type\": \"cc.Sprite\"}} — also inside arrays and nested objects; null clears a reference. Custom @ccclass values (and arrays of them) are built with their declared class; fields left out keep their current values. `property` may be a dotted path, e.g. "skins.1.skinName" or "skins.1" (one array element).',
    inputSchema: {
      type: 'object',
      properties: { ...TARGET, property: PROPERTY, value: JSON_VALUE, mode: MODE },
      required: ['type', 'property', 'value'],
      additionalProperties: false,
    },
    ...sceneOperation('setComponentProperty', (args) => {
      if (!('value' in args)) throw new ToolInputError('Provide "value".')
      return { ...ref(args), ...resultMode(args), type: requireString(args, 'type'), property: requireString(args, 'property'), value: args['value'] }
    }),
  },
  {
    name: 'component_call_method',
    description: 'Call a method on a component with JSON arguments.',
    inputSchema: {
      type: 'object',
      properties: { ...TARGET, method: { type: 'string' }, args: { type: 'array', items: {} } },
      required: ['type', 'method'],
      additionalProperties: false,
    },
    handler: (args, ctx) =>
      call(ctx, 'callComponentMethod', {
        ...ref(args),
        method: requireString(args, 'method'),
        args: optionalArray(args, 'args') ?? [],
      }),
  },
  {
    name: 'component_types',
    description: 'List the component class names available in the running engine.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: (_args, ctx) => call(ctx, 'listComponentTypes', {}),
  },
]
