// Skin weights, worked out from how a real body bends.
import { BufferAttribute, BufferGeometry, MeshBasicMaterial, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { worldPos } from '../src/core/ik'
import { findStand, fitBody } from '../src/core/reference'
import { buildRig } from '../src/core/rig'
import { fileWeights, readSkin, type MeshWeights } from '../src/core/skin'
import { autoWeights, checkWeights, type WeightReading } from '../src/core/weights'
import { body, holds, mean, open, person, pose, same } from './person'

describe('weights from a real body', () => {
  it('comes back to the learned weights from a body that hangs stiffly on single bones', () => {
    const [stiff, learned] = [person(true), person(false)]
    const [before, after] = checkWeights(stiff, body, [undefined, autoWeights(stiff, body)]) as [WeightReading[], WeightReading[]]
    const [best] = checkWeights(learned, body, [undefined]) as [WeightReading[]]
    expect(pose(before, 'Deep squat').mean).toBeGreaterThan(2 * pose(after, 'Deep squat').mean)
    // No weights with four joints for each corner get nearer than these.
    after.forEach((r, k) => expect(r.mean, r.pose).toBeLessThan(best[k]!.mean + 0.25))
  })
  it('says what is missing, and what to do instead', async () => {
    const ed = await open()
    ed.useMachine()
    expect(ed.bodily).toBe(false)
    await expect(ed.fixWeights()).rejects.toThrow(/arms and legs/)
    ed.useMannequin()
    expect(ed.bodily).toBe(true)
    await expect(ed.fixWeights()).rejects.toThrow(/Keep hard parts hard/)
    const r = await ed.fixWeights({ hard: false })
    expect(mean(r.now)).toBeLessThan(mean(r.file))
  })
  it('makes the ninja bend better, keeps what is hard, and is the same each time', async () => {
    const ed = await open()
    const { file, now } = await ed.fixWeights()
    for (const [part, most] of [['legs', 0.7], ['trunk', 0.7], ['arms', 0.92], ['feet', 0.95]] as const) expect(mean(now, part) / mean(file, part), part).toBeLessThan(most)
    file.forEach((f, k) => expect(now[k]!.mean, f.pose).toBeLessThan(f.mean + 0.8))
    let soft = 0
    let hard = 0
    for (const [k, w] of ed.skin) {
      const was = fileWeights(ed.rig.meshes[k]!)
      for (let i = 0; i < w.joints.length / 4; i++) {
        const [a, b] = [holds(ed, k, was, i), holds(ed, k, w, i)]
        expect(Math.abs([...b.values()].reduce((s, x) => s + x, 0) - 1)).toBeLessThan(1e-5)
        // Fingers, the cloth ends and the tip of the head are no joints of the body: they keep exactly what they hold.
        for (const [n, x] of a) if (/Hand(Thumb|Index|Middle|Ring|Pinky)|Sash|HeadTop/.test(n)) expect(Math.abs((b.get(n) ?? 0) - x), n).toBeLessThan(0.012)
        if (a.size === 1 && b.size === 1 && [...a.keys()][0] === [...b.keys()][0]) hard++
        else soft++
      }
    }
    // The head, the guards and the soles stay on their one bone.
    expect(hard).toBeGreaterThan(5000)
    expect(soft).toBeGreaterThan(5000)
    const first = ed.skin
    await ed.fixWeights()
    for (const [k, w] of ed.skin) expect(same(w.joints, first.get(k)!.joints) && same(w.amounts, first.get(k)!.amounts)).toBe(true)
  })
  it('left and right get the same', async () => {
    const ed = await open()
    await ed.fixWeights()
    const k = ed.rig.meshes.findIndex((m) => m.name === 'Body')
    const [at, w] = [ed.rig.meshes[k]!.geometry.getAttribute('position'), ed.skin.get(k)!]
    const places = new Map<string, number>()
    const key = (x: number, y: number, z: number): string => [x, y, z].map((v) => Math.round(v * 2000)).join()
    for (let i = 0; i < at.count; i++) places.set(key(at.getX(i), at.getY(i), at.getZ(i)), i)
    let [pairs, apart] = [0, 0]
    for (let i = 0; i < at.count; i++) {
      const j = places.get(key(-at.getX(i), at.getY(i), at.getZ(i)))
      if (j === undefined || at.getX(i) < 0.01) continue
      const [a, b] = [holds(ed, k, w, i), holds(ed, k, w, j)]
      pairs++
      let d = 0
      for (const n of new Set([...a.keys(), ...[...b.keys()].map((n) => n.replace(/^(Left|Right)/, (s) => (s === 'Left' ? 'Right' : 'Left')))])) d += Math.abs((a.get(n) ?? 0) - (b.get(n.replace(/^(Left|Right)/, (s) => (s === 'Left' ? 'Right' : 'Left'))) ?? 0)) / 2
      if (d > 0.1) apart++
    }
    expect(pairs).toBeGreaterThan(1000)
    expect(apart / pairs).toBeLessThan(0.02)
  })
  it('cloth that touches a hard guard goes with it, so that no gap opens along its rim', () => {
    const leg = person(false).meshes[0]!
    const [at, faces, bones] = [leg.geometry.getAttribute('position'), leg.geometry.index!, leg.skeleton.bones]
    const shin = (i: number): number => bones.findIndex((b) => b.name === (at.getX(i) > 0 ? 'LeftLeg' : 'RightLeg'))
    // A guard over the front of each knee and shin: 2 mm in front of the skin, hard on the shin.
    const own = Array.from({ length: faces.count / 3 }, (_, f) => [0, 1, 2].map((c) => faces.getX(f * 3 + c))).filter((t) => t.every((i) => at.getZ(i) > -0.045 && at.getY(i) > 0.36 && at.getY(i) < 0.49))
    const under = [...new Set(own.flat())]
    const plate = new BufferGeometry()
    plate.setAttribute('position', new BufferAttribute(Float32Array.from(under.flatMap((i) => [at.getX(i), at.getY(i), at.getZ(i) + 0.002])), 3))
    plate.setAttribute('skinIndex', new BufferAttribute(Uint16Array.from(under.flatMap((i) => [shin(i), 0, 0, 0])), 4))
    plate.setAttribute('skinWeight', new BufferAttribute(Float32Array.from(under.flatMap(() => [1, 0, 0, 0])), 4))
    plate.setIndex(own.flat().map((i) => under.indexOf(i)))
    const guards = new SkinnedMesh(plate, new MeshBasicMaterial())
    guards.name = 'Guards'
    leg.parent!.add(guards)
    guards.bind(leg.skeleton, leg.bindMatrix)
    const rig = buildRig(leg.parent!)
    const w = autoWeights(rig, body).get(rig.meshes.indexOf(leg))!
    const held = under.map((i) => [0, 1, 2, 3].reduce((s, k) => s + (w.joints[i * 4 + k] === shin(i) ? w.amounts[i * 4 + k]! : 0), 0))
    expect(under.length).toBeGreaterThan(30)
    expect(Math.min(...held)).toBeGreaterThan(0.99)
  })
  it('thick legs that reach over the middle do not stick to each other', () => {
    const rig = person(true)
    const mesh = rig.meshes[0]!
    const [at, on] = [mesh.geometry.getAttribute('position'), fileWeights(mesh)]
    const bone = (i: number): string => mesh.skeleton.bones[on.joints[i * 4 + [0, 1, 2, 3].find((k) => on.amounts[i * 4 + k] === 1)!]!]!.name
    const legs = Array.from({ length: at.count }, (_, i) => i).filter((i) => /^(Left|Right)(Leg|Foot)/.test(bone(i)))
    const side = (i: number): number => (bone(i).startsWith('Left') ? 1 : -1)
    // Five times as wide around the line from knee to ankle.
    for (const i of legs) { const x = side(i) * (0.132 + (0.489 - at.getY(i)) * 0.116); at.setX(i, x + 5 * (at.getX(i) - x)) }
    expect(legs.filter((i) => at.getX(i) * side(i) < -0.005).length).toBeGreaterThan(20)
    const w = autoWeights(rig, body).get(0)!
    /** How much of each corner goes with the other leg. */
    const wrong = legs.map((i) => [0, 1, 2, 3].reduce((s, k) => s + (mesh.skeleton.bones[w.joints[i * 4 + k]!]!.name.startsWith(side(i) > 0 ? 'Right' : 'Left') ? w.amounts[i * 4 + k]! : 0), 0))
    expect(Math.max(...wrong)).toBeLessThan(0.05)
  })
  it('the body inside a doll gets a head as large as the doll has, so that no cheek goes with a shoulder', () => {
    const rig = person(false)
    const mesh = rig.meshes[0]!
    const [at, on] = [mesh.geometry.getAttribute('position'), fileWeights(mesh)]
    const joint = worldPos(mesh.skeleton.bones.find((b) => b.name === 'Head')!)
    const head = Array.from({ length: at.count }, (_, i) => i).filter((i) => at.getY(i) > joint.y && mesh.skeleton.bones[on.joints[i * 4]!]!.name === 'Head')
    for (const i of head) at.setXYZ(i, 4 * at.getX(i), joint.y + 4 * (at.getY(i) - joint.y), joint.z + 4 * (at.getZ(i) - joint.z))
    const skin = readSkin(rig)
    const fitted = fitBody(body, rig, skin, findStand(body, rig, skin))
    /** The largest step from the joint, to the side and up. */
    const reach = (p: ArrayLike<number>): number[] => [0, 1].map((c) => { let most = 0; for (let i = c; i < p.length; i += 3) if (p[i - c + 1]! > joint.y + 0.1) most = Math.max(most, p[i]! - (c ? joint.y : 0)); return most })
    const [theirs, mine] = [reach(skin.points), reach(fitted)]
    for (const c of [0, 1]) expect(Math.abs(mine[c]! / theirs[c]! - 1)).toBeLessThan(0.25)
  })
  it('a part of the body alone leaves the rest, also what was worked on before', async () => {
    const ed = await open()
    await ed.fixWeights({ part: 'legs' })
    const legs = ed.skin
    const k = ed.rig.meshes.findIndex((m) => m.name === 'Body')
    const at = ed.rig.meshes[k]!.geometry.getAttribute('position')
    const file = fileWeights(ed.rig.meshes[k]!)
    const row = (w: MeshWeights, i: number): string => [...holds(ed, k, w, i)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, x]) => `${n} ${x.toFixed(2)}`).join()
    const count = (a: MeshWeights, b: MeshWeights, where: (y: number) => boolean): number => { let n = 0; for (let i = 0; i < at.count; i++) if (where(at.getY(i)) && row(a, i) !== row(b, i)) n++; return n }
    expect(count(legs.get(k)!, file, (y) => y > 1.25)).toBe(0)
    expect(count(legs.get(k)!, file, (y) => y < 0.9)).toBeGreaterThan(1000)
    await ed.fixWeights({ part: 'arms' })
    expect(count(ed.skin.get(k)!, legs.get(k)!, (y) => y < 0.9)).toBe(0)
    expect(count(ed.skin.get(k)!, legs.get(k)!, (y) => y > 1.25)).toBeGreaterThan(300)
  })
  it('the test moves keep the toes in place and the body on the floor', async () => {
    const ed = await open()
    const { clip, poses } = await ed.addWeightTest()
    expect(poses.length).toBe(13)
    expect(ed.clip.id).toBe(clip.id)
    const toes = (['left:toes', 'right:toes'] as const).map((s) => ed.rig.nodes[ed.rig.human.get(s)!]!.object)
    const middle = (f: number): Vector3 => { ed.pose(f); return worldPos(toes[0]!).add(worldPos(toes[1]!)).multiplyScalar(0.5) }
    const start = middle(0)
    for (let f = 0; f <= clip.length; f += 3) expect(middle(f).setY(0).distanceTo(start.clone().setY(0)), `frame ${f}`).toBeLessThan(0.001)
    const hips = ed.rig.nodes[ed.rig.human.get('center:hips')!]!.object
    ed.pose(poses.find((p) => p.name === 'Deep squat')!.frame)
    expect(worldPos(hips).y).toBeLessThan(0.5)
    // Arms hang down where a pose is not about them.
    const hand = ed.rig.nodes[ed.rig.human.get('left:hand')!]!.object
    expect(worldPos(hand).y).toBeLessThan(worldPos(hips).y)
  })
})
