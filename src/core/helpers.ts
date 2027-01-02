// Helper bones. A knee that bends at one joint folds like a hose, and a hand that turns on one joint wrings its forearm like a
// towel. A helper hangs from the same part as the next bone of the limb and copies how that turns, but goes only a part of the
// way. Skin that hangs on both keeps its thickness. Which helpers help, and how much of a turn each takes, was measured on a
// real body: see `scripts/body/make.py`, where the same list is used to learn the weights.
import { Bone, Matrix4, PropertyBinding, Quaternion, Skeleton, Vector3, type Object3D } from 'three'
import { partOf, worldPos, worldRot } from './ik'
import { readName, words, type Part } from './names'
import { resetPose } from './pose'
import type { Follows, HumanSlot, Rig, RigNode } from './rig'
import { bindings } from './skin'

/** A helper bone that was added here. Its numbers are in the space of the part that it and the bone it copies hang from. */
export interface Helper {
  /** The name it gets in files. */
  readonly name: string
  /** Key of the bone it copies. */
  readonly follows: string
  /** How much it takes of a bend, and how much of a twist about `axis`. */
  readonly swing: number
  readonly turn: number
  readonly axis?: readonly number[]
  /** Its place, and how the bone it copies stood when the skin was bound: then the helper is at rest. */
  readonly at: readonly number[]
  readonly from: readonly number[]
}
export const HELPER_PARTS = ['all', 'arms', 'legs'] as const
export type HelperPart = (typeof HELPER_PARTS)[number]

interface Plan {
  readonly part: Exclude<HelperPart, 'all'>
  readonly copies: Part
  readonly swing: number
  readonly turn: number
  /** Named after this bone, with this word behind it. */
  readonly on: Part
  readonly word: string
  /** A twist goes round the line between these two. */
  readonly along?: readonly [Part, Part]
  /** How far along that line it sits. Otherwise where the bone it copies is. */
  readonly sits?: number
}
const PLANS: readonly Plan[] = [
  { part: 'arms', copies: 'hand', swing: 0, turn: 1 / 3, on: 'lowerArm', word: 'twist1', along: ['lowerArm', 'hand'], sits: 0.36 },
  { part: 'arms', copies: 'hand', swing: 0, turn: 2 / 3, on: 'lowerArm', word: 'twist2', along: ['lowerArm', 'hand'], sits: 0.74 },
  { part: 'arms', copies: 'upperArm', swing: 1, turn: 1 / 2, on: 'upperArm', word: 'twist', along: ['upperArm', 'lowerArm'] },
  { part: 'arms', copies: 'lowerArm', swing: 1 / 2, turn: 1 / 2, on: 'lowerArm', word: 'helper' },
  { part: 'legs', copies: 'upperLeg', swing: 1, turn: 1 / 2, on: 'upperLeg', word: 'twist', along: ['upperLeg', 'lowerLeg'] },
  { part: 'legs', copies: 'upperLeg', swing: 1 / 3, turn: 1 / 3, on: 'upperLeg', word: 'helper' },
  { part: 'legs', copies: 'lowerLeg', swing: 1 / 2, turn: 1 / 2, on: 'lowerLeg', word: 'helper' },
]
const SIDES = ['left', 'right'] as const

/** Does a helper do the same as another, or nearly? */
export const alike = (a: Pick<Follows, 'swing' | 'turn'>, b: Pick<Follows, 'swing' | 'turn'>): boolean => Math.abs(a.swing - b.swing) < 0.2 && Math.abs(a.turn - b.turn) < 0.2
/** The helper of a character that copies a bone like this one, or -1. */
export function helperLike(rig: Rig, node: number, wanted: Pick<Follows, 'swing' | 'turn'>): number {
  let best = -1
  let least = Infinity
  rig.nodes.forEach(({ follows: f }, i) => {
    if (f?.node !== node || !alike(f, wanted)) return
    const off = Math.abs(f.swing - wanted.swing) + Math.abs(f.turn - wanted.turn)
    if (off < least) { least = off; best = i }
  })
  return best
}

/** The bone to turn when somebody points at skin that hangs on this one: a helper moves by itself. */
export const posable = (rig: Rig, i: number): number => { const n = rig.nodes[i]; return n?.follows ? (n.follows.swing ? n.follows.node : n.parent) : i }

const SHARES: readonly (readonly [number, string])[] = [[1 / 3, 'a third'], [1 / 2, 'half'], [2 / 3, 'two thirds']]
const share = (x: number): string => SHARES.find(([y]) => Math.abs(x - y) < 1e-3)?.[1] ?? `${Math.round(x * 100)} %`
/** What a helper does, in words. */
export function helperSays(rig: Rig, i: number): string {
  const { node, swing, turn } = rig.nodes[i]!.follows!
  const name = rig.nodes[node]!.label
  if (swing === turn) return `It goes ${share(turn)} of the way with ${name}.`
  if (!swing) return `It takes ${share(turn)} of the twist of ${name}.`
  return `It bends ${swing === 1 ? 'all' : share(swing) + ' of'} the way with ${name} and takes ${turn ? share(turn) : 'none'} of its twist.`
}
/** Where to show a helper. Most sit on the joint they help, out of sight, so those are shown a little way along the limb: where they point. */
export function helperSpot(rig: Rig, i: number): Vector3 {
  const { object, restWorldQ, restWorldP, follows: f } = rig.nodes[i]!
  const at = worldPos(object)
  const next = f!.swing ? rig.nodes.find((n) => n.parent === f!.node && !n.follows && n.restWorldP.distanceTo(restWorldP) > rig.height * 0.01) : undefined
  if (!next) return at
  const along = next.restWorldP.clone().sub(restWorldP).multiplyScalar(f!.swing === 1 ? 0.3 : 0.18)
  return at.add(along.applyQuaternion(restWorldQ.clone().invert()).applyQuaternion(worldRot(object)))
}

