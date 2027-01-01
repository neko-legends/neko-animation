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
    await page.click('#right .row > button.primary')
    assert.equal(await js(() => window.nekoAnimation.ed.clip.length), length + range[1] - range[0])
    await page.keyboard.press('Control+z')
    for (const tool of ['spin', 'pause', 'cut', 'travel', 'face', 'layer', 'join', 'still', 'fastest']) {
      await page.selectOption('select[aria-label="Action tool"]', tool)
      assert.ok(await page.locator('#right .row > button.primary').isVisible(), tool)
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
    await page.getByRole('button', { name: 'Ninja', exact: true }).click()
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

const results = await Promise.allSettled([editing(), files(), ninja(), joints(), noGraphics()])
fs.rmSync(tmp, { recursive: true, force: true })
const failed = results.filter((r) => r.status === 'rejected')
for (const f of failed) console.error('FAILED', f.reason)
console.log(`${passed} browser checks passed, ${failed.length} group(s) failed`)
process.exit(failed.length ? 1 : 0)
