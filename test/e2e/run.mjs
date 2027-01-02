// Uses the app the way a person does: real mouse, real keyboard, real downloads.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch } from './browser.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neko-animation-e2e-'))
let passed = 0
/** A camera that was just moved only counts for the handles once it has been drawn. */
const drawn = (page) => page.evaluate(async () => { for (let k = 0; k < 2; k++) await new Promise((r) => requestAnimationFrame(r)) })
const check = async (name, fn) => {
  await fn()
  passed++
  console.log('ok  ', name)
}

/** Picks one of the characters that come with the app. */
const example = async (page, name) => {
  await page.click('#top >> text="Examples"')
  await page.click(`#examples >> text="${name}"`)
}

async function editing() {
  const { page, close, errors } = await launch()
  const js = (fn, arg) => page.evaluate(fn, arg)
  const where = (id) => js((id) => {
    const { ed, view } = window.nekoAnimation
    const i = id === 'hips' ? ed.rig.human.get('center:hips') : typeof id === 'string' && id.endsWith('*') ? ed.limbs.find((l) => l.id === id.slice(0, -1)).middle : ed.limbs.find((l) => l.id === id).end
    const p = view.joints().find((j) => j.i === i)
    const box = document.querySelector('#view').getBoundingClientRect()
    const m = ed.rig.nodes[i].object.matrixWorld.elements
    return { x: p.x + box.x, y: p.y + box.y, world: [m[12], m[13], m[14]] }
  }, id)
  const drag = async (from, dx, dy) => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 5 })
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 5 })
    await page.mouse.up()
    await page.waitForTimeout(60)
  }
  const far = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]))
  await js(() => window.nekoAnimation.ed.newClip(false))

  await check('dragging a hand with IK moves the hand to the pointer', async () => {
    const a = await where('left-hand')
    await drag(a, -70, 50)
    const b = await where('left-hand')
    assert.ok(Math.hypot(b.x - a.x + 70, b.y - a.y - 50) < 3, `hand is at ${b.x - a.x}, ${b.y - a.y}`)
    assert.equal(await js(() => window.nekoAnimation.ed.canUndo), 'Move left hand')
  })
  await check('one drag is one undo step', async () => {
    const before = await where('left-hand')
    await page.keyboard.press('Control+z')
    assert.ok(far((await where('left-hand')).world, before.world) > 0.05)
    assert.deepEqual(await js(() => Object.keys(window.nekoAnimation.ed.clip.tracks)), [])
    await page.keyboard.press('Control+Shift+z')
    assert.ok(far((await where('left-hand')).world, before.world) < 1e-6)
  })
  await check('pinned feet stay put while the body is dragged with the gizmo', async () => {
    await page.click('.limb-row:nth-child(3) .pin')
    await page.click('.limb-row:nth-child(4) .pin')
    const [l, r] = [await where('left-foot'), await where('right-foot')]
    await page.keyboard.press('End')
    const hips = await where('hips')
    await page.mouse.click(hips.x, hips.y)
    await page.waitForTimeout(100)
    // The up arrow of the gizmo sits above the joint.
    await drag({ x: hips.x, y: hips.y - 42 }, 0, 60)
    const low = await where('hips')
    assert.ok(hips.world[1] - low.world[1] > 0.1, `hips moved ${hips.world[1] - low.world[1]}`)
    for (const f of [0, 13, 37, 60]) {
      await js((f) => window.nekoAnimation.ed.setFrame(f), f)
      assert.ok(far((await where('left-foot')).world, l.world) < 1e-4 && far((await where('right-foot')).world, r.world) < 1e-4, `foot slid at ${f}`)
    }
  })
  await check('dragging a knee swings it and leaves the pinned foot alone', async () => {
    await page.keyboard.press('End')
    const [knee, foot] = [await where('left-foot*'), await where('left-foot')]
    await drag(knee, 30, 0)
    assert.ok(far((await where('left-foot*')).world, knee.world) > 0.03)
    assert.ok(far((await where('left-foot')).world, foot.world) < 1e-4)
  })
  await check('unpinning halfway lets go without a jump', async () => {
    await js(() => window.nekoAnimation.ed.setFrame(40))
    const held = await where('left-foot')
    await page.click('.limb-row:nth-child(3) .pin')
    assert.ok(far((await where('left-foot')).world, held.world) < 1e-3)
    assert.equal(await js(() => window.nekoAnimation.ed.clip.pins.find((p) => p.limb === 'left-foot').end), 40)
    assert.equal(await page.getAttribute('.limb-row:nth-child(3) .pin', 'aria-pressed'), 'false')
  })
  await check('IK off: the hand no longer drags', async () => {
    await js(() => window.nekoAnimation.ed.setFrame(0))
    await page.click('.limb-row:nth-child(2) button:nth-child(2)')
    const a = await where('right-hand')
    await drag(a, 60, 40)
    assert.ok(far((await where('right-hand')).world, a.world) < 1e-6)
    await page.click('.limb-row:nth-child(2) button:nth-child(2)')
  })
  await check('timeline: scrub, then drag a key to another frame', async () => {
    const box = await page.locator('canvas.timeline').boundingBox()
    const x = (f) => js((f) => 176 + 10 + (f * (document.querySelector('#timeline').clientWidth - 176 - 28)) / 60, f)
    await page.mouse.click(box.x + (await x(30)), box.y + 12)
    assert.equal(await js(() => window.nekoAnimation.ed.frame), 30)
    // "All keys" is the first row; the hips key is at the last frame.
    const [from, to] = [await x(60), await x(50)]
    await drag({ x: box.x + from, y: box.y + 34 }, to - from, 0)
    const frames = await js(() => window.nekoAnimation.ed.clip.tracks['Hips|p'].map((k) => k.f))
    assert.deepEqual(frames, [0, 50])
  })
  await check('auto-key off keeps changes loose until K', async () => {
    await page.click('.auto')
    await js(() => window.nekoAnimation.ed.setFrame(20))
    await drag(await where('left-hand'), 20, -30)
    const keyed = () => js(() => window.nekoAnimation.ed.clip.tracks['LeftUpperArm|q'].some((k) => k.f === 20))
    assert.equal(await keyed(), false)
    await page.keyboard.press('k')
    assert.equal(await keyed(), true)
    await page.click('.auto')
  })
  await check('typing a bone name and an angle works', async () => {
    await page.fill('input[aria-label="Find a bone"]', 'head')
    await page.click('.tree button:visible')
    await page.fill('.xyz input[aria-label="Y"] >> nth=0', '30')
    await page.keyboard.press('Enter')
    const y = await js(() => { const { ed } = window.nekoAnimation; const q = ed.rig.nodes[ed.rig.byKey.get('Head')].object.quaternion; return (2 * Math.asin(q.y) * 180) / Math.PI })
    assert.ok(Math.abs(y - 30) < 0.01, `head turned ${y}`)
  })
  await check('plays, loops and stops', async () => {
    await page.locator('#view').focus().catch(() => {})
    await page.keyboard.press('Space')
    await page.waitForFunction(() => window.nekoAnimation.ed.playing && window.nekoAnimation.ed.frame !== 20)
    await page.keyboard.press('Space')
    assert.ok(await js(() => !window.nekoAnimation.ed.playing && Number.isInteger(window.nekoAnimation.ed.frame)))
  })
  await check('the Action tools work on frames chosen on the ruler', async () => {
    const box = await page.locator('canvas.timeline').boundingBox()
    await page.keyboard.down('Shift')
    await drag({ x: box.x + 300, y: box.y + 10 }, 220, 0)
    await page.keyboard.up('Shift')
    const range = await js(() => window.nekoAnimation.ed.range)
    assert.ok(range && range[1] - range[0] > 5, JSON.stringify(range))
    assert.equal(await page.inputValue('input[aria-label="First frame"]'), String(range[0]))
    const length = await js(() => window.nekoAnimation.ed.clip.length)
    await page.selectOption('select[aria-label="Action tool"]', 'speed')
    await page.fill('input[aria-label="Ease"]', '0')
    await page.click('#right .action + .row > button.primary')
    assert.equal(await js(() => window.nekoAnimation.ed.clip.length), length + range[1] - range[0])
    await page.keyboard.press('Control+z')
    for (const tool of ['spin', 'pause', 'cut', 'travel', 'face', 'layer', 'join', 'still', 'fastest']) {
      await page.selectOption('select[aria-label="Action tool"]', tool)
      assert.ok(await page.locator('#right .action + .row > button.primary').isVisible(), tool)
    }
    await page.selectOption('select[aria-label="What a change counts for"]', 'range')
    assert.equal(await js(() => window.nekoAnimation.ed.reachOf.mode), 'range')
    await page.selectOption('select[aria-label="What a change counts for"]', 'frame')
    await page.keyboard.press('Escape')
  })
  const dot = async (name) => { const b = await page.locator(`[data-joint="${name}"]`).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  await check('the hand panel: pull a fingertip to close it, sideways to spread it, one dot for one joint', async () => {
    await js(() => { const { ed } = window.nekoAnimation; ed.setPlaying(false); ed.newClip(false); ed.setRange(undefined) })
    await page.keyboard.press('h')
    await page.click('.one-hand:nth-child(1) .shapes button:has-text("Open")')
    const hand = (side) => js((s) => window.nekoAnimation.ed.handNow(s), side)
    await drag(await dot('left-index-tip'), 0, 60)
    const [index, middle] = [(await hand('left')).index, (await hand('left')).middle]
    assert.ok(index.bend.every((v) => v > 0.5) && middle.bend.every((v) => Math.abs(v) < 0.01), JSON.stringify([index, middle]))
    assert.equal(await js(() => window.nekoAnimation.ed.canUndo), 'Bend left index')
    await drag(await dot('left-little-tip'), 30, 0)
    assert.ok((await hand('left')).little.spread > 0.4)
    await drag(await dot('left-ring-2'), 0, 40)
    const ring = (await hand('left')).ring.bend
    assert.ok(ring[1] > 0.3 && Math.abs(ring[0]) < 0.01 && Math.abs(ring[2]) < 0.01, JSON.stringify(ring))
    await page.click('.one-hand:nth-child(1) button:has-text("Copy")')
    assert.deepEqual((await hand('right')).index.bend.map((v) => v.toFixed(1)), index.bend.map((v) => v.toFixed(1)))
    await page.focus('[data-joint="right-middle-tip"]')
    await page.keyboard.press('ArrowDown')
    assert.ok(Math.abs((await hand('right')).middle.bend[0] - 0.05) < 0.01)
    await page.keyboard.press('Escape')
    await page.click('.hand-panel header button')
    assert.equal(await page.locator('.hand-panel').isVisible(), false)
  })
  await check('the coloured skeleton: its dots pull the hand, the head and the hips', async () => {
    await page.keyboard.press('1')
    await page.keyboard.press('o')
    await page.waitForTimeout(150)
    await drawn(page)
    const at = (n) => js((n) => { const p = window.nekoAnimation.view.skeleton().body[n]; const b = document.querySelector('#view').getBoundingClientRect(); return { x: p[0] + b.x, y: p[1] + b.y } }, n)
    for (const [name, dx, dy, close] of [['left_wrist', -60, 40, 4], ['nose', 18, 0, 6], ['left_hip', 25, 10, 6]]) {
      const a = await at(name)
      await drag(a, dx, dy)
      const b = await at(name)
      assert.ok(Math.hypot(b.x - a.x - dx, b.y - a.y - dy) < close, `${name} went ${b.x - a.x}, ${b.y - a.y}`)
    }
    await page.keyboard.press('o')
  })
  await check('poses from a picture: drag the dots over it, and it is all in the saved project', async () => {
    await js(() => window.nekoAnimation.ed.newClip(false))
    await page.keyboard.press('r')
    const [saved] = await Promise.all([page.waitForEvent('download'), page.click('.picture-panel button:has-text("Save as PNG")')])
    const file = path.join(tmp, 'skeleton.png')
    await saved.saveAs(file)
    await page.setInputFiles('[aria-label="Picture of a pose"]', file)
    await page.waitForSelector('.picture-panel canvas:visible')
    await page.waitForTimeout(150)
    const box = await page.locator('.picture-panel canvas').boundingBox()
    const spot = await js(() => { const { ed } = window.nekoAnimation; const p = ed.picture; return { w: p.width, h: p.height } })
    await page.setInputFiles('[aria-label="Skeleton file"]', file)
    await page.waitForFunction(() => window.nekoAnimation.ed.picture.points)
    const wrist = await js(() => window.nekoAnimation.ed.picture.points.left_wrist)
    const k = box.width / spot.w
    await drag({ x: box.x + wrist[0] * k, y: box.y + wrist[1] * k }, -20, 45)
    const after = await js(() => { const { ed } = window.nekoAnimation; const l = ed.limbs.find((x) => x.id === 'left-hand'); return { p: ed.picture.points.left_wrist, y: ed.rig.nodes[l.end].object.matrixWorld.elements[13], undo: ed.canUndo } })
    assert.ok(after.p[1] > wrist[1] + 40 && after.y < 1.35, JSON.stringify(after))
    assert.equal(after.undo, 'Pose from picture')
    const back = await js(async () => { const { ed, view } = window.nekoAnimation; await ed.openProject(ed.saveProject(), view.renderer); return [ed.picture?.points?.left_wrist, ed.files.size] })
    assert.deepEqual(back, [after.p, 1])
    await page.keyboard.press('r')
  })
  assert.deepEqual(errors, [])
  await close()
}

