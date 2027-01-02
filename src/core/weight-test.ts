import { Matrix4, Quaternion, Vector3 } from 'three'
import { emptyClip, writeKey } from './clip'
import { reduceTrack, setKey } from './curve'
import { applyPose, resetPose } from './pose'
import { findStand, fitBody, type Body } from './reference'
import type { HumanSlot, Rig } from './rig'
import { readSkin } from './skin'
import { trackId, type Clip, type Track } from './types'

/** Frames it takes to reach a pose, and frames it stays there. */
const [GO, STAY] = [14, 10]
const turnOf = (m: Matrix4): Quaternion => new Quaternion().setFromRotationMatrix(m)

export interface WeightTest {
  readonly clip: Clip
  /** A frame in the middle of each pose. */
  readonly poses: readonly { readonly name: string; readonly part: string; readonly frame: number }[]
}

/**
 * An animation that bends every big joint as far as people do, for looking at how the skin behaves. The toes keep to
 * their place and the body always touches the floor. Leaves the rig in its resting pose.
 */
export function weightTest(rig: Rig, body: Body): WeightTest {
  const skin = readSkin(rig)
  const stand = findStand(body, rig, skin)
  const fitted = fitBody(body, rig, skin, stand)
  const slot = (s: string): number => body.slots.indexOf(s as HumanSlot)
  /** Which joint of the body tells a bone how to turn. */
  const lead = new Map<number, number>()
  body.slots.forEach((s, j) => {
    const spine = /spine/.test(s)
    if (!spine && !rig.human.has(s)) return
    const [n, share] = stand.go[j]!.reduce((a, b) => (b[1] > a[1] ? b : a))
    if (share >= 0.5 && (!spine || n !== rig.human.get('center:hips'))) lead.set(n, j)
  })
  const axes = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(rig.leftward, new Vector3(0, 1, 0), rig.forward))
  const back = axes.clone().invert()
  /** How a bone stands when the skin is in its own shape. */
  const bound = (n: number): Quaternion => { const c = skin.carry.get(n); return c ? turnOf(new Matrix4().extractRotation(c)).invert() : rig.nodes[n]!.restWorldQ.clone() }
  const own = new Map([...lead.keys()].map((n) => [n, bound(n)]))

  /** Every bone's own turn in one of the poses. */
  const turns = (pose: Body['real'][number]): Map<number, Quaternion> => {
    const world: Quaternion[] = []
    const out = new Map<number, Quaternion>()
    rig.nodes.forEach((n, i) => {
      const above = n.parent < 0 ? (n.object.parent ? turnOf(new Matrix4().extractRotation(n.object.parent.matrixWorld)) : new Quaternion()) : world[n.parent]!
      const j = lead.get(i)
      if (j === undefined) { world[i] = above.clone().multiply(n.rest.q); return }
      // The body starts with its arms straight out, the character maybe with them hanging.
      const from = new Quaternion().slerp(turnOf(body.toA[j]!), stand.hang)
      const turn = axes.clone().multiply(turnOf(pose.moved[j]!)).multiply(from.invert()).multiply(back)
      world[i] = turn.multiply(own.get(i)!)
      out.set(i, above.clone().invert().multiply(world[i]!))
    })
    return out
  }
  const arms = new Set([...lead].filter(([, j]) => /shoulder|Arm|hand/.test(body.slots[j]!)).map(([n]) => n))
  const calm = turns(body.real.find((p) => p.name === 'Arms down')!)
  const plan = body.real.map((p) => {
    const t = turns(p)
    // Where a pose is not about the arms, they hang down.
    if (!/arms/.test(p.part)) for (const n of arms) t.set(n, calm.get(n)!)
    return { name: p.name, part: p.part, t }
  })

  const length = plan.length * (GO + STAY) + GO
  let clip: Clip = { ...emptyClip('Weight test', 30, length) }
  const poses: WeightTest['poses'][number][] = []
  const key = (f: number, t: ReadonlyMap<number, Quaternion>): void => { for (const [n, q] of t) clip = writeKey(clip, trackId(rig.nodes[n]!.key, 'q'), f, q.toArray()) }
  key(0, calm)
  plan.forEach(({ name, part, t }, k) => {
    const from = k * (GO + STAY) + GO
    key(from, t)
    key(from + STAY, t)
    poses.push({ name, part, frame: from + STAY / 2 })
  })
  key(length, calm)
  clip = { ...clip, tracks: Object.fromEntries(Object.entries(clip.tracks).map(([id, keys]) => [id, keys.map((k) => ({ ...k, e: 'smooth' as const }))])) }

  // Bending the legs alone would leave the feet in the air, so the hips go along, frame by frame.
  const hips = rig.human.get('center:hips')!
  const { object, key: name } = rig.nodes[hips]!
  const w = body.weights[`${stand.hang > 0.5 ? 'A' : 'T'}plain`]
  const moved = (): Matrix4[] => stand.go.slice(0, body.slots.length).map((share) => {
    const n = share[0]![0]
    const c = skin.carry.get(n)
    return c ? rig.nodes[n]!.object.matrixWorld.clone().multiply(c) : new Matrix4()
  })
  const ends = (['left', 'right'] as const).map((s) => slot(`${s}:toes`))
  const spot = (all: readonly Matrix4[]): Vector3 => {
    const at = new Vector3()
    for (const j of ends) at.add(stand.at[j]!.clone().applyMatrix4(all[j]!)).multiplyScalar(j === ends[1] ? 0.5 : 1)
    at.y = Infinity
    const e = all.map((m) => m.elements)
    for (let i = 0; i < body.count; i++) {
      let y = 0
      for (let k = 0; k < 4; k++) { const a = w.amounts[i * 4 + k]!; if (a) { const m = e[w.joints[i * 4 + k]!]!; y += (a / 255) * (m[1]! * fitted[i * 3]! + m[5]! * fitted[i * 3 + 1]! + m[9]! * fitted[i * 3 + 2]! + m[13]!) } }
      at.y = Math.min(at.y, y)
    }
    return at
  }
  const still = spot(moved().map(() => new Matrix4()))
  let path: Track = []
  for (let f = 0; f <= length; f++) {
    applyPose(rig, clip, f)
    const at = new Vector3().setFromMatrixPosition(object.matrixWorld).add(still).sub(spot(moved()))
    path = setKey(path, f, (object.parent ? object.parent.worldToLocal(at) : at).toArray(), 'auto')
  }
  clip = { ...clip, tracks: { ...clip.tracks, [trackId(name, 'p')]: reduceTrack(path, false, 0.0002 * stand.size / (object.parent?.matrixWorld.getMaxScaleOnAxis() || 1)) } }
  resetPose(rig)
  rig.root.updateMatrixWorld(true)
  return { clip, poses }
}
