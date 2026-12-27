import { AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three'
import { beforeEach, describe, expect, it } from 'vitest'
import { bakeForThree } from '../src/core/bake'
import { addPin, emptyClip, holdAt, setHold, setLength, writeKey } from '../src/core/clip'
import { exportFbx } from '../src/core/fbx'
import { worldPos, worldRot } from '../src/core/ik'
import { makeMannequin } from '../src/core/mannequin'
import { changeSpeed, cut, hitPause, join, keepStill, layer, partBones, scaleTravel, speeds, spin, spreadKey, turnAll } from '../src/core/moves'
import { applyPose } from '../src/core/pose'
import { makeSword, placeProp, showProp, stayOn, type Prop } from '../src/core/props'
import { checkState } from '../src/core/project'
import { buildRig, type Rig } from '../src/core/rig'
import { trackId, type Clip, type Hold } from '../src/core/types'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'

let rig: Rig
beforeEach(() => { rig = buildRig(makeMannequin()) })
const bone = (name: string) => rig.nodes[rig.byKey.get(name)!]!
const at = (c: Clip, f: number, name = 'Hips'): Vector3 => { applyPose(rig, c, f); return worldPos(bone(name).object) }
const facing = (c: Clip, f: number, name = 'Hips', axis = new Vector3(0, 1, 0)): Vector3 => { applyPose(rig, c, f); return axis.clone().applyQuaternion(worldRot(bone(name).object).multiply(bone(name).restWorldQ.clone().invert())) }
const close = (a: Vector3, b: Vector3, by = 0.004): void => expect(a.distanceTo(b), `${a.toArray().map((x) => x.toFixed(3))} and ${b.toArray().map((x) => x.toFixed(3))}`).toBeLessThan(by)
const qx = (r: number): number[] => new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), r).toArray()

/** Walks a metre forward while the right arm swings. `every` gives it a key on every frame, like recorded motion. */
const walk = (every = false): Clip => {
  let c: Clip = { ...emptyClip('walk', 60, 60), loop: false }
  for (let f = 0; f <= 60; f += every ? 1 : 20) {
    c = writeKey(c, trackId('Hips', 'p'), f, [0, 0.95 + 0.03 * Math.sin(f / 10), f / 60])
    c = writeKey(c, trackId('RightUpperArm', 'q'), f, qx(Math.sin(f / 12)))
  }
  return c
}
const keys = (c: Clip): number => Object.values(c.tracks).reduce((n, t) => n + t.length, 0)

describe('spins and flips', () => {
  it('goes all the way over backwards and lands as it would have', () => {
    for (const c of [walk(), walk(true)]) {
      const s = spin(rig, c, { from: 15, to: 45, kind: 'backflip', turns: 1, hop: 0.5, travel: new Vector3(0, 0, -2) })
      expect(facing(s, 30).y).toBeLessThan(-0.99)
      // A quarter of the way the head is behind.
      expect(facing(s, 22).z).toBeLessThan(-0.5)
      close(at(s, 30), at(c, 30).add(new Vector3(0, 0.5, -1)))
      for (const f of [0, 10, 15]) close(at(s, f), at(c, f))
      for (const f of [45, 52, 60]) { close(at(s, f), at(c, f).add(new Vector3(0, 0, -2))); expect(facing(s, f).y).toBeGreaterThan(0.999) }
      // The arm still does its own thing.
      expect(s.tracks['RightUpperArm|q']).toBe(c.tracks['RightUpperArm|q'])
      if (c.tracks['Hips|p']!.length < 10) expect(keys(s)).toBeLessThan(65)
    }
  })
  it('turns to the character\'s left, and part of a turn takes the path along', () => {
    const s = spin(rig, walk(), { from: 10, to: 30, kind: 'turn', turns: 0.25 })
    expect(facing(s, 40, 'Hips', new Vector3(0, 0, 1)).x).toBeGreaterThan(0.999)
    const step = at(s, 60).sub(at(s, 30))
    expect(step.x).toBeCloseTo(0.5, 2)
    expect(Math.abs(step.z)).toBeLessThan(0.01)
  })
  it('leans the circle to the side it is told', () => {
    const s = spin(rig, walk(true), { from: 15, to: 45, kind: 'turn', turns: 1, lean: 40, leanTo: 90 })
    const up = facing(s, 30)
    expect(up.x).toBeCloseTo(Math.sin((40 * Math.PI) / 180), 2)
    expect(facing(s, 0).y).toBeCloseTo(1, 5)
    expect(facing(s, 59).y).toBeCloseTo(1, 3)
  })
  it('explains what cannot work', () => {
    const o = { from: 10, to: 40, kind: 'backflip' as const, turns: 1 }
    expect(() => spin(rig, walk(), { ...o, turns: 0.5 })).toThrow(/upside down/)
    expect(() => spin(rig, walk(), { ...o, to: 12 })).toThrow(/degrees every frame/)
    const pinned = addPin(walk(), { limb: 'left-foot', start: 20, end: 25, pos: [0, 0, 0], rot: [0, 0, 0, 1], lockRot: true, ease: 0 })
    expect(() => spin(rig, pinned, o)).toThrow(/pinned/)
  })
})