async function files() {
  const { page, close, errors, context, base } = await launch({ fresh: false })
  page.on('dialog', (d) => d.accept())
  const save = async (label, name) => {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click(`#top button:text-is("${label}")`)])
    const to = path.join(tmp, name)
    await d.saveAs(to)
    return to
  }
  const facts = () => page.evaluate(() => { const { ed } = window.nekoAnimation; return { bones: ed.rig.nodes.length, limbs: ed.limbs.length, clips: ed.clips.map((c) => c.name), pins: ed.clip.pins.length, keys: Object.values(ed.clip.tracks).flat().length, length: ed.clip.length } })
  const open = async (file) => {
    await page.setInputFiles('#file', file)
    await page.waitForFunction((n) => window.nekoAnimation.ed.model.file.name === n || document.querySelector('#toast.show.bad'), path.basename(file))
    await page.waitForTimeout(150)
  }
  const start = await facts()
  let glb
  await check('exports a GLB that opens again with its animation', async () => {
    glb = await save('Export', 'mannequin.glb')
    const project = await save('Save', 'mine.nekoanim')
    await open(glb)
    const f = await facts()
    assert.deepEqual([f.bones, f.limbs, f.clips, f.length], [start.bones, 4, ['Squat and wave'], 90])
    // Exporting a file we opened writes into that same file: same size plus animation only.
    const again = await save('Export', 'again.glb')
    assert.ok(fs.statSync(again).size > 100000)
    await page.setInputFiles('#file', project)
    await page.waitForFunction(() => window.nekoAnimation.ed.model.file.name === 'Mannequin')
    assert.deepEqual(await facts(), start)
  })
  await check('exports an FBX that opens again, moves the same and keeps its size', async () => {
    const spots = () => page.evaluate(() => {
      const { ed } = window.nekoAnimation
      return [0, 30, 45, 90].map((f) => { ed.setFrame(f); return ['LeftFoot', 'RightHand', 'Head'].map((n) => ed.rig.nodes[ed.rig.byKey.get(n)].object.getWorldPosition(ed.rig.forward.clone()).toArray()) }).flat(2)
    })
    const project = await save('Save', 'before-fbx.nekoanim')
    const here = await spots()
    await page.selectOption('#format', 'fbx-motion')
    const motion = await save('Export', 'motion.fbx')
    await page.selectOption('#format', 'fbx')
    const fbx = await save('Export', 'mannequin.fbx')
    assert.ok(fs.statSync(motion).size < fs.statSync(fbx).size)
    await open(fbx)
    const f = await facts()
    assert.deepEqual([f.bones, f.limbs, f.clips, f.length], [start.bones, 4, ['Squat and wave'], 90])
    const there = await spots()
    here.forEach((x, i) => assert.ok(Math.abs(x * 100 - there[i]) < 0.05, `${x * 100} became ${there[i]}`))
    // A model measured in centimetres comes out in metres as GLB.
    await page.selectOption('#format', 'glb')
    await open(await save('Export', 'from-fbx.glb'))
    ;(await spots()).forEach((x, i) => assert.ok(Math.abs(x - here[i]) < 0.0005, `${here[i]} became ${x}`))
    await page.setInputFiles('#file', project)
    await page.waitForFunction(() => window.nekoAnimation.ed.model.file.name === 'Mannequin')
    assert.deepEqual(await facts(), start)
  })
  await check('imports animations from other files and puts a sword in the hand, as undoable steps', async () => {
    const hand = () => page.evaluate(() => { const { ed } = window.nekoAnimation; ed.setFrame(60); return ed.rig.nodes[ed.rig.byKey.get('RightHand')].object.getWorldPosition(ed.rig.forward.clone()).toArray() })
    const own = await hand()
    await page.setInputFiles('#import', [path.join(tmp, 'motion.fbx'), path.join(tmp, 'mannequin.fbx')])
    await page.waitForFunction(() => window.nekoAnimation.ed.clips.length === 3)
    assert.deepEqual(await page.evaluate(() => { const { ed } = window.nekoAnimation; return [ed.clips.map((c) => c.name), ed.model.file.name, ed.clip.length] }), [['Squat and wave', 'motion', 'mannequin'], 'Mannequin', 90])
    ;(await hand()).forEach((x, i) => assert.ok(Math.abs(x - own[i]) < 0.002, `${own[i]} became ${x}`))
    await page.click('button:text-is("Add sword")')
    await page.waitForSelector('.prop')
    await page.click('button:text-is("Close hand")')
    await page.locator('.prop .xyz input').nth(1).fill('0.05')
    await page.keyboard.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.nekoAnimation.ed.props.map((p) => [p.bone, p.at])), [['RightHand', [0, 0.05, 0]]])
    await page.selectOption('#format', 'glb')
    const armed = await save('Export', 'armed.glb')
    const project2 = await save('Save', 'armed.nekoanim')
    for (let k = 0; k < 4; k++) await page.keyboard.press('Control+z')
    assert.deepEqual(await page.evaluate(() => { const { ed } = window.nekoAnimation; return [ed.clips.length, ed.props.length, ed.rig.root.getObjectByName('Sword') === undefined] }), [1, 0, true])
    await open(armed)
    assert.equal(await page.evaluate(() => window.nekoAnimation.ed.rig.root.getObjectByName('Sword').parent.name), 'RightHand')
    await page.setInputFiles('#file', project2)
    await page.waitForFunction(() => window.nekoAnimation.ed.props.length === 1)
    // Into a file we write to directly, too.
    await open(path.join(tmp, 'from-fbx.glb'))
    await page.click('button:text-is("Add sword")')
    await page.waitForSelector('.prop')
    await open(await save('Export', 'armed-2.glb'))
    assert.equal(await page.evaluate(() => window.nekoAnimation.ed.rig.root.getObjectByName('Sword').parent.name), 'RightHand')
    await page.setInputFiles('#file', path.join(tmp, 'before-fbx.nekoanim'))
    await page.waitForFunction(() => window.nekoAnimation.ed.model.file.name === 'Mannequin')
  })
  await check('asks what a dropped file is for, and adds one that only has motion', async () => {
    const drop = async (name) => {
      const data = fs.readFileSync(path.join(tmp, name)).toString('base64')
      await page.evaluate(([name, data]) => {
        const t = new DataTransfer()
        t.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name))
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: t }))
      }, [name, data])
    }
    const clips = (n) => page.waitForFunction((n) => window.nekoAnimation.ed.clips.length === n, n)
    await drop('motion.fbx')
    await clips(2)
    await drop('mannequin.fbx')
    await page.click('#choose button:has-text("Add the animation")')
    await clips(3)
    await page.setInputFiles('#file', path.join(tmp, 'before-fbx.nekoanim'))
    await clips(1)
  })
  await check('the camera follows a character that travels, but not while you drag the body', async () => {
    const off = await page.evaluate(async () => {
      const { ed, view } = window.nekoAnimation
      const hips = ed.rig.human.get('center:hips')
      const gap = () => { view.redraw(); view.frame(); const p = ed.rig.nodes[hips].object.getWorldPosition(ed.rig.forward.clone()); return [view.orbit.target.x - p.x, view.orbit.target.z - p.z].map((x) => Math.round(x * 1000)) }
      const place = (z) => { const o = ed.rig.nodes[hips].object; o.position.z = z; ed.commitMove(hips) }
      ed.newClip(false)
      view.look('front')
      const start = gap()
      ed.setFrame(60)
      gap()
      place(3)
      const dragged = gap()
      view.look('front')
      const looked = gap()
      ed.setFrame(0)
      const back = gap()
      ed.setFrame(30)
      const between = gap()
      ed.undo(); ed.undo()
      return { start, dragged, looked, back, between }
    })
    assert.ok(Math.abs(off.dragged[1] - off.start[1]) > 2900, JSON.stringify(off))
    for (const k of ['looked', 'back', 'between']) assert.ok(Math.abs(off[k][1] - off.start[1]) < 60, JSON.stringify(off))
  })
  await check('the view is back on your pose after an export', async () => {
    const drawn = () => page.evaluate(async () => {
      const { ed, view } = window.nekoAnimation
      const job = ed.exportModel(true)
      view.redraw()
      view.frame()
      await job
      view.frame()
      const after = document.querySelector('.view3d').toDataURL()
      view.redraw()
      view.frame()
      return [after === document.querySelector('.view3d').toDataURL(), ed.rig.nodes[ed.rig.byKey.get('LeftHand')].object.matrixWorld.elements[13] < 1.1]
    })
    assert.deepEqual(await drawn(), [true, true])
  })
  await check('a file that is not a model gives a plain message and keeps your work', async () => {
    const bad = path.join(tmp, 'bad.glb')
    fs.writeFileSync(bad, 'nonsense')
    await page.setInputFiles('#file', bad)
    await page.waitForSelector('#toast.show.bad')
    assert.deepEqual(await facts(), start)
  })
  await check('a picture is not blank when the graphics driver drops out for a moment', async () => {
    const [good, after] = await page.evaluate(async () => {
      const { view } = window.nekoAnimation
      const good = (await view.sheet([0], ['front'], 200)).length
      const x = view.canvas.getContext('webgl2').getExtension('WEBGL_lose_context')
      x.loseContext()
      setTimeout(() => x.restoreContext(), 300)
      return [good, (await view.sheet([0], ['front'], 200)).length]
    })
    assert.ok(good > 3000 && after === good, `${good} bytes before, ${after} after`)
  })
  await check('your work is still there after closing the page', async () => {
    await open(glb)
    await page.evaluate(() => { const { ed } = window.nekoAnimation; ed.setFrame(10); ed.togglePin(ed.limbs[0]) })
    await page.waitForTimeout(1300)
    const before = await facts()
    await page.close()
    const next = await context.newPage()
    await next.goto(base)
    await next.waitForSelector('body.ready')
    const after = await next.evaluate(() => { const { ed } = window.nekoAnimation; return [ed.model.file.name, ed.clip.pins.length, Object.values(ed.clip.tracks).flat().length] })
    assert.deepEqual(after, ['mannequin.glb', before.pins, before.keys])
  })
  assert.deepEqual(errors, [])
  await close()
}

