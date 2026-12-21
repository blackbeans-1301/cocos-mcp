"use strict";
/**
 * Cocos Creator **scene script** — runs in the engine runtime, in the same
 * context as the project's own scripts, so it can call `cc.*`.
 *
 * Registered in `package.json` › `contributions.scene.script`; the editor invokes
 * these methods through `Editor.Message.request('scene', 'execute-scene-script',
 * { name, method, args })` (see `bridge.ts`).
 *
 * Why almost every scene/node/component tool goes through here instead of the
 * editor's `scene:*` messages: this file is the *only* place that depends on
 * engine API shapes, and it is one file to fix when a Creator build behaves
 * differently. The editor's `scene:*` message names differ across versions; `cc`
 * does not.
 *
 * Everything returned must be JSON-serializable — nodes/components are converted
 * to plain objects before they cross the IPC boundary.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.methods = void 0;
exports.load = load;
exports.unload = unload;
// The engine resolves `require('cc')` from the editor's node_modules (official 3.8 pattern).
module.paths.push(`${Editor.App.path}/node_modules`);
let engine = null;
const cc = () => {
    if (!engine)
        engine = require('cc');
    return engine;
};
const ok = (value) => value === undefined ? { ok: true } : { ok: true, value };
const fail = (message) => {
    throw new Error(message);
};
// ---------------------------------------------------------------------------
// Node lookup helpers
// ---------------------------------------------------------------------------
const scene = () => {
    const s = cc().director.getScene();
    if (!s)
        fail('No scene is open in the editor.');
    return s;
};
/** Editor-internal nodes (gizmo/foreground/background layers) are not part of the user's scene. */
const isEditorInternal = (node) => {
    const hidden = (cc().CCObject ?? cc().Object)?.Flags?.HideInHierarchy ?? 0;
    return (hidden !== 0 && (node.objFlags & hidden) !== 0) || /^Editor Scene /.test(node.name);
};
const visibleChildren = (node) => node.children.filter((child) => !isEditorInternal(child));
const walk = (node, visit) => {
    if (visit(node))
        return node;
    for (const child of visibleChildren(node)) {
        const found = walk(child, visit);
        if (found)
            return found;
    }
    return null;
};
const uuidOf = (node) => node.uuid ?? node._id ?? '';
/** Scene-relative path, e.g. `Canvas/Player` (the scene root itself is excluded). */
const pathOf = (node) => {
    const parts = [];
    let current = node;
    const root = scene();
    while (current && current !== root) {
        parts.unshift(current.name);
        current = current.parent;
    }
    return parts.join('/');
};
const resolveNode = (arg) => {
    const root = scene();
    if (arg.uuid) {
        const found = walk(root, (n) => uuidOf(n) === arg.uuid);
        if (!found)
            fail(`No node with uuid "${arg.uuid}" in the open scene.`);
        return found;
    }
    if (arg.path) {
        const byPath = cc().find(arg.path, root);
        if (byPath)
            return byPath;
        const name = arg.path.split('/').filter(Boolean).pop();
        const byName = walk(root, (n) => n.name === name);
        if (byName)
            return byName;
        fail(`No node at path "${arg.path}" in the open scene.`);
    }
    fail('Provide "uuid" or "path" to identify the node.');
};
/** The parent named by `parentUuid`/`parentPath`, or the scene root when neither is given. */
const resolveParent = (options) => options.parentUuid || options.parentPath ? resolveNode({ uuid: options.parentUuid, path: options.parentPath }) : scene();
/** Load an asset by uuid or db:// url (sub-assets like `<uuid>@f9941` are plain uuids). */
const loadAsset = async (ref) => {
    const uuid = ref.startsWith('db://') ? (await Editor.Message.request('asset-db', 'query-uuid', ref)) : ref;
    if (!uuid)
        fail(`No asset found for "${ref}".`);
    // Ask the asset db first: a bad uuid otherwise surfaces as an opaque "download failed: import://…".
    const info = await Editor.Message.request('asset-db', 'query-asset-info', uuid).catch(() => null);
    if (!info)
        fail(`No asset found for "${ref}" (sub-assets look like "<imageUuid>@f9941").`);
    return new Promise((resolve, reject) => {
        cc().assetManager.loadAny({ uuid }, (err, asset) => (err ? reject(err) : resolve(asset)));
    });
};
const refNode = (ref) => {
    try {
        return resolveNode({ uuid: ref });
    }
    catch {
        return resolveNode({ path: ref });
    }
};
const isRef = (value) => !!value && typeof value === 'object' && !Array.isArray(value) && ('$asset' in value || '$node' in value || '$component' in value);
/**
 * JSON can't carry engine objects, so a property value may name one:
 * `{"$asset": uuid|db://url}`, `{"$node": uuid|path}`, `{"$component": {"node": uuid|path, "type": "cc.Sprite"}}`.
 * Resolved recursively through arrays and plain objects; `{"$asset": ""}` (an empty slot in a dump) is null.
 */
