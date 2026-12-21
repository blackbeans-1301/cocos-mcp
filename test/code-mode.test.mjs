import { test } from 'node:test'
import assert from 'node:assert/strict'
import { callTool, createToolSession, visibleTools } from '../dist/tools/index.js'
import { handleMessage } from '../dist/mcp/protocol.js'

function setup(params = 'profile=code', scene = async method => ({ method, name: 'Game' })) {
  const requests = []
  const ctx = createToolSession({ bridge: {
    scene: async (method, args) => { requests.push([method, args]); return scene(method, args) },
  } }, new URLSearchParams(params))
  const run = async (code, extra = {}) => callTool('execute_code', { timeoutMs: 20000, code, ...extra }, ctx)
  return { ctx, requests, run }
}

test('code profile hides direct calls and honors session groups in search, signatures and execution', async () => {
  const { ctx, run } = setup('profile=code&groups=node')
  assert.deepEqual(visibleTools(ctx).map(t => t.name), ['search_tools', 'get_tool_definition', 'execute_code', 'manage_tools'])
  const direct = await handleMessage({ jsonrpc: '2.0', method: 'tools/call', id: 1, params: { name: 'node_find' } },
    ctx, { name: 'test', version: '0' }, () => 'id')
  assert.equal(direct.body.error.code, -32602)
  const { result } = await callTool('search_tools', { query: 'node_find', limit: 2 }, ctx)
  assert.equal(result.tools[0].name, 'node_find')
  const info = await callTool('get_tool_definition', { name: 'node_create', schema: true }, ctx)
  assert.equal(info.result.access, 'write')
  assert.match(info.result.signature, /position\?: Array<number>/)
  assert.ok(info.result.inputSchema)
  await assert.rejects(callTool('get_tool_definition', { name: 'component_dump' }, ctx), /disabled/)
  assert.deepEqual((await run('return [typeof tools.scene_info, typeof tools.node_find]')).result, ['undefined', 'function'])
})

test('isolated JS only sees JSON and approved capabilities, including inside batch', async () => {
  const { run, requests } = setup()
  const value = await run(`
    const target = tools.scene_info()
    let blocked = false
    try { tools.batch({calls:[{tool:'node_create'}]}) } catch { blocked = true }
    return [target.name, input.name, typeof process, typeof require, typeof Editor, typeof tools.node_create, blocked]
  `, { input: { name: 'Tiếng Việt 🎲' } })
  assert.deepEqual(value.result, ['Game', 'Tiếng Việt 🎲', 'undefined', 'undefined', 'undefined', 'undefined', true])
  const denied = await run(`
    return ['editor_script','scene_script','script_write','execute_code','component_call_method','manage_tools'].map(tool => {
      try { tools.batch({calls:[{tool}]}); return false } catch { return true }
    })`, { allowWrites: true })
  assert.deepEqual(denied.result, Array(6).fill(true))
  assert.equal(requests.length, 1)
  const failed = await run('tools.node_create({name:"Title"}); throw Error("partial")', { allowWrites: true })
  assert.match(failed.toolError, /partial.*Writes/)
  assert.equal(requests.length, 2)
})

test('workflow limits stop loops, runaway results, extra calls and invalid code', async () => {
  const { run, requests } = setup()
  assert.match((await run('while(true){}', { timeoutMs: 250 })).toolError, /timeout|interrupted/i)
  assert.match((await run('return "x".repeat(65537)')).toolError, /64 KiB/)
  assert.match((await run('return tools.batch({calls: Array(51).fill({tool:"scene_info"})})')).toolError, /50 calls/)
  assert.match((await run('return 1 + ;')).toolError, /SyntaxError/)
  assert.equal(requests.length, 0)
  await assert.rejects(run('return 1', { timeoutMs: 30001 }), /timeoutMs/)
})

test('disabled tool stays disabled inside a code batch and data errors can be caught', async () => {
  const { run, requests } = setup('profile=code&groups=scene', async () => { throw Error('Scene closed') })
  const response = await run(`
    const errors = []
    try { tools.batch({calls:[{tool:'node_get'}]}) } catch (e) { errors.push(e.message) }
    try { tools.scene_info() } catch (e) { errors.push(e.message) }
    return errors
  `)
  assert.match(response.result[0], /unavailable/)
  assert.match(response.result[1], /Scene closed/)
  assert.equal(requests.length, 1)
})

test('import settings validate a complete patch and preserve sibling sub-assets and generated data', async () => {
  const meta = { importer: 'image', userData: { type: 'sprite-frame' }, subMetas: {
    t: { importer: 'texture', userData: { magfilter: 'linear', minfilter: 'linear' } },
    s: { importer: 'sprite-frame', userData: { packable: true, vertices: { data: [1, 2] } } },
  } }
  const writes = []
  const ctx = { bridge: { request: async (_, message, uuid, value) => {
    if (message === 'query-asset-info') return { uuid: 'img' }
    if (message === 'query-asset-meta') return meta
    writes.push([message, uuid, value])
  } } }
  const run = args => callTool('asset_import_settings', { uuid: 'img', ...args }, ctx)
  assert.equal((await run({})).result.subAssets.length, 2)
  const patch = { subId: 's', settings: { packable: false, pivotX: 0 } }
  assert.equal((await run({ ...patch, dryRun: true })).result.applied, false)
  await assert.rejects(run({ subId: 't', settings: { minfilter: 'nearest', magfilter: 'bad' } }), /Invalid/)
  await assert.rejects(run({ subId: 's', settings: { pivotY: 2 } }), /Invalid/)
  assert.equal(writes.length, 0)
  assert.equal((await run(patch)).result.applied, true)
  assert.deepEqual(writes.map(w => w[0]), ['save-asset-meta', 'reimport-asset'])
  const saved = JSON.parse(writes[0][2])
  assert.deepEqual(saved.subMetas.s.userData, { ...meta.subMetas.s.userData, packable: false, pivotX: 0 })
  assert.deepEqual(saved.subMetas.t, meta.subMetas.t)
  meta.importer = 'fbx'
  meta.userData = { fbx: { saved: 5 } }
  await run({ settings: { 'fbx.animationBakeRate': 30, normals: 1 } })
  assert.deepEqual(JSON.parse(writes[2][2]).userData, { fbx: { saved: 5, animationBakeRate: 30 }, normals: 1 })
})
