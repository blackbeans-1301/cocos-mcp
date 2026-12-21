# ccreator-mcp

> by the [AdsCraft](https://adscraft.app) team · MIT licensed

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

An open **MCP server for Cocos Creator 3.8**. It lets AI assistants (Claude Code,
Cursor, Windsurf, …) read and drive the project open in the editor over the
[Model Context Protocol](https://modelcontextprotocol.io): inspect the scene tree,
create and edit nodes and components, manage prefabs and assets, run scripts, and
start builds.

Built by [AdsCraft](https://adscraft.app) — a playable-ads platform for Cocos
Creator. This extension is a stand-alone tool and does not require AdsCraft.

```
AI client  ──HTTP (127.0.0.1)──►  ccreator-mcp (in the editor)  ──►  Cocos Creator 3.8.3 – 3.8.8
   Claude Code / Cursor                /mcp endpoint                    scene · assets · build
```

- **78 tools** for editing, inspection, builds, diagnostics, batching and Code Mode.
- **Streamable HTTP** on `http://127.0.0.1:3945/mcp` — attaches to a running editor.
- **Self-contained extension**. Code Mode loads bundled QuickJS WASM on demand.
  No extra server or npm installation is required in the editor.
- **Loopback only** — binds `127.0.0.1` and rejects non-loopback `Origin`/`Host`.

## Requirements

- **Cocos Creator 3.8.3 or newer** (the `editor` field accepts `3.8.3` and up; it is developed on
  `3.8.3` and `3.8.8`). Creator 3.8.3 ships Electron 13 / Node 14, so the build avoids `node:`
  import specifiers and other APIs newer than Node 14.
- Node.js 18+ for development only (the editor ships its own runtime).

## Install

Download `ccreator-mcp-<version>.zip` from the
[latest release](https://github.com/blackbeans-1301/cocos-mcp/releases/latest), then in Creator open
**Extension → Extension Manager → Import** and pick the zip. Restart the editor.

Or clone this repository and import the folder instead:
**Extension → Extension Manager → Import**, and select the repository folder (the
one containing `package.json`). Restart the editor. The MCP server starts
automatically unless you turn it off in the panel (**Extension → ccreator-mcp**,
or `Cmd/Ctrl+Shift+M`).

The compiled `dist/` is committed, so the folder is importable as-is.

### Build from source

```bash
npm install
npm run build
```

## Connect an AI client

The endpoint is shown in the panel. Default:

```
http://127.0.0.1:3945/mcp
```

**Claude Code**

```bash
claude mcp add --transport http ccreator-mcp http://127.0.0.1:3945/mcp
```

**Cursor / any client with an `mcp.json`**

```json
{
  "mcpServers": {
    "ccreator-mcp": { "type": "http", "url": "http://127.0.0.1:3945/mcp" }
  }
}
```

### Auto-configure

You do not have to hand-edit those files. Open **Extension → ccreator-mcp →
Coding agents** and click **Configure** per agent (or **Configure all detected**).
Supported: Cursor, Claude Code, Windsurf, OpenCode, VS Code (workspace
`.vscode/mcp.json`), Codex CLI. Other servers in those files are preserved, an
invalid-JSON file is left untouched, and changing the port rewrites the endpoint
in every agent already configured.

The same writer is available from a shell, handy for a dotfiles/onboarding script:

```bash
node dist/cli.js --list                 # show the agents found on this machine
node dist/cli.js                        # add to every detected agent
node dist/cli.js --remove               # remove from every agent
node dist/cli.js --agent cursor --add   # one agent
```

Keep Creator open with the project you want to work on — the tools act on the
*open* editor, not on files on disk.

The default port is **3945** (deliberately uncommon — `3000` collides with most
dev servers). Change it in the panel (**Extension → ccreator-mcp → Port → Save &
restart**); the choice is remembered per project. `CCREATOR_MCP_PORT` in the
environment is the fallback when no port is set in the panel. The panel always
shows the port actually in use.

## Panel

**Extension → ccreator-mcp** (or `Cmd/Ctrl+Shift+M`) opens a small panel that
shows whether the server is running, the endpoint, the tool count, and lets you
turn the server on/off, change the port, copy a ready-to-paste client config,
configure your coding agents, and restart the server.

## Code Mode

Use the normal `/mcp` URL for all tools. For a small initial catalog use
`http://127.0.0.1:3945/mcp?profile=code`. This advertises four tools.

| Tool | Use |
|---|---|
| `search_tools` | Search enabled operations with `{"query":"node find","limit":5}`. Omit the query and use `limit: 100` for a list. |
| `get_tool_definition` | Request `{"name":"node_find","schema":true}` for the TypeScript input signature and full JSON constraints. |
| `execute_code` | Run a synchronous JavaScript function body. Use `tools.name(args)`, `input` and an explicit `return`. |
| `manage_tools` | Change which groups the workflow can use for this session. |

The code profile exposes the same four tools even with `&groups=editor,scene,node,component`.
In the normal profile include the `code` group when filtering if you need discovery and execution.
Search results marked `direct` require the normal endpoint. For example, raw scripts, component
method invocation, file writes and project builds stay outside the workflow API.

Example arguments for `execute_code` to count buttons without returning a hierarchy

```json
{
  "input": {"path": "Canvas"},
  "code": "return tools.node_find({path: input.path, component: 'cc.Button', countOnly: true})"
}
```

For a write, set `allowWrites: true` on that request. The following function body groups the changes
into one undo step and refuses a partial page.

```js
const page = tools.node_find({path: input.path, name: "Icon", maxNodes: 49, fields: ["uuid"]})
if (page.hasMore) throw Error("Narrow the scope before editing")
if (!page.nodes.length) return {completed: 0}
const calls = page.nodes.map(({uuid}) => ({
  tool: "node_set_transform", args: {uuid, active: false}
}))
return tools.batch({calls, groupUndo: true, responseMode: "summary"})
```

**Limits and side effects**

- Each request runs in a new worker with [QuickJS](https://github.com/justjake/quickjs-emscripten)
  and a 16 MiB guest heap. No Node globals, direct Editor access or persistent guest state.
  Only JSON crosses the tool boundary. Keep untrusted data in `input`, separate from source.
- The host checks the enabled groups and an explicit operation list, including each call in a batch.
  A workflow may issue 50 operations total, so the example allows at most 49 writes after one read.
- The default deadline is 5 seconds including worker startup and Editor calls. Set `timeoutMs`
  up to 30000. Limits are 32 KiB of code, 64 KiB each for input, individual tool arguments and
  final JSON, and 1 MiB per intermediate reply. At most four workflows can run concurrently.
- A thrown error or timeout stops future calls. An Editor request already dispatched may finish
  after timeout. Check the target before retrying. Saving still requires `scene_save`.
  Use direct tools for individual edits to avoid the overhead of starting a worker.

## Compact responses and migration from 0.1

The default endpoint uses compact JSON and short results. Clients that rely on the old result
shapes can connect to `http://127.0.0.1:3945/mcp?mode=full` or pass `"mode":"full"` on an
individual tool that supports it. An explicit tool argument overrides the session default.

### Scene queries

| Call | Result |
|---|---|
| `node_tree {}` | Root and immediate children, up to 50 nodes including the root |
| `node_tree {"path":"Canvas","maxDepth":2,"maxNodes":20}` | Up to 20 nodes in that subtree, two levels below Canvas |
| `node_find {"name":"Icon","component":"cc.Sprite"}` | Matching nodes at any depth |
| `node_get {"path":"Canvas/Icon"}` | One full node with transform and active state |

Both queries return `{nodes,hasMore,nextCursor?}` in traversal order. Each entry includes
`uuid`, `name`, `path`, `childCount` and component names. Set `includeComponents` to false to
omit them, or `includeTransform` to true for position, rotation and scale. When `hasMore` is true,
repeat the same query with `cursor` set to `nextCursor`. Offsets refer to matching nodes.
Restart after edits. A depth limit excludes deeper descendants from all pages.

Full mode without `cursor` or `maxNodes` returns the old nested tree (default depth 6) or the
full array of matches. Supplying either paging option gives flat pages even in full mode.
Page sizes range from 1 to 500. Narrow a search by `uuid`, `path` or `maxDepth`.

For `node_tree`, `node_find` and `asset_query`, use `fields: ["uuid","name"]` for selected keys
or `countOnly: true` for `{count}` across all matches within scope. Counts ignore pagination.
Explicit node fields take precedence over transform and component flags and always give a flat page.
Use `component_schema` with a node and component type for the TypeScript property names, types,
enum values and readonly flags. Use `component_dump` when current values matter.

### Edits and batching

Node writes that previously returned a complete node now return its uuid and path. This includes
the root of a created subtree, prefab instantiation, and component add/remove. A duplicate component
still reports `alreadyPresent`. A single property write returns `{ok:true}`. A multi-property write
reports applied names and stops at the first error, leaving successful changes in one undo record.

Use `batch` for up to 50 calls. By default each edit retains its own undo step and each result
uses that tool's selected mode. For a set of known writes, a request can look like this

```json
{
  "groupUndo": true,
  "responseMode": "summary",
  "calls": [
    {"tool":"node_set_transform","args":{"path":"Canvas/Title","position":[0,40,0]}},
    {"tool":"component_set_properties","args":{"path":"Canvas/Title","type":"cc.Label","properties":{"fontSize":24,"string":"Start"}}}
  ]
}
```

- `responseMode: "summary"` returns `ok`, `completed`, `failed` and `remaining`. On failure,
  `results` includes the errors with zero-based call indices. Omit this option when you need values or IDs.
- Batches made up of `node_get`, `node_tree`, `node_find`, `component_list` and
  `component_get_property` use one scene request. With `groupUndo: true` you can include
  `node_set_transform`, `component_set_property` and `component_set_properties` in the same request.
  Unsupported grouped commands are rejected before execution.
- A batch stops at the first error unless `stopOnError` is false. Earlier changes remain applied.
  Grouping controls undo and does not make the batch atomic.

### Choosing tool groups

For scene work, connect to `http://127.0.0.1:3945/mcp?groups=editor,scene,node,component`.
The optional groups are `code`, `editor`, `scene`, `node`, `component`, `prefab`, `asset`, `script`
(includes diagnostics) and `build`. All are enabled by default. `batch` and `manage_tools` remain visible.

Use `manage_tools` with `{"action":"list"}`, `{"action":"set","groups":["editor","asset"]}`
or `{"action":"reset"}` to restore all groups. Changes affect only the current MCP session.
Refresh `tools/list` after changing groups. The server does not push list notifications.
Use the URL option for clients that cache tool definitions at startup. Groups are a discovery
preference and provide no security isolation.

### Dependent batch calls

Use a single-key object `{"$ref":"0.uuid"}` inside arguments to select a previous result by
zero-based call number. Dot paths may include array indices. References work in summary mode.
Calls execute sequentially with separate undo steps. Grouped undo requires known targets up front.
The combined size of copied values is limited to 1 MiB.

```json
{
  "calls": [
    {"tool":"node_create","args":{"name":"Title","parentPath":"Canvas","components":["cc.Label"]}},
    {"tool":"component_set_property","args":{"uuid":{"$ref":"0.uuid"},"type":"cc.Label","property":"string","value":"Play"}}
  ]
}
```

### Import settings

Use `asset_import_settings` with the parent asset `uuid` or `url` to inspect supported values,
current settings and sub-asset IDs. Pass `subId` to target a texture or sprite frame. Supported
importers include image, texture, sprite-frame, FBX and glTF. Use the returned schema for keys.
For example, supply `"settings":{"minfilter":"nearest","magfilter":"nearest"}` on a texture.
Use `dryRun: true` to preview changes. A changed patch saves the parent metadata once and reimports
the asset. These are asset database changes outside scene undo. Code Mode classifies this tool as a write.

## Tools

**Editor** — `editor_status`, `editor_project_info`, `editor_console_logs`,
`editor_script` (run JS in the editor main process), `scene_script` (run JS in the
engine runtime), `editor_console_clear`, `editor_undo`, `editor_redo`,
`selection_get`, `selection_set`, `project_setting_get`, `project_setting_list`,
`project_setting_set` (experimental), `batch` (run several tools in one request).

`editor_console_logs` is compact by default (no stack frames, long lines cut) and filters by
`type` and `pattern`.

**Scene** — `scene_info`, `scene_list`, `scene_open`, `scene_save`, `scene_create`,
`scene_is_dirty`, `scene_screenshot` (PNG of the Scene view, optionally framing a node).
`scene_open`/`scene_create` refuse while the open scene has unsaved edits (Creator would
open a save dialog that blocks the editor) — pass `save: true` to save it first.

**Node** — `node_tree`, `node_get`, `node_find`, `node_create`, `node_delete`,
`node_duplicate`, `node_rename`, `node_set_transform`, `node_set_parent`,
`node_set_property`, `node_set_sibling_index`, `node_create_tree`. `node_tree` can start at a
node (`uuid`/`path`).

**Component** — `component_list`, `component_add`, `component_remove`,
`component_schema`, `component_get_property`, `component_set_property`, `component_set_properties`,
`component_call_method`, `component_types`, `component_dump` (every property with type, value,
enum choices). Setting or reading a property the component does not have is an error.

**Prefab** — `prefab_list`, `prefab_info`, `prefab_instantiate`,
`prefab_create_from_node`, `prefab_apply`, `prefab_revert`, `prefab_unlink`.

**Asset** — `asset_query`, `asset_info`, `asset_create`, `asset_save`,
`asset_move`, `asset_delete`, `asset_reimport`, `asset_open`, `asset_read`,
`asset_import`, `asset_import_settings`, `asset_copy`, `asset_mkdir`, `asset_dependencies`, `asset_refresh`,
`asset_meta_get`, `asset_meta_set` (import settings). `asset_query` hides sub-assets unless you pass
a `type` and returns `{ total, returned, truncated, assets }`.

**Script** — `script_list`, `script_write` (read one with `asset_read`), `script_diagnostics`
(type-check `assets/` with the project tsconfig; Creator itself only transpiles).

**Build** — `project_build` (accepts `options`; returns at once — poll `build_status`, or `wait` up to 45 s), `build_status` (summary),
`build_options_get`, `build_cancel`.

Nodes and components are addressed by `uuid` (preferred) or `path`
(scene-relative, e.g. `Canvas/Player`). Engine values are passed as JSON:
`Vec3`/`Vec2`/`Quat` from `[x, y, z]`, `Color` from `"#rrggbb"` or `[r, g, b, a]`,
`Size` from `[w, h]`. Object references (assets, nodes, components) use
`{"$asset": uuid|db://url}`, `{"$node": uuid|path}` and
`{"$component": {"node": uuid|path, "type": "cc.Sprite"}}` — e.g. a SpriteFrame is
`{"$asset": "<imageUuid>@f9941"}`.

## Agent skills

The tools tell an agent *what* it can call; the skills in [`skills/`](./skills) teach it *how* to use
them well (preflight, addressing, value formats, the inspect → edit → verify → save loop, UI layers, prefab
pitfalls, script and build workflows). They use the standard `SKILL.md` format.

| Skill | Covers |
|---|---|
| `ccreator-mcp` | start here: preflight, addressing, value formats, saving, undo, safety |
| `cocos-scene-editing` | nodes and components, object references, verification |
| `cocos-ui-building` | Canvas, layers, Label/Sprite/Button/Widget, "not visible" checklist |
| `cocos-assets-prefabs` | asset db, import settings, prefab lifecycle |
| `cocos-scripting` | write, type-check and attach TypeScript components |
| `cocos-build-debug` | builds, logs, screenshots, settings |

The panel's *Configure* button (and `node dist/cli.js`) installs the skills together with the MCP
entry; *Remove* deletes only those folders and leaves your own skills alone:

| Agent | Skills folder |
|---|---|
| Claude Code | `~/.claude/skills/` |
| Cursor | `~/.cursor/skills/` |
| Windsurf | `~/.codeium/windsurf/skills/` |
| OpenCode | `~/.config/opencode/skills/` |
| Codex CLI | `~/.agents/skills/` |
| VS Code (Copilot) | `.github/skills/` in the open project |

Some agents also read each other's folders (Cursor and OpenCode read `~/.claude/skills` and
`~/.agents/skills`), so configuring several agents can list the same skill twice. The copies are
identical and harmless; *Remove* on each agent clears its own.

`npm test` checks that every tool a skill mentions really exists.

## How it works

- **`source/scene.ts`** is the extension's *scene script*: it runs in the engine
  runtime (same context as project scripts) and calls `cc.*` directly. Almost
  every node/component tool goes through it, so the editor API surface this
  project depends on lives in one file.
- **`source/mcp/`** is the protocol: `protocol.ts` (JSON-RPC dispatch),
  `server.ts` (Streamable HTTP transport), `session.ts` (lifecycle).
- **`source/bridge.ts`** is the single seam to the editor — the only place that
  touches `Editor.Message`. That is what makes the whole tool layer testable
  outside Creator with a fake bridge.
- **`source/panel/`** is a small plain-DOM panel: status, endpoint, on/off,
  “copy client config”.

## Security

The endpoint can create and delete assets and run arbitrary scripts in the open
project, so it is deliberately narrow:

- Binds **`127.0.0.1` only** (never `0.0.0.0`).
- Rejects requests whose `Origin` or `Host` is not loopback (DNS-rebinding guard).
- Request bodies are capped at 1 MiB.

`editor_script` and `scene_script` execute the code your AI client sends, by
design. Only connect clients you trust, and close the editor (or disable the
server in the panel) when you are not using it.

## Development

```bash
npm run build      # tsc and the standalone QuickJS bundle → dist/
npm run typecheck  # tsc --noEmit
npm test           # node --test (protocol + HTTP transport, fake bridge)
```

The tests cover the full `initialize → tools/list → tools/call` path over a real
socket, plus session handling, error mapping and the loopback guards. Anything
that needs a live editor (`scene.ts`, the panel) is listed under *Verification*
below.

## Verification

The MCP protocol, HTTP transport and all tool schemas run under `npm test`.
The editor-facing calls are written against the Cocos Creator 3.8 editor API and
the engine API (`cc`); every tool has been exercised inside a real Creator
**3.8.3** build (scene, node, component, prefab, asset, script, build and
diagnostics groups) and against 3.8.8. When you first run it on another 3.8.x
build, check in this order:

1. `editor_status` and `scene_info` — confirms the server and the scene script.
2. `node_tree` — confirms engine reads.
3. `node_create` / `component_add` — confirms engine writes.
4. `asset_query` and `scene_open` — confirm the `asset-db`/`scene` message names
   on your build. `editor_console_logs`, `prefab_create_from_node` and
   `project_build` are the most build-dependent; if one fails, `editor_script`
   can reach the same data directly while the wrapper is corrected here.

## License

MIT © AdsCraft team. See [LICENSE](./LICENSE).