const resolveRefs = async (value) => {
    if (Array.isArray(value))
        return Promise.all(value.map(resolveRefs));
    if (value && typeof value === 'object') {
        if (typeof value.$asset === 'string')
            return value.$asset === '' ? null : loadAsset(value.$asset);
        if (typeof value.$node === 'string')
            return value.$node === '' ? null : refNode(value.$node);
        if (value.$component && typeof value.$component === 'object') {
            return findComponent(refNode(String(value.$component.node)), value.$component.type, value.$component.index);
        }
        if (Object.getPrototypeOf(value) === Object.prototype) {
            const out = {};
            for (const [key, inner] of Object.entries(value))
                out[key] = await resolveRefs(inner);
            return out;
        }
    }
    return value;
};
/** The engine's attribute record for `owner[key]` (`@property(Foo)` / `@property([Foo])` put the class in `ctor`). */
const declaredAttr = (owner, key) => {
    const klass = owner?.constructor;
    if (!Array.isArray(klass?.__props__))
        return undefined;
    try {
        return cc().CCClass.attr(klass, key);
    }
    catch {
        return undefined;
    }
};
/** A plain `@ccclass` data class (not an asset, node, component or value type) — built field by field. */
const isDataClass = (Ctor) => {
    const C = cc();
    if (typeof Ctor !== 'function' || !Array.isArray(Ctor.__props__))
        return false;
    return ![C.Asset, C.Node, C.Component, C.ValueType].some((Base) => Base && (Ctor === Base || Ctor.prototype instanceof Base));
};
const isStringAttr = (attr) => attr?.type === 'String' || attr?.type?.name === 'String';
/**
 * Some MCP clients send an untyped `value` as its JSON text (`"null"`, `"[1,2]"`). For a property that is not a
 * string, read such text as JSON so `null` clears a reference instead of storing the word "null".
 */
const looseJson = (value, attr, current) => {
    if (typeof value !== 'string' || typeof current === 'string' || isStringAttr(attr))
        return value;
    try {
        const parsed = JSON.parse(value);
        return typeof parsed === 'string' ? value : parsed;
    }
    catch {
        return value;
    }
};
/** A fresh instance of a data class holding `value`'s fields on top of `current`'s (so omitted fields are kept). */
const buildData = async (Ctor, current, value, label) => {
    const C = cc();
    if (value === null || value === undefined || value instanceof Ctor)
        return value ?? null;
    if (typeof value !== 'object' || Array.isArray(value) || isRef(value)) {
        fail(`${label} expects an object of class ${C.js.getClassName(Ctor)}, got ${JSON.stringify(value)}.`);
    }
    const target = new Ctor();
    if (current instanceof Ctor)
        for (const key of Ctor.__props__)
            target[key] = current[key];
    for (const [key, inner] of Object.entries(value)) {
        assertProperty(target, key, `${label} (${C.js.getClassName(Ctor)})`);
        target[key] = await toEngine(target, key, inner, `${label}.${key}`);
    }
    return target;
};
/**
 * Build the engine value for `owner[key]` from JSON. `@ccclass` data objects — and arrays of them — are created with
 * their declared class and filled field by field, so asset/node references inside them resolve too. `elementCtor`
 * is the declared element class when `owner` is itself an array.
 */