async function ninja() {
  const { page, errors, close } = await launch()
  await check('the free ninja opens with her sword and moves, and exports as GLB and FBX', async () => {
    await example(page, 'Ninja')
    await page.waitForFunction(() => window.nekoAnimation.ed.model.file.name === 'Ninja.glb')
    const n = await page.evaluate(async () => {
      const { ed, view } = window.nekoAnimation
      const out = { clips: ed.clips.map((c) => c.name), limbs: ed.limbs.length, props: ed.props.map((p) => p.name), dirty: ed.dirty }
      for (const kind of ['glb', 'fbx']) { const r = await ed.exportModel(true, kind); out[kind] = [r.data.byteLength, r.skippedPictures] }
      await ed.openModel('again.glb', (await ed.exportModel(true)).data, view.renderer)
      return { ...out, again: ed.clips.map((c) => [c.name, c.length]) }
    })
    assert.deepEqual(n.clips, ['Idle', 'Walk', 'Run', 'Slash', 'Backflip', 'Count to five', 'Greeting'])
    assert.deepEqual([n.limbs, n.props, n.dirty, n.glb[1], n.fbx[1]], [4, ['Sword'], false, 0, 0])
    assert.ok(n.glb[0] > 4e6 && n.fbx[0] > 4e6, JSON.stringify(n))
    assert.deepEqual(n.again.map(([name]) => name), n.clips)
  })
  await check('once an animation is chosen from the list with the mouse, Space plays it', async () => {
    const list = page.locator('select[aria-label="Animation"]')
    const now = () => page.evaluate(() => [window.nekoAnimation.ed.clip.name, window.nekoAnimation.ed.playing])
    const choose = async (name) => {
      await list.click()
      const entry = await list.locator('option', { hasText: name }).boundingBox()
      await page.mouse.click(entry.x + entry.width / 2, entry.y + entry.height / 2)
      await drawn(page)
    }
    // The second time it is the one that is open already.
    for (const _ of [1, 2]) {
      await choose('Slash')
      await page.keyboard.press('Space')
      assert.deepEqual(await now(), ['Slash', true])
      await page.keyboard.press('Space')
      assert.deepEqual(await now(), ['Slash', false])
    }
    // In an open list, and for whoever comes with Tab, the keys are for the list.
    await list.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    assert.deepEqual(await now(), ['Idle', false])
    await page.click('#top input[aria-label="Animation name"]')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Space')
    assert.deepEqual(await now(), ['Idle', false])
    await page.keyboard.press('Escape')
  })
  assert.deepEqual(errors, [])
  await close()
}

