"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.codeAccessible = exports.makeCodeTools = void 0;
const path_1 = require("path");
const types_js_1 = require("./types.js");
// Explicit capabilities. New tools, arbitrary scripts, component methods and raw file writes
// stay outside the guest unless reviewed. The host checks even calls nested in a batch.
const reads = new Set([
    'editor_status', 'editor_project_info', 'editor_console_logs', 'selection_get',
    'scene_info', 'scene_list', 'scene_is_dirty', 'node_tree', 'node_get', 'node_find',
    'component_list', 'component_types', 'component_dump', 'component_schema', 'component_get_property',
    'prefab_list', 'prefab_info', 'asset_query', 'asset_info', 'asset_meta_get', 'asset_dependencies',
    'script_list', 'build_status', 'build_options_get', 'batch',
]);
const writes = new Set([
    'node_create', 'node_create_tree', 'node_duplicate', 'node_rename', 'node_set_transform',
    'node_set_parent', 'node_set_sibling_index', 'component_add', 'component_set_property',
    'component_set_properties', 'prefab_instantiate', 'asset_import_settings', 'scene_save',
]);
const access = (name) => reads.has(name) ? 'read' : writes.has(name) ? 'write' : 'direct';
// Keep result hints structural. Paged queries can project arbitrary subsets of the node fields.
const row = 'Record<string, unknown>';
const page = `{nodes: Array<${row}>, hasMore: boolean, nextCursor?: number} | {count: number}`;
const outputs = new Map([
    ['node_tree', `${page} | (${row} & {children: unknown[]})`],
    ['node_find', `${page} | Array<${row}>`],
    ['node_get', `{uuid: string, name: string, path: string, components: string[]} & ${row}`],
    ['scene_info', '{name: string, uuid: string, childCount: number}'],
    ['component_schema', '{type: string, definition: string}'],
    ['component_set_properties', '{ok: true, applied: string[]}'],
    ['batch', '{ok: boolean, completed: number, failed: number, remaining: number, results?: Array<{tool: string, ok: boolean, index?: number, result?: unknown, error?: string}>}'],
    ['asset_query', `{total: number, returned: number, truncated: boolean, assets: Array<${row}>} | {count: number}`],
]);
for (const name of ['node_create', 'node_create_tree', 'node_duplicate', 'node_rename', 'node_set_transform', 'node_set_parent',
    'node_set_sibling_index', 'component_add', 'prefab_instantiate'])
    outputs.set(name, '{uuid: string, path: string}');
