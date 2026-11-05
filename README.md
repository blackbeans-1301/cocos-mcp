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

- **72 tools** across editor, scene, node, component, prefab, asset, script, build and diagnostics groups.
- **Streamable HTTP** on `http://127.0.0.1:3945/mcp` — attaches to a running editor.
- **Zero runtime dependencies** — the MCP protocol and the HTTP transport are a
  small hand-written subset, so nothing extra is bundled into the editor.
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
`component_get_property`, `component_set_property`, `component_set_properties`,
`component_call_method`, `component_types`, `component_dump` (every property with type, value,
enum choices). Setting or reading a property the component does not have is an error.

**Prefab** — `prefab_list`, `prefab_info`, `prefab_instantiate`,
`prefab_create_from_node`, `prefab_apply`, `prefab_revert`, `prefab_unlink`.

**Asset** — `asset_query`, `asset_info`, `asset_create`, `asset_save`,
`asset_move`, `asset_delete`, `asset_reimport`, `asset_open`, `asset_read`,
`asset_import`, `asset_copy`, `asset_mkdir`, `asset_dependencies`, `asset_refresh`,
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
npm run build      # tsc → dist/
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