async function springs() {
  const { page, close, errors } = await launch()
  const js = (fn, arg) => page.evaluate(fn, arg)
  const pick = async (name) => { await page.fill('input[type=search] >> nth=0', name); await page.click('.tree button:visible') }
  // Without a graphics card, playing leaves seconds of pictures waiting to be drawn, and every click waits behind them.
  const drawn = () => js(() => { const gl = window.nekoAnimation.view.renderer.getContext(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)) })
  const step = (name, fn) => check(name, async () => { await drawn(); await fn() })
  // The words follow a moment after the last change, or later when the computer is busy.
  const swing = async (unlike) => {
    await page.waitForFunction((unlike) => { const t = document.querySelector('.spring .measured')?.textContent; return t && t !== unlike }, unlike)
    return page.innerText('.spring .measured')
  }
  let file
  await step('the walker opens with a button, and a click on a part selects that part', async () => {
    await example(page, 'Machine')
    await page.selectOption('select[aria-label="Animation"]', { label: 'Fire' })
    const at = await js(() => {
      const { ed, view } = window.nekoAnimation
      const o = ed.rig.nodes[ed.rig.byKey.get('Front left shin')].object
      const box = document.querySelector('#view').getBoundingClientRect()
      const p = view.toScreen(o.localToWorld(o.position.clone().set(0.03, -0.2, 0.03)))
      return [p.x + box.x, p.y + box.y]
    })
    await page.mouse.click(...at)
    assert.equal(await page.innerText('#right h2 >> nth=0'), 'Front left shin')
  })
  await step('a spring is changed with the mouse in one undo step, and the numbers follow', async () => {
    await pick('Turret')
    const before = await swing()
    assert.match(before, /Swings up to \d/)
    const tracks = await js(() => JSON.stringify(window.nekoAnimation.ed.clip.tracks))
    const box = await page.locator('input[aria-label="Bounce"]').boundingBox()
    const was = Number(await page.inputValue('input[aria-label="Bounce, exact"]'))
    await page.mouse.move(box.x + 8 + (box.width - 16) * was, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 10, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
    assert.ok(Number(await page.inputValue('input[aria-label="Bounce, exact"]')) > 0.85)
    await swing(before)
    assert.match(await page.innerText('.spring .late'), /Still swinging on the last frame/)
    assert.equal(await js(() => window.nekoAnimation.ed.canUndo), 'Bounce of spring')
    assert.equal(await js(() => JSON.stringify(window.nekoAnimation.ed.clip.tracks)), tracks)
    await page.click('.spring .late button')
    await page.waitForSelector('.spring .late', { state: 'hidden' })
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await page.waitForFunction((t) => document.querySelector('.spring .measured').textContent === t, before)
  })
  await step('a spring is added, seen while it plays, switched off and removed', async () => {
    const turn = () => js(() => { const { ed } = window.nekoAnimation; ed.setFrame(48); return ed.rig.nodes[ed.rig.byKey.get('Turret')].object.quaternion.x })
    assert.ok(Math.abs(await turn()) > 0.02)
    await page.click('.spring >> text="Remove"')
    assert.equal(await turn(), 0)
    await page.click('#right >> text="Add spring"')
    assert.ok(Math.abs(await turn()) > 0.02)
    await page.keyboard.press('Home')
    await page.keyboard.press('Space')
    const seen = await js(async () => { const { ed } = window.nekoAnimation; let most = 0; for (let k = 0; k < 400 && ed.playing; k++) { await new Promise(requestAnimationFrame); most = Math.max(most, Math.abs(ed.rig.nodes[ed.rig.byKey.get('Turret')].object.quaternion.x)) } return most })
    assert.ok(seen > 0.02, `swung ${seen} while it played`)
    await drawn()
    await page.click('text="Off in this animation"')
    assert.equal(await turn(), 0)
    await page.click('text="Off in this animation"')
    assert.ok(Math.abs(await turn()) > 0.02)
  })
  await step('a part can be picked and its spring changed while it plays', async () => {
    await js(() => { const { ed } = window.nekoAnimation; ed.setClip({ ...ed.clip, loop: true }, 'Loop') })
    await page.keyboard.press('Space')
    await pick('Hatch')
    await page.fill('input[aria-label="Speed, exact"]', '3')
    await page.keyboard.press('Enter')
    assert.ok(await js(() => { const { ed } = window.nekoAnimation; return ed.playing && ed.springs.find((s) => s.node.startsWith('Hatch')).speed === 3 }))
    await page.evaluate(() => document.activeElement.blur())
    await page.keyboard.press('Space')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await drawn()
    await pick('Turret')
  })
  await step('the feet stay exactly where they are pinned while everything swings', async () => {
    const far = await js(() => {
      const { ed } = window.nekoAnimation
      let most = 0
      for (let f = 0; f <= ed.clip.length; f++) { ed.pose(f); for (const l of ed.limbs) { const n = ed.rig.nodes[l.end]; most = Math.max(most, n.object.getWorldPosition(n.restWorldP.clone()).distanceTo(n.restWorldP)) } }
      ed.refresh()
      return most
    })
    assert.ok(far < 1e-6, `a foot moved ${far} m`)
    // Nor do they seem to slide because the camera runs after the body.
    const seen = await js(() => {
      const { ed, view } = window.nekoAnimation
      const at = () => view.toScreen(ed.rig.nodes[ed.limbs[0].end].object.getWorldPosition(ed.rig.forward.clone()))
      let [first, most] = [undefined, 0]
      for (let f = 0; f <= ed.clip.length; f += 3) { ed.setFrame(f); view.redraw(); view.frame(); const p = at(); first ??= p; most = Math.max(most, Math.hypot(p.x - first.x, p.y - first.y)) }
      return most
    })
    assert.ok(seen < 0.5, `a foot went ${seen} pixels across the screen`)
  })
  await step('baking gives keys and looks the same, and one undo takes them back', async () => {
    const look = () => js(() => { const { ed } = window.nekoAnimation; return [34, 45, 60, 80].map((f) => { ed.setFrame(f); return ed.rig.nodes[ed.rig.byKey.get('Turret')].object.quaternion.x }) })
    const live = await look()
    const before = await js(() => JSON.stringify(window.nekoAnimation.ed.clip))
    await page.click('text="Bake to keys"')
    assert.match(await page.innerText('#toast'), /The swing is now \d+ keys/)
    const baked = await look()
    live.forEach((x, k) => assert.ok(Math.abs(x - baked[k]) < 0.01, `${x} and ${baked[k]}`))
    assert.ok(await js(() => window.nekoAnimation.ed.clip.tracks['Turret|q'].length > 4))
    await page.keyboard.press('Control+z')
    assert.equal(await js(() => JSON.stringify(window.nekoAnimation.ed.clip)), before)
  })
  await step('a machine without bones opens from a file, and its exported file moves like the window', async () => {
    const [down] = await Promise.all([page.waitForEvent('download'), page.click('#top >> text="Export"')])
    file = path.join(tmp, 'walker.glb')
    await down.saveAs(file)
    page.once('dialog', (d) => d.accept())
    const where = () => js(() => { const { ed } = window.nekoAnimation; ed.openClip(ed.clips.find((c) => c.name === 'Fire').id); return [20, 50, 75].map((f) => { ed.setFrame(f); return ed.rig.nodes.find((n) => n.label.replace('_', ' ') === 'Antenna 6').object.getWorldPosition(ed.rig.forward.clone()).toArray() }) })
    const before = await where()
    await drawn()
    await page.setInputFiles('#file', file)
    await page.waitForFunction(() => window.nekoAnimation.ed.model.file.name === 'walker.glb')
    // The file also has the holder that all parts stand in.
        assert.match(await page.innerText('#toast'), /a machine of 25 parts/)
    const after = await where()
    before.forEach((p, k) => p.forEach((x, c) => assert.ok(Math.abs(x - after[k][c]) < 1e-3, `${x} and ${after[k][c]}`)))
  })
  await step('dropping a model without bones asks whether to open it or to hold it', async () => {
    page.once('dialog', (d) => d.accept())
    await example(page, 'Mannequin')
    const drop = () => js((data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const t = new DataTransfer()
      t.items.add(new File([bytes], 'rover.glb'))
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: t }))
    }, fs.readFileSync(file).toString('base64'))
    await drop()
    await page.click('#choose >> text="Put it in the right hand"')
    await page.waitForFunction(() => window.nekoAnimation.ed.props.length === 1)
    await drawn()
    await drop()
    page.once('dialog', (d) => d.accept())
    await page.click('#choose >> text="Open it as a machine"')
    await page.waitForFunction(() => window.nekoAnimation.ed.rig.machine)
  })
  assert.deepEqual(errors, [])
  await close()
}

