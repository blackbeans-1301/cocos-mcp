# Changelog

## 0.3.0

- Add `?profile=code` for a four-tool catalog, with `search_tools`, `get_tool_definition`,
  `execute_code` and `manage_tools`. The existing endpoint still exposes the individual tools.
- Run synchronous workflows in a per-request QuickJS worker. The host limits deadlines,
  data sizes and tool calls. Writes require `allowWrites: true` and an allowed operation.
- Select fields or count matches in node and asset queries. Inspect an attached component
  with `component_schema` for type information without current values.
- Reference earlier results in sequential batches with `{"$ref":"0.uuid"}`.
- Inspect, preview and change image, texture, sprite frame, FBX and glTF settings with
  `asset_import_settings`. Preserve unrelated metadata and reimport once per changed patch.

## 0.2.0

- **Changed default results.** `node_tree` and `node_find` return short pages. Node edits,
  prefab instantiation and component edits use short replies. For the previous shapes, use
  `mode: "full"` on the individual tool without paging or connect to `/mcp?mode=full`.
- MCP returns compact JSON. Use `responseMode: "summary"` to keep only batch counts and errors.
- Compatible read batches run in one scene call. Use `groupUndo: true` for one undo record across
  transform and component property writes. A multi-property edit now has one undo step.
- Clients can choose tool groups at connection time or change them with `manage_tools`.

## 0.1.2

Runs on **Cocos Creator 3.8.3** as well as 3.8.8.

- `package.json`: `editor` is now `^3.8.3` (it was `^3.8.8`, which made the Extension Manager refuse to
  install on 3.8.3).
- 3.8.3 ships Electron 13 / Node 14, which cannot load `node:`-prefixed builtins, so every import uses the
  bare name (`os`, `fs`, `path`, `http`, `crypto`, `net`). The `node:` specifiers made the extension's main
  process fail to load (`Cannot find module 'node:os'`).
- Replaced APIs that only exist in newer Node: `crypto.randomUUID` (14.17+) is built from `randomBytes`, and
  `fs.cpSync` (16.7+) is a small recursive copy — skill installation works on 3.8.3.
- TypeScript target is ES2020, so the shipped `dist/` holds no syntax newer than the editor's V8.
- `asset_mkdir` returns the existing folder instead of calling `create-asset` on it: on 3.8.3 that call never
  answers (Creator waits on an overwrite dialog) and the tool call hung forever.
- `component_add` answers `alreadyPresent` instead of failing with the engine's "already contains the same
  component"; `node_create` no longer aborts half-way when a component brings its own required one
  (`cc.Canvas` adds `cc.UITransform`).
- Verified against a real 3.8.3 editor: every tool group (editor, scene, node, component, prefab, asset,
  script, build, diagnostics) was exercised, including the Scene-view screenshot and a web-mobile build.

## 0.1.1

Fixes found by running every tool against a real project.

- `component_set_property`: values of custom `@ccclass` types (e.g. `@property([FishSkinEntry])`) are now built with
  their class and filled field by field, so `$asset`/`$node` references inside them resolve. Before, they were stored
  as plain objects holding the literal `{"$asset": …}` and broke the data on save. Fields left out keep their values.
- `component_set_property` / `component_get_property`: `property` takes a dotted path (`skins.1.skinName`, `skins.1`).
- `component_dump`: nested `@ccclass` values come back in the settable form; empty reference slots are `null`.
- A `null` (or other JSON) sent as text by a client is read as JSON for non-string properties, so clearing a
  reference no longer stores the string `"null"`. Free-form `value`/`content` parameters now declare every JSON type.
- Partial Vec2/Vec3/Color/Size objects (`{"x": 5}`) keep the components they leave out.
- Unknown asset uuids/urls fail with "No asset found" instead of an opaque download error.
- `node_create` / `node_create_tree`: new nodes take the parent's layer (UI_2D under a Canvas); `layer` overrides it.
- `component_types` lists project components and module classes such as `sp.Skeleton`.
- `scene_info` counts only user nodes, like `node_tree`.
- `prefab_apply` / `prefab_unlink` refuse a node that is not a prefab instance instead of reporting success.
- `project_build` refuses an unsaved scene (Creator's pre-build step stalls on it); `save: true` saves first.
- `project_build` / `build_status` report the folder Creator really wrote (`web-mobile-001`, … when `web-mobile`
  already exists) instead of assuming `<buildPath>/<platform>`.
- `build_cancel` re-reads the task and says when it did not stop (a queued task can ignore `break-task`).
- `editor_console_logs`: lines like `Warn: [Scene] …` forwarded through `console.error` are reported as `warn`.

## 0.1.0

First public release.

- MCP server (Streamable HTTP, loopback only) running inside Cocos Creator 3.8.8.
- 72 tools: editor, scene, node, component, prefab, asset, script, build, diagnostics.
- Panel with status, port setting, client-config copy and one-click setup for Cursor,
  Claude Code, Windsurf, OpenCode, VS Code and Codex CLI.
- Object references in property setters (`$asset`, `$node`, `$component`).
- English and Chinese extension metadata.
- Six agent skills in `skills/` that teach agents how to use the tools; configuring an agent installs them into that agent's skills folder.