const toEngine = async (owner, key, value, label, elementCtor) => {
    const current = owner[key];
    const attr = Array.isArray(owner) ? { ctor: elementCtor } : declaredAttr(owner, key);
    const input = looseJson(value, attr, current);
    const Ctor = isDataClass(attr?.ctor) ? attr.ctor : !Array.isArray(current) && isDataClass(current?.constructor) ? current.constructor : undefined;
    if (!Ctor)
        return coerce(current, await resolveRefs(input));
    if (Array.isArray(current)) {
        if (!Array.isArray(input))
            fail(`${label} is an array of ${cc().js.getClassName(Ctor)}; pass an array (or set one element with "${label.split(' › ').pop()}.<index>").`);
        return Promise.all(input.map((item, i) => buildData(Ctor, current[i], item, `${label}[${i}]`)));
    }
    return buildData(Ctor, current, input, label);
};
/**
 * Walk a dotted property path (`skins.1.skinName`) to the object that holds its last segment. `elementCtor` is the
 * declared element class when that holder is an array.
 */
const walkPath = (root, property, label) => {
    const parts = property.split('.');
    let owner = root;
    let elementCtor;
    const step = (part, at) => {
        if (Array.isArray(owner)) {
            const index = Number(part);
            if (!Number.isInteger(index) || index < 0)
                fail(`"${at}": "${part}" is not an array index.`);
            return part;
        }
        assertProperty(owner, part, `${label}${at === part ? '' : ` › ${at}`}`);
        return part;
    };
    for (let i = 0; i < parts.length - 1; i++) {
        const at = parts.slice(0, i + 1).join('.');
        const part = step(parts[i], at);
        elementCtor = Array.isArray(owner) ? undefined : declaredAttr(owner, part)?.ctor;
        owner = owner[part];
        if (owner === null || typeof owner !== 'object')
            fail(`"${at}" is ${owner === null ? 'null' : typeof owner}; cannot read "${parts[i + 1]}" from it.`);
    }
    const key = step(parts[parts.length - 1], property);
    if (Array.isArray(owner) && Number(key) > owner.length)
        fail(`"${property}": index ${key} is past the end (length ${owner.length}).`);
    return { owner, key, ...(Array.isArray(owner) ? { elementCtor } : {}) };
};
/** Create a node (and, recursively, its `children`) from a plain spec. */
const buildNode = (spec, parent) => {
    const C = cc();
    const node = new C.Node(spec.name || 'New Node');
    parent.addChild(node);
    if (spec.position)
        node.setPosition(vec(spec.position, C.Vec3));
    if (spec.rotation)
        node.setRotationFromEuler(vec(spec.rotation, C.Vec3));
    if (spec.scale)
        node.setScale(vec(spec.scale, C.Vec3));
    if (typeof spec.active === 'boolean')
        node.active = spec.active;
    // Like the editor's own "Create Node": a child takes its parent's layer (UI_2D under a Canvas) unless told otherwise.
    if (typeof spec.layer === 'number')
        node.layer = spec.layer;
    else if (parent !== scene())
        node.layer = parent.layer;
    for (const type of spec.components ?? []) {
        if (addComponentTo(node, type) === 'unknown')
            fail(`Unknown component type "${type}".`);
    }
    for (const child of spec.children ?? [])
        buildNode(child, node);
    return node;
};
const vec = (value, Ctor) => {
    if (value === undefined || value === null)
        return undefined;
    if (value instanceof Ctor)
        return value;
    if (Array.isArray(value))
        return new Ctor(value[0] ?? 0, value[1] ?? 0, value[2] ?? 0);
    if (typeof value === 'object')
        return new Ctor(value.x ?? 0, value.y ?? 0, value.z ?? 0);
    fail(`Cannot build ${Ctor.name} from ${JSON.stringify(value)}.`);
};
/**
 * Build the right engine value for `target[property]` from a plain JSON value. An object that names only some
 * components (`{"x": 5}`) keeps the others from the current value.
 */