async function pumpkin() {
  const { page, errors, close } = await launch()
  const js = (fn, arg) => page.evaluate(fn, arg)
  const head = (frames) => js((frames) => {
    const { ed } = window.nekoAnimation
    const o = ed.rig.nodes.find((n) => n.label === 'Pumpkin').object
    return frames.map((f) => { ed.setFrame(f); return o.getWorldPosition(o.position.clone()).y })
  }, frames)
  await check('the pumpkin opens from the menu and plays, and its springs are there to change', async () => {
    await example(page, 'Pumpkin')
    await page.waitForFunction(() => window.nekoAnimation.ed.model.file.name === 'Pumpkin.glb')
    assert.deepEqual(await js(() => window.nekoAnimation.ed.clips.map((c) => c.name)), ['Shake', 'Pop', 'Bounce', 'Hide'])
    assert.equal(await js(() => window.nekoAnimation.ed.springs.length), 7)
    const seen = await js(() => {
      const { ed, view } = window.nekoAnimation
      let triangles = 0
      view.scene.traverse((o) => { if (o.isSkinnedMesh) triangles += o.geometry.index.count / 3 })
      return { triangles, dirty: ed.dirty }
    })
    assert.ok(seen.triangles > 5000 && !seen.dirty, JSON.stringify(seen))
    await page.keyboard.press('Home')
    await page.keyboard.press('Space')
    await page.waitForFunction(() => window.nekoAnimation.ed.frame > 30)
    await page.keyboard.press('Space')
    assert.equal(await js(() => window.nekoAnimation.ed.playing), false)
  })
  await check('the camera leaves room for what pops out of the closed box', async () => {
    const top = await js(() => {
      const { ed, view } = window.nekoAnimation
      ed.setFrame(0)
      view.look('front')
      ed.setFrame(27)
      const o = ed.rig.nodes.find((n) => n.label === 'Leaf').object
      return view.toScreen(o.localToWorld(o.position.clone().set(0, 0.06, 0))).y
    })
    assert.ok(top > 40, `the leaf is at ${top} pixels`)
    await js(() => window.nekoAnimation.view.look('three-quarter'))
  })
  await check('a close-up of a big part shows all of it', async () => {
    const orange = await js(async () => {
      const { ed, view } = window.nekoAnimation
      const png = await view.sheet([27], ['front'], 200, ed.rig.nodes.findIndex((n) => n.label === 'Pumpkin'))
      const picture = await createImageBitmap(new Blob([png], { type: 'image/png' }))
      const to = Object.assign(document.createElement('canvas'), { width: picture.width, height: picture.height }).getContext('2d')
      to.drawImage(picture, 0, 0)
      const count = (x, y, w, h) => { const { data } = to.getImageData(x, y, w, h); let n = 0; for (let k = 0; k < data.length; k += 4) if (data[k] > data[k + 2] + 80) n++; return n }
      const [w, h] = [picture.width, picture.height]
      return { all: count(0, 0, w, h) / (w * h), left: count(0, 0, 3, h), right: count(w - 3, 0, 3, h) }
    })
    assert.ok(orange.all > 0.1 && !orange.left && !orange.right, JSON.stringify(orange))
  })
  const before = await head([27, 40, 60])
  await check('more Bounce with the mouse swings the pumpkin further, without a new key', async () => {
    const at = await js(() => {
      const { ed, view } = window.nekoAnimation
      ed.setFrame(ed.clip.length)
      ed.refresh()
      view.redraw()
      view.frame()
      const o = ed.rig.nodes.find((n) => n.label === 'Pumpkin').object
      const box = document.querySelector('#view').getBoundingClientRect()
      const p = view.toScreen(o.getWorldPosition(o.position.clone()))
      return [p.x + box.x, p.y + box.y]
    })
    await page.mouse.click(...at)
    assert.equal(await page.innerText('#right h2 >> nth=0'), 'Pumpkin')
    const keys = await js(() => JSON.stringify(window.nekoAnimation.ed.clip.tracks))
    const box = await page.locator('input[aria-label="Bounce"]').boundingBox()
    const was = Number(await page.inputValue('input[aria-label="Bounce, exact"]'))
    await page.mouse.move(box.x + 8 + (box.width - 16) * was, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 14, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
    const after = await head([27, 40, 60])
    assert.ok(after[0] > before[0] + 0.02, `${before} and ${after}`)
    assert.equal(await js(() => JSON.stringify(window.nekoAnimation.ed.clip.tracks)), keys)
    await page.keyboard.press('Control+z')
    assert.deepEqual(await head([27, 40, 60]), before)
  })
  await check('baking makes keys that look the same, and one undo brings the spring back', async () => {
    const was = await js(() => JSON.stringify(window.nekoAnimation.ed.clip))
    await page.click('text="Bake to keys"')
    assert.match(await page.innerText('#toast'), /The swing is now \d+ keys/)
    const baked = await head([27, 40, 60])
    before.forEach((y, k) => assert.ok(Math.abs(y - baked[k]) < 0.003, `${before} and ${baked}`))
    assert.ok(await js(() => window.nekoAnimation.ed.clip.tracks['Pumpkin|p'].length > 12))
    await page.keyboard.press('Control+z')
    assert.equal(await js(() => JSON.stringify(window.nekoAnimation.ed.clip)), was)
  })
  await check('the size of a part is a number in the panel, and Reset takes it back', async () => {
    const size = () => js(() => { const { ed } = window.nekoAnimation; return ed.rig.nodes[ed.selected].object.scale.x })
    await js(() => window.nekoAnimation.ed.setFrame(100))
    await page.fill('input[aria-label="Size"]', '1.4')
    await page.keyboard.press('Enter')
    assert.ok(Math.abs((await size()) - 1.4) < 1e-6)
    await page.fill('input[aria-label="Size"]', '0')
    await page.keyboard.press('Enter')
    assert.match(await page.innerText('#toast'), /more than 0/)
    assert.ok(Math.abs((await size()) - 1.4) < 1e-6)
    await page.click('#right >> text="Reset"')
    assert.ok(Math.abs((await size()) - 1) < 1e-6)
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    assert.equal(await js(() => window.nekoAnimation.ed.canUndo), undefined)
  })
  assert.deepEqual(errors, [])
  await close()
}

async function noGraphics() {
  const { page, close } = await launch({ webgl: false })
  await check('without 3D graphics it says so instead of staying blank', async () => {
    assert.match(await page.innerText('#view'), /3D view could not start/)
  })
  await close()
}

/** Joints that keep to how far they go. Set LOOK to a folder to see what it looks like. */
async function joints() {
  const { page, close, errors } = await launch({ fresh: false })
  const js = (fn, arg) => page.evaluate(fn, arg)
  const look = (name) => (process.env.LOOK ? page.screenshot({ path: path.join(process.env.LOOK, `${name}.png`) }) : undefined)
  /** Where a joint is on the screen, with nothing selected, so the arrows of the gizmo are not in the way. */
  const spot = (slot) => drawn(page).then(() => js(async (slot) => {
    const { ed, view } = window.nekoAnimation
    ed.select(-1)
    const i = ed.rig.human.get(slot)
    const p = view.joints().find((j) => j.i === i)
    const box = document.querySelector('#view').getBoundingClientRect()
    return { x: p.x + box.x, y: p.y + box.y }
  }, slot))
  /** How a limb is bent, worked out from where its joints are, in the directions the upper piece was built in. Minus is backwards. */
  const bend = (side, kind) => js(([side, kind]) => {
    const { ed } = window.nekoAnimation
    const arm = kind === 'elbow'
    const [u, l, e] = (arm ? ['upperArm', 'lowerArm', 'hand'] : ['upperLeg', 'lowerLeg', 'foot']).map((p) => ed.rig.nodes[ed.rig.human.get(`${side}:${p}`)])
    const at = (n) => n.object.getWorldPosition(n.restWorldP.clone())
    const turn = u.object.getWorldQuaternion(u.restWorldQ.clone()).multiply(u.restWorldQ.clone().invert())
    const line = at(l).sub(at(u)).normalize()
    const piece = at(e).sub(at(l)).normalize()
    const closes = ed.rig.forward.clone().multiplyScalar(arm ? 1 : -1).applyQuaternion(turn)
    return (Math.atan2(piece.dot(closes), piece.dot(line)) * 180) / Math.PI
  }, [side, kind])
  const natural = () => js(() => { const { ed } = window.nekoAnimation; return ed.limits.nodes.filter((i) => ed.limits.tooFar(i)).map((i) => ed.limits.nameOf(i)) })
  const field = 'input[aria-label="Bend of this joint"]'

  await js(() => window.nekoAnimation.ed.newClip(false))
  await check('a hand pulled behind the back or through the body keeps a natural arm', async () => {
    for (const [view, to] of [['3', [[200, 30], [260, 160], [-20, 200], [-240, -60]]], ['1', [[-260, 60], [-330, -120], [-90, 130]]]]) {
      await page.keyboard.press(view)
      await page.waitForTimeout(150)
      for (const [dx, dy] of to) {
        const a = await spot('left:hand')
        await page.mouse.move(a.x, a.y)
        await page.mouse.down()
        for (let k = 1; k <= 12; k++) {
          await page.mouse.move(a.x + (dx * k) / 12, a.y + (dy * k) / 12)
          assert.deepEqual(await natural(), [], `view ${view} ${dx}, ${dy} step ${k}`)
          assert.ok((await bend('left', 'elbow')) > -6, `elbow at ${await bend('left', 'elbow')}`)
        }
        if (dx === 260) await look('hand-behind')
        await page.mouse.up()
      }
    }
    // Far behind there is no natural way, so it stops short and says so.
    await page.keyboard.press('3')
    await page.waitForTimeout(150)
    const a = await spot('left:hand')
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(a.x + 400, a.y - 40, { steps: 8 })
    assert.equal(await js(() => window.nekoAnimation.ed.short), 'left-hand')
    await page.mouse.up()
  })
  await check('a foot pulled anywhere never bends its knee backwards', async () => {
    for (const [dx, dy] of [[-250, -260], [300, 40], [60, -300], [-60, 250]]) {
      const a = await spot('left:foot')
      await page.mouse.move(a.x, a.y)
      await page.mouse.down()
      for (let k = 1; k <= 10; k++) {
        await page.mouse.move(a.x + (dx * k) / 10, a.y + (dy * k) / 10)
        assert.ok((await bend('left', 'knee')) > -6, `knee at ${await bend('left', 'knee')}`)
      }
      await page.mouse.up()
    }
    assert.deepEqual(await natural(), [])
  })
  await check('200 degrees for a knee stops at its limit, and the panel says so', async () => {
    await js(() => window.nekoAnimation.ed.newClip(false))
    const knee = await spot('left:lowerLeg')
    await page.mouse.click(knee.x, knee.y)
    await page.fill(field, '60')
    await page.keyboard.press('Enter')
    assert.ok(Math.abs((await bend('left', 'knee')) - 60) < 4, `${await bend('left', 'knee')}`)
    assert.equal(await page.isVisible('.joints [role="status"]'), false)
    await look('knee-60')
    await page.fill(field, '200')
    await page.keyboard.press('Enter')
    assert.ok(Math.abs((await bend('left', 'knee')) - 160) < 4, `${await bend('left', 'knee')}`)
    assert.equal(await page.inputValue(field), '160')
    assert.match(await page.innerText('.joints [role="status"]'), /Left knee bends too far: stopped at 160°, 40° short/)
    await look('knee-200')
    await page.fill(field, '-90')
    await page.keyboard.press('Enter')
    assert.ok((await bend('left', 'knee')) > -6)
  })
  await check('without “Keep joints natural” it goes where it is told', async () => {
    await page.click('text=Keep joints natural')
    await page.fill(field, '-90')
    await page.keyboard.press('Enter')
    assert.ok(Math.abs((await bend('left', 'knee')) + 90) < 4, `${await bend('left', 'knee')}`)
    assert.equal(await page.isDisabled('.joints button:has-text("Check")'), true)
    await page.click('text=Keep joints natural')
    // Switching it on changes nothing by itself.
    assert.ok(Math.abs((await bend('left', 'knee')) + 90) < 4)
  })
  await check('Check names the broken knee, Fix joints repairs it, and one undo brings it back', async () => {
    await page.click('.joints button:has-text("Check")')
    assert.match(await page.innerText('.faults'), /Left knee bends backwards/)
    await look('check')
    const before = await js(() => JSON.stringify(window.nekoAnimation.ed.clip.tracks))
    await page.click('.joints button:has-text("Fix joints")')
    assert.ok((await bend('left', 'knee')) > -6)
    assert.equal(await js(() => window.nekoAnimation.ed.canUndo), 'Fix joints')
    assert.equal(await page.locator('.faults button').count(), 0)
    await page.keyboard.press('Control+z')
    assert.equal(await js(() => JSON.stringify(window.nekoAnimation.ed.clip.tracks)), before)
  })
  await check('typing a number for the knee of a pinned foot keeps the foot in place and the knee natural', async () => {
    const at = () => js(() => { const { ed } = window.nekoAnimation; const m = ed.rig.nodes[ed.rig.human.get('left:foot')].object.matrixWorld.elements; return [m[12], m[13], m[14]] })
    await js(() => { const { ed } = window.nekoAnimation; ed.newClip(false); ed.moveTip(ed.limbs.find((l) => l.id === 'left-foot'), ed.rig.root.position.clone().set(0.15, 0.5, -0.35)); ed.togglePin(ed.limbs.find((l) => l.id === 'left-foot')); ed.select(ed.rig.human.get('left:lowerLeg')) })
    const before = await at()
    for (const [name, v] of [['Bend', '20'], ['Twist', '-25'], ['Side', '12'], ['Bend', '200'], ['Twist', '25']]) {
      await page.fill(`input[aria-label="${name} of this joint"]`, v)
      await page.keyboard.press('Enter')
      assert.deepEqual(await natural(), [], `${name} ${v}`)
      const now = await at()
      assert.ok(Math.hypot(...now.map((x, k) => x - before[k])) < 1e-4, `${name} ${v} moved the foot`)
    }
  })
  await check('a spring in a knee stops where the knee stops, and swings freely without “Keep joints natural”', async () => {
    await js(() => {
      const { ed } = window.nekoAnimation
      ed.newClip(false)
      ed.select(ed.rig.human.get('left:lowerLeg'))
      for (const [f, v] of [[0, 100], [6, 100], [12, 4]]) { ed.setFrame(f); ed.turnJoint(ed.selected, 'Bend', v) }
    })
    await page.click('#right >> text="Add spring"')
    await page.fill('input[aria-label="Bounce, exact"]', '0.9')
    await page.keyboard.press('Enter')
    const lowest = async () => {
      const at = await js(() => { const { ed } = window.nekoAnimation; return ed.clip.length })
      let low = 180
      for (let f = 0; f <= Math.min(at, 40); f++) { await js((f) => window.nekoAnimation.ed.setFrame(f), f); low = Math.min(low, await bend('left', 'knee')) }
      return low
    }
    assert.ok((await lowest()) > -3, 'the swing bends it backwards')
    await js(() => window.nekoAnimation.ed.setFrame(14))
    await look('springy-knee')
    await page.click('text="Keep joints natural"')
    assert.ok((await lowest()) < -15, 'without the switch nothing holds it')
    await page.click('text="Keep joints natural"')
    assert.ok((await lowest()) > -3)
  })
  await check('a tail becomes a hinge, with an end taken from the pose, and it is there after opening the file again', async () => {
    await js(() => { const { ed } = window.nekoAnimation; ed.newClip(false); ed.select(ed.rig.byKey.get('Tail2')) })
    await page.selectOption('select[aria-label="Kind of joint"]', 'hinge')
    await page.selectOption('select[aria-label="Direction"]', '1')
    await page.fill('input[aria-label="Turn of this joint"]', '35')
    await page.keyboard.press('Enter')
    await page.click('.joint-setup .fields:nth-child(3) button')
    await page.fill('input[aria-label="From, counted from the resting pose"]', '-10')
    await page.keyboard.press('Enter')
    await page.fill('input[aria-label="Turn of this joint"]', '90')
    await page.keyboard.press('Enter')
    assert.equal(await page.inputValue('input[aria-label="Turn of this joint"]'), '35')
    await look('hinge')
    const kept = await js(async () => { const { ed, view } = window.nekoAnimation; await ed.openProject(ed.saveProject(), view.renderer); return ed.jointOf(ed.rig.byKey.get('Tail2')) })
    assert.deepEqual(kept, { kind: 'hinge', axis: [0, 1, 0], from: -10, to: 35 })
  })
  await check('a slider moves with the move tool, along its direction and no further', async () => {
    await js(() => { const { ed } = window.nekoAnimation; ed.select(ed.rig.byKey.get('Tail3')) })
    await page.selectOption('select[aria-label="Kind of joint"]', 'slider')
    await page.fill('input[aria-label="Slide of this joint"]', '50')
    await page.keyboard.press('Enter')
    assert.equal(await page.inputValue('input[aria-label="Slide of this joint"]'), '10')
    assert.match(await page.innerText('.joints [role="status"]'), /stopped at 10 cm/)
    await look('slider')
    for (const kind of ['ball', 'fixed', 'free']) await page.selectOption('select[aria-label="Kind of joint"]', kind)
    assert.equal(await js(() => window.nekoAnimation.ed.jointOf(window.nekoAnimation.ed.selected)), undefined)
  })
  await check('the last session keeps the joints', async () => {
    await page.waitForTimeout(1100)
    await page.reload()
    await page.waitForSelector('body.ready')
    await page.waitForFunction(() => window.nekoAnimation.ed.jointOf(window.nekoAnimation.ed.rig.byKey.get('Tail2'))?.kind === 'hinge')
  })
  assert.deepEqual(errors, [])
  await close()
}

async function weights() {
  const { page, close, errors } = await launch({ fresh: false })
  const js = (fn, arg) => page.evaluate(fn, arg)
  const button = (name) => page.click(`section.weights button:text-is("${name}")`)
  const table = () => page.$$eval('.weights-table [role="row"]', (rows) => rows.map((r) => [...r.children].map((c) => c.textContent)))
  const shown = () => js(() => { const m = window.nekoAnimation.ed.rig.meshes.find((x) => x.name === 'Body'); const w = m.geometry.getAttribute('skinWeight'); let s = 0; for (let i = 0; i < w.count; i++) s = (s * 31 + Math.round(w.getX(i) * 1e4)) % 1e9; return s })
  const picture = async () => { await drawn(page); return js(() => { const c = document.querySelector('.view3d'); const t = document.createElement('canvas'); t.width = t.height = 64; t.getContext('2d').drawImage(c, 0, 0, 64, 64); return t.toDataURL() }) }

  await check('a model of hard pieces alone says what to do instead', async () => {
    await button('Fix weights')
    await page.waitForFunction(() => /Keep hard parts hard/.test(document.getElementById('toast').textContent))
    assert.equal(await js(() => window.nekoAnimation.ed.canUndo), undefined)
  })
  await example(page, 'Ninja')
  await page.waitForFunction(() => window.nekoAnimation.ed.clips.length > 3)
  await check('Check measures the skin, Fix weights makes it better, and one undo takes that back', async () => {
    assert.equal(await page.isVisible('.weights-table'), false)
    await button('Check')
    await page.waitForSelector('.weights-table [role="row"]')
    const before = await table()
    assert.deepEqual(before.map((r) => r[0]), ['mm off', 'Legs', 'Feet', 'Arms', 'Back', 'Forearms'])
    const was = await shown()
    await button('Fix weights')
    await page.waitForFunction(() => /^Done\. .* mm now\.$/.test(document.getElementById('toast').textContent), undefined, { timeout: 20000 })
    const after = await table()
    assert.deepEqual(after.map((r) => r[1]).slice(1), before.map((r) => r[1]).slice(1))
    for (const [part, old, now] of after.slice(1)) assert.ok(Number(now) < Number(old), `${part}: ${old} to ${now}`)
    assert.notEqual(await shown(), was)
    await page.keyboard.press('Control+z')
    assert.equal(await shown(), was)
    await page.keyboard.press('Control+Shift+z')
  })
  await check('the test moves play, and the old weights can be seen in between', async () => {
    await button('Test moves')
    await page.waitForFunction(() => window.nekoAnimation.ed.clip.name === 'Weight test')
    await js(() => window.nekoAnimation.ed.setFrame(67))
    const now = await picture()
    const fixed = await shown()
    await page.click('text="Show the old ones"')
    assert.notEqual(await shown(), fixed)
    assert.notEqual(await picture(), now)
    await page.click('text="Show the old ones"')
    assert.equal(await shown(), fixed)
    assert.equal(await picture(), now)
  })
  await check('colours show which bone moves the skin, and the model is unchanged afterwards', async () => {
    await page.click('.viewbar >> text="Bones"')
    const plain = await picture()
    await page.click('.viewbar >> text="Weights"')
    assert.equal(await page.isChecked('text="Show as colours"'), true)
    const all = await picture()
    assert.notEqual(all, plain)
    await js(() => { const { ed } = window.nekoAnimation; ed.select(ed.rig.human.get('left:upperLeg')) })
    assert.notEqual(await picture(), all)
    await js(() => window.nekoAnimation.ed.select(-1))
    await page.click('.viewbar >> text="Weights"')
    assert.equal(await picture(), plain)
  })
  await check('the last session keeps the new weights', async () => {
    const fixed = await shown()
    await page.waitForTimeout(1300)
    await page.reload()
    await page.waitForSelector('body.ready')
    await page.waitForFunction(() => window.nekoAnimation.ed.skin.size > 0)
    assert.equal(await shown(), fixed)
    await button('Back to the file')
    assert.equal(await js(() => window.nekoAnimation.ed.skin.size), 0)
    assert.notEqual(await shown(), fixed)
  })
  assert.deepEqual(errors, [])
  await close()
}

async function helpers() {
  const { page, close, errors } = await launch({ fresh: false })
  const js = (fn, arg) => page.evaluate(fn, arg)
  const button = (name) => `section.helpers button:text-is("${name}")`
  const count = () => js(() => window.nekoAnimation.ed.rig.nodes.filter((n) => n.follows).length)
  await example(page, 'Ninja')
  await page.waitForFunction(() => window.nekoAnimation.ed.clips.length > 3)
  await check('one button adds helper bones, and Undo takes them off again', async () => {
    assert.equal(await page.isDisabled(button('Take them off')), true)
    const keys = await js(() => JSON.stringify(window.nekoAnimation.ed.clips))
    await page.click(button('Add helper bones'))
    await page.waitForFunction(() => /^14 helper bones added\. .* mm now\.$/.test(document.getElementById('toast').textContent), undefined, { timeout: 20000 })
    assert.equal(await count(), 14)
    assert.match(await page.innerText('section.helpers'), /14 helper bones move by themselves in every animation/)
    const table = await page.$$eval('.weights-table [role="row"]', (rows) => rows.map((r) => [...r.children].map((c) => c.textContent)))
    const [, old, now] = table.find((r) => r[0] === 'Forearms')
    assert.ok(Number(now) < 0.5 * Number(old), `${old} to ${now}`)
    // The animations are as they were.
    assert.equal(await js(() => JSON.stringify(window.nekoAnimation.ed.clips)), keys)
    assert.equal(await page.isDisabled(button('Add helper bones')), true)
    await page.keyboard.press('Control+z')
    assert.equal(await count(), 0)
    await page.keyboard.press('Control+Shift+z')
    assert.equal(await count(), 14)
  })
  await check('a helper says what it does, leads to the bone it goes along with, and cannot be dragged', async () => {
    await page.fill('input[type=search] >> nth=0', 'LeftLeg_helper')
    await page.click('.tree button.helper:visible')
    assert.match(await page.innerText('div.helpers'), /A helper bone moves by itself\. It goes half of the way with mixamorig:LeftLeg\./)
    assert.deepEqual(await js(() => [...document.querySelectorAll('section')].filter((s) => /^(Joints|Spring)$/.test(s.querySelector('h2')?.textContent)).map((s) => s.hidden)), [true, true])
    const spot = await js(() => { const { ed, view } = window.nekoAnimation; const j = view.joints().find((j) => j.i === ed.selected); const b = document.querySelector('#view').getBoundingClientRect(); return { x: j.x + b.x, y: j.y + b.y } })
    await page.mouse.move(spot.x, spot.y)
    await page.mouse.down()
    await page.mouse.move(spot.x + 60, spot.y + 20, { steps: 6 })
    await page.mouse.up()
    assert.equal(await js(() => window.nekoAnimation.ed.canUndo), 'Add helper bones')
    await page.click('div.helpers button:text-is("Select mixamorig:LeftLeg")')
    assert.equal(await js(() => { const { ed } = window.nekoAnimation; return ed.rig.nodes[ed.selected].label }), 'mixamorig:LeftLeg')
    assert.equal(await js(() => document.querySelector('section.joints').hidden), false)
    await page.fill('input[type=search] >> nth=0', '')
  })
  await check('a click on the skin selects the real bone, also where a helper holds it', async () => {
    await js(() => { window.nekoAnimation.ed.select(-1) })
    await page.click('.viewbar >> text="Side"')
    await drawn(page)
    // Just below the knee, in the middle of the shin.
    const spot = await js(() => { const { ed, view } = window.nekoAnimation; const [a, b] = ['left:lowerLeg', 'left:foot'].map((s) => view.joints().find((j) => j.i === ed.rig.human.get(s))); const r = document.querySelector('#view').getBoundingClientRect(); return { x: a.x + 0.3 * (b.x - a.x) + r.x, y: a.y + 0.3 * (b.y - a.y) + r.y } })
    await page.mouse.click(spot.x, spot.y)
    const on = await js(() => { const { ed } = window.nekoAnimation; return ed.selected < 0 ? 'nothing' : [ed.rig.nodes[ed.selected].label, ed.byItself(ed.selected)] })
    assert.equal(on[1], false, JSON.stringify(on))
    assert.match(on[0], /Leg/)
  })
  const file = path.join(tmp, 'helpers.glb')
  await check('the exported GLB has them with their motion, and opens with them', async () => {
    const poses = () => js(() => { const { ed } = window.nekoAnimation; return [10, 30, 50].map((f) => { ed.pose(f); return Object.fromEntries(ed.rig.nodes.filter((n) => n.follows).map((n) => [n.label, [...n.object.matrixWorld.elements]])) }) })
    const was = await poses()
    const [down] = await Promise.all([page.waitForEvent('download'), page.click('#top button:text-is("This one only")')])
    await down.saveAs(file)
    const glb = fs.readFileSync(file)
    const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString())
    const own = json.nodes.flatMap((n, i) => (n.extras?.follows ? [i] : []))
    assert.equal(own.length, 14)
    for (const i of own) assert.ok(json.animations[0].channels.some((c) => c.target.node === i && c.target.path === 'rotation'), json.nodes[i].name)
    page.once('dialog', (d) => void d.accept())
    await page.setInputFiles('#file', file)
    await page.waitForFunction(() => window.nekoAnimation.ed.model.file.name === 'helpers.glb')
    assert.equal(await count(), 14)
    const now = await poses()
    was.forEach((p, k) => Object.entries(p).forEach(([n, m]) => m.forEach((x, c) => assert.ok(Math.abs(x - now[k][n][c]) < 1e-3, `${k} ${n} ${c}: ${x} and ${now[k][n][c]}`))))
    // They are bones of the file now.
    assert.equal(await page.isDisabled(button('Take them off')), true)
    assert.equal(await page.isDisabled(button('Add helper bones')), true)
  })
  await check('the last session keeps them, and "Take them off" gives back the bones of the file', async () => {
    await example(page, 'Ninja')
    await page.waitForFunction(() => window.nekoAnimation.ed.model.file.name !== 'helpers.glb' && window.nekoAnimation.ed.clips.length > 3)
    await page.selectOption('select[aria-label="Limbs that get helper bones"]', 'legs')
    await page.click(button('Add helper bones'))
    await page.waitForFunction(() => window.nekoAnimation.ed.helpers.length === 6, undefined, { timeout: 20000 })
    await page.waitForTimeout(1300)
    await page.reload()
    await page.waitForSelector('body.ready')
    await page.waitForFunction(() => window.nekoAnimation.ed.helpers.length === 6)
    await page.click(button('Take them off'))
    assert.deepEqual([await count(), await js(() => window.nekoAnimation.ed.skin.size)], [0, 0])
  })
  assert.deepEqual(errors, [])
  await close()
}

// A name or more runs only those groups: node test/e2e/run.mjs helpers weights
const groups = { editing, files, ninja, springs, joints, pumpkin, weights, helpers, noGraphics }
const wanted = process.argv.slice(2)
for (const w of wanted) if (!groups[w]) throw new Error(`There is no group "${w}". There is: ${Object.keys(groups).join(', ')}`)
const results = await Promise.allSettled(Object.entries(groups).filter(([name]) => !wanted.length || wanted.includes(name)).map(([, run]) => run()))
fs.rmSync(tmp, { recursive: true, force: true })
const failed = results.filter((r) => r.status === 'rejected')
for (const f of failed) console.error('FAILED', f.reason)
console.log(`${passed} browser checks passed, ${failed.length} group(s) failed`)
process.exit(failed.length ? 1 : 0)
