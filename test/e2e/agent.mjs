// What an AI assistant gets: the real desktop app over MCP, on its own and inside an open window.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
// Test the packaged app with APP=release/….AppImage, otherwise the source.
const [cmd, first] = process.env.APP ? [path.resolve(process.env.APP), []] : [path.join(root, 'node_modules/.bin/electron'), [root]]
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neko-agent-'))
const env = { ...process.env, XDG_RUNTIME_DIR: tmp, DISPLAY: '', WAYLAND_DISPLAY: '' }
const start = (args, stdio) => spawn(cmd, ['--ozone-platform=headless', ...first, ...args], { env, stdio })
const until = async (test, what) => { for (let k = 0; k < 300; k++) { if (await test()) return; await new Promise((r) => setTimeout(r, 100)) } throw new Error(`Waited too long for ${what}`) }

function mcp() {
  const p = start(['--mcp'], ['pipe', 'pipe', 'ignore'])
  const waiting = new Map()
  let n = 0
  readline.createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m) }) // anything but JSON would break a real client too
  const ask = (method, params) => new Promise((r) => { waiting.set(++n, r); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`) })
  return {
    ask,
    async use(name, args = {}) {
      const { result } = await ask('tools/call', { name, arguments: args })
      const value = result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text)
      return Object.assign(value, { image: result.content[1] })
    },
    close: () => new Promise((r) => { p.on('exit', r); p.stdin.end() }),
  }
}
let failed = 0
const check = async (name, run) => { try { await run(); console.log(`ok   ${name}`) } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`) } }