/** Twist bones the character came with, for each limb that has some. Nothing says how they turn, so the skin stays on them. */
export function ownTwists(rig: Rig): ReadonlyMap<HumanSlot, string> {
  const out = new Map<HumanSlot, string>()
  const named = rig.nodes.flatMap((n, i) => (!n.follows && words(n.label).some((w) => /twist|^roll$/.test(w)) ? [i] : []))
  if (!named.length) return out
  const used = new Set<Object3D>()
  for (const { skeleton, geometry } of rig.meshes) {
    const [index, weight] = [geometry.getAttribute('skinIndex'), geometry.getAttribute('skinWeight')]
    for (let i = 0; index && weight && i < index.count; i++) for (let k = 0; k < 4; k++) if (weight.getComponent(i, k) > 0.05) { const b = skeleton.bones[index.getComponent(i, k)]; if (b) used.add(b) }
  }
  for (const i of named) {
    const n = rig.nodes[i]!
    if (!used.has(n.object)) continue
    const own = readName(n.label.replace(/twist|roll/gi, ''))
    for (const side of SIDES) for (const part of ['upperArm', 'lowerArm', 'upperLeg'] as const) {
      const limb = rig.human.get(`${side}:${part}`)
      if (limb !== undefined && (n.parent === limb || (n.parent === rig.nodes[limb]!.parent && own.side === side && own.part === part)) && !out.has(`${side}:${part}`)) out.set(`${side}:${part}`, n.label)
    }
  }
  return out
}

/** The helper bones this character does not have yet. Leaves the rig in its resting pose. */
export function findHelpers(rig: Rig, part: HelperPart = 'all'): Helper[] {
  const plans = PLANS.filter((p) => part === 'all' || p.part === part)
  const open = SIDES.flatMap((side) => plans.flatMap((plan) => {
    const node = rig.human.get(`${side}:${plan.copies}`)
    return node === undefined || helperLike(rig, node, plan) >= 0 ? [] : [{ side, plan, node }]
  }))
  if (!open.length || !rig.meshes.length) return []
  const { at, bound } = standing(rig)
  const twists = ownTwists(rig)
  const taken = new Set(rig.nodes.map((n) => n.label))
  return open.flatMap(({ side, plan, node }): Helper[] => {
    const slot = (p: Part): number | undefined => rig.human.get(`${side}:${p}` as HumanSlot)
    const ends = plan.along?.map(slot)
    if (ends && (ends.includes(undefined) || twists.has(`${side}:${plan.along![0]}` as HumanSlot))) return []
    const name = named(rig.nodes[slot(plan.on)!]!.label, plan.word)
    // An FBX written here has them as plain bones with keys of their own.
    if (taken.has(name)) return []
    const { object, key } = rig.nodes[node]!
    const space = bound(object.parent!)
    const inside = space.clone().invert()
    const [place, from, size] = [new Vector3(), new Quaternion(), new Vector3()]
    inside.clone().multiply(bound(object)).decompose(place, from, size)
    const [a, b] = (ends ?? []).map((i) => (at.get(i!) ?? rig.nodes[i!]!.restWorldP).clone().applyMatrix4(inside)) as [Vector3?, Vector3?]
    if (a && b && a.distanceTo(b) < 1e-9) return []
    return [{
      name, follows: key, swing: plan.swing, turn: plan.turn,
      ...(a && b ? { axis: b.clone().sub(a).normalize().toArray() } : {}), at: (a && b && plan.sits !== undefined ? a.clone().lerp(b, plan.sits) : place).toArray(), from: from.toArray(),
    }]
  })
}
/** Where the joints were when the skin was bound, and how any object stood then. */
function standing(rig: Rig): { readonly at: ReadonlyMap<number, Vector3>; readonly bound: (o: Object3D) => Matrix4 } {
  resetPose(rig)
  rig.root.updateMatrixWorld(true)
  const { at, carry } = bindings(rig, rig.meshes)
  const bound = (o: Object3D): Matrix4 => {
    const c = carry.get(rig.byObject.get(o) ?? -1)
    return c ? c.clone().invert() : o === rig.root || !o.parent ? o.matrixWorld.clone() : bound(o.parent).multiply(o.matrix)
  }
  return { at, bound }
}
/** `upper_arm.L` gives `upper_arm_twist.L`: many programs find the other side by how a name ends. */
const named = (base: string, word: string): string => base.replace(/^(.+?)([._ -](?:l|r|left|right)(?:[._ -]\d+)?)?$/i, (_, stem: string, side = '') => `${stem}_${word}${side}`)

