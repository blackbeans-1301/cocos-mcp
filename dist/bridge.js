"use strict";
/**
 * The one place that talks to Cocos Creator.
 *
 * Every editor call in this extension goes through a `Bridge`. Tools never touch
 * `Editor.Message` directly — two reasons:
 *
 * 1. `Editor` only exists inside Creator, so a seam here is what makes the MCP
 *    layer and the tools testable with `node --test` (a fake bridge).
 * 2. When a message name turns out wrong on a real Creator build, there is one
 *    file to fix instead of forty tools.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.createBridge = exports.isSceneRead = exports.EXTENSION_NAME = void 0;
/** Extension package name — must match `contributions.scene.script`'s owner (`package.json` `name`). */
exports.EXTENSION_NAME = 'ccreator-mcp';
/**
 * Bridge backed by the real `Editor`. `Editor` is a global injected by Creator,
 * not an import — importing it would break `node --test`, which runs outside the
 * editor and never builds one.
 */
/** Scene-script methods that only read; every other one changes the scene and must leave an undo step. */
const READ_ONLY = new Set(['sceneInfo', 'nodeTree', 'findNodes', 'getNode', 'listComponents', 'getComponentProperty', 'listComponentTypes', 'getPrefabInfo', 'undoTargets']);
const isSceneRead = (method) => READ_ONLY.has(method);
exports.isSceneRead = isSceneRead;
const createBridge = () => {
    const editor = globalThis.Editor;
    return {
        request: (pkg, message, ...args) => editor.Message.request(pkg, message, ...args),
        scene: async (method, args = []) => {
            const call = (name, list) => editor.Message.request('scene', 'execute-scene-script', {
                name: exports.EXTENSION_NAME,
                method: name,
                // Creator spreads `args` into the method call; scene.ts methods take the whole list as one parameter.
                args: [list],
            });
            const run = () => call(method, args);
            const commands = method === 'runBatch' ? args[0].commands : undefined;
            const writes = commands?.filter((command) => !(0, exports.isSceneRead)(command.method));
            if ((0, exports.isSceneRead)(method) || writes?.length === 0)
                return run();
            // Direct engine edits bypass the editor's undo stack. Wrapping the call in the editor's own recording
            // (what its panels do) makes `undo` revert it. A recording only tracks the nodes it is given, not their
            // descendants, so give it every node the edit names plus that node's parent (covers create/delete/reparent).
            // A bare `snapshot` is the fallback: it adds no undo step for property edits.
            const request = (message, ...rest) => editor.Message.request('scene', message, ...rest);
            let undoId;
            try {
                // Keep property maps, scripts and new subtrees out of this extra IPC request.
                const targets = (writes?.map((command) => command.options) ?? args).map((raw) => {
                    const { uuid, path, parentUuid, parentPath } = (raw ?? {});
                    return { uuid, path, parentUuid, parentPath };
                });
                const uuids = await call('undoTargets', targets);
                if (uuids.length > 0)
                    undoId = await request('begin-recording', uuids);
            }
            catch {
                undoId = undefined;
            }
            const recording = undoId !== undefined && undoId !== null;
            if (writes && !recording)
                throw new Error('Cannot start grouped undo. No batch edits were run.');
            let result;
            try {
                result = await run();
            }
            catch (err) {
                if (recording)
                    await request('cancel-recording', undoId).catch(() => undefined);
                throw err;
            }
            if (recording) {
                await request('end-recording', undoId).catch(() => {
                    if (writes)
                        throw new Error('Batch ran but grouped undo could not be confirmed. Inspect changes before retrying.');
                });
            }
            else
                await request('snapshot').catch(() => undefined);
            return result;
        },
        selection: () => editor.Selection.getSelected('node'),
        select: (uuids) => {
            editor.Selection.clear('node');
            if (uuids.length > 0)
                editor.Selection.select('node', uuids);
        },
        getProjectSetting: (pkg, key) => editor.Profile.getProject(pkg, key),
        setProjectSetting: (pkg, key, value) => editor.Profile.setProject(pkg, key, value),
        projectPath: () => editor.Project.path,
        editorVersion: () => editor.App.version,
        appPath: () => editor.App.path,
        capture: async () => {
            // The Scene view is a webview titled "3D Engine WebView"; `electron` only exists inside Creator.
            const { webContents } = require('electron');
            const view = webContents.getAllWebContents().find((w) => w.getTitle() === '3D Engine WebView' || w.getURL().includes('3d-webview'));
            if (!view)
                throw new Error('The Scene view is not open — open the Scene panel in the editor first.');
            const image = await view.capturePage();
            const { width, height } = image.getSize();
            return { width, height, png: image.toPNG() };
        },
    };
};
exports.createBridge = createBridge;
//# sourceMappingURL=bridge.js.map