const coerce = (current, value) => {
    const C = cc();
    if (value === null || value === undefined)
        return value;
    if (current instanceof C.Vec3) {
        if (value instanceof C.Vec3 || Array.isArray(value))
            return vec(value, C.Vec3);
        return new C.Vec3(value?.x ?? current.x, value?.y ?? current.y, value?.z ?? current.z);
    }
    if (current instanceof C.Vec2) {
        if (Array.isArray(value))
            return new C.Vec2(value[0] ?? 0, value[1] ?? 0);
        return new C.Vec2(value?.x ?? current.x, value?.y ?? current.y);
    }
    if (current instanceof C.Quat) {
        const src = Array.isArray(value) ? { x: value[0], y: value[1], z: value[2], w: value[3] } : value ?? {};
        return new C.Quat(src.x ?? 0, src.y ?? 0, src.z ?? 0, src.w ?? 1);
    }
    if (current instanceof C.Color) {
        if (typeof value === 'string')
            return new C.Color().fromHEX(value);
        if (Array.isArray(value))
            return new C.Color(value[0] ?? 0, value[1] ?? 0, value[2] ?? 0, value[3] ?? 255);
        return new C.Color(value?.r ?? current.r, value?.g ?? current.g, value?.b ?? current.b, value?.a ?? current.a);
    }
    if (current instanceof C.Size) {
        if (Array.isArray(value))
            return new C.Size(value[0] ?? 0, value[1] ?? 0);
        return new C.Size(value?.width ?? current.width, value?.height ?? current.height);
    }
    return value;
};
const componentTypes = (node) => node.components.map((component) => cc().js.getClassName(component)).filter(Boolean);
const transform = (node) => ({
    position: { x: node.position.x, y: node.position.y, z: node.position.z },
    rotation: { x: node.eulerAngles.x, y: node.eulerAngles.y, z: node.eulerAngles.z },
    scale: { x: node.scale.x, y: node.scale.y, z: node.scale.z },
});
const nodeRef = (node) => ({ uuid: uuidOf(node), path: pathOf(node) });
const nodeDump = (node, includeComponents = true, includeTransform = true) => ({
    ...nodeRef(node),
    name: node.name,
    active: node.active,
    activeInHierarchy: node.activeInHierarchy,
    layer: node.layer,
    ...(includeTransform ? transform(node) : {}),
    childCount: visibleChildren(node).length,
    ...(includeComponents ? { components: componentTypes(node) } : {}),
});
const editResult = (node, options) => options.mode === 'full' ? nodeDump(node) : nodeRef(node);
const tree = (node, depth, maxDepth, options) => {
    const out = nodeDump(node, options.includeComponents !== false, options.includeTransform !== false);
    out['children'] =
        depth >= maxDepth ? [] : visibleChildren(node).map((child) => tree(child, depth + 1, maxDepth, options));
    return out;
};
/** Offsets count matches, not visited nodes. Stop at the first extra match and never dump skipped nodes. */
const queryNodes = (options, search) => {
    const root = options.uuid || options.path ? resolveNode(options) : scene();
    const full = options.mode === 'full';
    const fields = options.fields;
    const legacy = full && !fields && !options.countOnly && options.maxNodes === undefined && options.cursor === undefined;
    const maxDepth = options.maxDepth ?? (search ? Infinity : full ? 6 : 1);
    if (legacy && !search)
        return tree(root, 0, maxDepth, options);
    const limit = legacy ? Infinity : options.maxNodes ?? 50;
    const cursor = options.cursor ?? 0;
    const nodes = [];
    let skipped = 0;
    let count = 0;
    const visit = (node, depth) => {
        if ((!options.name || node.name.includes(options.name)) &&
            (!options.component || componentTypes(node).includes(options.component))) {
            if (options.countOnly)
                count++;
            else if (skipped < cursor)
                skipped++;
            else {
                if (nodes.length >= limit)
                    return true;
                if (fields) {
                    const row = {};
                    for (const field of fields) {
                        switch (field) {
                            case 'uuid':
                                row.uuid = uuidOf(node);
                                break;
                            case 'path':
                                row.path = pathOf(node);
                                break;
                            case 'childCount':
                                row.childCount = visibleChildren(node).length;
                                break;
                            case 'components':
                                row.components = componentTypes(node);
                                break;
                            case 'position':
                            case 'rotation':
                            case 'scale': {
                                const v = field === 'rotation' ? node.eulerAngles : node[field];
                                row[field] = { x: v.x, y: v.y, z: v.z };
                                break;
                            }
                            case 'name':
                            case 'active':
                            case 'activeInHierarchy':
                            case 'layer':
                                row[field] = node[field];
                                break;
                        }
                    }
                    nodes.push(row);
                }
                else
                    nodes.push(full ? nodeDump(node, options.includeComponents !== false, options.includeTransform !== false) : {
                        ...nodeRef(node),
                        name: node.name,
                        childCount: visibleChildren(node).length,
                        ...(options.includeComponents === false ? {} : { components: componentTypes(node) }),
                        ...(options.includeTransform ? transform(node) : {}),
                    });
            }
        }
        if (depth < maxDepth) {
            for (const child of node.children) {
                if (!isEditorInternal(child) && visit(child, depth + 1))
                    return true;
            }
        }
        return false;
    };
    const hasMore = visit(root, 0);
    if (options.countOnly)
        return { count };
    return legacy ? nodes : { nodes, hasMore, ...(hasMore ? { nextCursor: cursor + nodes.length } : {}) };
};
const findComponent = (node, type, index) => {
    const matches = node.components.filter((component) => cc().js.getClassName(component) === type);
    const chosen = index === undefined ? matches[0] : matches[index];
    if (!chosen)
        fail(`Node "${node.name}" has no component of type "${type}"${index === undefined ? '' : ` at index ${index}`}.`);
    return chosen;
};
/** Declared (serialized) property names — `__props__` also lists ones still `undefined` on the instance. */
const declaredProps = (target) => target?.constructor?.__props__ ?? [];
/**
 * Refuse a property the target does not have: assigning an unknown name would silently create it
 * and a typo would "succeed". The hint lists close matches so the caller can correct itself.
 */
