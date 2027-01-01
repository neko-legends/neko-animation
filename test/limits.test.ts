import { Bone, Group, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { emptyClip, writeKey } from '../src/core/clip'
import { turnInWorld, worldPos, worldRot } from '../src/core/ik'
import { findFaults, mendJoints } from '../src/core/joints'
import { checkJoint, Limits, type JointLimit } from '../src/core/limits'
import { makeMannequin } from '../src/core/mannequin'
import { applyPose, resetPose } from '../src/core/pose'
import { packProject, unpackProject } from '../src/core/project'
import { buildRig, type HumanSlot, type Rig } from '../src/core/rig'
import { trackId, type Clip, type Pin } from '../src/core/types'
import { stranger } from './rigs'

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z)
const DEG = Math.PI / 180
const about = (axis: Vector3, degrees: number): Quaternion => new Quaternion().setFromAxisAngle(axis, degrees * DEG)
const SIDES = ['left', 'right'] as const

/** The mannequin with some bones turned before it became a rig, so that is how it was built. */
function built(turns: Partial<Record<HumanSlot, Quaternion>>): Rig {
  const from = buildRig(makeMannequin())
  for (const [slot, q] of Object.entries(turns) as [HumanSlot, Quaternion][]) turnInWorld(from.nodes[from.human.get(slot)!]!.object, q)
  from.root.updateMatrixWorld(true)
  return buildRig(from.root)
}
const X = v(1, 0, 0)
const RIGS: Record<string, () => Rig> = {
  'arms out': () => buildRig(makeMannequin()),
  'other axes, other size, arms down': stranger,
  'knees and elbows bent': () => built({ 'left:lowerLeg': about(X, 40), 'right:lowerLeg': about(X, 40), 'left:lowerArm': about(v(0, 1, 0), -40), 'right:lowerArm': about(v(0, 1, 0), 40) }),
  'legs of a bird': () => built({ 'left:upperLeg': about(X, 30), 'right:upperLeg': about(X, 30), 'left:lowerLeg': about(X, -60), 'right:lowerLeg': about(X, -60) }),
  // A creature outside anything a person can do: hunched, arms up behind, legs wide, knees and feet turned.
  'stranger than any person': () => built({ 'center:spine1': about(X, 120), 'center:head': about(X, -100), 'left:upperArm': about(v(0, 1, 0), 75), 'left:lowerArm': about(X, 130), 'right:hand': about(X, 150), 'left:upperLeg': about(v(0, 0, 1), 125), 'right:lowerLeg': about(v(0, 1, 0), 60), 'left:foot': about(X, 80), 'right:toes': about(X, 70) }),
  'arms forward, palms in': () => built({ 'left:upperArm': about(v(0, 1, 0), -80), 'right:upperArm': about(v(0, 1, 0), 80) }),
}
const at = (rig: Rig, slot: HumanSlot): Vector3 => worldPos(rig.nodes[rig.human.get(slot)!]!.object)
const dice = (seed: number) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
const anyTurn = (r: () => number): Quaternion => new Quaternion(r() - 0.5, r() - 0.5, r() - 0.5, r() - 0.5).normalize()

