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
await check('shapes single fingers and turns a hand', async () => {
  const r = await a.use('hand', { frame: 20, side: 'both', shape: 'Open', fingers: { index: { bend: [1, 0.5, 0], spread: 0.5 }, thumb: 0.4 }, point: [0, 1, 0], palm: [-1, 0, 0] })
  assert.deepEqual([r.left.index, r.right.thumb.bend], [{ bend: [1, 0.5, 0], spread: 0.5 }, [0.4, 0.4, 0.4]], JSON.stringify(r))
  assert.deepEqual((await a.use('hand', { frame: 20, side: 'left', fingers: { ring: 1 } })).left.index.bend, [1, 0.5, 0])
  assert.match((await a.use('hand', { side: 'left', fingers: { index: { bend: [1] } } })).error, /knuckle/)
  await a.use('undo', { steps: 2 })
})
await check('poses from a picture and shows how close it is', async () => {
  const png = path.join(tmp, 'pose.png')
  const drawn = await a.use('skeleton', { frame: 20, path: png })
  assert.equal(Object.keys(drawn.points).length, 18, JSON.stringify(drawn))
  await a.use('skeleton', { frame: 20, path: path.join(tmp, 'pose.json') })
  await a.use('animation', { action: 'new', name: 'From pictures', length: 30 })
  assert.ok((await a.use('reference', { action: 'add', frame: 30, path: png })).image)
  assert.match((await a.use('compare', { frame: 30 })).error, /pose_from/)
  assert.match((await a.use('pose_from', { frame: 30, points: { nose: [1, 1] } })).error, /shoulders/)
  const r = await a.use('pose_from', { frame: 30, points: drawn.points })
  assert.ok(Object.values(r.centimetresOff ?? {}).every((v) => v < 6), JSON.stringify(r))
  assert.ok((await a.use('compare', { frame: 30, size: 300 })).image)
  for (const file of [png, path.join(tmp, 'pose.json')]) assert.equal((await a.use('pose_from', { frame: 0, path: file })).frame, 0)
  assert.deepEqual((await a.use('status')).pictures, [30])
  await a.use('animation', { action: 'delete', name: 'From pictures' })
  await a.use('animation', { action: 'open', name: 'Squat' })
})
await check('joints: says what held a change back, finds a broken knee and repairs it', async () => {
  await a.use('animation', { action: 'new', name: 'Joints', length: 40, loop: false })
  const t = await a.use('turn', { frame: 20, bones: { leftLowerLeg: { pitch: 200 }, head: { yaw: 20 } } })
  assert.deepEqual(t.stopped?.map((s) => [s.joint, s.limit, s.frame]), [['Left knee', '160°', 20]], JSON.stringify(t))
  assert.equal((await a.use('turn', { frame: 20, bones: { leftLowerLeg: { pitch: 60 } } })).stopped, undefined)
  const far = await a.use('reach', { frame: 20, limb: 'left-hand', to: [0.2, 1.3, -0.7] })
  assert.ok(far.tooFarBy > 0.05 && far.stopped.length, JSON.stringify(far))
  const inBatch = await a.use('batch', { steps: [...Array.from({ length: 13 }, (_, k) => ({ do: 'turn', frame: k, bones: { head: { yaw: k } } })), { do: 'turn', frame: 30, bones: { rightLowerLeg: { pitch: -50 } } }] })
  assert.deepEqual(inBatch.results.map((r) => r.stopped[0].joint), ['Right knee'], JSON.stringify(inBatch))
  assert.match((await a.use('joint', { action: 'list', bone: 'left knee' })).now.Bend, /goes from 0 to 160/)
  assert.ok((await a.use('joint', { action: 'list' })).joints.length > 15)
  assert.match((await a.use('joint', { action: 'turn', bone: 'left knee', name: 'bend', value: 90, frame: 20 })).now.Bend, /^90°/)
  // With the switch off everything goes, and nothing is called wrong.
  await a.use('joint', { action: 'natural', on: false })
  for (const [frame, pitch] of [[0, 10], [14, 10], [20, -70], [26, 10], [40, 10]]) assert.equal((await a.use('turn', { frame, bones: { leftLowerLeg: { pitch } } })).stopped, undefined)
  assert.ok(!(await a.use('check')).findings.some((f) => /bends/.test(f.what)))
  assert.match((await a.use('joint', { action: 'fix' })).error, /Keep joints natural/)
  await a.use('joint', { action: 'natural', on: true })
  const found = (await a.use('check')).findings.find((f) => f.where === 'Left knee')
  assert.match(found?.what ?? '', /Left knee bends backwards/)
  const fix = await a.use('joint', { action: 'fix', from: 10, to: 30 })
  assert.deepEqual([fix.fixed[0].joint, fix.left], ['Left knee', undefined], JSON.stringify(fix))
  assert.ok(!(await a.use('check')).findings.some((f) => f.where === 'Left knee'))
  await a.use('undo')
  assert.ok((await a.use('check')).findings.some((f) => f.where === 'Left knee'))
})
await check('a pinned foot stays where it is, whatever the joints say', async () => {
  const foot = async () => (await a.use('status')).limbs.find((l) => l.id === 'left-foot').at
  await a.use('animation', { action: 'new', name: 'Held', length: 30 })
  await a.use('pin', { limb: 'left-foot', from: 0 })
  const before = await foot()
  await a.use('batch', { steps: [{ do: 'move', frame: 15, by: [0, -0.5, 0.4] }, { do: 'turn', frame: 15, bones: { leftUpperLeg: { pitch: 40 }, leftLowerLeg: { pitch: -60 } } }] })
  for (const frame of [0, 8, 15, 22, 30]) { await a.use('frame', { frame }); assert.deepEqual(await foot(), before, `frame ${frame}`) }
})
await check('a hinge, a slider and the rest for a machine, kept in the file', async () => {
  await a.use('animation', { action: 'new', name: 'Machine', length: 30 })
  await a.use('turn', { frame: 10, bones: { Tail2: { yaw: 40 } } })
  const h = await a.use('joint', { action: 'set', bone: 'Tail2', kind: 'hinge', about: 'yaw', from: -5, from_pose: 'to', frame: 10 })
  assert.deepEqual([h.kind, h.direction, h.now.Turn], ['hinge', [0, 1, 0], '40°, goes from -5 to 40'], JSON.stringify(h))
  assert.match((await a.use('turn', { frame: 20, bones: { Tail2: { yaw: 90 } } })).stopped[0].by, /^50°/)
  await a.use('joint', { action: 'set', bone: 'Tail3', kind: 'slider', direction: [0, 1, 0], from: 0, to: 8 })
  const s = await a.use('move', { frame: 20, bone: 'Tail3', by: [0.3, 0.5, 0], from: 'rest' })
  assert.equal(s.stopped?.[0].joint, 'Tail3', JSON.stringify(s))
  assert.match((await a.use('joint', { action: 'list', bone: 'Tail3' })).now.Slide, /^8 cm/)
  assert.equal((await a.use('joint', { action: 'set', bone: 'Tail4', kind: 'ball', tip: 20, twist: 10 })).tip, 20)
  assert.equal((await a.use('joint', { action: 'set', bone: 'Tail5', kind: 'fixed' })).kind, 'fixed')
  for (const [args, say] of [[{ action: 'set', bone: 'Tail1' }, /hinge/], [{ action: 'set', bone: 'Tail1', kind: 'hinge' }, /pitch, yaw or roll/], [{ action: 'set', bone: 'Tail1', kind: 'slider', direction: [0, 1, 0] }, /from_pose/], [{ action: 'turn', bone: 'Tail1', value: 3 }, /hinge or slider first/]]) assert.match((await a.use('joint', args)).error ?? 'no error', say)
  const file = path.join(tmp, 'machine.nekoanim')
  await a.use('save', { path: file })
  assert.equal((await a.use('joint', { action: 'clear', bone: 'Tail2' })).kind, 'free')
  await a.use('open', { path: file, discard: true })
  assert.deepEqual((await a.use('joint', { action: 'list', kind: 'hinge' })).joints.map((j) => j.bone), ['Tail2'])
  for (const name of ['Joints', 'Held', 'Machine']) await a.use('animation', { action: 'delete', name })
  for (const bone of ['Tail2', 'Tail3', 'Tail4', 'Tail5']) await a.use('joint', { action: 'clear', bone })
  await a.use('animation', { action: 'open', name: 'Squat' })
})
await check('plays and exports every animation exactly the same with and without joint limits, broken ones too', async () => {
  const d = mcp()
  await d.use('open', { character: 'ninja' })
  await d.use('joint', { action: 'natural', on: false })
  await d.use('animation', { action: 'new', name: 'Broken', length: 20 })
  await d.use('batch', { steps: [{ do: 'turn', frame: 0, bones: { leftLowerLeg: { pitch: 20 } } }, { do: 'turn', frame: 10, bones: { leftLowerLeg: { pitch: -80 }, head: { yaw: 170 }, rightLowerArm: { yaw: 90 } } }] })
  const out = {}
  for (const on of [false, true]) {
    await d.use('joint', { action: 'natural', on })
    const shown = []
    const names = (await d.use('status')).animations
    for (const name of names) {
      await d.use('animation', { action: 'open', name })
      for (const frame of [0, 10]) { await d.use('frame', { frame }); shown.push(JSON.stringify((await d.use('bones')))) }
    }
    const files = []
    for (const format of ['glb', 'fbx-motion']) { const r = await d.use('export', { path: path.join(tmp, `${on}.${format === 'glb' ? 'glb' : 'fbx'}`), format, overwrite: true }); files.push(fs.readFileSync(r.path)) }
    out[on] = { shown, files, names }
  }
  await d.close()
  assert.equal(out.true.names.length, 8)
  assert.deepEqual(out.true.shown, out.false.shown)
  out.true.files.forEach((f, k) => assert.ok(f.equals(out.false.files[k]), `file ${k} differs`))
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
await check('builds a fight move: flip, speed, pause, borrowed arm, join, and a sword that is drawn', async () => {
  await a.use('animation', { action: 'new', name: 'Jump', length: 40, fps: 60, loop: false })
  await a.use('batch', { steps: [
    { do: 'move', frame: 10, by: [0, -0.2, 0], from: 'rest' }, { do: 'move', frame: 20, by: [0, 0.4, 0], from: 'rest' }, { do: 'move', frame: 32, by: [0, -0.2, 0], from: 'rest' }, { do: 'move', frame: 40, by: [0, 0, 0], from: 'rest' },
  ] })
  const before = await a.use('status')
  const flip = await a.use('spin', { kind: 'backflip', from: 12, to: 30, travel: [0, 0, -1] })
  assert.equal(flip.degreesEachFrame, 20, flip.error)
  assert.match((await a.use('spin', { kind: 'backflip', from: 12, to: 30, turns: 0.5 })).error, /upside down/)
  assert.equal((await a.use('speed', { from: 0, to: 10, speed: 0.5 })).length, 50)
  assert.equal((await a.use('speed', { frame: 42, pause: 4 })).length, 54)
  assert.equal((await a.use('borrow', { animation: 'Squat and wave', part: 'right arm', at: 10, from: 48, to: 60, blend: 4 })).to, 34)
  assert.match((await a.use('borrow', { animation: 'Nope', part: 'head' })).error, /There is:/)
  await a.use('turn', { frame: 30, bones: { head: { yaw: 20 } }, over: [20, 40], fade: 5 })
  const joined = await a.use('join', { animation: 'Squat', blend: 8 })
  assert.equal(joined.startsAt, 46, JSON.stringify(joined))
  assert.equal(joined.fps, 60)
  const holds = await a.use('prop', { action: 'leave', name: 'Sword', bone: 'hips', from: 0, to: 20 })
  assert.deepEqual(holds.changesHands.map((x) => [x.from, x.on]), [[0, 'Hips'], [20, 'RightHand']], holds.error)
  const m = await a.use('measure', { prop: 'Sword' })
  assert.ok(m.metresPerSecond > 1 && m.fast.length, JSON.stringify(m))
  assert.ok((await a.use('export', { path: path.join(tmp, 'fight.glb'), format: 'glb' })).bytes > 1000)
  assert.ok((await a.use('export', { path: path.join(tmp, 'fight.fbx'), format: 'fbx' })).bytes > 1000)
  assert.equal((await a.use('cut', { from: 5, to: 30 })).length, 25)
  await a.use('undo', { steps: 8 })
  const after = await a.use('status')
  assert.deepEqual([after.animation.length, after.animation.keys], [before.animation.length, before.animation.keys])
})
await check('fills in the frames between two key poses the way it is told', async () => {
  const x = async (frame) => { await a.use('frame', { frame }); return (await a.use('status')).limbs.find((l) => l.id === 'right-hand').at[1] }
  await a.use('animation', { action: 'new', name: 'Tween', length: 20 })
  await a.use('batch', { steps: [{ do: 'turn', frame: 0, bones: { spine: { pitch: 0 } } }, { do: 'turn', frame: 20, bones: { spine: { pitch: 60 } } }, { do: 'tween', frame: 5, ease: 'in' }] })
  const [from, to] = [await x(0), await x(20)]
  assert.ok(Math.abs((await x(8)) - from) < Math.abs(to - from) * 0.25)
  const r = await a.use('tween', { frame: 8, between: 1 })
  assert.deepEqual(r.keyFrames, [0, 8, 20], r.error)
  assert.ok(Math.abs((await x(8)) - to) < 1e-3)
  assert.match((await a.use('tween', { frame: 20, between: 0.5 })).error, /between two key poses/)
})
await check('opens the free ninja, and her moves pass the check', async () => {
  const s = await a.use('open', { character: 'ninja', discard: true })
  assert.equal(s.limbs?.length, 4, s.error)
  for (const name of ['Idle', 'Backflip', 'Count to five', 'Greeting']) {
    await a.use('animation', { action: 'open', name })
    const r = await a.use('check')
    assert.equal(r.ok, true, `${name}: ${JSON.stringify(r)}`)
  }
  assert.match((await a.use('open', { path: '/x.glb', character: 'ninja' })).error ?? '', /no file|either/i)
  await a.use('open', { discard: true })
})
await check('works out the skin weights of the ninja, shows them, and keeps them in every file', async () => {
  assert.match((await a.use('weights', { action: 'fix' })).error, /hard: false/)
  await a.use('open', { character: 'ninja', discard: true })
  const before = await a.use('weights', { action: 'check' })
  assert.equal(before.weights, 'as in the file', before.error)
  const t = await a.use('weights', { action: 'test' })
  assert.equal(Object.keys(t.poses).length, 15, t.error)
  const frames = [t.poses['Deep squat']]
  const old = await a.use('picture', { frames, from: ['back'], size: 300, close: 'hips' })
  const r = await a.use('weights', { action: 'fix' })
  assert.ok(r.averageMillimetresOff.legs.now < 0.7 * r.averageMillimetresOff.legs.file, JSON.stringify(r))
  assert.equal(r.poses['Deep squat'].file, before.poses['Deep squat'])
  const now = await a.use('picture', { frames, from: ['back'], size: 300, close: 'hips' })
  assert.notEqual(now.image.data, old.image.data)
  assert.equal((await a.use('view', { old_weights: true })).old_weights, true)
  assert.equal((await a.use('picture', { frames, from: ['back'], size: 300, close: 'hips' })).image.data, old.image.data)
  await a.use('view', { old_weights: false })
  assert.notEqual((await a.use('picture', { frames, from: ['back'], size: 300, close: 'hips', weights_of: 'leftUpperLeg' })).image.data, now.image.data)
  for (const [args, say] of [[{ action: 'fix', even: 20 }, /0\.5 to 6/], [{ action: 'fix', meshes: ['Cape'] }, /There is: .*Body/], [{ action: 'fix', part: 'tail' }, /one of/]]) assert.match((await a.use('weights', args)).error ?? 'no error', say)
  const files = [path.join(tmp, 'bends.glb'), path.join(tmp, 'bends.nekoanim'), path.join(tmp, 'bends.fbx')]
  await a.use('export', { path: files[0] })
  await a.use('save', { path: files[1] })
  await a.use('export', { path: files[2], format: 'fbx' })
  await a.use('weights', { action: 'file' })
  assert.deepEqual((await a.use('weights', { action: 'check' })).poses, before.poses)
  await a.use('undo')
  assert.equal((await a.use('weights', { action: 'check' })).weights, 'changed here')
  for (const file of files) {
    await a.use('open', { path: file, discard: true })
    const own = await a.use('weights', { action: 'check' })
    const legs = own.averageMillimetresOff.legs.now ?? own.averageMillimetresOff.legs
    assert.ok(Math.abs(legs - r.averageMillimetresOff.legs.now) < 0.2, `${file}: ${JSON.stringify(own)}`)
  }
  await a.use('open', { discard: true })
})
await check('adds helper bones, says what each does, and keeps them in every file', async () => {
  await a.use('open', { character: 'ninja', discard: true })
  const before = await a.use('status')
  assert.deepEqual(await a.use('helper_bones', { action: 'list' }), { helperBones: [], canAdd: 14, image: undefined })
  const t = await a.use('weights', { action: 'test' })
  const frames = [t.poses['Hands turned 120°']]
  const old = await a.use('picture', { frames, from: ['front'], size: 300, close: 'left lower arm' })
  const r = await a.use('helper_bones', { action: 'add' })
  assert.equal(r.added?.length, 14, r.error)
  assert.equal(r.added.find((b) => b.bone === 'mixamorig:LeftLeg_helper').does, 'It goes half of the way with mixamorig:LeftLeg.')
  assert.ok(r.averageMillimetresOff.forearms.now < 0.5 * r.averageMillimetresOff.forearms.file, JSON.stringify(r))
  const s = await a.use('status')
  assert.deepEqual([s.helperBones, s.bones, s.animations.slice(0, 3)], [14, before.bones + 14, before.animations.slice(0, 3)])
  assert.notEqual((await a.use('picture', { frames, from: ['front'], size: 300, close: 'left lower arm' })).image.data, old.image.data)
  assert.match((await a.use('bones', { find: 'LeftLeg_helper' }))[0].helper, /half of the way/)
  // They move by themselves, so there is nothing to turn or key.
  for (const [name, args] of [['turn', { bones: { LeftLeg_helper: { pitch: 20 } } }], ['move', { bone: 'LeftLeg_helper', by: [0, 0.1, 0] }], ['spring', { action: 'add', bone: 'LeftLeg_helper' }], ['ik_limb', { bone: 'LeftLeg_helper' }], ['size', { bone: 'LeftLeg_helper', to: 2 }]]) assert.match((await a.use(name, args)).error ?? 'no error', /helper bone and moves by itself.*Use mixamorig:LeftLeg instead/, name)
  for (const [args, say] of [[{ action: 'add', even: 20 }, /0\.5 to 6/], [{ action: 'add', part: 'tail' }, /one of/], [{}, /action/]]) assert.match((await a.use('helper_bones', args)).error ?? 'no error', say)
  assert.deepEqual((await a.use('helper_bones', { action: 'add' })).added, [])
  await a.use('undo')
  const files = ['helped.glb', 'helped.nekoanim', 'helped.fbx'].map((f) => path.join(tmp, f))
  await a.use('export', { path: files[0] })
  await a.use('save', { path: files[1] })
  await a.use('export', { path: files[2], format: 'fbx' })
  await a.use('weights', { action: 'file' })
  assert.equal((await a.use('status')).helperBones, undefined)
  for (const file of files) {
    const open = await a.use('open', { path: file, discard: true })
    // In a file for other programs her sword is one more part of her.
    assert.equal(open.bones, before.bones + 14 + (file.endsWith('.nekoanim') ? 0 : before.props.length), open.error)
    // An FBX has no place to say that a bone is a helper: there they are bones with keys.
    assert.equal(open.helperBones, file.endsWith('.fbx') ? undefined : 14, file)
    assert.equal((await a.use('helper_bones', { action: 'list' })).canAdd, 0, file)
  }
  await a.use('open', { discard: true })
  assert.match((await a.use('helper_bones', { action: 'add' })).error, /hard: false/)
})
await check('opens the walker, and springs say what they do', async () => {
  const s = await a.use('open', { character: 'machine', discard: true })
  assert.equal(s.parts, 24, s.error)
  assert.ok(s.springs.includes('Turret angle'))
  await a.use('animation', { action: 'open', name: 'Fire' })
  const r = await a.use('check')
  assert.equal(r.ok, true, JSON.stringify(r))
  await a.use('spring', { action: 'remove', bone: 'Turret' })
  const made = await a.use('spring', { action: 'add', bone: 'Turret', like: 'Turret', bounce: 0.9 })
  assert.ok(made.biggestSwingDegrees > 5 && made.stillMovingAtTheEnd && made.framesMissing > 0, JSON.stringify(made))
  const calm = await a.use('spring', { action: 'change', bone: 'Turret', bounce: 0.2, add_frames: true })
  assert.ok(!calm.stillMovingAtTheEnd && calm.secondsUntilCalm < 2, JSON.stringify(calm))
  // Editing works on the keys, so the same command gives the same key whether something swings or not.
  const key = async (off) => {
    await a.use('spring', { action: 'change', bone: 'Turret', off })
    await a.use('batch', { steps: [{ do: 'turn', frame: 48, bones: { Turret: { yaw: 10 } }, add: true }] })
    await a.use('pose', { action: 'key', frame: 50 })
    await a.use('animation', { action: 'copy', name: `Turned ${off}` })
    const at = []
    await a.use('spring', { action: 'change', bone: 'Turret', off: true })
    for (const frame of [46, 48, 50]) { await a.use('frame', { frame }); at.push((await a.use('bones', { find: 'Barrel' }))[0].at) }
    await a.use('undo', { steps: 4 })
    return at
  }
  const [swinging, still] = [await key(false), await key(true)]
  // The body carries the turret and still swings the same in both.
  swinging.forEach((p, k) => p.forEach((x, c) => assert.ok(Math.abs(x - still[k][c]) < 2e-3, `${JSON.stringify(swinging)} and ${JSON.stringify(still)}`)))
  const baked = await a.use('spring', { action: 'bake', bone: 'Turret', copy: true })
  assert.ok(baked.keys > 4 && baked.animation !== 'Fire', JSON.stringify(baked))
  assert.ok((await a.use('spring', { action: 'list' })).some((x) => x.bone === 'Turret' && x.off))
  assert.match((await a.use('spring', { action: 'change', bone: 'Barrel', speed: 2 })).error, /has no spring/)
  assert.match((await a.use('spring', { action: 'add', bone: 'Barrel', speed: 40 })).error, /0\.1 to 12/)
  assert.match((await a.use('export', { path: path.join(tmp, 'x.fbx'), format: 'fbx', springs: 'live' })).error, /glb only/)
  for (const springs of ['baked', 'live']) assert.ok((await a.use('export', { path: path.join(tmp, `walker-${springs}.glb`), springs })).bytes > 1000)
  const back = await a.use('open', { path: path.join(tmp, 'walker-live.glb'), discard: true })
  assert.equal(back.parts, 25, back.error)
  assert.ok(back.springs.includes('Turret angle'), JSON.stringify(back.springs))
  await a.use('open', { discard: true })
})
await check('opens the pumpkin, lists its springs, and moves and sizes any part of it', async () => {
  const s = await a.use('open', { character: 'pumpkin', discard: true })
  assert.deepEqual(s.animations?.map((x) => x.name ?? x), ['Shake', 'Pop', 'Bounce', 'Hide'], JSON.stringify(s))
  const springs = await a.use('spring', { action: 'list' })
  assert.deepEqual(springs.map((x) => x.bone).sort(), ['Leaf', 'Left ear', 'Lid', 'Pumpkin', 'Right ear', 'Stem', 'Sway'])
  for (const name of ['Shake', 'Pop', 'Bounce', 'Hide']) {
    await a.use('animation', { action: 'open', name })
    assert.equal((await a.use('spring', { action: 'list' })).find((x) => x.bone === 'Pumpkin').off === true, name === 'Shake' || name === 'Hide', name)
  }
  await a.use('animation', { action: 'new', name: 'Mine', length: 30 })
  const at = async () => (await a.use('bones', { find: 'Pumpkin' }))[0].at[1]
  const from = await at()
  const moved = await a.use('move', { frame: 10, bone: 'Pumpkin', by: [0, 0.1, 0] })
  assert.ok(Math.abs(moved.at[1] - from - 0.1) < 1e-3, JSON.stringify(moved))
  assert.equal((await a.use('size', { frame: 10, bone: 'Pumpkin', to: 0.5 })).size, 0.5)
  assert.equal((await a.use('keys', { action: 'list' }))['Pumpkin size'], '0 10')
  assert.match((await a.use('size', { bone: 'Pumpkin', to: 0 })).error, /more than 0/)
  await a.use('open', { discard: true })
  assert.match((await a.use('move', { bone: 'head', by: [0, 0.1, 0] })).error, /Use turn/)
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
