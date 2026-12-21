"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.nodeTools = void 0;
const types_js_1 = require("./types.js");
const types_js_2 = require("./types.js");
const VEC3 = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const ref = (args) => (0, types_js_2.defined)({ uuid: (0, types_js_2.optionalString)(args, 'uuid'), path: (0, types_js_2.optionalString)(args, 'path') });
const call = (ctx, method, arg) => ctx.bridge.scene(method, [arg]);
const REF_PROPS = {
    uuid: { type: 'string' },
    path: { type: 'string' },
};
const NODE_FIELDS = ['uuid', 'name', 'path', 'childCount', 'components', 'active', 'activeInHierarchy', 'layer', 'position', 'rotation', 'scale'];
const PAGE = {
    ...(0, types_js_1.projectionSchema)(NODE_FIELDS),
    mode: types_js_2.MODE,
    maxNodes: { type: 'integer', minimum: 1, maximum: 500, description: 'Page size, default 50.' },
    cursor: { type: 'integer', minimum: 0, description: 'Pass nextCursor to continue.' },
    includeTransform: { type: 'boolean', description: 'Defaults on in full mode.' },
    includeComponents: { type: 'boolean', default: true },
};
const page = (args) => {
    const maxNodes = (0, types_js_2.optionalNumber)(args, 'maxNodes');
    const cursor = (0, types_js_2.optionalNumber)(args, 'cursor');
    const maxDepth = (0, types_js_2.optionalNumber)(args, 'maxDepth');
    if (maxNodes !== undefined && (!Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 500))
        throw new types_js_2.ToolInputError('"maxNodes" must be an integer from 1 to 500.');
    for (const [name, n] of Object.entries({ cursor, maxDepth })) {
        if (n !== undefined && (!Number.isSafeInteger(n) || n < 0))
            throw new types_js_2.ToolInputError(`"${name}" must be a nonnegative integer.`);
    }
    return (0, types_js_2.defined)({
        ...(0, types_js_2.resultMode)(args), ...(0, types_js_1.projection)(args, NODE_FIELDS), maxNodes, cursor, maxDepth,
        includeTransform: (0, types_js_2.optionalBoolean)(args, 'includeTransform'),
        includeComponents: (0, types_js_2.optionalBoolean)(args, 'includeComponents'),
    });
};
exports.nodeTools = [
    {
        name: 'node_tree',
        description: 'Read a subtree by uuid or scene-relative path. Returns {nodes,hasMore,nextCursor?} or a nested tree in unpaged full mode.',
        inputSchema: {
            type: 'object',
            properties: {
                ...REF_PROPS,
                ...PAGE,
                maxDepth: { type: 'integer', minimum: 0, description: 'Levels below root (default 1, full 6).' },
            },
            additionalProperties: false,
        },
        ...(0, types_js_2.sceneOperation)('nodeTree', (args) => ({ ...ref(args), ...page(args) })),
    },
    {
        name: 'node_get',
        description: 'Inspect one node by uuid or scene-relative path, including transform and components.',
        inputSchema: { type: 'object', properties: { ...REF_PROPS }, additionalProperties: false },
        ...(0, types_js_2.sceneOperation)('getNode', ref),
    },
    {
        name: 'node_find',
        description: 'Search a subtree by name substring or component. Returns {nodes,hasMore,nextCursor?}. Full mode without paging returns the legacy array.',
        inputSchema: {
            type: 'object',
            properties: {
                ...REF_PROPS,
                ...PAGE,
                maxDepth: { type: 'integer', minimum: 0, description: 'Search depth (default unlimited).' },
                name: { type: 'string' },
                component: { type: 'string', description: 'Component class name, e.g. cc.Sprite.' },
            },
            additionalProperties: false,
        },
        ...(0, types_js_2.sceneOperation)('findNodes', (args) => (0, types_js_2.defined)({ ...ref(args), ...page(args), name: (0, types_js_2.optionalString)(args, 'name'), component: (0, types_js_2.optionalString)(args, 'component') })),
    },
    {
        name: 'node_create',
        description: 'Create a child (default parent is scene root). Returns uuid and path.',
        inputSchema: {
            type: 'object',
            properties: {
                mode: types_js_2.MODE,
                name: { type: 'string' },
                parentUuid: { type: 'string' },
                parentPath: { type: 'string' },
                position: VEC3,
                rotation: { ...VEC3, description: '[x, y, z] euler angles in degrees' },
                scale: VEC3,
                components: { type: 'array', items: { type: 'string' }, description: 'Component classes.' },
                layer: { type: 'number', description: "Layer bitmask (default: the parent's layer, e.g. UI_2D under a Canvas)." },
            },
            additionalProperties: false,
        },
        handler: (args, ctx) => call(ctx, 'createNode', (0, types_js_2.defined)({
            ...(0, types_js_2.resultMode)(args),
            name: (0, types_js_2.optionalString)(args, 'name'),
            parentUuid: (0, types_js_2.optionalString)(args, 'parentUuid'),
            parentPath: (0, types_js_2.optionalString)(args, 'parentPath'),
            position: (0, types_js_2.optionalArray)(args, 'position'),
            rotation: (0, types_js_2.optionalArray)(args, 'rotation'),
            scale: (0, types_js_2.optionalArray)(args, 'scale'),
            components: (0, types_js_2.optionalArray)(args, 'components'),
            layer: (0, types_js_2.optionalNumber)(args, 'layer'),
        })),
    },
    {
        name: 'node_delete',
        description: 'Delete a node (the scene root cannot be deleted).',
        inputSchema: { type: 'object', properties: { ...REF_PROPS }, additionalProperties: false },
        handler: (args, ctx) => call(ctx, 'deleteNode', ref(args)),
    },
    {
        name: 'node_duplicate',
        description: 'Duplicate a node (clone kept at the same parent).',
        inputSchema: {
            type: 'object',
            properties: { ...REF_PROPS, mode: types_js_2.MODE, name: { type: 'string', description: 'Name for the clone.' } },
            additionalProperties: false,
        },
        handler: (args, ctx) => call(ctx, 'duplicateNode', (0, types_js_2.defined)({ ...ref(args), ...(0, types_js_2.resultMode)(args), name: (0, types_js_2.optionalString)(args, 'name') })),
    },
    {
        name: 'node_rename',
        description: 'Rename a node.',
        inputSchema: {
            type: 'object',
            properties: { ...REF_PROPS, mode: types_js_2.MODE, name: { type: 'string', description: 'New name.' } },
            required: ['name'],
            additionalProperties: false,
        },
        handler: (args, ctx) => call(ctx, 'renameNode', { ...ref(args), ...(0, types_js_2.resultMode)(args), name: (0, types_js_2.requireString)(args, 'name') }),
    },
    {
        name: 'node_set_transform',
        description: 'Set a node position/rotation(euler, deg)/scale, active state or layer.',
        inputSchema: {
            type: 'object',
            properties: {
                ...REF_PROPS,
                mode: types_js_2.MODE,
                position: VEC3,
                rotation: { ...VEC3, description: '[x, y, z] euler angles in degrees' },
                scale: VEC3,
                active: { type: 'boolean' },
                layer: { type: 'number' },
            },
            additionalProperties: false,
        },
        ...(0, types_js_2.sceneOperation)('setNodeTransform', (args) => (0, types_js_2.defined)({
            ...ref(args), ...(0, types_js_2.resultMode)(args),
            position: (0, types_js_2.optionalArray)(args, 'position'),
            rotation: (0, types_js_2.optionalArray)(args, 'rotation'),
            scale: (0, types_js_2.optionalArray)(args, 'scale'),
            active: (0, types_js_2.optionalBoolean)(args, 'active'),
            layer: (0, types_js_2.optionalNumber)(args, 'layer'),
        })),
    },
    {
        name: 'node_set_parent',
        description: 'Reparent a node (defaults to the scene root).',
        inputSchema: {
            type: 'object',
            properties: {
                ...REF_PROPS,
                mode: types_js_2.MODE,
                parentUuid: { type: 'string' },
                parentPath: { type: 'string' },
                keepWorldTransform: { type: 'boolean', description: 'Preserve world transform (default false).' },
            },
            additionalProperties: false,
        },
        handler: (args, ctx) => call(ctx, 'setNodeParent', (0, types_js_2.defined)({
            ...ref(args),
            ...(0, types_js_2.resultMode)(args),
            parentUuid: (0, types_js_2.optionalString)(args, 'parentUuid'),
            parentPath: (0, types_js_2.optionalString)(args, 'parentPath'),
            keepWorldTransform: (0, types_js_2.optionalBoolean)(args, 'keepWorldTransform'),
        })),
    },
    {
        name: 'node_set_sibling_index',
        description: 'Move a node to a position among its siblings (render/layout order).',
        inputSchema: {
            type: 'object',
            properties: { ...REF_PROPS, mode: types_js_2.MODE, index: { type: 'number', description: 'Target index; large values go last.' } },
            required: ['index'],
            additionalProperties: false,
        },
        handler: (args, ctx) => call(ctx, 'setSiblingIndex', { ...ref(args), ...(0, types_js_2.resultMode)(args), index: (0, types_js_2.optionalNumber)(args, 'index') }),
    },
    {
        name: 'node_create_tree',
        description: 'Create a whole subtree in one call. `tree` is {name, position, rotation, scale, active, layer, components: [classNames], children: [same shape]}; layer defaults to the parent layer. Created under a parent (default: scene root).',
        inputSchema: {
            type: 'object',
            properties: {
                tree: { type: 'object', description: 'Root spec of the subtree.' },
                mode: types_js_2.MODE,
                parentUuid: { type: 'string' },
                parentPath: { type: 'string' },
            },
            required: ['tree'],
            additionalProperties: false,
        },
        handler: (args, ctx) => call(ctx, 'createNodeTree', (0, types_js_2.defined)({ ...(0, types_js_2.resultMode)(args), tree: args['tree'], parentUuid: (0, types_js_2.optionalString)(args, 'parentUuid'), parentPath: (0, types_js_2.optionalString)(args, 'parentPath') })),
    },
    {
        name: 'node_set_property',
        description: 'Set a node property such as layer or name. Accepts the same JSON references as component_set_property.',
        inputSchema: {
            type: 'object',
            properties: { ...REF_PROPS, mode: types_js_2.MODE, property: { type: 'string' }, value: types_js_2.JSON_VALUE },
            required: ['property', 'value'],
            additionalProperties: false,
        },
        handler: (args, ctx) => {
            if (!('value' in args))
                throw new types_js_2.ToolInputError('Provide "value".');
            return call(ctx, 'setNodeProperty', { ...ref(args), ...(0, types_js_2.resultMode)(args), property: (0, types_js_2.requireString)(args, 'property'), value: args['value'] });
        },
    },
];
//# sourceMappingURL=node-tools.js.map