describe('joints that cannot bend the wrong way', () => {
  it('never lets a knee or an elbow fold backwards, whatever the axes of the bones', () => {
    for (const name of ['arms out', 'other axes, other size, arms down', 'arms forward, palms in']) {
      const rig = RIGS[name]!()
      const limits = new Limits(rig)
      for (const side of SIDES) for (const [upper, lower, end, sign] of [['upperLeg', 'lowerLeg', 'foot', -1], ['upperArm', 'lowerArm', 'hand', 1]] as const) {
        const [u, l] = [rig.human.get(`${side}:${upper}`)!, rig.human.get(`${side}:${lower}`)!]
        for (const swung of [0, 25]) for (const bend of [-150, -100, -60, -20, 20, 60, 100, 140]) {
          resetPose(rig)
          rig.root.updateMatrixWorld(true)
          const limb = at(rig, `${side}:${lower}`).sub(at(rig, `${side}:${upper}`)).normalize()
          // Forward for an elbow, back for a knee, unless the arm itself points there: then up.
          let closes = rig.forward.clone().multiplyScalar(sign).projectOnPlane(limb)
          if (closes.length() < 0.4) closes = v(0, 1, 0).projectOnPlane(limb)
          closes.normalize()
          turnInWorld(rig.nodes[l]!.object, about(limb.clone().cross(closes).normalize(), bend))
          const swing = about(rig.leftward, swung)
          turnInWorld(rig.nodes[u]!.object, swing)
          closes.applyQuaternion(swing)
          const o = rig.nodes[l]!.object
          const held = limits.clamp(l, o.quaternion, o.position)
          o.updateMatrixWorld(true)
          const piece = at(rig, `${side}:${end}`).sub(at(rig, `${side}:${lower}`)).normalize()
          const what = `${name}: ${side} ${lower} at ${bend}`
          expect(held, what).toBe(bend < 0)
          // It may lie as it was built, a degree or two behind straight, but not fold back.
          expect(piece.dot(closes), what).toBeGreaterThan(-0.1)
          if (bend > 0) expect(piece.dot(closes), what).toBeGreaterThan(Math.sin(Math.min(bend, 180 - bend) * DEG) - 0.12)
        }
      }
    }
  })
  it('allows the pose every body was built in', () => {
    for (const [name, make] of Object.entries(RIGS)) {
      const rig = make()
      const limits = new Limits(rig)
      expect(limits.nodes.length, name).toBeGreaterThan(40)
      resetPose(rig)
      rig.root.updateMatrixWorld(true)
      for (const i of limits.nodes) {
        const o = rig.nodes[i]!.object
        expect(limits.clamp(i, o.quaternion, o.position), `${name}: ${limits.nameOf(i)}`).toBe(false)
        expect(limits.tooFar(i), `${name}: ${limits.nameOf(i)}`).toBeUndefined()
      }
      expect(findFaults(rig, emptyClip('rest', 30, 2), limits, rig.limbs)).toEqual([])
    }
  })
  it('follows how a leg was built when it bends the other way', () => {
    const rig = RIGS['legs of a bird']!()
    const limits = new Limits(rig)
    const i = rig.human.get('left:lowerLeg')!
    const o = rig.nodes[i]!.object
    const more = (degrees: number): boolean => { resetPose(rig); rig.root.updateMatrixWorld(true); turnInWorld(o, about(X, degrees)); return limits.clamp(i, o.quaternion, o.position) }
    expect(more(-60)).toBe(false)
    expect(more(50)).toBe(false)
    expect(more(90)).toBe(true)
  })
  it('is steady: twice is the same as once, and a small change stays small', () => {
    const own: [HumanSlot, JointLimit][] = [['left:lowerArm', { kind: 'hinge', axis: [1, 2, 0], from: -20, to: 70 }], ['right:lowerArm', { kind: 'ball', tip: 40, twist: 30 }], ['left:foot', { kind: 'fixed' }], ['right:foot', { kind: 'hinge', axis: [0, 0, 1], from: 0, to: 300 }]]
    const plain = (rig: Rig): Record<string, JointLimit> => Object.fromEntries(own.map(([s, j]) => [rig.nodes[rig.human.get(s)!]!.key, j]))
    const r = dice(7)
    for (const make of [RIGS['arms out']!, stranger]) for (const mine of [false, true]) {
      const rig = make()
      const limits = new Limits(rig, mine ? { own: plain(rig) } : {})
      const some = mine ? own.map(([s]) => rig.human.get(s)!) : limits.nodes
      for (const i of some) for (let k = 0; k < (mine ? 1500 : 120); k++) {
        const place = rig.nodes[i]!.rest.p.clone()
        const q = anyTurn(r)
        // Every third one close to the opposite of how the bone rests, where nearest is hard to say.
        if (k % 3 === 0) q.copy(rig.nodes[i]!.rest.q).multiply(about(v(r() - 0.5, r() - 0.5, r() - 0.5).normalize(), 176 + 8 * r()))
        const near = q.clone().multiply(about(v(r() - 0.5, r() - 0.5, r() - 0.5).normalize(), 0.02))
        const [once, other] = [q.clone(), near]
        limits.clamp(i, once, place)
        limits.clamp(i, other, place)
        const twice = once.clone()
        expect(limits.clamp(i, twice, place), limits.nameOf(i)).toBe(false)
        expect(twice.equals(once)).toBe(true)
        // A fiftieth of a degree may not turn into more than a degree.
        expect(once.angleTo(other) / DEG, `${limits.nameOf(i)} ${q.toArray()}`).toBeLessThan(1)
      }
    }
  })
  it('shares the bending of a spine between its bones', () => {
    const rig = buildRig(makeMannequin())
    const limits = new Limits(rig)
    const spine = [...rig.human].filter(([s]) => s.startsWith('center:spine')).map(([, i]) => i)
    resetPose(rig)
    rig.root.updateMatrixWorld(true)
    for (const i of spine) turnInWorld(rig.nodes[i]!.object, about(rig.leftward, 80))
    limits.settle(spine)
    const top = rig.nodes[spine.at(-1)!]!
    const bent = worldRot(top.object).multiply(top.restWorldQ.clone().invert()).angleTo(new Quaternion()) / DEG
    expect(bent).toBeGreaterThan(95)
    expect(bent).toBeLessThan(101)
  })
  it('pulls a hand as far as a natural arm goes, and exactly there when it can', () => {
    for (const name of ['arms out', 'other axes, other size, arms down']) {
      const rig = RIGS[name]!()
      const limits = new Limits(rig)
      const unit = rig.height / 1.7
      for (const limb of rig.limbs) {
        const out = rig.leftward.clone().multiplyScalar(limb.side === 'left' ? 1 : -1)
        const go = (o: number, u: number, f: number): Vector3 => out.clone().multiplyScalar(o * unit).addScaledVector(v(0, 1, 0), u * unit).addScaledVector(rig.forward, f * unit)
        const easy = limb.kind === 'arm' ? [go(0.3, 1.2, 0.35), go(0.2, 1.7, 0.2), go(0.05, 1.2, 0.3)] : [go(0.1, 0.3, 0.2), go(0.2, 0.5, 0.4), go(0.12, 0.35, -0.3)]
        for (const to of easy) {
          resetPose(rig)
          rig.root.updateMatrixWorld(true)
          expect(limits.reach(limb, to).reached, `${limb.id} to ${to.toArray()}`).toBe(true)
        }
        // Only with the elbow or knee swung out of the way.
        if (name === 'arms out') for (const [o, u, f] of limb.kind === 'arm' ? [[-0.1, 1.1, -0.15], [0.1, 1.5, -0.15]] as const : [[0.2, 1, -0.15], [0.3, 0.9, 0]] as const) {
          const to = out.clone().multiplyScalar(o).add(v(0, u, f))
          resetPose(rig)
          rig.root.updateMatrixWorld(true)
          expect(limits.reach(limb, to).reached, `${limb.id} to ${to.toArray()}`).toBe(true)
        }
        // Anywhere at all, in one go and in small steps as with a mouse.
        const r = dice(3)
        for (let k = 0; k < 60; k++) {
          limits.reach(limb, go(r() * 1.6 - 0.8, r() * 2, r() * 1.6 - 0.8), worldRot(rig.nodes[limb.end]!.object))
          for (const i of [limb.upper, limb.middle, limb.end]) expect(limits.tooFar(i), `${limb.id} step ${k}`).toBeUndefined()
        }
      }
    }
  })
  it('stops as near to an impossible place as a natural arm or leg gets', () => {
    const rig = buildRig(makeMannequin())
    const limits = new Limits(rig)
    const r = dice(11)
    for (const id of ['left-hand', 'right-foot']) {
      const limb = rig.limbs.find((l) => l.id === id)!
      const s = limb.side === 'left' ? 1 : -1
      const shoulder = rig.nodes[limb.upper]!.restWorldP
      // Everywhere a natural one can be.
      const places = Array.from({ length: 12000 }, () => {
        resetPose(rig)
        rig.root.updateMatrixWorld(true)
        for (const i of [limb.upper, limb.middle]) { const o = rig.nodes[i]!.object; o.quaternion.copy(anyTurn(r)); limits.clamp(i, o.quaternion, o.position); o.updateMatrixWorld(true) }
        return worldPos(rig.nodes[limb.end]!.object)
      })
      for (const off of [v(-0.1 * s, -0.2, -0.5), v(0.1 * s, 0.1, -0.5), v(-0.5 * s, 0.2, -0.2), v(0, 0.3, -0.4), v(-0.4 * s, -0.3, -0.3)]) {
        const to = shoulder.clone().add(off)
        resetPose(rig)
        rig.root.updateMatrixWorld(true)
        limits.reach(limb, to)
        const got = worldPos(rig.nodes[limb.end]!.object).distanceTo(to)
        expect(got, `${id} to ${off.toArray()}`).toBeLessThan(Math.min(...places.map((p) => p.distanceTo(to))) + 0.05)
      }
    }
  })
  it('always gives a real pose, also for places far away or right on the shoulder', () => {
    const rig = buildRig(makeMannequin())
    const limits = new Limits(rig)
    for (const limb of rig.limbs) {
      resetPose(rig)
      rig.root.updateMatrixWorld(true)
      const hips = worldPos(rig.nodes[limb.upper]!.object)
      for (const to of [hips.clone(), worldPos(rig.nodes[limb.end]!.object), worldPos(rig.nodes[limb.middle]!.object), v(0, 1.2, -50), v(900, 0, 3), hips.clone().add(v(0, 1e-9, 0))]) {
        limits.reach(limb, to, worldRot(rig.nodes[limb.end]!.object))
        const length = worldPos(rig.nodes[limb.end]!.object).distanceTo(hips)
        expect(length > 0 && length < rig.height, `${limb.id} to ${to.toArray()}: ${length}`).toBe(true)
        for (const i of [limb.upper, limb.middle, limb.end]) expect(limits.tooFar(i)).toBeUndefined()
      }
    }
  })
  it('swings an elbow only as far as the shoulder lets it, and the hand stays', () => {
    const rig = buildRig(makeMannequin())
    const limits = new Limits(rig)
    const limb = rig.limbs.find((l) => l.id === 'left-hand')!
    for (const angle of [-170, -90, -30, 30, 90, 170]) {
      resetPose(rig)
      rig.root.updateMatrixWorld(true)
      limits.reach(limb, v(0.15, 1.2, 0.35))
      const hand = worldPos(rig.nodes[limb.end]!.object)
      limits.swivel(limb, angle * DEG)
      expect(worldPos(rig.nodes[limb.end]!.object).distanceTo(hand)).toBeLessThan(1e-6)
      for (const i of [limb.upper, limb.middle, limb.end]) expect(limits.tooFar(i), `${angle}`).toBeUndefined()
    }
  })
})