const a = mcp()
await check('introduces itself and lists its commands', async () => {
  const hello = await a.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal(hello.result.serverInfo.name, 'neko-animation')
  const { result } = await a.ask('tools/list')
  for (const t of result.tools) assert.ok(t.description && t.inputSchema.type === 'object', t.name)
  assert.ok(result.tools.length > 20)
})
await check('animates with pins, and the feet hold', async () => {
  await a.use('animation', { action: 'new', name: 'Squat', length: 40 })
  const r = await a.use('batch', { steps: [
    { do: 'pin', limb: 'left foot', from: 0 }, { do: 'pin', limb: 'right-foot', from: 0 },
    { do: 'move', frame: 20, by: [0, -0.3, 0] }, { do: 'turn', frame: 20, bones: { spine1: { pitch: 25 }, head: { pitch: -15 } } },
    { do: 'reach', frame: 20, limb: 'left-hand', to: [0.2, 1, 0.5], bend: [0, -1, 0] }, { do: 'hand', frame: 20, side: 'both', shape: 'Fist' },
    { do: 'pose', action: 'copy', frame: 0, to: [40] },
  ] })
  assert.equal(r.steps, 7, r.error)
  await a.use('frame', { frame: 20 })
  const s = await a.use('status')
  assert.match(s.window, /hidden/)
  const at = Object.fromEntries(s.limbs.map((l) => [l.id, l.at]))
  assert.deepEqual(at['left-hand'], [0.2, 1, 0.5])
  assert.ok(Math.abs(at['left-foot'][1] - 0.095) < 1e-3)
  assert.equal((await a.use('check')).ok, true)
})
await check('the checker finds a foot through the floor and a slide', async () => {
  await a.use('batch', { steps: [{ do: 'unpin', limb: 'left-foot', all: true }, { do: 'reach', frame: 10, limb: 'left-foot', by: [0.1, -0.05, 0.1], from: 'rest' }] })
  const r = await a.use('check')
  assert.ok(r.findings.some((f) => /below the floor/.test(f.what)), JSON.stringify(r))
  await a.use('undo')
  assert.equal((await a.use('check')).ok, true)
})
await check('mistakes are explained and change nothing', async () => {
  const before = await a.use('status')
  for (const [name, args, say] of [
    ['turn', { bones: { hed: { yaw: 5 } } }, /No bone called/], ['turn', { bones: { head: { yew: 5 } } }, /yew/], ['reach', { limb: 'left-hand', to: [1, 2] }, /list of 3/],
    ['frame', { frame: 999 }, /outside/], ['nonsense', {}, /no command/i], ['open', {}, /discard/], ['open', { path: '/nowhere.glb', discard: true }, /no file/i],
    ['batch', { steps: [{ do: 'move', frame: 5, by: [0, 0.2, 0] }, { do: 'face', shapes: { grin: 1 } }] }, /Step 2.*Nothing was changed/s],
  ]) assert.match((await a.use(name, args)).error ?? 'no error', say, name)
  const after = await a.use('status')
  assert.deepEqual([after.animation, after.undo], [before.animation, before.undo])
})
await check('shows a picture', async () => {
  const r = await a.use('picture', { frames: [0, 20], from: ['front'], size: 200 })
  const png = Buffer.from(r.image.data, 'base64')
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [400, 250])
  assert.ok(png.length > 8000, 'the picture is empty')
})
const project = path.join(tmp, 'squat.nekoanim')
await check('saves, exports and never overwrites by accident', async () => {
  assert.equal((await a.use('save', { path: project })).path, project)
  assert.match((await a.use('save', { path: project })).error, /already exists/)
  const fbx = await a.use('export', { path: path.join(tmp, 'squat.glb'), format: 'fbx', all: false })
  assert.equal(path.basename(fbx.path), 'squat.fbx')
  assert.equal(fs.readFileSync(fbx.path).subarray(0, 18).toString(), 'Kaydara FBX Binary')
  assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.endsWith('.part')), [])
})
await check('imports motion made elsewhere and exports it with a sword', async () => {
  const motion = await a.use('export', { path: path.join(tmp, 'motion.fbx'), format: 'fbx-motion' })
  const r = await a.use('import', { paths: [motion.path] })
  assert.equal(r.open, 'Squat and wave 2', JSON.stringify(r))
  assert.match((await a.use('import', { paths: ['/nowhere.fbx'] })).error, /no file/)
  assert.equal((await a.use('prop', { action: 'add', grip: true, turn: { pitch: 10 } }))[0].turn.pitch, 10)
  assert.match((await a.use('prop', { action: 'change', name: 'axe' })).error, /There is: Sword/)
  assert.match((await a.use('batch', { steps: [{ do: 'prop', action: 'add', path: '/x.glb' }] })).error, /inside a batch/)
  assert.deepEqual((await a.use('status')).props, ['Sword'])
  assert.ok((await a.use('export', { path: path.join(tmp, 'armed.fbx'), format: 'fbx' })).bytes > (await a.use('export', { path: path.join(tmp, 'bare.fbx'), format: 'fbx-motion' })).bytes)
})
await a.close()

const win = start([`--user-data-dir=${path.join(tmp, 'profile')}`], 'ignore')
await check('works inside the window that is already open, and two assistants share it', async () => {
  await until(() => fs.existsSync(path.join(tmp, 'neko-animation.sock')), 'the window')
  assert.equal(fs.statSync(path.join(tmp, 'neko-animation.sock')).mode & 0o777, 0o600)
  const [b, c] = [mcp(), mcp()]
  const opened = await b.use('open', { path: project })
  assert.equal(opened.animation?.name, 'Squat', opened.error)
  await b.use('animation', { action: 'change', name: 'Shared' })
  const seen = await c.use('status')
  assert.equal(seen.animation.name, 'Shared')
  assert.match(seen.window, /person has open/)
  await Promise.all([b.close(), c.close()])
  const out = await new Promise((r) => { let s = ''; const p = start(['--call', 'status'], ['ignore', 'pipe', 'ignore']); p.stdout.on('data', (d) => { s += d }); p.on('exit', () => r(JSON.parse(s))) })
  assert.equal(out.animation.name, 'Shared')
})
win.kill()
await new Promise((r) => win.on('exit', r))
fs.rmSync(tmp, { recursive: true, force: true })
console.log(failed ? `${failed} failed` : 'all assistant checks passed')
process.exit(failed ? 1 : 0)