const assertProperty = (target, property, label, hint = 'Use component_dump to list its properties.') => {
    if (property in target || declaredProps(target).includes(property))
        return;
    const needle = property.toLowerCase();
    const close = declaredProps(target)
        .filter((name) => !name.startsWith('_') && (name.toLowerCase().includes(needle) || needle.includes(name.toLowerCase())))
        .slice(0, 8);
    fail(`${label} has no property "${property}".${close.length ? ` Did you mean: ${close.join(', ')}?` : ` ${hint}`}`);
};
// ---------------------------------------------------------------------------
// Methods callable from the editor
// ---------------------------------------------------------------------------
function load() { }
function unload() { }
const setProperty = async (component, type, property, value) => {
    const label = `Component "${type}"`;
    const { owner, key, elementCtor } = walkPath(component, property, label);
    owner[key] = await toEngine(owner, key, value, `${label} › ${property}`, elementCtor);
    return { owner, key };
};
exports.methods = {
    /** Resolve every target and its actual parent together, even when sibling names collide. */
    undoTargets(args = []) {
        const targets = new Set();
        for (const spec of args) {
            const refs = [spec, { uuid: spec.parentUuid, path: spec.parentPath }];
            for (const ref of refs) {
                if (!ref.uuid && !ref.path)
                    continue;
                try {
                    const node = resolveNode(ref);
                    targets.add(uuidOf(node));
                    if (node.parent)
                        targets.add(uuidOf(node.parent));
                }
                catch {
                    // A missing target is reported in execution order by the command itself.
                }
            }
        }
        if (!targets.size)
            targets.add(uuidOf(scene()));
        return [...targets];
    },
    /** Only operations with stable targets are eligible. No arbitrary method dispatch. */
    async runBatch(args = []) {
        const [{ commands, stopOnError, summary }] = args;
        const allowed = {
            nodeTree: exports.methods.nodeTree, findNodes: exports.methods.findNodes, getNode: exports.methods.getNode,
            listComponents: exports.methods.listComponents, getComponentProperty: exports.methods.getComponentProperty,
            setNodeTransform: exports.methods.setNodeTransform, setComponentProperty: exports.methods.setComponentProperty,
            setComponentProperties: exports.methods.setComponentProperties,
        };
        const results = [];
        for (const { method, options, error } of commands) {
            try {
                if (error)
                    fail(error);
                if (!Object.prototype.hasOwnProperty.call(allowed, method))
                    fail('Unsupported batch operation.');
                const result = await allowed[method]([options]);
                if (method === 'setComponentProperties' && result.error)
                    fail(result.error);
                results.push(summary ? { ok: true } : { ok: true, result });
            }
            catch (err) {
                results.push({ ok: false, error: err instanceof Error ? err.message : String(err) });
                if (stopOnError)
                    break;
            }
        }
        return results;
    },
    sceneInfo() {
        const s = scene();
        return { name: s.name, uuid: uuidOf(s), childCount: visibleChildren(s).length };
    },
    nodeTree(args = []) {
        return queryNodes(args[0] ?? {}, false);
    },
    findNodes(args = []) {
        return queryNodes(args[0] ?? {}, true);
    },
    getNode(args = []) {
        return nodeDump(resolveNode(args[0] ?? {}));
    },
    createNode(args = []) {
        const [options = {}] = args;
        return editResult(buildNode(options, resolveParent(options)), options);
    },
    /** Create a whole subtree in one call: `{name, components, position, children: [...]}` under a parent. */
    createNodeTree(args = []) {
        const [options = {}] = args;
        if (!options.tree || typeof options.tree !== 'object')
            fail('Provide "tree".');
        const root = buildNode(options.tree, resolveParent(options));
        return options.mode === 'full' ? tree(root, 0, 99, options) : nodeRef(root);
    },
    /** Prefab link of a node: the prefab asset and the root of the instance it belongs to. */
    getPrefabInfo(args = []) {
        const node = resolveNode(args[0] ?? {});
        const link = node._prefab;
        if (!link?.asset)
            fail(`Node "${node.name}" is not part of a prefab instance.`);
        return { assetUuid: link.asset._uuid || link.asset.uuid, rootUuid: uuidOf(link.root ?? node) };
    },
    setSiblingIndex(args = []) {
        const [options = {}] = args;
        const node = resolveNode(options);
        if (typeof options.index !== 'number')
            fail('Provide a numeric "index".');
        node.setSiblingIndex(options.index);
        return editResult(node, options);
    },
    deleteNode(args = []) {
        const node = resolveNode(args[0] ?? {});
        if (node === scene())
            fail('Refusing to delete the scene root.');
        const name = node.name;
        node.destroy();
        return ok({ deleted: name });
    },
    duplicateNode(args = []) {
        const [options = {}] = args;
        const C = cc();
        const source = resolveNode(options);
        const clone = C.instantiate(source);
        clone.parent = source.parent;
        if (options.name)
            clone.name = options.name;
        return editResult(clone, options);
    },
    renameNode(args = []) {
        const [options = {}] = args;
        const node = resolveNode(options);
        if (typeof options.name !== 'string' || options.name === '')
            fail('Provide "name".');
        node.name = options.name;
        return editResult(node, options);
    },
    setNodeTransform(args = []) {
        const [options = {}] = args;
        const C = cc();
        const node = resolveNode(options);
        if (options.position)
            node.setPosition(vec(options.position, C.Vec3));
        if (options.rotation)
            node.setRotationFromEuler(vec(options.rotation, C.Vec3));
        if (options.scale)
            node.setScale(vec(options.scale, C.Vec3));
        if (typeof options.active === 'boolean')
            node.active = options.active;
        if (typeof options.layer === 'number')
            node.layer = options.layer;
        return editResult(node, options);
    },
    setNodeParent(args = []) {
        const [options = {}] = args;
        const node = resolveNode(options);
        const parent = resolveParent(options);
        if (node === scene())
            fail('Cannot reparent the scene root.');
        for (let up = parent; up; up = up.parent) {
            if (up === node)
                fail('Cannot make a node a child of itself or of its own descendant.');
        }
        node.setParent(parent, options.keepWorldTransform === true);
        return editResult(node, options);
    },
    async setNodeProperty(args = []) {
        const [options = {}] = args;
        const node = resolveNode(options);
        if (typeof options.property !== 'string')
            fail('Provide "property".');
        assertProperty(node, options.property, `Node "${node.name}"`, 'Node properties are name, active, layer, mobility, … — see node_get; component properties are set with component_set_property.');
        node[options.property] = coerce(node[options.property], await resolveRefs(looseJson(options.value, undefined, node[options.property])));
        return editResult(node, options);
    },
    listComponents(args = []) {
        const node = resolveNode(args[0] ?? {});
        return node.components.map((component) => ({
            type: cc().js.getClassName(component),
            enabled: component.enabled !== false,
        }));
    },
    addComponent(args = []) {
        const [options = {}] = args;
        const node = resolveNode(options);
        if (typeof options.type !== 'string')
            fail('Provide "type".');
        const added = addComponentTo(node, options.type);
        if (added === 'unknown')
            fail(`Unknown component type "${options.type}".`);
        const dump = editResult(node, options);
        // Adding a class the node already has would be an engine error; say it was already there instead.
        return added === 'present' ? { ...dump, alreadyPresent: options.type } : dump;
    },
    removeComponent(args = []) {
        const [options = {}] = args;
        const node = resolveNode(options);
        const component = findComponent(node, options.type, options.index);
        component.destroy();
        if (options.mode !== 'full')
            return nodeRef(node);
        // destroy() is deferred to the end of the frame, so `node.components` still lists it — drop it from the reply.
        const dump = nodeDump(node);
        const remaining = node.components.filter((c) => c !== component);
        return { ...dump, components: remaining.map((c) => cc().js.getClassName(c)).filter(Boolean) };
    },
    getComponentProperty(args = []) {
        const [options = {}] = args;
        const node = resolveNode(options);
        const component = findComponent(node, options.type, options.index);
        if (typeof options.property !== 'string')
            fail('Provide "property".');
        const { owner, key } = walkPath(component, options.property, `Component "${options.type}"`);
        return { type: options.type, property: options.property, value: plain(owner[key]) };
    },
    /** `property` may be a dotted path into nested data (`skins.1.skinName`); arrays are indexed by number. */
    async setComponentProperty(args = []) {
        const [options = {}] = args;
        const node = resolveNode(options);
        const component = findComponent(node, options.type, options.index);
        if (typeof options.property !== 'string')
            fail('Provide "property".');
        const { owner, key } = await setProperty(component, options.type, options.property, options.value);
        return options.mode === 'full' ? { type: options.type, property: options.property, value: plain(owner[key]) } : ok();
    },
    async setComponentProperties(args = []) {
        const [options = {}] = args;
        const component = findComponent(resolveNode(options), options.type, options.index);
        const applied = [];
        for (const [property, value] of Object.entries(options.properties)) {
            try {
                await setProperty(component, options.type, property, value);
                applied.push(property);
            }
            catch (err) {
                // Return the failure as data so the bridge can commit the undo record for previous edits.
                return { ok: false, error: `Failed on "${property}": ${err instanceof Error ? err.message : String(err)} (applied before it: ${applied.join(', ') || 'none'})` };
            }
        }
        return { ok: true, applied };
    },
    async callComponentMethod(args = []) {
        const [options = {}] = args;
        const node = resolveNode(options);
        const component = findComponent(node, options.type, options.index);
        const fn = component[options.method];
        if (typeof fn !== 'function')
            fail(`Component "${options.type}" has no method "${options.method}".`);
        const result = await fn.apply(component, options.args ?? []);
        return { result: plain(result) };
    },
    listComponentTypes() {
        const C = cc();
        const names = new Set();
        // `cc.*` exports plus every registered class — project scripts (`@ccclass`) and modules like `sp.Skeleton`.
        const registry = (C.js._nameToClass ?? {});
        for (const value of [...Object.values(C), ...Object.values(registry)]) {
            if (typeof value === 'function' && value.prototype instanceof C.Component) {
                const name = C.js.getClassName(value);
                if (name)
                    names.add(name);
            }
        }
        return [...names].sort();
    },
    async instantiatePrefab(args = []) {
        const [options = {}] = args;
        if (typeof options.uuid !== 'string')
            fail('Provide the prefab asset "uuid".');
        const C = cc();
        const prefab = await loadAsset(options.uuid);
        const node = C.instantiate(prefab);
        const parent = resolveParent(options);
        parent.addChild(node);
        if (options.position)
            node.setPosition(vec(options.position, C.Vec3));
        return editResult(node, options);
    },
    /** Escape hatch: evaluate JavaScript in the engine runtime with `cc` in scope. */
    async evalScript(args = []) {
        const [options = {}] = args;
        if (typeof options.code !== 'string')
            fail('Provide "code".');
        // eslint-disable-next-line no-new-func
        const fn = new Function('cc', 'args', `"use strict"; return (async () => { ${options.code}\n })();`);
        return plain(await fn(cc(), options.args ?? null));
    },
};
/**
 * Add the component class registered as `type`. Returns `unknown` when no such class exists and `present` when the
 * node already has one: Creator's `addComponent` throws on a duplicate and some components (cc.Canvas) come with
 * their required ones (cc.UITransform), so a node silently gets a second UITransform error mid-build.
 */