describe('joints a person chooses', () => {
  /** A machine: a base, an arm that turns, a piston on it. */
  const machine = (): Rig => {
    const root = new Group()
    const bone = (name: string, parent: Bone | Group, at: [number, number, number]): Bone => { const b = new Bone(); b.name = name; b.position.set(...at); parent.add(b); return b }
    const base = bone('Base', root, [0, 0.2, 0])
    base.quaternion.copy(about(v(1, 1, 0).normalize(), 50))
    const arm = bone('Arm', base, [0, 1, 0])
    arm.quaternion.copy(about(v(0, 1, 1).normalize(), 70))
    bone('Tip', bone('Piston', arm, [0, 1, 0]), [0, 1, 0])
    root.updateMatrixWorld(true)
    return buildRig(root)
  }
  const turned = (rig: Rig, name: string): Quaternion => { const n = rig.nodes[rig.byKey.get(name)!]!; return worldRot(n.object).multiply(n.restWorldQ.clone().invert()) }

  it('has no limits until one is chosen', () => { expect(new Limits(machine()).nodes).toEqual([]) })
  it('a hinge turns about its direction only, from here to there', () => {
    const rig = machine()
    const limits = new Limits(rig, { own: { Arm: { kind: 'hinge', axis: [0, 1, 0], from: -30, to: 60 } } })
    const i = rig.byKey.get('Arm')!
    const o = rig.nodes[i]!.object
    for (const [asked, got] of [[20, 20], [100, 60], [-80, -30]] as const) {
      resetPose(rig)
      rig.root.updateMatrixWorld(true)
      turnInWorld(o, about(v(0, 1, 0), asked))
      expect(limits.along(i, 'hinge', [0, 1, 0])).toBeCloseTo(asked, 4)
      limits.settle([i])
      expect(turned(rig, 'Arm').angleTo(about(v(0, 1, 0), got)) / DEG, `${asked}`).toBeLessThan(1e-3)
    }
    turnInWorld(o, about(v(1, 0, 0), 40))
    expect(limits.settle([i])[0]!.says).toMatch(/hinge/)
    expect(v(0, 1, 0).applyQuaternion(turned(rig, 'Arm')).y).toBeCloseTo(1, 6)
  })
  it('a slider moves along its direction only, in centimetres', () => {
    const rig = machine()
    const limits = new Limits(rig, { own: { Piston: { kind: 'slider', axis: [0, 0, 1], from: 0, to: 25 } }, unit: 100 })
    const i = rig.byKey.get('Piston')!
    const o = rig.nodes[i]!.object
    const start = rig.nodes[i]!.restWorldP
    for (const [move, got] of [[v(0, 0, 0.1), 0.1], [v(0.3, 0.2, 0.9), 0.25], [v(0, 0, -1), 0]] as const) {
      o.position.copy(o.parent!.worldToLocal(start.clone().add(move)))
      o.quaternion.copy(rig.nodes[i]!.rest.q).multiply(about(v(1, 0, 0), 30))
      o.updateMatrixWorld(true)
      limits.settle([i])
      expect(worldPos(o).distanceTo(start.clone().add(v(0, 0, got)))).toBeLessThan(1e-6)
      expect(turned(rig, 'Piston').angleTo(new Quaternion())).toBeLessThan(1e-6)
    }
  })
  it('a ball tips and twists as far as it is told, and a fixed bone does not move', () => {
    const rig = machine()
    const limits = new Limits(rig, { own: { Arm: { kind: 'ball', tip: 35, twist: 20 }, Piston: { kind: 'fixed' } } })
    const [i, k] = [rig.byKey.get('Arm')!, rig.byKey.get('Piston')!]
    const line = (): Vector3 => worldPos(rig.nodes[k]!.object).sub(worldPos(rig.nodes[i]!.object)).normalize()
    resetPose(rig)
    rig.root.updateMatrixWorld(true)
    const straight = line()
    const across = straight.clone().cross(v(0.3, 0.1, 0.9)).normalize()
    turnInWorld(rig.nodes[i]!.object, about(across, 80))
    turnInWorld(rig.nodes[k]!.object, about(across, 25))
    rig.nodes[k]!.object.position.x += 0.4
    limits.settle([i, k])
    expect(line().angleTo(straight) / DEG).toBeCloseTo(35, 3)
    expect(rig.nodes[k]!.object.quaternion.angleTo(rig.nodes[k]!.rest.q)).toBeLessThan(1e-6)
    expect(rig.nodes[k]!.object.position.distanceTo(rig.nodes[k]!.rest.p)).toBeLessThan(1e-9)
    resetPose(rig)
    rig.root.updateMatrixWorld(true)
    turnInWorld(rig.nodes[i]!.object, about(straight, 50))
    limits.settle([i])
    expect(turned(rig, 'Arm').angleTo(new Quaternion()) / DEG).toBeCloseTo(20, 3)
  })
  it('free takes the natural limits away, and the switch takes all of them', () => {
    const rig = buildRig(makeMannequin())
    const i = rig.human.get('left:lowerLeg')!
    const wrong = about(X, -90)
    for (const o of [{ own: { [rig.nodes[i]!.key]: { kind: 'free' as const } } }, { on: false }]) expect(new Limits(rig, o).clamp(i, wrong.clone(), v(0, 0, 0))).toBe(false)
  })
  it('is kept in the project, and nonsense in a file is left out', () => {
    const joints: Record<string, JointLimit> = { Arm: { kind: 'hinge', axis: [0, 0.6, 0.8], from: -30, to: 60 }, Piston: { kind: 'slider', axis: [0, 1, 0], from: 0, to: 12.5 }, Base: { kind: 'fixed' }, Tip: { kind: 'ball', tip: 30, twist: 5 } }
    const state = { clips: [emptyClip('a')], active: '', ik: [], customTips: [], props: [], natural: false, joints }
    const save = (more: object) => unpackProject(packProject({ ...state, ...more }, { name: 'Mannequin' })).state
    expect([save({}).natural, save({}).joints]).toEqual([false, joints])
    expect(save({ natural: undefined, joints: { A: { kind: 'hinge', axis: [0, 0, 0], from: 0, to: 1 }, B: { kind: 'melt' }, C: 5, D: { kind: 'fixed' } } })).toMatchObject({ natural: true, joints: { D: { kind: 'fixed' } } })
    expect(Object.keys(save({ joints: { A: { kind: 'ball', tip: 'x', twist: 1 } } }).joints)).toEqual([])
    expect(checkJoint({ kind: 'slider', axis: [1, 0, 0], from: 9, to: 2 })).toEqual({ kind: 'slider', axis: [1, 0, 0], from: 2, to: 9 })
  })
})