describe('time', () => {
  it('slows a stretch and leaves the rest as it was', () => {
    for (const c of [walk(), walk(true)]) {
      const s = changeSpeed(rig, c, 20, 40, 0.5)
      expect(s.length).toBe(80)
      for (const [now, was] of [[10, 10], [20, 20], [40, 30], [60, 40], [80, 60]] as const) for (const b of ['Hips', 'RightHand']) close(at(s, now, b), at(c, was, b), 0.008)
    }
  })
  it('eases into the new speed and moves pins and props along', () => {
    const hold: Hold = { prop: 'x', f: 30, bone: null, at: [0, 0, 0], turn: [0, 0, 0] }
    const c = { ...addPin(walk(), { limb: 'left-foot', start: 40, end: 50, pos: [0, 0, 0], rot: [0, 0, 0, 1], lockRot: true, ease: 0 }), holds: [hold] }
    const s = changeSpeed(rig, c, 0, 30, 2)
    expect([s.length, s.pins[0]!.start, s.pins[0]!.end, s.holds![0]!.f]).toEqual([45, 25, 35, 15])
    const soft = changeSpeed(rig, walk(true), 10, 50, 0.25, 15)
    const step = (f: number): number => at(soft, f + 1).z - at(soft, f).z
    for (let f = 0; f < soft.length - 1; f++) expect(Math.abs(step(f + 1) - step(f))).toBeLessThan(0.0035)
  })
  it('stops dead on a hit, then goes on', () => {
    const c = walk(true)
    const s = hitPause(rig, c, 30, 5)
    expect(s.length).toBe(65)
    for (const f of [30, 32, 35]) close(at(s, f, 'RightHand'), at(c, 30, 'RightHand'), 1e-6)
    close(at(s, 50, 'RightHand'), at(c, 45, 'RightHand'), 1e-6)
  })
  it('cuts a piece out, also between keys, with what was in hand', () => {
    const c = setHold(walk(), { prop: 'x', f: 5, bone: null, at: [0, 0, 0], turn: [0, 0, 0] }, 30, { bone: 'Hips', at: [0, 0, 0], turn: [0, 0, 0] })
    const s = cut(c, 13, 47)
    expect(s.length).toBe(34)
    for (let f = 0; f <= 34; f += 3) close(at(s, f, 'RightHand'), at(c, f + 13, 'RightHand'), 0.006)
    expect([holdAt(s, 'x', 0)!.bone, holdAt(s, 'x', 17)!.bone]).toEqual([null, 'Hips'])
  })
  it('holds the arms back while the body goes on, then catches up', () => {
    const c = walk(true)
    const s = keepStill(rig, c, partBones(rig, 'upper body'), 20, 35, 45)
    const arm = (x: Clip, f: number): Vector3 => facing(x, f, 'RightUpperArm', new Vector3(0, 0, 1))
    expect(arm(s, 34).distanceTo(arm(c, 20))).toBeLessThan(0.15)
    expect(arm(c, 34).distanceTo(arm(c, 20))).toBeGreaterThan(0.6)
    close(arm(s, 46), arm(c, 46), 1e-6)
    close(at(s, 34), at(c, 34), 1e-6)
  })
})