const addComponentTo = (node, type) => {
    const C = cc();
    const klass = C.js.getClassByName(type);
    if (typeof klass !== 'function')
        return 'unknown';
    if (node.getComponent(klass))
        return 'present';
    node.addComponent(klass);
    return 'added';
};
/** Convert an engine value to JSON-safe data (Vec3/Color/… → plain objects). */
const plain = (value, depth = 0) => {
    const C = cc();
    if (value === null || value === undefined)
        return value;
    if (value instanceof C.Vec3)
        return { x: value.x, y: value.y, z: value.z };
    if (value instanceof C.Vec2)
        return { x: value.x, y: value.y };
    if (value instanceof C.Quat)
        return { x: value.x, y: value.y, z: value.z, w: value.w };
    if (value instanceof C.Color)
        return { r: value.r, g: value.g, b: value.b, a: value.a };
    if (value instanceof C.Size)
        return { width: value.width, height: value.height };
    // Engine objects link to each other (SpriteFrame -> Texture2D -> ...), so they are returned as references, never walked.
    if (value instanceof C.Node)
        return nodeDump(value, false);
    if (value instanceof C.Component) {
        return { $component: { node: uuidOf(value.node), type: C.js.getClassName(value) } };
    }
    if (value instanceof C.Asset)
        return { $asset: value._uuid || value.uuid, name: value.name, type: C.js.getClassName(value) };
    if (depth > 6)
        return String(value);
    if (Array.isArray(value))
        return value.map((inner) => plain(inner, depth + 1));
    if (typeof value === 'object') {
        const out = {};
        for (const [key, inner] of Object.entries(value))
            out[key] = plain(inner, depth + 1);
        return out;
    }
    return value;
};
//# sourceMappingURL=scene.js.map