describe('finding and repairing broken joints', () => {
  const rig = buildRig(makeMannequin())
  const limits = new Limits(rig)
  const knee = rig.human.get('left:lowerLeg')!
  /** Recorded motion: the knee bends and stretches, and goes wrong for a moment. */
  const recorded = (wrong: boolean): Clip => {
    let c: Clip = { ...emptyClip('caught', 30, 60), loop: false }
    const put = (slot: HumanSlot, f: number, degrees: number): void => { c = writeKey(c, trackId(rig.nodes[rig.human.get(slot)!]!.key, 'q'), f, about(X, degrees).toArray(), [0, 0, 0, 1]) }
    for (let f = 0; f <= 60; f++) {
      const bump = f > 26 && f < 38 ? Math.sin(((f - 26) / 12) * Math.PI) ** 2 : 0
      put('left:lowerLeg', f, 12 + 6 * Math.cos(f / 9) - (wrong ? 45 * bump : 0))
      put('left:upperLeg', f, -10 - 8 * Math.sin(f / 9))
    }
    return c
  }
  const turn = (c: Clip, f: number): Quaternion => { applyPose(rig, c, f); return rig.nodes[knee]!.object.quaternion.clone() }

  it('names the joint and the frames, and says nothing about good motion', () => {
    expect(findFaults(rig, recorded(false), limits, rig.limbs)).toEqual([])
    const [f, ...more] = findFaults(rig, recorded(true), limits, rig.limbs)
    expect(more).toEqual([])
    expect([f!.joint, f!.says]).toEqual(['Left knee', 'bends backwards'])
    expect(f!.by).toBeGreaterThan(20)
    expect([f!.from >= 27, f!.to <= 37, f!.worst]).toEqual([true, true, 32])
  })
  it('repairs only those frames, smoothly, and the foot stays where it was', () => {
    const c = recorded(true)
    const { clip, fixed, left } = mendJoints(rig, c, limits, rig.limbs)
    expect([fixed.length, left]).toEqual([1, []])
    expect(findFaults(rig, clip, limits, rig.limbs)).toEqual([])
    for (const f of [0, 10, 25, 26, 38, 39, 60]) expect(turn(clip, f).toArray(), `frame ${f}`).toEqual(turn(c, f).toArray())
    for (let f = 1; f <= 60; f++) {
      const step = turn(clip, f).angleTo(turn(clip, f - 1)) / DEG
      expect(step, `into frame ${f}`).toBeLessThan(13)
      applyPose(rig, c, f)
      const foot = at(rig, 'left:foot')
      applyPose(rig, clip, f)
      expect(at(rig, 'left:foot').distanceTo(foot), `foot at ${f}`).toBeLessThan(0.004)
    }
    expect(Object.keys(clip.tracks).length).toBeLessThanOrEqual(Object.keys(c.tracks).length + 1)
  })
  it('leaves the frames that were not chosen alone, and leads in from them', () => {
    const c = recorded(true)
    const { clip } = mendJoints(rig, c, limits, rig.limbs, 32, 60)
    for (let f = 0; f < 32; f++) expect(turn(clip, f).toArray(), `frame ${f}`).toEqual(turn(c, f).toArray())
    // The knee has to go from 33 degrees backwards to 33 forwards: not in one frame.
    for (let f = 1; f <= 60; f++) expect(turn(clip, f).angleTo(turn(clip, f - 1)) / DEG, `into frame ${f}`).toBeLessThan(33)
    expect(findFaults(rig, clip, limits, rig.limbs, 36, 60)).toEqual([])
  })
  it('keeps a pinned foot exactly where it is', () => {
    let c = recorded(true)
    applyPose(rig, c, 0)
    const foot = rig.nodes[rig.human.get('left:foot')!]!.object
    c = { ...c, pins: [{ id: 'p', limb: 'left-foot', start: 0, end: null, pos: worldPos(foot).toArray(), rot: worldRot(foot).toArray() as unknown as Pin['rot'], lockRot: true, ease: 0 }] }
    const { clip } = mendJoints(rig, c, limits, rig.limbs)
    for (let f = 0; f <= 60; f += 3) { applyPose(rig, clip, f); expect(worldPos(foot).distanceTo(v(...(c.pins[0]!.pos as [number, number, number]))), `frame ${f}`).toBeLessThan(1e-6) }
  })
  it('keeps the frames a wide change counts for inside too, without touching older mistakes', () => {
    const [inside, broken] = [about(X, 20), about(X, -30)]
    const kept = limits.noWorse(knee, inside, about(X, -40))!
    expect(limits.tooFar(knee, kept)).toBeUndefined()
    expect(limits.noWorse(knee, broken, broken.clone())).toBeUndefined()
    expect(limits.noWorse(knee, broken, about(X, -20))).toBeUndefined()
    const worse = limits.noWorse(knee, broken, about(X, -60))!
    expect(limits.tooFar(knee, worse)!.by).toBeCloseTo(limits.tooFar(knee, broken)!.by, 0)
  })
  it('poses without limits exactly as it always did', () => {
    // Playback never asks the limits: the pose with them made is the pose without, to the last digit.
    const c = recorded(true)
    const all = (): number[] => rig.nodes.flatMap((n) => n.object.matrixWorld.elements)
    applyPose(rig, c, 32)
    const before = all()
    limits.settle([knee])
    applyPose(rig, c, 32)
    expect(all()).toEqual(before)
  })
})