const tsType = (schema) => {
    if (Array.isArray(schema.enum))
        return schema.enum.map(value => JSON.stringify(value)).join(' | ');
    if (Array.isArray(schema.type))
        return schema.type.map(type => tsType({ type })).join(' | ');
    if (schema.type === 'array')
        return `Array<${tsType((0, types_js_1.asObject)(schema.items))}>`;
    if (schema.type === 'integer')
        return 'number';
    if (schema.type === 'object') {
        const props = Object.entries((0, types_js_1.asObject)(schema.properties));
        if (!props.length)
            return schema.additionalProperties === false ? '{}' : 'Record<string, unknown>';
        const required = Array.isArray(schema.required) ? schema.required : [];
        return '{ ' + props.map(([key, field]) => `${key}${required.includes(key) ? '' : '?'}: ${tsType((0, types_js_1.asObject)(field))}`).join(', ') + ' }';
    }
    return typeof schema.type === 'string' ? schema.type : 'unknown';
};
const integer = (args, key, fallback, max) => {
    const value = (0, types_js_1.optionalNumber)(args, key) ?? fallback;
    if (!Number.isInteger(value) || value < 1 || value > max)
        throw new types_js_1.ToolInputError(`"${key}" must be an integer from 1 to ${max}.`);
    return value;
};
let running = 0;
const MAX_OUTPUT = 64 * 1024;
async function execute(args, ctx, available, dispatch) {
    const code = (0, types_js_1.requireString)(args, 'code');
    const input = JSON.stringify((0, types_js_1.optionalObject)(args, 'input') ?? null);
    const allowWrites = (0, types_js_1.optionalBoolean)(args, 'allowWrites') ?? false;
    const timeout = integer(args, 'timeoutMs', 5000, 30000);
    if (Buffer.byteLength(code) > 32768 || Buffer.byteLength(input) > MAX_OUTPUT) {
        throw new types_js_1.ToolInputError('Limit code to 32 KiB and input to 64 KiB.');
    }
    const permissions = new Set(available.map(t => t.name).filter(n => reads.has(n) || (allowWrites && writes.has(n))));
    const deadline = Date.now() + timeout;
    if (running >= 4)
        throw new Error('Code Mode is busy. Try again after another workflow finishes.');
    const { Worker } = require('worker_threads');
    const buffer = new SharedArrayBuffer(1024 * 1024 + 4);
    const length = new Int32Array(buffer, 0, 1);
    const worker = new Worker((0, path_1.join)(__dirname, '..', 'code-worker.js'), {
        workerData: { code, input, names: [...permissions], buffer, deadline },
        env: {}, execArgv: [],
    });
    running++;
    let finished = false;
    let calls = 0;
    let edited = false;
    const checkDeadline = () => {
        if (finished || Date.now() >= deadline)
            throw new Error('Code Mode timeout.');
    };
    // Keep the selected groups stable during a run, without sharing the session's mutable Set.
    const scoped = { ...ctx, checkDeadline };
    if (ctx.enabledGroups)
        scoped.enabledGroups = new Set(ctx.enabledGroups);
    const run = async (name, text) => {
        checkDeadline();
        const values = JSON.parse(text);
        if ((0, types_js_1.asObject)(values) !== values)
            throw new Error('Tool arguments must be an object.');
        const names = name === 'batch' && Array.isArray(values.calls)
            ? values.calls.map((item) => (0, types_js_1.asObject)(item).tool) : [name];
        if (!permissions.has(name) || names.some((n) => typeof n !== 'string' || !permissions.has(n) || (name === 'batch' && n === 'batch'))) {
            throw new Error('Tool unavailable in this workflow. Check groups and allowWrites.');
        }
        calls += Math.max(1, names.length);
        if (calls > 50)
            throw new Error('Code Mode exceeds 50 calls.');
        if (names.some((n) => writes.has(n)))
            edited = true;
        const outcome = await dispatch(name, values, scoped);
        if ('toolError' in outcome)
            throw new Error(outcome.toolError);
        return outcome.result;
    };
    try {
        return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => fail('Code Mode timeout.'), timeout);
            const finish = () => {
                finished = true;
                clearTimeout(timer);
            };
            const fail = (message) => {
                if (finished)
                    return;
                finish();
                reject(new Error(message + (edited ? ' Writes may have applied or still be in progress. Inspect before retrying.' : '')));
            };
            const reply = (data) => {
                if (finished)
                    return;
                const json = JSON.stringify(data);
                if (Buffer.byteLength(json) > buffer.byteLength - 4)
                    return fail('Intermediate result exceeds 1 MiB. Reduce the page size or select fields.');
                const written = Buffer.from(buffer, 4).write(json);
                Atomics.store(length, 0, written);
                Atomics.notify(length, 0);
            };
            worker.on('error', err => fail(err.message));
            worker.on('exit', () => fail('Code Mode worker exited unexpectedly.'));
            worker.on('message', msg => {
                if (finished)
                    return;
                if (Date.now() >= deadline)
                    return fail('Code Mode timeout.');
                if (typeof msg.tool === 'string') {
                    void run(msg.tool, msg.text).then(value => reply({ value: value ?? null }))
                        .catch(err => reply({ error: String(err?.message ?? err).slice(0, 1024) }));
                    return;
                }
                if (msg.error)
                    return fail(msg.error);
                if (typeof msg.value !== 'string' || Buffer.byteLength(msg.value) > MAX_OUTPUT)
                    return fail('Return JSON up to 64 KiB.');
                try {
                    const value = JSON.parse(msg.value);
                    finish();
                    resolve(value);
                }
                catch {
                    fail('Workflow must return JSON.');
                }
            });
        });
    }
    finally {
        running--;
        void worker.terminate();
    }
}
const makeCodeTools = (catalog, dispatch) => [
    {
        name: 'search_tools',
        description: 'Find enabled tools by keywords. Code Mode supports read and write tools. Direct tools require regular MCP.',
        inputSchema: {
            type: 'object', additionalProperties: false,
            properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100 } },
        },
        handler: async (args, ctx) => {
            const terms = ((0, types_js_1.optionalString)(args, 'query') ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
            const limit = integer(args, 'limit', 10, 100);
            const matches = catalog(ctx).map(tool => {
                const score = terms.reduce((sum, t) => sum + (tool.name.includes(t) ? 4 : tool.description.toLowerCase().includes(t) ? 1 : 0), 0);
                return { tool, score };
            }).filter(m => !terms.length || m.score).sort((a, b) => b.score - a.score);
            return { total: matches.length, tools: matches.slice(0, limit).map(({ tool }) => ({
                    name: tool.name, access: access(tool.name), description: tool.description,
                })) };
        },
    },
    {
        name: 'get_tool_definition',
        description: 'Get a tool’s TypeScript input signature and usage. Request schema for JSON constraints.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['name'],
            properties: { name: { type: 'string' }, schema: { type: 'boolean' } },
        },
        handler: async (args, ctx) => {
            const name = (0, types_js_1.requireString)(args, 'name');
            const def = catalog(ctx).find(t => t.name === name);
            if (!def)
                throw new types_js_1.ToolInputError(`Unknown or disabled tool: ${name}`);
            const { description, inputSchema } = def;
            const input = tsType({ ...inputSchema });
            const signature = `declare function ${name}(args${inputSchema.required?.length ? '' : '?'}: ${input}): ${outputs.get(name) ?? 'unknown'}`;
            return { name, access: access(name), description, signature, ...((0, types_js_1.optionalBoolean)(args, 'schema') ? { inputSchema } : {}) };
        },
    },
    {
        name: 'execute_code',
        description: 'Run synchronous JS in QuickJS. Use tools.name(args) and input. Return small JSON. 50 calls including batch steps. Read-only unless allowWrites. No scripts or nested execution.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['code'],
            properties: {
                code: { type: 'string', description: 'Function body, e.g. return tools.node_find({name:"Icon",countOnly:true})' },
                input: { type: 'object' }, allowWrites: { type: 'boolean', default: false },
                timeoutMs: { type: 'integer', minimum: 1, maximum: 30000, default: 5000 },
            },
        },
        handler: (args, ctx) => execute(args, ctx, catalog(ctx), dispatch),
    },
];
exports.makeCodeTools = makeCodeTools;
const codeAccessible = (tool) => access(tool.name) !== 'direct';
exports.codeAccessible = codeAccessible;
//# sourceMappingURL=code-mode.js.map