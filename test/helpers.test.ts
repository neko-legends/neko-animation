// Helper bones: each copies the next bone of a limb, but goes only a part of the way, so that joints keep their thickness.
import { MathUtils, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { bakeForThree } from '../src/core/bake'
import { helperSays, posable } from '../src/core/helpers'
import { partOf, turnInWorld, worldPos, worldRot } from '../src/core/ik'
import { follow, resetPose } from '../src/core/pose'
import { retarget } from '../src/core/retarget'
import type { Rig } from '../src/core/rig'
import { trackId } from '../src/core/types'
import { apart, at, grown, made, mean, NINJA, open, person, same, skin } from './person'

/** How far a part has turned from its resting pose, in degrees. */
const turned = (rig: Rig, name: string): number => { const n = rig.nodes[at(rig, name)]!; return MathUtils.radToDeg(worldRot(n.object).angleTo(n.restWorldQ)) }
const turn = (rig: Rig, name: string, axis: Vector3, degrees: number): void => { turnInWorld(rig.nodes[at(rig, name)]!.object, new Quaternion().setFromAxisAngle(axis, MathUtils.degToRad(degrees))); follow(rig); rig.root.updateMatrixWorld(true) }

describe('a part of a turn', () => {
  const [x, y] = [new Vector3(1, 0, 0), new Vector3(0, 1, 0)]
  const by = (axis: Vector3, degrees: number): Quaternion => new Quaternion().setFromAxisAngle(axis, MathUtils.degToRad(degrees))
  it('takes so much of the bend and so much of the twist', () => {
    const both = by(x, 80).multiply(by(y, 60))
    expect(partOf(both, 1, 1, y).angleTo(both)).toBeLessThan(1e-6)
    expect(partOf(both, 1, 0, y).angleTo(by(x, 80))).toBeLessThan(1e-6)
    expect(partOf(both, 0, 0.5, y).angleTo(by(y, 30))).toBeLessThan(1e-6)
    expect(partOf(both, 1, 0.5, y).angleTo(by(x, 80).multiply(by(y, 30)))).toBeLessThan(1e-6)
    expect(partOf(by(x, 90), 0.5, 0.5).angleTo(by(x, 45))).toBeLessThan(1e-6)
  })
  it('goes the short way round, and stays a turn where there is no telling bend from twist', () => {
    const far = by(y, 200)
    expect(partOf(far, 0, 0.5, y).angleTo(by(y, -80))).toBeLessThan(1e-6)
    expect(partOf(new Quaternion(-far.x, -far.y, -far.z, -far.w), 0, 0.5, y).angleTo(by(y, -80))).toBeLessThan(1e-6)
    for (const v of partOf(by(x, 180), 1, 0.5, y).toArray()) expect(Number.isFinite(v)).toBe(true)
  })
})

describe('helper bones on the ninja', () => {
  it('fourteen of them join her, nothing moves at rest, and every limb gets nearer to a real body', async () => {
    const ed = await open()
    const before = skin(ed.rig.meshes)
    await ed.fixWeights()
    const alone = ed.weightReport!.now
    const { now } = await ed.addHelpers()
    expect(ed.helpers.map((h) => h.name.replace('mixamorig:', ''))).toEqual(['Left', 'Right'].flatMap((s) => ['ForeArm_twist1', 'ForeArm_twist2', 'Arm_twist', 'ForeArm_helper', 'UpLeg_twist', 'UpLeg_helper', 'Leg_helper'].map((n) => s + n)))
    expect(ed.missingHelpers).toEqual([])
    ed.refresh()
    expect(apart(skin(ed.rig.meshes), before)).toBeLessThan(1e-5)
    for (const [part, most] of [['legs', 0.95], ['arms', 0.95], ['forearms', 0.4]] as const) expect(mean(now, part) / mean(alone, part), part).toBeLessThan(most)
    // All of them hold some of the skin, and each corner still hangs on four at most.
    const used = new Set(ed.rig.meshes.flatMap((m, k) => { const w = ed.skin.get(k); return w ? [...w.joints].flatMap((j, i) => (w.amounts[i]! > 0.1 ? [m.skeleton.bones[j]!.name] : [])) : [] }))
    for (const n of ed.rig.nodes) if (n.follows) expect(used.has(n.object.name), n.label).toBe(true)
  })
  it('go as far as they say when a hand turns, a knee bends and a hip does both', () => {
    const rig = grown(person(false))
    const along = (a: string, b: string): Vector3 => worldPos(rig.nodes[at(rig, b)]!.object).sub(worldPos(rig.nodes[at(rig, a)]!.object)).normalize()
    turn(rig, 'LeftHand', along('LeftForeArm', 'LeftHand'), 120)
    expect(turned(rig, 'LeftForeArm_twist1')).toBeCloseTo(40, 3)
    expect(turned(rig, 'LeftForeArm_twist2')).toBeCloseTo(80, 3)
    // A hand that waves does not bend its forearm.
    resetPose(rig)
    turn(rig, 'LeftHand', new Vector3(0, 0, 1), 60)
    expect(turned(rig, 'LeftForeArm_twist2')).toBeLessThan(1.5)
    turn(rig, 'RightLeg', rig.leftward, 100)
    expect(turned(rig, 'RightLeg_helper')).toBeCloseTo(50, 3)
    // A thigh does not hang quite straight down, so this is a bend square to the thigh itself.
    const thighs = along('LeftUpLeg', 'LeftLeg')
    turn(rig, 'LeftUpLeg', rig.leftward.clone().addScaledVector(thighs, -rig.leftward.dot(thighs)).normalize(), -90)
    expect(turned(rig, 'LeftUpLeg_helper')).toBeCloseTo(30, 3)
    expect(turned(rig, 'LeftUpLeg_twist')).toBeCloseTo(90, 3)
    turn(rig, 'LeftUpLeg', along('LeftUpLeg', 'LeftLeg'), 40)
    const [thigh, twist] = ['LeftUpLeg', 'LeftUpLeg_twist'].map((n) => { const { object, restWorldQ } = rig.nodes[at(rig, n)]!; return worldRot(object).multiply(restWorldQ.clone().invert()) }) as [Quaternion, Quaternion]
    expect(MathUtils.radToDeg(thigh.angleTo(twist))).toBeCloseTo(20, 3)
    expect(helperSays(rig, at(rig, 'LeftUpLeg_twist'))).toBe('It bends all the way with LeftUpLeg and takes half of its twist.')
    expect(helperSays(rig, at(rig, 'LeftForeArm_twist1'))).toBe('It takes a third of the twist of LeftHand.')
    expect(helperSays(rig, at(rig, 'LeftLeg_helper'))).toBe('It goes half of the way with LeftLeg.')
  })
  it('go along when a limb is stretched or made bigger', () => {
    const rig = grown(person(false))
    const [hand, one, two, elbow] = ['LeftHand', 'LeftForeArm_twist1', 'LeftForeArm_twist2', 'LeftForeArm_helper'].map((n) => rig.nodes[at(rig, n)]!) as [Rig['nodes'][0], Rig['nodes'][0], Rig['nodes'][0], Rig['nodes'][0]]
    const long = hand.rest.p.length()
    hand.object.position.addScaledVector(hand.rest.p, 0.5)
    rig.nodes[at(rig, 'LeftForeArm')]!.object.scale.setScalar(1.4)
    follow(rig)
    expect(one.object.position.distanceTo(one.rest.p) / (0.5 * long)).toBeCloseTo(0.36, 3)
    expect(two.object.position.distanceTo(two.rest.p) / (0.5 * long)).toBeCloseTo(0.74, 3)
    expect(elbow.object.scale.x).toBeCloseTo(1.2, 6)
    resetPose(rig)
    expect(one.object.position.distanceTo(one.rest.p)).toBeLessThan(1e-12)
  })
  it('are one step of Undo, a second press changes nothing, and the file comes back exactly', async () => {
    const ed = await open()
    const [rig, skeleton, weight] = [ed.rig, ed.rig.meshes[0]!.skeleton, ed.rig.meshes[0]!.geometry.getAttribute('skinWeight')]
    await ed.addHelpers()
    expect(ed.canUndo).toBe('Add helper bones')
    expect(ed.rig.nodes.length).toBe(rig.nodes.length + 14)
    // Everything from before keeps its number.
    rig.nodes.forEach((n, i) => expect(ed.rig.nodes[i]!.object).toBe(n.object))
    const first = ed.skin
    await ed.addHelpers()
    expect(ed.rig.nodes.length).toBe(rig.nodes.length + 14)
    for (const [k, w] of ed.skin) expect(same(w.joints, first.get(k)!.joints) && same(w.amounts, first.get(k)!.amounts)).toBe(true)
    ed.undo()
    ed.undo()
    const asInTheFile = (): void => {
      expect(ed.rig).toBe(rig)
      expect(ed.rig.meshes[0]!.skeleton).toBe(skeleton)
      expect(ed.rig.meshes[0]!.geometry.getAttribute('skinWeight')).toBe(weight)
      let bones = 0
      ed.rig.root.traverse((o) => { if (/_twist|_helper/.test(o.name)) bones++ })
      expect(bones).toBe(0)
    }
    asInTheFile()
    ed.redo()
    expect(ed.helpers.length).toBe(14)
    for (const [k, w] of ed.skin) expect(same(w.amounts, first.get(k)!.amounts)).toBe(true)
    ed.resetWeights()
    asInTheFile()
  })
  it('only the legs leaves the arms as they are, and the arms can follow later', async () => {
    const ed = await open()
    await ed.addHelpers({ part: 'legs' })
    expect(ed.helpers.every((h) => /Leg/.test(h.name))).toBe(true)
    const [legs, before] = [ed.helpers.length, ed.skin]
    await ed.addHelpers({ part: 'arms' })
    expect([legs, ed.helpers.length]).toEqual([6, 14])
    const k = ed.rig.meshes.findIndex((m) => m.name === 'Body')
    const [a, b, places] = [before.get(k)!, ed.skin.get(k)!, ed.rig.meshes[k]!.geometry.getAttribute('position')]
    let [low, high] = [0, 0]
    for (let i = 0; i < places.count; i++) { const moved = [0, 1, 2, 3].some((c) => a.joints[i * 4 + c] !== b.joints[i * 4 + c] || Math.abs(a.amounts[i * 4 + c]! - b.amounts[i * 4 + c]!) > 1e-6); if (moved) { if (places.getY(i) < 0.9) low++; else high++ } }
    expect(low).toBe(0)
    expect(high).toBeGreaterThan(300)
  })
  it('cannot be posed, sprung or keyed, and point to the bone they go along with', async () => {
    const ed = await open(NINJA, { helpers: (await made()).helpers })
    const [helper, twist, knee, arm] = ['LeftLeg_helper', 'LeftForeArm_twist1', 'LeftLeg', 'LeftForeArm'].map((n) => at(ed.rig, n)) as [number, number, number, number]
    expect([ed.posable(helper), posable(ed.rig, twist), ed.posable(knee)]).toEqual([knee, arm, knee])
    expect(ed.movable(helper)).toBe(false)
    expect(ed.toggleCustomLimb(helper)).toBe(false)
    expect(() => ed.setJoint(helper, { kind: 'fixed' })).toThrow(/helper bone/)
    expect(() => ed.addSpring(helper)).toThrow(/swings with mixamorig:LeftLeg/)
    ed.keyPose()
    ed.select(helper)
    ed.keyPose(true)
    expect(Object.keys(ed.clip.tracks).length).toBeGreaterThan(10)
    for (const n of ed.rig.nodes) if (n.follows) for (const c of ['p', 'q', 's'] as const) expect(ed.clip.tracks[trackId(n.key, c)]).toBeUndefined()
  })
  it('get no keys from a motion that comes with some', async () => {
    const ed = await made()
    // To this copy they are bones like any other, and the motion has keys for all of them.
    const source: Rig = { ...ed.rig, nodes: ed.rig.nodes.map(({ follows: _, ...n }) => n) }
    const motion = bakeForThree(ed.rig, ed.clip, ed.rig.limbs)
    const knee = ed.rig.nodes[at(ed.rig, 'LeftLeg_helper')]!.object.uuid
    expect(motion.tracks.some((t) => t.name.startsWith(knee))).toBe(true)
    const { clip } = retarget(source, motion, ed.rig)
    expect(clip.tracks[trackId(ed.rig.nodes[at(ed.rig, 'LeftLeg')]!.key, 'q')]!.length).toBeGreaterThan(10)
    for (const n of ed.rig.nodes) if (n.follows) expect(clip.tracks[trackId(n.key, 'q')], n.label).toBeUndefined()
  })
})
