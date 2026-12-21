/** Run the compiled scene script and the real bridge with only Creator's runtime replaced. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createBridge } from '../dist/bridge.js'
import { callTool } from '../dist/tools/index.js'

const loadScene = new Function('exports', 'require', 'module', 'Editor',
  readFileSync(new URL('../dist/scene.js', import.meta.url), 'utf8'))

function fixture({ recording = true } = {}) {
  const nodes = []
  const add = (name, parent) => {
    const node = {
      name, uuid: 'n' + nodes.length, parent, children: [], components: [], layer: 1, active: true, activeInHierarchy: true,
      position: { x: 1, y: 0, z: 0 }, eulerAngles: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
    }
    parent?.children.push(node)
    nodes.push(node)
    return node
  }
  const root = add('Game')
  const panel = add('Panel', root)
  const a = add('IconA', panel)
  const b = add('IconB', panel)
  const outside = add('IconC', root)
  const component = { type: 'X', a: 0, b: 0, nested: { c: 0 } }
  a.components.push(component)
  add('Editor Scene Hidden', root)
  const cc = {
    director: { getScene: () => root },
    js: { getClassName: (v) => v.type },
    find: (path) => path.split('/').reduce((n, name) => n?.children.find(c => c.name === name), root),
  }
  for (const name of ['Vec3', 'Vec2', 'Quat', 'Color', 'Size', 'Node', 'Component', 'Asset']) cc[name] = class {}
  const scene = {}
  const ipc = []
  const editor = {
    App: { path: '' },
    Message: { request: async (pkg, msg, data) => {
      assert.equal(pkg, 'scene')
      if (msg === 'execute-scene-script') {
        ipc.push(data.method)
        return scene.methods[data.method](...data.args)
      }
      ipc.push([msg, data])
      if (msg === 'begin-recording') return recording ? 123 : null
    } },
  }
  loadScene(scene, name => { assert.equal(name, 'cc'); return cc }, { paths: [] }, editor)
  const previous = globalThis.Editor
  globalThis.Editor = editor
  const bridge = createBridge()
  globalThis.Editor = previous
  const call = (name, args = {}) => callTool(name, args, { bridge })
  const run = async (...args) => {
    const reply = await call(...args)
    assert.ok('result' in reply, reply.toolError)
    return reply.result
  }
  return { a, b, panel, outside, component, ipc, call, run, add }
}

test('node_tree defaults to a shallow page and filters editor nodes, full mode keeps the old shape', async () => {
  const { run, panel, add } = fixture()
  const first = await run('node_tree')
  assert.deepEqual(first.nodes.map(n => n.name), ['Game', 'Panel', 'IconC'])
  assert.equal(first.nodes[0].childCount, 2)
  assert.equal(first.hasMore, false)
  assert.equal(first.nodes[0].position, undefined)
  assert.equal((await run('node_tree', { mode: 'full' })).children[0].children[0].position.x, 1)
  const shallow = await run('node_tree', { uuid: panel.uuid, maxDepth: 0, includeTransform: true, includeComponents: false })
  assert.equal(shallow.nodes.length, 1)
  assert.equal(shallow.nodes[0].scale.x, 1)
  assert.ok(!('components' in shallow.nodes[0]))
  for (let i = 0; i < 55; ++i) add('Child' + i, panel)
  const page = await run('node_tree', { path: 'Panel' })
  assert.equal(page.nodes.length, 50)
  assert.equal(page.nextCursor, 50)
  const last = await run('node_tree', { path: 'Panel', cursor: page.nextCursor })
  assert.equal(last.hasMore, false)
  assert.equal(last.nodes.length, 8)
  assert.equal(new Set([...page.nodes, ...last.nodes].map(n => n.uuid)).size, 58)
})

test('node_find pages count only matching descendants and handle exact limits', async () => {
  const { run, panel } = fixture()
  const query = { uuid: panel.uuid, name: 'Icon', maxNodes: 1 }
  const first = await run('node_find', query)
  assert.equal(first.nodes[0].path, 'Panel/IconA')
  const last = await run('node_find', { ...query, cursor: first.nextCursor, mode: 'full' })
  assert.equal(last.nodes[0].name, 'IconB')
  assert.equal(last.nodes[0].position.x, 1)
  assert.equal(last.hasMore, false)
  assert.ok(!('nextCursor' in last))
  assert.deepEqual(await run('node_find', { ...query, cursor: 5 }), { nodes: [], hasMore: false })
  assert.equal((await run('node_find', { component: 'X', mode: 'full' }))[0].path, 'Panel/IconA')
})

test('pagination and result mode reject invalid inputs before IPC', async () => {
  const { call, ipc } = fixture()
  for (const args of [{ maxDepth: -1 }, { maxNodes: 0 }, { maxNodes: 501 }, { cursor: 0.5 }, { mode: 'oops' }]) {
    await assert.rejects(call('node_tree', args))
  }
  assert.equal(ipc.length, 0)
})

test('projection selects only requested fields, countOnly includes matches beyond the page', async () => {
  const { run, call, panel, a, b } = fixture()
  const options = { uuid: panel.uuid, name: 'Icon', maxNodes: 1 }
  assert.deepEqual(await run('node_find', { ...options, fields: ['uuid'] }),
    { nodes: [{ uuid: a.uuid }], hasMore: true, nextCursor: 1 })
  assert.deepEqual(await run('node_find', { ...options, fields: ['name', 'rotation'], cursor: 1 }),
    { nodes: [{ name: b.name, rotation: b.eulerAngles }], hasMore: false })
  assert.deepEqual(await run('node_find', { ...options, cursor: 1, countOnly: true }), { count: 2 })
  assert.deepEqual(await run('node_tree', { mode: 'full', maxDepth: 1, countOnly: true }), { count: 3 })
  for (const fields of [['__proto__'], ['name', 'name'], [], ['unknown']]) await assert.rejects(call('node_tree', { fields }))
})

test('batch references resolve nested paths, retain values during summary and reject grouped undo', async () => {
  const { run, call, ipc, a } = fixture()
  const calls = [
    { tool: 'node_find', args: { name: 'IconA', fields: ['uuid'] } },
    { tool: 'node_set_transform', args: { uuid: { $ref: '0.nodes.0.uuid' }, layer: 7 } },
    { tool: 'node_get', args: { uuid: { $ref: '1.uuid' } } },
  ]
  await assert.rejects(call('batch', { groupUndo: true, calls }), /separate undo/)
  assert.deepEqual(ipc, [])
  const full = await run('batch', { calls })
  assert.equal(full.results[2].result.layer, 7)
  assert.equal(a.layer, 7)
  assert.deepEqual(await run('batch', { calls, responseMode: 'summary' }), { ok: true, completed: 3, failed: 0, remaining: 0 })
  const bad = ['5.uuid', '0.nodes.5.uuid', '0.constructor', '3.uuid'].map(path => ({ tool: 'node_get', args: { uuid: { $ref: path } } }))
  const failed = await run('batch', { calls: [calls[0], ...bad], stopOnError: false })
  assert.equal(failed.failed, 4)
  assert.match(failed.results[4].error, /failed earlier call/)
})

test('Code Mode can discover targets and group their edits into one recording', async () => {
  const { run, ipc, a, b, outside } = fixture()
  const result = await run('execute_code', {
    code: `const { nodes } = tools.node_find({ path: input.path, name: "Icon", fields: ["uuid"] })
      const calls = nodes.map(({uuid}) => ({tool: "node_set_transform", args: {uuid, layer: 4}}))
      return tools.batch({calls, groupUndo: true, responseMode: "summary"}).completed`,
    allowWrites: true, input: { path: 'Panel' }, timeoutMs: 20000,
  })
  assert.equal(result, 2)
  assert.deepEqual([a.layer, b.layer, outside.layer], [4, 4, 1])
  assert.equal(ipc.filter(v => v[0] === 'begin-recording').length, 1)
})

test('multi-property edits resolve once, preserve partial writes and finish one undo record', async () => {
  const { a, component, ipc, run, call } = fixture()
  const target = { uuid: a.uuid, type: 'X' }
  assert.deepEqual(await run('component_set_properties', { ...target, properties: { a: 1, b: 2 } }),
    { ok: true, applied: ['a', 'b'] })
  assert.deepEqual(ipc, ['undoTargets', ['begin-recording', [a.uuid, a.parent.uuid]], 'setComponentProperties', ['end-recording', 123]])
  const failed = await call('component_set_properties', { ...target, properties: { 'nested.c': 3, missing: 1, b: 5 } })
  assert.match(failed.toolError, /Failed on "missing".*applied before it: nested.c/)
  assert.equal(component.nested.c, 3)
  assert.equal(component.b, 2)
  assert.deepEqual(ipc.at(-1), ['end-recording', 123])
  assert.deepEqual(await run('component_set_property', { ...target, property: 'a', value: 4 }), { ok: true })
  assert.equal((await run('component_set_property', { ...target, property: 'a', value: 5, mode: 'full' })).value, 5)
})

const write = node => ({ tool: 'node_set_transform', args: { uuid: node.uuid, layer: 3 } })
test('grouped batch deduplicates undo targets, honors execution order and suppresses successful payloads', async () => {
  const { a, b, panel, ipc, run } = fixture()
  const calls = [write(a), write(b), write(a)]
  const result = await run('batch', { calls, groupUndo: true, responseMode: 'summary' })
  assert.deepEqual(result, { ok: true, completed: 3, failed: 0, remaining: 0 })
  assert.deepEqual(ipc, ['undoTargets', ['begin-recording', [a.uuid, panel.uuid, b.uuid]], 'runBatch', ['end-recording', 123]])
  const read = { tool: 'node_get', args: { uuid: a.uuid } }
  const reads = await run('batch', { calls: [read, read] })
  assert.equal(reads.results[0].result.layer, 3)
  assert.deepEqual(ipc.slice(4), ['runBatch'])
  const normal = await run('batch', { calls: [write(a), { ...write(b), args: { uuid: b.uuid, mode: 'full' } }] })
  assert.deepEqual(normal.results[0].result, { uuid: a.uuid, path: 'Panel/IconA' })
  assert.equal(normal.results[1].result.layer, 3)
  assert.equal(ipc.filter(v => v[0] === 'begin-recording').length, 3)
})

test('batch reports original indices, partial edits and validation errors with both stop policies', async () => {
  const { run, a, b, component } = fixture()
  const bad = { tool: 'component_set_properties', args: { uuid: a.uuid, type: 'X', properties: { a: 2, bad: 3 } } }
  const calls = [write(a), bad, { tool: 'node_get', args: { path: 1 } }, write(b)]
  const args = { groupUndo: true, responseMode: 'summary', calls }
  const stopped = await run('batch', args)
  assert.equal(stopped.remaining, 2)
  assert.equal(component.a, 2)
  assert.match(stopped.results[0].error, /applied before it: a/)
  assert.equal(b.layer, 1)
  const more = await run('batch', { ...args, stopOnError: false })
  assert.deepEqual(more.results.map(r => r.index), [1, 2])
  assert.equal(b.layer, 3)
})

test('unsupported commands or unavailable recording cannot cause grouped writes', async () => {
  const { call, a, ipc } = fixture({ recording: false })
  await assert.rejects(call('batch', { groupUndo: true, calls: [write(a), { tool: 'scene_script' }] }), /groupUndo/)
  assert.equal(ipc.length, 0)
  assert.match((await call('batch', { groupUndo: true, calls: [write(a)] })).toolError, /No batch edits/)
  assert.equal(a.layer, 1)
})

test('large scenes keep short responses and constant grouped IPC cost', async () => {
  const { panel, add, run, ipc } = fixture()
  const icons = Array.from({ length: 97 }, (_, i) => add('Extra' + i, panel))
  const path = 'Panel'
  const page = await run('node_tree', { path, maxNodes: 100 })
  const full = await run('node_tree', { path, mode: 'full' })
  assert.equal(page.nodes.length, 100)
  assert.equal(page.hasMore, false)
  assert.equal(full.children.length, 99)
  assert.ok(JSON.stringify(page).length < JSON.stringify(full).length / 2)
  ipc.length = 0
  const calls = icons.slice(0, 10).map(write)
  const counts = await run('batch', { calls, groupUndo: true, responseMode: 'summary' })
  assert.equal(counts.completed, 10)
  assert.equal(ipc.length, 4)
  assert.ok(!('results' in counts))
})