/** What a file says about a helper, so that a game can turn it live. `findFollowers` in `rig.ts` reads it. */
const notes = (f: Follows, follows: string): Record<string, unknown> => ({ follows, swing: f.swing, turn: f.turn, ...(f.swing === f.turn ? { share: f.turn } : { axis: f.axis!.toArray() }), ...(f.from ? { from: f.from.toArray() } : {}) })
/** The notes for a file that keeps the names as they were. */
export const helperNotes = (rig: Rig, i: number): Record<string, unknown> => { const f = rig.nodes[i]!.follows!; return notes(f, rig.nodes[f.node]!.label) }

/**
 * Puts helper bones on a character: into its scene, and behind the other bones of every skeleton that has the limb. The
 * numbers of all parts and joints from before stay as they are. `take` removes them again. Leaves the rig in its resting pose.
 */
export function withHelpers(rig: Rig, list: readonly Helper[]): { readonly rig: Rig; readonly take: () => void } {
  const { bound } = standing(rig)
  const nodes: RigNode[] = [...rig.nodes]
  const [byKey, byObject] = [new Map(rig.byKey), new Map(rig.byObject)]
  const made = list.flatMap((h) => {
    const node = rig.byKey.get(h.follows)
    const lead = node === undefined ? undefined : rig.nodes[node]!
    if (node === undefined || !lead?.object.parent) return []
    let from: Quaternion | undefined = new Quaternion().fromArray(h.from as number[]).normalize()
    // Nearly always the file shows the pose the skin was bound in.
    if (from.angleTo(lead.rest.q) < 2e-4) from = undefined
    const axis = h.axis && new Vector3().fromArray(h.axis as number[]).normalize()
    const follows: Follows = { node, swing: h.swing, turn: h.turn, ...(axis ? { axis } : {}), ...(from ? { from } : {}) }
    const base = from ?? lead.rest.q
    const bone = new Bone()
    bone.name = PropertyBinding.sanitizeNodeName(h.name)
    bone.userData = { ...(bone.name !== h.name ? { name: h.name } : {}), ...notes(follows, lead.object.name) }
    bone.position.fromArray(h.at as number[])
    bone.quaternion.copy(partOf(lead.rest.q.clone().multiply(base.clone().invert()), h.swing, h.turn, axis)).multiply(base)
    bone.scale.copy(lead.rest.s)
    lead.object.parent.add(bone)
    bone.updateMatrixWorld(true)
    const label = h.name
    let key = label.replaceAll('|', '_').replaceAll('@', '_')
    for (let n = 2; byKey.has(key); n++) key = `${label}#${n}`
    byKey.set(key, nodes.length)
    byObject.set(bone, nodes.length)
    nodes.push({ key, label, object: bone, parent: lead.parent, depth: lead.depth, rest: { p: bone.position.clone(), q: bone.quaternion.clone(), s: bone.scale.clone() }, restWorldQ: worldRot(bone), restWorldP: worldPos(bone), follows })
    // From the space both hang in to the helper, as it stood when the skin was bound.
    return [{ bone, lead: lead.object, node, into: new Matrix4().compose(bone.position, base, bone.scale).invert(), index: nodes.length - 1 }]
  })

  const before = rig.meshes.map((m) => m.skeleton)
  const grown = new Map<Skeleton, Skeleton>()
  for (const s of new Set(before)) {
    const [bones, inverses] = [[...s.bones], [...s.boneInverses]]
    for (const { bone, lead, into } of made) {
      const [own, above] = [s.bones.indexOf(lead as Bone), s.bones.indexOf(lead.parent as Bone)]
      if (own < 0 && above < 0) continue
      // What takes the skin into the space both hang in is known from the part above, or else from the bone it copies.
      const space = above >= 0 ? s.boneInverses[above]! : bound(lead.parent!).invert().multiply(bound(lead)).multiply(s.boneInverses[own]!)
      bones.push(bone)
      inverses.push(into.clone().multiply(space))
    }
    grown.set(s, new Skeleton(bones, inverses))
  }
  const wear = (skeletons: readonly Skeleton[]): void => rig.meshes.forEach((m, k) => { m.skeleton = skeletons[k]!; m.boundingBox = null; m.boundingSphere = null })
  wear(before.map((s) => grown.get(s)!))

  const mirror = [...rig.mirror, ...made.map(({ node, index }) => {
    const { follows: f } = nodes[index]!
    return made.find((m) => m.node === rig.mirror[node] && m.node !== node && nodes[m.index]!.follows!.swing === f!.swing && nodes[m.index]!.follows!.turn === f!.turn)?.index ?? index
  })]
  return {
    rig: { ...rig, nodes, byKey, byObject, mirror },
    take: () => {
      wear(before)
      for (const { bone } of made) bone.removeFromParent()
      for (const s of grown.values()) s.dispose()
    },
  }
}