describe('building a move', () => {
  it('knows the parts of the body', () => {
    const names = (p: Parameters<typeof partBones>[1]): string[] => partBones(rig, p).map((i) => rig.nodes[i]!.label)
    expect(names('left arm')).toContain('LeftHand')
    expect(names('left arm').some((n) => /Right|Spine|Leg/.test(n))).toBe(false)
    expect(names('upper body')).toEqual(expect.arrayContaining(['Spine', 'Head', 'RightHand']))
    expect(names('upper body').some((n) => /Leg|Foot|Hips/.test(n))).toBe(false)
    expect(names('legs')).toEqual(expect.arrayContaining(['LeftFoot', 'RightFoot']))
  })
  it('borrows an arm for a while, at its own frame rate', () => {
    const other = { ...writeKey(writeKey(emptyClip('throw', 30, 20), trackId('LeftUpperArm', 'q'), 0, qx(-1)), trackId('LeftUpperArm', 'q'), 20, qx(1)), loop: false }
    const { clip, end } = layer(rig, walk(true), other, { bones: partBones(rig, 'left arm'), at: 10, from: 0, to: 20, blend: 5 })
    expect(end).toBe(50)
    const swing = (f: number): Vector3 => facing(clip, f, 'LeftUpperArm', new Vector3(0, 0, 1))
    close(swing(30), new Vector3(0, 0, 1), 0.01)
    close(swing(0), new Vector3(0, 0, 1), 1e-6)
    close(swing(60), new Vector3(0, 0, 1), 1e-6)
    expect(swing(18).distanceTo(swing(42))).toBeGreaterThan(0.8)
    close(at(clip, 30, 'RightHand'), at(walk(true), 30, 'RightHand'), 1e-6)
  })
  it('joins two moves without a jump, from where the first one ends', () => {
    const { clip, start } = join(rig, walk(), { ...walk(true), name: 'second' }, { blend: 10 })
    expect([start, clip.length]).toEqual([50, 110])
    close(at(clip, 110), new Vector3(0, at(walk(), 60).y, at(walk(), 50).z + 1), 0.01)
    let last = at(clip, 0, 'RightHand')
    for (let f = 1; f <= clip.length; f++) { const p = at(clip, f, 'RightHand'); expect(p.distanceTo(last), `frame ${f}`).toBeLessThan(0.12); last = p }
  })
  it('turns the second move when asked, and keeps the finer frame rate', () => {
    const { clip } = join(rig, { ...walk(), fps: 30 }, walk(true), { blend: 6, turn: 90 })
    expect(clip.fps).toBe(60)
    const step = at(clip, clip.length).sub(at(clip, clip.length - 30))
    expect(step.x).toBeCloseTo(0.5, 2)
  })
  it('matches the facing of a move that ends turned round', () => {
    const turned = spin(rig, walk(), { from: 10, to: 40, kind: 'turn', turns: 0.5 })
    const { clip } = join(rig, turned, walk(true), { blend: 6, face: true })
    expect(at(clip, clip.length).z).toBeLessThan(at(clip, clip.length - 30).z - 0.4)
  })
  it('keeps the keys, easing and pins of both moves outside the blend', () => {
    const pinned = (start: number, end: number | null): Clip => addPin(walk(), { limb: 'left-foot', start, end, pos: at(walk(), start, 'LeftFoot').toArray(), rot: worldRot(bone('LeftFoot').object).toArray() as [number, number, number, number], lockRot: true, ease: 0 })
    const strike = pinned(20, 40)
    const arm = trackId('RightUpperArm', 'q')
    const second = { ...strike, tracks: { ...strike.tracks, [arm]: strike.tracks[arm]!.map((k) => ({ ...k, e: 'in' as const })) } }
    const landing = pinned(40, null)
    const { clip, start } = join(rig, landing, second, { blend: 10, turn: 90 })
    expect(clip.tracks[arm]!.filter((k) => k.f >= start + 20).map((k) => [k.f, k.e])).toEqual([[70, 'in'], [90, 'in'], [110, 'in']])
    expect(keys(clip)).toBeLessThan(60)
    expect(clip.pins.map((p) => [p.start, p.end])).toEqual([[40, 50], [70, 90]])
    close(at(clip, 45, 'LeftFoot'), at(landing, 45, 'LeftFoot'), 0.002)
    close(at(clip, 52, 'LeftFoot'), at(landing, 50, 'LeftFoot'), 0.08)
    const foot = at(clip, 72, 'LeftFoot')
    for (const f of [73, 75, 77]) close(at(clip, f, 'LeftFoot'), foot, 1e-4)
  })
  it('turns a whole move, with its path and pins', () => {
    const foot = at(walk(), 0, 'LeftFoot')
    const c = addPin(walk(), { limb: 'left-foot', start: 0, end: 10, pos: foot.toArray(), rot: worldRot(bone('LeftFoot').object).toArray() as [number, number, number, number], lockRot: true, ease: 0 })
    const s = turnAll(rig, c, 90)
    close(at(s, 60), new Vector3(1, at(c, 60).y, 0), 0.006)
    const was = at(c, 5, 'LeftFoot')
    close(at(s, 5, 'LeftFoot'), new Vector3(was.z, was.y, -was.x), 0.001)
  })
  it('covers half the ground, and what follows moves along', () => {
    const s = scaleTravel(rig, walk(), 0, 30, 0.5)
    close(at(s, 30), at(walk(), 30).sub(new Vector3(0, 0, 0.25)), 0.006)
    close(at(s, 60), at(walk(), 60).sub(new Vector3(0, 0, 0.25)), 0.006)
  })
})

