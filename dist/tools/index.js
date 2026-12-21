"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.callTool = exports.findTool = exports.createToolSession = exports.visibleTools = exports.TOOLS = exports.ToolInputError = void 0;
const bridge_js_1 = require("../bridge.js");
const types_js_1 = require("./types.js");
const editor_tools_js_1 = require("./editor-tools.js");
const scene_tools_js_1 = require("./scene-tools.js");
const node_tools_js_1 = require("./node-tools.js");
const component_tools_js_1 = require("./component-tools.js");
const prefab_tools_js_1 = require("./prefab-tools.js");
const asset_tools_js_1 = require("./asset-tools.js");
const script_tools_js_1 = require("./script-tools.js");
const build_tools_js_1 = require("./build-tools.js");
const diagnostics_tools_js_1 = require("./diagnostics-tools.js");
const code_mode_js_1 = require("./code-mode.js");
var types_js_2 = require("./types.js");
Object.defineProperty(exports, "ToolInputError", { enumerable: true, get: function () { return types_js_2.ToolInputError; } });
const MAX_BATCH = 50;
// A single-key {"$ref":"0.uuid"} selects a field of an earlier successful result.
const hasRef = (value) => {
    if (!value || typeof value !== 'object')
        return false;
    if (Array.isArray(value))
        return value.some(hasRef);
    const entries = Object.entries(value);
    return (entries.length === 1 && entries[0]?.[0] === '$ref') || entries.some(([, v]) => hasRef(v));
};
// Cap the aggregate expansion of repeated references. Never evaluate references in tool results.
const resolveRefs = (value, results, budget) => {
    if (Array.isArray(value))
        return value.map(v => resolveRefs(v, results, budget));
    if (!value || typeof value !== 'object')
        return value;
    const entries = Object.entries(value);
    if (entries.length === 1 && entries[0]?.[0] === '$ref') {
        const ref = entries[0][1];
        if (typeof ref !== 'string' || !/^(0|[1-9]\d*)(\.[^.]+)*$/.test(ref))
            throw new types_js_1.ToolInputError('Expected a result reference like 0.uuid.');
        const [index, ...path] = ref.split('.');
        const entry = results[Number(index)];
        if (!entry?.ok)
            throw new types_js_1.ToolInputError(`Missing or failed earlier call: ${index}`);
        let selected = entry.result;
        for (const key of path) {
            if (!selected || typeof selected !== 'object' || !Object.prototype.hasOwnProperty.call(selected, key) ||
                ['__proto__', 'prototype', 'constructor'].includes(key))
                throw new types_js_1.ToolInputError(`Unknown result field: ${ref}`);
            selected = selected[key];
        }
        if (selected === undefined)
            throw new types_js_1.ToolInputError(`Missing result: ${ref}`);
        const json = JSON.stringify(selected);
        budget.remaining -= Buffer.byteLength(json);
        if (budget.remaining < 0)
            throw new types_js_1.ToolInputError('Batch references exceed 1 MiB.');
        return JSON.parse(json);
    }
    return Object.fromEntries(entries.map(([k, v]) => [k, resolveRefs(v, results, budget)]));
};
const toolArgs = (tool, args, ctx) => {
    const input = (0, types_js_1.asObject)(args);
    return ctx.fullResults && tool?.inputSchema.properties['mode'] === types_js_1.MODE && input['mode'] === undefined
        ? { ...input, mode: 'full' } : input;
};
/** Only combine calls that can run in the scene process without changing undo semantics. */
const runCalls = async (calls, ctx, stopOnError, summary, groupUndo) => {
    const steps = calls.map((raw) => {
        const call = (0, types_js_1.asObject)(raw);
        const tool = typeof call['tool'] === 'string' ? call['tool'] : '';
        const def = (0, exports.findTool)(tool, ctx);
        return { tool, args: toolArgs(def, call['args'], ctx), operation: def?.operation };
    });
    const references = steps.some(step => hasRef(step.args));
    if (references && groupUndo)
        throw new types_js_1.ToolInputError('Batch result references require separate undo steps.');
    const canCombine = !references && steps.every(({ operation }) => operation && (groupUndo || (0, bridge_js_1.isSceneRead)(operation.method)));
    if (groupUndo && !canCombine) {
        throw new types_js_1.ToolInputError('groupUndo supports node_get/tree/find, component_list/get_property, node_set_transform and component_set_property/properties only.');
    }
    if (canCombine && (steps.length > 1 || groupUndo)) {
        // Prepare everything before crossing IPC. Never retry after dispatch, as a response may be lost after edits.
        const commands = steps.map(({ operation, args }) => {
            try {
                return { method: operation.method, options: operation.prepare(args) };
            }
            catch (err) {
                return { method: operation.method, options: {}, error: err instanceof Error ? err.message : String(err) };
            }
        });
        const items = await ctx.bridge.scene('runBatch', [{ commands, stopOnError, summary }]);
        return items.map((item, i) => ({ tool: steps[i].tool, ...item }));
    }
    const results = [];
    const budget = { remaining: 1024 * 1024 };
    for (const { tool, args } of steps) {
        ctx.checkDeadline?.();
        try {
            if (tool === 'batch')
                throw new types_js_1.ToolInputError('batch cannot be nested.');
            if (tool === 'manage_tools' || tool === 'execute_code')
                throw new types_js_1.ToolInputError(`Call ${tool} outside batch.`);
            const outcome = await (0, exports.callTool)(tool, references ? resolveRefs(args, results, budget) : args, ctx);
            results.push('toolError' in outcome ? { tool, ok: false, error: outcome.toolError } : { tool, ok: true, result: outcome.result });
        }
        catch (err) {
            results.push({ tool, ok: false, error: err instanceof Error ? err.message : String(err) });
        }
        if (stopOnError && !results[results.length - 1].ok)
            break;
    }
    return results;
};
const batchTool = {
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
        const calls = (0, types_js_1.optionalArray)(args, 'calls');
        if (!calls || calls.length === 0)
            throw new types_js_1.ToolInputError('"calls" must be a non-empty array.');
        if (calls.length > MAX_BATCH)
            throw new types_js_1.ToolInputError(`At most ${MAX_BATCH} calls per batch.`);
        const summary = (0, types_js_1.optionalEnum)(args, 'responseMode', ['full', 'summary']) === 'summary';
        const stop = (0, types_js_1.optionalBoolean)(args, 'stopOnError') ?? true;
        const results = await runCalls(calls, ctx, stop, summary, (0, types_js_1.optionalBoolean)(args, 'groupUndo') ?? false);
        const errors = results.flatMap((entry, index) => entry.ok ? [] : [{ index, ...entry }]);
        const failed = errors.length;
        const counts = { ok: !failed, completed: results.length - failed, failed, remaining: calls.length - results.length };
        if (summary && !failed)
            return counts;
        return { ...counts, results: summary ? errors : results };
    },
};
const code = (0, code_mode_js_1.makeCodeTools)(ctx => enabledTools(ctx).filter(t => !ctx.codeOnly || (0, code_mode_js_1.codeAccessible)(t)), (name, args, ctx) => (0, exports.callTool)(name, args, ctx));
const groups = {
    code,
    editor: editor_tools_js_1.editorTools, scene: scene_tools_js_1.sceneTools, node: node_tools_js_1.nodeTools, component: component_tools_js_1.componentTools,
    prefab: prefab_tools_js_1.prefabTools, asset: asset_tools_js_1.assetTools, script: [...script_tools_js_1.scriptTools, ...diagnostics_tools_js_1.diagnosticsTools], build: build_tools_js_1.buildTools,
};
const groupNames = Object.keys(groups);
const manageTools = {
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
        const action = (0, types_js_1.optionalEnum)(args, 'action', ['list', 'set', 'reset']) ?? 'list';
        const enabled = ctx.enabledGroups;
        if (action !== 'list') {
            if (!enabled)
                throw new types_js_1.ToolInputError('Group changes require an initialized MCP session.');
            const names = action === 'reset' ? groupNames : (0, types_js_1.optionalArray)(args, 'groups');
            if (!names || !names.every((name) => typeof name === 'string' && groupNames.includes(name))) {
                throw new types_js_1.ToolInputError(`Provide groups from: ${groupNames.join(', ')}.`);
            }
            enabled.clear();
            for (const name of names)
                enabled.add(name);
        }
        return { enabled: [...(enabled ?? groupNames)], available: groupNames, toolCount: (0, exports.visibleTools)(ctx).length };
    },
};
const core = [batchTool, manageTools];
exports.TOOLS = [...Object.values(groups).flat(), ...core];
const enabledTools = ({ enabledGroups }) => enabledGroups ? [...Object.entries(groups).flatMap(([name, tools]) => enabledGroups.has(name) ? tools : []), ...core] : exports.TOOLS;
const visibleTools = (ctx) => ctx.codeOnly ? [...code, manageTools] : enabledTools(ctx);
exports.visibleTools = visibleTools;
const createToolSession = (ctx, query) => {
    const selected = query.get('groups')?.split(',') ?? ctx.enabledGroups ?? groupNames;
    for (const name of selected) {
        if (!groupNames.includes(name))
            throw new types_js_1.ToolInputError(`Unknown tool group "${name}".`);
    }
    const profile = query.get('profile');
    if (profile && profile !== 'code' && profile !== 'default')
        throw new types_js_1.ToolInputError('Expected profile=code or default.');
    return { ...ctx, enabledGroups: new Set(selected), fullResults: query.get('mode') === 'full' || !!ctx.fullResults, codeOnly: profile === 'code' };
};
exports.createToolSession = createToolSession;
// Duplicate names would make tools/list ambiguous and the bug hard to see; fail loud at load.
{
    const seen = new Set();
    for (const tool of exports.TOOLS) {
        if (seen.has(tool.name))
            throw new Error(`Duplicate MCP tool name: ${tool.name}`);
        seen.add(tool.name);
    }
}
const groupFor = new Map(Object.entries(groups).flatMap(([group, tools]) => tools.map(tool => [tool.name, group])));
const findTool = (name, ctx) => {
    const group = groupFor.get(name);
    if (group && ctx?.enabledGroups && !ctx.enabledGroups.has(group) && !(ctx.codeOnly && group === 'code'))
        return undefined;
    return exports.TOOLS.find((tool) => tool.name === name);
};
exports.findTool = findTool;
/**
 * Run a tool. Bad input (`ToolInputError`) is thrown so the protocol layer can
 * answer `-32602`; a tool that fails while running (editor error, bad editor
 * build) is returned as `toolError` so it becomes a tool result with
 * `isError: true` — the MCP convention for business errors.
 */
const callTool = async (name, args, ctx) => {
    const tool = (0, exports.findTool)(name, ctx);
    if (!tool)
        throw new types_js_1.ToolInputError(`Unknown tool: ${name}`);
    try {
        return { result: await tool.handler(toolArgs(tool, args, ctx), ctx) };
    }
    catch (err) {
        if (err instanceof types_js_1.ToolInputError)
            throw err;
        return { toolError: err instanceof Error ? err.message : String(err) };
    }
};
exports.callTool = callTool;
//# sourceMappingURL=index.js.map