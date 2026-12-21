"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.importSettings = void 0;
/** Editable userData keys only. Leave generated ids, geometry and other sub-assets intact. */
const types_js_1 = require("./types.js");
const model = {
    normals: [0, 1, 2, 3], tangents: [0, 1, 2, 3], morphNormals: [0, 1, 2, 3],
    allowMeshDataAccess: 'boolean', disableMeshSplit: 'boolean', promoteSingleRootNode: 'boolean',
};
const wrap = ['repeat', 'clamp-to-edge', 'mirrored-repeat'];
const rules = {
    image: {
        type: ['raw', 'texture', 'sprite-frame', 'normal map', 'texture cube'],
        flipVertical: 'boolean', fixAlphaTransparencyArtifacts: 'boolean', flipGreenChannel: 'boolean',
    },
    texture: {
        minfilter: ['nearest', 'linear'], magfilter: ['nearest', 'linear'], mipfilter: ['none', 'nearest', 'linear'],
        wrapModeS: wrap, wrapModeT: wrap,
    },
    'sprite-frame': {
        packable: 'boolean', pixelsToUnit: 'positive', pivotX: 'unit', pivotY: 'unit',
        borderTop: 'pixels', borderBottom: 'pixels', borderLeft: 'pixels', borderRight: 'pixels',
    },
    gltf: model,
    fbx: {
        ...model, 'fbx.animationBakeRate': [0, 24, 25, 30, 60], 'fbx.preferLocalTimeSpan': 'boolean',
        'fbx.smartMaterialEnabled': 'boolean',
    },
};
const valid = (rule, value) => {
    if (typeof rule !== 'string')
        return rule.some(item => item === value);
    if (rule === 'boolean')
        return typeof value === 'boolean';
    if (typeof value !== 'number' || !Number.isFinite(value))
        return false;
    if (rule === 'unit')
        return value >= 0 && value <= 1;
    if (rule === 'pixels')
        return Number.isSafeInteger(value) && value >= 0;
    return value > 0;
};
const importSettings = async (uuid, args, ctx) => {
    const subId = (0, types_js_1.optionalString)(args, 'subId');
    const patch = (0, types_js_1.optionalObject)(args, 'settings');
    const dryRun = (0, types_js_1.optionalBoolean)(args, 'dryRun') ?? false;
    const meta = await ctx.bridge.request('asset-db', 'query-asset-meta', uuid);
    if (!meta)
        throw new Error('No import metadata found.');
    const subs = (0, types_js_1.asObject)(meta.subMetas);
    if (subId && !Object.prototype.hasOwnProperty.call(subs, subId))
        throw new types_js_1.ToolInputError('Unknown subId. Inspect the parent asset first.');
    const target = subId ? (0, types_js_1.asObject)(subs[subId]) : meta;
    const importer = String(target.importer);
    const schema = Object.prototype.hasOwnProperty.call(rules, importer) ? rules[importer] : undefined;
    if (!schema)
        throw new types_js_1.ToolInputError(`Unsupported importer "${importer}". Use asset_meta_get for raw settings.`);
    const userData = { ...(0, types_js_1.asObject)(target.userData) };
    const settings = {};
    const changed = [];
    if (patch) {
        for (const [key, value] of Object.entries(patch)) {
            const rule = schema[key];
            if (!Object.prototype.hasOwnProperty.call(schema, key) || !rule || !valid(rule, value)) {
                throw new types_js_1.ToolInputError(`Invalid ${importer} setting "${key}". Inspect without settings to see supported values.`);
            }
            const nested = key.startsWith('fbx.');
            const field = nested ? key.slice(4) : key;
            const dest = nested ? { ...(0, types_js_1.asObject)(userData.fbx) } : userData;
            if (dest[field] === value)
                continue;
            dest[field] = value;
            if (nested)
                userData.fbx = dest;
            changed.push(key);
        }
    }
    for (const key of Object.keys(schema)) {
        settings[key] = key.startsWith('fbx.') ? (0, types_js_1.asObject)(userData.fbx)[key.slice(4)] : userData[key];
    }
    if (!patch) {
        const subAssets = Object.entries(subs).map(([id, sub]) => ({ id, importer: (0, types_js_1.asObject)(sub).importer }));
        return { uuid, subId, importer, settings, schema, ...(!subId ? { subAssets } : {}) };
    }
    if (!dryRun && changed.length) {
        const updated = { ...target, userData };
        const next = subId ? { ...meta, subMetas: { ...subs, [subId]: updated } } : updated;
        if (await ctx.bridge.request('asset-db', 'save-asset-meta', uuid, JSON.stringify(next)) === false) {
            throw new Error('Saving import settings failed.');
        }
        try {
            if (await ctx.bridge.request('asset-db', 'reimport-asset', uuid) === false)
                throw new Error('Reimport failed.');
        }
        catch (err) {
            throw new Error(`Metadata saved. Reimport failed for ${uuid}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    return { uuid, subId, importer, changed, applied: !dryRun && changed.length > 0, ...(dryRun ? { settings } : {}) };
};
exports.importSettings = importSettings;
//# sourceMappingURL=import-settings.js.map