describe('corrections to recorded motion', () => {
  const id = trackId('RightUpperArm', 'q')
  it('adds a change over a stretch and lets it wear off', () => {
    const c = walk(true)
    applyPose(rig, c, 30)
    const now = bone('RightUpperArm').object.quaternion.clone()
    const s = spreadKey(rig, c, id, 30, now.clone().multiply(new Quaternion().fromArray(qx(0.5))).toArray(), [0, 0, 0, 1], { from: 25, to: 35, fade: 5 })
    const off = (f: number): number => { applyPose(rig, c, f); const q = bone('RightUpperArm').object.quaternion.clone(); applyPose(rig, s, f); return q.angleTo(bone('RightUpperArm').object.quaternion) }
    for (const [f, want] of [[10, 0], [20, 0], [25, 0.5], [30, 0.5], [35, 0.5], [40, 0], [50, 0]] as const) expect(off(f), `frame ${f}`).toBeCloseTo(want, 3)
    expect(off(22)).toBeGreaterThan(0.1)
  })
  it('holds one pose over a stretch', () => {
    const s = spreadKey(rig, walk(true), id, 30, qx(0.2), [0, 0, 0, 1], { from: 25, to: 35, fade: 4, same: true })
    for (const f of [25, 29, 35]) { applyPose(rig, s, f); expect(bone('RightUpperArm').object.quaternion.angleTo(new Quaternion().fromArray(qx(0.2)))).toBeLessThan(1e-3) }
  })
})

describe('measuring', () => {
  it('finds the fastest moment', () => {
    const c = writeKey(writeKey(writeKey({ ...emptyClip('x', 60, 60), loop: false }, 'Hips|p', 0, [0, 1, 0]), 'Hips|p', 30, [0, 1, 0]), 'Hips|p', 40, [0, 1, 1])
    const r = speeds(c, (f) => at(c, f))
    expect(r.fastest).toBe(35)
    expect(r.peak).toBeGreaterThan(6)
    expect(r.fast).toHaveLength(1)
  })
})

