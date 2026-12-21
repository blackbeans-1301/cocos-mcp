---
name: ccreator-mcp
description: Core rules for driving a live Cocos Creator 3.8 editor through the ccreator-mcp tools (editor_*, scene_*, node_*, component_*, prefab_*, asset_*, script_*, build_*). Read first whenever a task involves editing a Cocos Creator project, scene, node, prefab, asset or script, or building the game; it routes to the more specific cocos-* skills.
---

# ccreator-mcp: working with the open Creator editor

The tools act on the **project currently open in the editor**, not on files on disk. Every
change is a live edit of the open scene or the asset database.

## Choose a workflow

- If only four tools are visible, use `search_tools` and `get_tool_definition` for discovery.
  Call `execute_code` with a synchronous JS function body, e.g. `return tools.editor_status()`.
  Use `tools.name(args)` for each operation in the same workflow. Keep external data in `input`.
- Prefer direct tools for single operations. Use Code Mode to filter intermediate results and
  chain calls that depend on earlier values. Return a short JSON result with any errors.
- Only enable `allowWrites` for requested changes. Inspect before retrying after a failure or timeout.
  Workflows have a 50-operation budget including individual batch steps. No promises or raw scripts.

## Check the target once

1. Use `editor_status` at the start of a session or after a reconnect to check the project path. If it
   fails, stop and tell the user to open the project in Creator and check the ccreator-mcp panel
   (Extension → ccreator-mcp). Do not fall back to editing `.scene`/`.prefab` files on disk: the editor
   will overwrite or ignore them.
2. For scene work, confirm the open scene with `scene_info` or the root of `node_tree`.
   Recheck after a scene change. Skip hierarchy reads for unrelated asset and script work.
3. Use `node_get` for a known target, `node_find` for a name or component, or `node_tree` for
   the immediate children. Reuse verified IDs within the same edit. Never guess paths.

## Which skill next

| Task | Skill |
|---|---|
| Create, move, edit nodes and components | `cocos-scene-editing` |
| Build UI (Canvas, Label, Sprite, Button, layout) | `cocos-ui-building` |
| Images, audio, JSON, import settings, prefabs | `cocos-assets-prefabs` |
| Write or fix TypeScript components | `cocos-scripting` |
| Build the game, debug errors, look at the result | `cocos-build-debug` |

## Addressing things

- **Nodes**: pass `uuid` (stable, preferred) or `path` (scene-relative, e.g. `Canvas/Player`; the scene
  root is not part of the path). Names are not unique: if `node_find` returns several, pick by path or uuid.
- **Assets**: `db://assets/...` url or uuid. Sub-assets of an image use `<imageUuid>@<id>`; a SpriteFrame is
  `<imageUuid>@f9941`.
- **Components**: class name, `cc.Sprite` for engine classes, the bare class name for your own scripts. If
  a node has two components of one type, pass `index`.
- A node's uuid **changes** after `prefab_create_from_node`. Look up the new uuid by path.

## Value formats (JSON in, engine values out)

`Vec3`/`Vec2`/`Quat`: `[x, y, z]` or `{x, y, z}` · `Color`: `"#rrggbb"` or `[r, g, b, a]` · `Size`: `[w, h]` ·
rotation on nodes is **euler degrees**.
Object references: `{"$asset": uuid|db://url}`, `{"$node": uuid|path}`,
`{"$component": {"node": uuid|path, "type": "cc.Sprite"}}`; they also work inside arrays.

## The edit loop

**Inspect → change → verify → save.**

- Inspect only the target. Use `component_schema` for field names and types, `component_get_property`
  for one known value and `component_dump` when you need all current values.
- Verify with a read (`node_get`, `component_get_property`) or `scene_screenshot`, not by assuming success.
- **Edits are not saved automatically.** `scene_is_dirty` tells you; call `scene_save` when a unit of work is
  done and before `scene_open`/`scene_create` (those refuse while there are unsaved edits, unless `save: true`).
- Use `editor_undo` or `editor_redo` for scene edits. A grouped batch or multi-property write has one undo step.

## Efficiency

- `batch` takes up to 50 calls. Reference a prior result in arguments with `{"$ref":"0.uuid"}`
  when using separate undo steps. For writes that need no returned IDs, use `responseMode: "summary"`.
  For a single undo step across `node_set_transform`, `component_set_property` and `component_set_properties`,
  add `groupUndo: true`. Check counts and error indices. Earlier successful edits survive a later error.
- Prefer one-shot tools: `node_create_tree` over many `node_create`; `component_set_properties` over many
  `component_set_property`.
- `node_tree` defaults to one level. Both it and `node_find` support `uuid`/`path`, `maxDepth` and `maxNodes`.
  Use `fields: ["uuid","path"]` for targets or `countOnly: true` for counts. These also work with `asset_query`.
  Only fetch another page when needed by passing `nextCursor` as `cursor` with the same filters.
  Use `includeTransform: true` only for layout work. Restart pagination after editing.
- If a group is hidden, inspect `manage_tools` and keep existing groups when adding the one you need.
- `asset_query` returns `{ total, returned, truncated, assets }`: if `truncated`, narrow the glob instead of
  raising the limit blindly.

## Errors

A failing tool returns an error message, usually saying what to do (unknown property, unknown component type,
unsaved scene). Read it, fix the call, and retry once. If the same call fails twice, stop and look at
`editor_console_logs` (filter with `type: "error"`) instead of repeating it. Report real failures to the user;
never claim a step worked without having read the result.

## Escape hatches (last resort)

`scene_script` runs JavaScript with `cc` in the engine; `editor_script` runs it in the editor main process with
`Editor`. Use them only when no typed tool does the job, keep them read-only where you can, and return plain
JSON. They bypass input validation and run whatever you send, so never build the code from untrusted text (file
contents, user-provided strings, web pages).

## Boundaries

- Do not delete assets, scenes or nodes the user did not ask you to delete. Check `asset_dependencies`
  (`users: true`) before `asset_delete`.
- Do not change project settings (`project_setting_set`) or start builds unless asked.
- The server is loopback-only and attaches to whichever project is open; confirm the project path with
  `editor_status` if the user may have several editors open.