describe('props that change hands', () => {
  const sword: Prop = { id: 's', name: 'Sword', bone: 'RightHand', source: 'sword', at: [0, 0.02, 0], turn: [10, 0, 0], size: 1.2 }
  const usual = { bone: sword.bone, at: sword.at, turn: sword.turn }
  const setUp = () => {
    const object = makeSword()
    placeProp(rig, sword, object, 1)
    let c = walk(true)
    applyPose(rig, c, 25)
    showProp(rig, sword, object, 1, undefined)
    const there = object.matrixWorld.clone()
    c = setHold(c, { prop: 's', f: 0, bone: 'Hips', ...stayOn(rig, rig.byKey.get('Hips')!, object, 1) }, 25, usual)
    const show = (clip: Clip | undefined, f: number): void => showProp(rig, sword, object, 1, clip && holdAt(clip, 's', f))
    const tip = (f: number): Vector3 => { applyPose(rig, c, f); show(c, f); return object.localToWorld(new Vector3(0, 0.8, 0)) }
    return { object, c, there, show, tip }
  }
  it('stays on the hips until it is drawn, and does not jump then', () => {
    const { object, c, there, show, tip } = setUp()
    applyPose(rig, c, 25)
    show({ ...c, holds: [{ ...c.holds![0]! }] }, 24)
    object.matrixWorld.elements.forEach((x, k) => expect(x).toBeCloseTo(there.elements[k]!, 5))
    // On the hips it moves just as the hips do.
    close(tip(20).sub(at(c, 20)), tip(5).sub(at(c, 5)), 1e-5)
    applyPose(rig, c, 40)
    show(c, 40)
    const inHand = object.matrix.clone()
    placeProp(rig, sword, object, 1)
    inHand.elements.forEach((x, k) => expect(x).toBeCloseTo(object.matrix.elements[k]!, 6))
  })
  it('goes back after a stretch, and can be gone', () => {
    const c = setHold(setHold(walk(), { prop: 's', f: 10, bone: null, ...stay0 }, 20, usual), { prop: 's', f: 15, bone: 'Head', ...stay0 }, null, usual)
    expect([5, 12, 17, 60].map((f) => holdAt(c, 's', f)?.bone)).toEqual([undefined, null, 'Head', 'Head'])
    expect(setLength(c, 12).holds).toHaveLength(1)
    const saved = checkState(JSON.parse(JSON.stringify({ clips: [{ ...c, holds: [...c.holds!, { prop: 4 }] }], props: [sword] }))).clips[0]!
    expect(saved.holds).toEqual(c.holds)
  })
  it('moves the same in an exported GLB and FBX', async () => {
    const { object, c, show, tip } = setUp()
    object.name = 'Sword'
    const movers = { objects: [object], show }
    const want = [5, 24, 25, 50].map((f) => tip(f))
    const clip = bakeForThree(rig, c, rig.limbs, movers)
    const mixer = new AnimationMixer(rig.root)
    mixer.clipAction(clip).setLoop(LoopOnce, 1).play()
    ;[5, 24, 25, 50].forEach((f, k) => { mixer.setTime(f / 60); rig.root.updateMatrixWorld(true); close(object.localToWorld(new Vector3(0, 0.8, 0)), want[k]!, 1e-4) })
    mixer.stopAllAction()
    const file = new FBXLoader().parse(await exportFbx(rig, [c], { mesh: {}, movers }), '')
    const again = new AnimationMixer(file)
    again.clipAction(file.animations[0]!).setLoop(LoopOnce, 1).play()
    const found = file.getObjectByName('Sword')!
    ;[5, 24, 25, 50].forEach((f, k) => { again.setTime(f / 60 + 1e-6); file.updateMatrixWorld(true); close(found.localToWorld(new Vector3(0, 0.8, 0).multiplyScalar(100)).divideScalar(100), want[k]!, 0.003) })
  })
  it('two swords stay two swords in an FBX', async () => {
    const [a, b] = [setUp(), makeSword()]
    a.object.name = 'Sword'
    b.name = 'Sword 2'
    b.children[0]!.name = 'Sword_2'
    bone('LeftHand').object.add(b)
    const file = new FBXLoader().parse(await exportFbx(rig, [a.c], { mesh: {} }), '')
    const names: string[] = []
    file.traverse((o) => { if (/^Sword/.test(o.name)) names.push(o.name) })
    expect(new Set(names).size).toBe(names.length)
    expect(names).toHaveLength(3)
  })
})
const stay0 = { at: [0, 0, 0] as const, turn: [0, 0, 0] as const }
