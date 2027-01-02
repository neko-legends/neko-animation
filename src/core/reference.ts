import { Matrix4, Quaternion, Vector3 } from 'three'
import { helperLike } from './helpers'
import { partOf } from './ik'
import { nowhere, Surface } from './nearest'
import type { HumanSlot, Rig } from './rig'
import type { Skin } from './skin'

/** With the arms straight out, or hanging at an angle. */
export type Stance = 'T' | 'A'
type Four = { readonly joints: Uint8Array; readonly amounts: Uint8Array }
/** A pose the body really was in, and what it looked like there. */
export interface RealPose { readonly name: string; readonly part: string; readonly moved: readonly Matrix4[]; readonly shape: Float64Array }

/** A helper of the body: it hangs from `up` and copies `low`, as far as `swing` and `turn` say. A twist goes round the line between `from` and `to`. */
export interface Twin { readonly up: number; readonly low: number; readonly swing: number; readonly turn: number; readonly from: number; readonly to: number }
/** Weights for the bare joints, with helpers that take half of a turn, and with all the helpers of `helpers.ts`. */
export type Kind = 'plain' | 'half' | 'full'

/** A human body, and skin weights learned from how real bodies change shape when they bend. */
export interface Body {
  readonly count: number
  readonly faces: Uint16Array
  readonly slots: readonly HumanSlot[]
  /** The helpers each kind of weights has. They come after the slots there. */
  readonly twins: Readonly<Record<Kind, readonly Twin[]>>
  readonly shape: Readonly<Record<Stance, Float64Array>>
  readonly joints: Readonly<Record<Stance, readonly Vector3[]>>
  /** Ends of the left hand, the right hand and the head. */
  readonly tips: Readonly<Record<Stance, readonly Vector3[]>>
  readonly weights: Readonly<Record<`${Stance}${Kind}`, Four>>
  /** How each slot moves from the T-pose to the A-pose and into the real poses. */
  readonly toA: readonly Matrix4[]
  readonly real: readonly RealPose[]
}

interface Head {
  format: string; points: number; faces: number; unit: number; slots: HumanSlot[]; halves: number[][]; helpers: number[][]
  joints: Record<Stance, number[][]>; tips: Record<Stance, number[][]>; rest: Record<Stance, number[][]>; sets: string[]
  tests: { name: string; part: string; pose: number[][] }[]; testUnit: number
}

const ONE = new Vector3(1, 1, 1)
/** Turn and place as seven numbers. */
const frame = (f: readonly number[]): Matrix4 => new Matrix4().compose(new Vector3(f[4], f[5], f[6]), new Quaternion(f[0], f[1], f[2], f[3]).normalize(), ONE)

export function readBody(data: ArrayBuffer): Body {
  const view = new DataView(data)
  if (data.byteLength < 8 || view.getUint32(0, false) !== 0x4e454b42) throw new Error('The reference body could not be read.')
  const size = view.getUint32(4, true)
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 8, size))) as Head
  let at = 8 + size
  const n = head.points
  const take = (bytes: number): ArrayBuffer => { const part = data.slice(at, at + bytes); at += bytes; return part }
  const points = (unit: number): Float64Array => Float64Array.from(new Int16Array(take(n * 6)), (x) => x * unit)
  const shape = { T: points(head.unit), A: points(head.unit) }
  const faces = new Uint16Array(take(head.faces * 6))
  const weights = Object.fromEntries(head.sets.map((name) => [name, { joints: new Uint8Array(take(n * 4)), amounts: new Uint8Array(take(n * 4)) }])) as Body['weights']
  const [T, A] = [head.rest.T.map(frame), head.rest.A.map(frame)]
  const moves = (to: readonly Matrix4[]): Matrix4[] => to.map((m, k) => m.clone().multiply(T[k]!.clone().invert()))
  const vectors = (rows: number[][]): Vector3[] => rows.map((r) => new Vector3().fromArray(r))
  const joints = { T: vectors(head.joints.T), A: vectors(head.joints.A) }
  const read = (rows: number[][]): Twin[] => rows.map(([up, low, swing, turn, from, to]) => ({ up, low, swing, turn, from, to }) as Twin)
  const twins = { plain: [], half: read(head.halves), full: read(head.helpers) }
  const real = head.tests.map(({ name, part, pose }): RealPose => {
    const moved = moves(pose.map(frame))
    const left = points(head.testUnit)
    const guess = bend(shape.T, weights.Thalf, withTwins(moved, twins.half, joints.T))
    return { name, part, moved, shape: guess.map((x, i) => x + left[i]!) }
  })
  return { count: n, faces, slots: head.slots, twins, shape, joints, tips: { T: vectors(head.tips.T), A: vectors(head.tips.A) }, weights, toA: moves(A), real }
}

/** Adds the helpers: each goes its part of the way, about the same place. `joints` are where the joints rest before all this. */
export function withTwins(moved: readonly Matrix4[], twins: readonly Twin[], joints: readonly Vector3[]): Matrix4[] {
  const facing = (m: Matrix4): Quaternion => new Quaternion().setFromRotationMatrix(m)
  return [...moved, ...twins.map(({ up, low, swing, turn, from, to }) => {
    const a = facing(moved[up]!)
    const q = a.clone().multiply(partOf(a.clone().invert().multiply(facing(moved[low]!)), swing, turn, joints[to]!.clone().sub(joints[from]!).normalize()))
    const place = joints[low]!.clone().applyMatrix4(moved[up]!)
    return new Matrix4().compose(place.sub(joints[low]!.clone().applyQuaternion(q)), q, ONE)
  })]
}

/** Moves points by their weights. */
export function bend(points: Float64Array, w: Four, moved: readonly Matrix4[]): Float64Array {
  const out = new Float64Array(points.length)
  for (let i = 0; i * 3 < points.length; i++) {
    const [x, y, z] = [points[i * 3]!, points[i * 3 + 1]!, points[i * 3 + 2]!]
    for (let k = 0; k < 4; k++) {
      const a = w.amounts[i * 4 + k]! / 255
      if (!a) continue
      const e = moved[w.joints[i * 4 + k]!]!.elements
      for (let c = 0; c < 3; c++) out[i * 3 + c]! += a * (e[c]! * x + e[c + 4]! * y + e[c + 8]! * z + e[c + 12]!)
    }
  }
  return out
}

// ---------- standing in a character ----------

/** Where a joint of the body goes in a character: one of its parts, or shared between several. */
export type Share = readonly (readonly [node: number, share: number])[]
export interface Stand {
  /** For every joint of the body, and then for its helpers. */
  readonly go: readonly Share[]
  /** Where the character has each of them. */
  readonly at: readonly Vector3[]
  /** How big the character is next to the body. */
  readonly size: number
  /** Arms straight out is 0, hanging like the A-pose is 1. */
  readonly hang: number
  /** Which weights suit the helpers it has, and those helpers. */
  readonly kind: Kind
  readonly twins: readonly Twin[]
}

const WANTED: readonly HumanSlot[] = ['center:hips', 'left:upperArm', 'left:lowerArm', 'right:upperArm', 'right:lowerArm', 'left:upperLeg', 'left:lowerLeg', 'left:foot', 'right:upperLeg', 'right:lowerLeg', 'right:foot']

/** Joints of arms and legs that a character does not have. With all of them a body fits into it. */
export const missingJoints = (rig: Rig): HumanSlot[] => WANTED.filter((s) => !rig.human.has(s))

/** Built like a doll, with a large head and short limbs, and not like the person the weights come from. */
export function isDoll(rig: Rig): boolean {
  const at = (s: HumanSlot): Vector3 | undefined => { const i = rig.human.get(s); return i === undefined ? undefined : rig.nodes[i]!.restWorldP }
  const [hip, knee, foot] = [at('left:upperLeg'), at('left:lowerLeg'), at('left:foot')]
  return !!hip && !!knee && !!foot && hip.distanceTo(knee) + knee.distanceTo(foot) < 0.37 * rig.height
}

/** Finds the joints of the body in a character. Says what is missing when it is no body. */
export function findStand(body: Body, rig: Rig, skin: Pick<Skin, 'at'>): Stand {
  const where = (i: number): Vector3 => (skin.at.get(i) ?? rig.nodes[i]!.restWorldP).clone()
  const node = (s: HumanSlot): number | undefined => rig.human.get(s)
  const missing = missingJoints(rig)
  if (missing.length > 5) throw new Error('This works for characters with arms and legs, and this one has none that could be found by name.')
  if (missing.length) throw new Error(`This works for characters with arms and legs. Here these bones were not found: ${missing.map((s) => s.replace('center:', '').replace(':', ' ')).join(', ')}.`)
  const spot = (s: HumanSlot): Vector3 => where(node(s)!)
  const from = body.joints.T
  const k = (s: HumanSlot): number => body.slots.indexOf(s)
  const ref = (s: HumanSlot): Vector3 => from[k(s)]!
  const long = (...path: HumanSlot[]): [number, number] => path.slice(1).reduce<[number, number]>(([a, b], s, i) => [a + spot(s).distanceTo(spot(path[i]!)), b + ref(s).distanceTo(ref(path[i]!))], [0, 0])
  const sums = [long('left:upperLeg', 'left:lowerLeg', 'left:foot'), long('right:upperLeg', 'right:lowerLeg', 'right:foot'), long('left:upperArm', 'left:lowerArm'), long('right:upperArm', 'right:lowerArm')]
  const shoulders = spot('left:upperArm').add(spot('right:upperArm')).multiplyScalar(0.5)
  const trunk = [shoulders.distanceTo(spot('left:upperLeg').add(spot('right:upperLeg')).multiplyScalar(0.5)), ref('left:upperArm').clone().add(ref('right:upperArm')).multiplyScalar(0.5).distanceTo(ref('left:upperLeg').clone().add(ref('right:upperLeg')).multiplyScalar(0.5))]
  const size = (sums.reduce((s, x) => s + x[0], 0) + 2 * trunk[0]!) / (sums.reduce((s, x) => s + x[1], 0) + 2 * trunk[1]!)
  const [left, up, ahead] = [rig.leftward, new Vector3(0, 1, 0), rig.forward]
  /** The way from one joint of the body to another, in the character's size. */
  const step = (a: HumanSlot, b: HumanSlot): Vector3 => { const d = ref(b).clone().sub(ref(a)).multiplyScalar(size); return left.clone().multiplyScalar(d.x).addScaledVector(up, d.y).addScaledVector(ahead, d.z) }

  const at: Vector3[] = []
  const go: Share[] = []
  const put = (s: HumanSlot, p: Vector3, share: Share): void => { at[k(s)] = p; go[k(s)] = share }
  const own = (s: HumanSlot): boolean => { const i = node(s); if (i === undefined) return false; put(s, where(i), [[i, 1]]); return true }
  own('center:hips')
  const hips = go[k('center:hips')]!
  const spine: number[] = []
  for (let n = 1; node(`center:spine${n}`) !== undefined; n++) spine.push(node(`center:spine${n}`)!)
  const neck = node('center:neck')
  const head = node('center:head')
  const nape = neck !== undefined ? where(neck) : head !== undefined ? where(head).lerp(shoulders, 0.45) : shoulders.clone().add(step('left:upperArm', 'center:neck').projectOnPlane(left))
  // Any number of spine joints is spread over the three the body has.
  const path = [...spine.map(where), nape]
  for (let t = 0; t < 3; t++) {
    const slot = `center:spine${t + 1}` as HumanSlot
    if (!spine.length) { put(slot, spot('center:hips').lerp(nape, (t + 1) / 4), hips); continue }
    const u = spine.length === 1 ? 0 : (t * (spine.length - 1)) / 2
    const [a, w] = [Math.min(spine.length - 1, Math.floor(u)), u - Math.floor(u)]
    if (spine.length === 1) put(slot, path[0]!.clone().lerp(nape, t * 0.3), [[spine[0]!, 1]])
    else put(slot, path[a]!.clone().lerp(path[a + 1]!, w), w > 0.01 ? [[spine[a]!, 1 - w], [spine[a + 1]!, w]] : [[spine[a]!, 1]])
  }
  const chest = go[k('center:spine3')]!
  put('center:neck', nape, neck !== undefined ? [[neck, 1]] : head !== undefined ? [[head, 1]] : chest)
  put('center:head', head !== undefined ? where(head) : nape.clone().add(step('center:neck', 'center:head')), head !== undefined ? [[head, 1]] : go[k('center:neck')]!)
  for (const s of ['left', 'right'] as const) {
    own(`${s}:upperArm`)
    own(`${s}:lowerArm`)
    if (!own(`${s}:shoulder`)) put(`${s}:shoulder`, nape.clone().lerp(spot(`${s}:upperArm`), 0.25), chest)
    if (!own(`${s}:hand`)) put(`${s}:hand`, spot(`${s}:lowerArm`).add(spot(`${s}:lowerArm`).sub(spot(`${s}:upperArm`))), go[k(`${s}:lowerArm`)]!)
    own(`${s}:upperLeg`)
    own(`${s}:lowerLeg`)
    own(`${s}:foot`)
    if (!own(`${s}:toes`)) put(`${s}:toes`, spot(`${s}:foot`).add(step(`${s}:foot`, `${s}:toes`)), go[k(`${s}:foot`)]!)
  }
  const found = (twins: readonly Twin[]): number[] => twins.map((t) => (node(body.slots[t.low]!) === undefined ? -1 : helperLike(rig, node(body.slots[t.low]!)!, t)))
  // Only helpers that tell a twist from a bend ask for all of them. Someone may also have made just the halves of knees.
  const kind: Kind = found(body.twins.full).some((n, h) => n >= 0 && body.twins.full[h]!.swing !== body.twins.full[h]!.turn) ? 'full' : found(body.twins.half).some((n) => n >= 0) ? 'half' : 'plain'
  const twins = body.twins[kind]
  // What a helper would do that is missing is shared by the two bones beside it.
  found(twins).forEach((n, h) => { const { up, low, swing } = twins[h]!; go.push(n >= 0 ? [[n, 1]] : [...go[up]!.map(([i, w]) => [i, w * (1 - swing)] as const), ...go[low]!.map(([i, w]) => [i, w * swing] as const)].filter(([, w]) => w > 0)) })
  const droop = (['left', 'right'] as const).map((s) => { const d = spot(`${s}:lowerArm`).sub(spot(`${s}:upperArm`)).normalize(); return Math.asin(Math.max(-1, Math.min(1, -d.y))) * (180 / Math.PI) })
  return { go, at, size, hang: Math.max(0, Math.min(1, (droop[0]! + droop[1]!) / 2 / 45)), kind, twins }
}

const SEGMENTS: readonly (readonly [from: string, to: string])[] = [
  ['center:hips', 'center:spine1'], ['center:spine1', 'center:spine2'], ['center:spine2', 'center:spine3'], ['center:spine3', 'center:neck'], ['center:neck', 'center:head'], ['center:head', 'tip:2'],
  ...(['left', 'right'] as const).flatMap((s, i) => [['shoulder', 'upperArm'], ['upperArm', 'lowerArm'], ['lowerArm', 'hand'], ['hand', `tip:${i}`], ['upperLeg', 'lowerLeg'], ['lowerLeg', 'foot'], ['foot', 'toes'], ['toes', 'end']].map(([a, b]) => [`${s}:${a}`, /^(tip|end)/.test(b!) ? b! : `${s}:${b}`] as const)),
]

interface Frame { readonly origin: Vector3; readonly across: Vector3; readonly along: Vector3; readonly deep: Vector3; readonly length: number }
const makeFrame = (origin: Vector3, end: Vector3, side: Vector3): Frame => {
  const along = end.clone().sub(origin)
  const length = along.length() || 1
  along.divideScalar(length)
  const across = side.clone().addScaledVector(along, -side.dot(along)).normalize()
  return { origin, across, along, deep: new Vector3().crossVectors(across, along), length }
}

/** The body in the shape of a character: every limb stretched, turned and widened until it fills it. */
export function fitBody(body: Body, rig: Rig, skin: Skin, stand: Stand): Float64Array {
  const stance: Stance = stand.hang > 0.5 ? 'A' : 'T'
  const points = body.shape[stance]
  const own = body.weights[`${stance}plain`]
  const { size } = stand
  const X = new Vector3(1, 0, 0)
  const Z = new Vector3(0, 0, 1)
  const [joints, tips] = [body.joints[stance], body.tips[stance]]
  const index = (s: string): number => body.slots.indexOf(s as HumanSlot)
  const middle = (p: readonly Vector3[]): Vector3 => p[index('left:upperLeg')]!.clone().add(p[index('right:upperLeg')]!).multiplyScalar(0.5)
  const segments = SEGMENTS.map(([a, b]) => {
    const arm = /shoulder|Arm|hand/.test(a)
    const [i, j] = [index(a), index(b)]
    // A pelvis is measured from between its two hip joints: every rig puts its own root somewhere else.
    const [p, P] = a === 'center:hips' ? [middle(joints), middle(stand.at)] : [joints[i]!, stand.at[i]!]
    let [e, E]: [Vector3, Vector3] = [X, X]
    if (j >= 0) [e, E] = [joints[j]!, stand.at[j]!]
    else if (b === 'end') {
      e = p.clone().add(new Vector3(0, -0.004, 0.07))
      const foot = p.clone().sub(joints[index(a.replace('toes', 'foot'))]!)
      const Foot = P.clone().sub(stand.at[index(a.replace('toes', 'foot'))]!)
      const flat = Foot.clone().setY(0)
      if (flat.length() < 1e-6 * size) flat.copy(rig.forward)
      E = P.clone().add(flat.normalize().multiplyScalar((0.07 * Foot.length()) / foot.length()))
    } else {
      e = tips[Number(b.slice(4))]!
      const before = SEGMENTS.find(([, to]) => to === a)![0]
      const way = a === 'center:head' ? new Vector3(0, 1, 0) : P.clone().sub(stand.at[index(before)]!).normalize()
      E = P.clone().addScaledVector(way, e.distanceTo(p) * size)
    }
    const f = makeFrame(p, e, arm ? Z : X)
    const F = makeFrame(P, E, arm ? rig.forward : rig.leftward)
    const stretch = Math.max(0.5 * size, Math.min(1.8 * size, F.length / f.length))
    return { slot: i, f, F, stretch, wide: [size, size] as [number, number], widest: 1.7 * size }
  })
  // The head of a doll is several times as large as its limbs say: as high as the skin above its joint.
  const high = (p: ArrayLike<number>): number => { let y = -Infinity; for (let i = 1; i < p.length; i += 3) y = Math.max(y, p[i]!); return y }
  const head = segments.find((s) => s.slot === index('center:head'))!
  const large = (high(skin.points) - head.F.origin.y) / (high(points) - head.f.origin.y)
  if (large > 2 * size) { head.stretch = large; head.wide = [large, large]; head.widest = 1.2 * large }
  const bySlot = new Map(segments.map((s, k) => [s.slot, k]))
  const local = points.length / 3
  /** Each point as its main segments see it: across, along, deep. */
  const seen = segments.map(({ f }) => {
    const out = new Float64Array(local * 3)
    for (let i = 0; i < local; i++) {
      const [x, y, z] = [points[i * 3]! - f.origin.x, points[i * 3 + 1]! - f.origin.y, points[i * 3 + 2]! - f.origin.z]
      out.set([x * f.across.x + y * f.across.y + z * f.across.z, x * f.along.x + y * f.along.y + z * f.along.z, x * f.deep.x + y * f.deep.y + z * f.deep.z], i * 3)
    }
    return out
  })
  const place = (): Float64Array => {
    const out = new Float64Array(points.length)
    for (let i = 0; i < local; i++) for (let k = 0; k < 4; k++) {
      const w = own.amounts[i * 4 + k]! / 255
      if (!w) continue
      const n = bySlot.get(own.joints[i * 4 + k]!)!
      const { F, stretch, wide } = segments[n]!
      const s = seen[n]!
      const [a, l, d] = [s[i * 3]! * wide[0], s[i * 3 + 1]! * (s[i * 3 + 1]! > 0 ? stretch : size), s[i * 3 + 2]! * wide[1]]
      out[i * 3]! += w * (F.origin.x + F.across.x * a + F.along.x * l + F.deep.x * d)
      out[i * 3 + 1]! += w * (F.origin.y + F.across.y * a + F.along.y * l + F.deep.y * d)
      out[i * 3 + 2]! += w * (F.origin.z + F.across.z * a + F.along.z * l + F.deep.z * d)
    }
    return out
  }
  // Widen every limb until it fills the clothes: compare how far both are from the bone, in two directions.
  const main = new Int32Array(local)
  for (let i = 0; i < local; i++) { let best = 0; for (let k = 1; k < 4; k++) if (own.amounts[i * 4 + k]! > own.amounts[i * 4 + best]!) best = k; main[i] = bySlot.get(own.joints[i * 4 + best]!)! }
  const mirrored = segments.map((s, k) => { const other = body.slots[s.slot]!; return /^left/.test(other) ? segments.findIndex((x) => x.slot === index(other.replace('left', 'right'))) : /^right/.test(other) ? segments.findIndex((x) => x.slot === index(other.replace('right', 'left'))) : k })
  const many = skin.points.length / 3
  const every = Math.max(1, Math.floor(many / 6000))
  let fitted = place()
  const near = nowhere()
  for (let round = 0; round < 3; round++) {
    const surface = new Surface(fitted, body.faces)
    const sums = segments.map(() => [0, 0, 0, 0] as [number, number, number, number])
    for (let i = 0; i < many; i += every) {
      const [x, y, z] = [skin.points[i * 3]!, skin.points[i * 3 + 1]!, skin.points[i * 3 + 2]!]
      surface.nearest(x, y, z, near, skin.normals[i * 3]!, skin.normals[i * 3 + 1]!, skin.normals[i * 3 + 2]!, 0.04 * size, 0.16 * size)
      if (near.face < 0 || near.facing < 0.4) continue
      const c = [0, 1, 2].map((k) => body.faces[near.face * 3 + k]!) as [number, number, number]
      const n = main[c[near.a > near.b ? (near.a > near.c ? 0 : 2) : near.b > near.c ? 1 : 2]]!
      const { F } = segments[n]!
      const radial = (px: number, py: number, pz: number): [number, number] => [Math.abs((px - F.origin.x) * F.across.x + (py - F.origin.y) * F.across.y + (pz - F.origin.z) * F.across.z), Math.abs((px - F.origin.x) * F.deep.x + (py - F.origin.y) * F.deep.y + (pz - F.origin.z) * F.deep.z)]
      const mine = radial(x, y, z)
      const its = radial(...([0, 1, 2].map((k) => near.a * fitted[c[0] * 3 + k]! + near.b * fitted[c[1] * 3 + k]! + near.c * fitted[c[2] * 3 + k]!) as [number, number, number]))
      const s = sums[n]!
      const w = skin.area[i]!
      s[0] += w * mine[0] * its[0]; s[1] += w * its[0] * its[0]
      s[2] += w * mine[1] * its[1]; s[3] += w * its[1] * its[1]
    }
    segments.forEach((s, k) => {
      const [a, b] = [sums[k]!, sums[mirrored[k]!]!]
      for (const c of [0, 1] as const) {
        const [top, below] = [a[c * 2]! + b[c * 2]!, a[c * 2 + 1]! + b[c * 2 + 1]!]
        if (below > 0) s.wide[c] = Math.max(0.6 * size, Math.min(s.widest, s.wide[c] * Math.max(0.75, Math.min(1.35, top / below))))
      }
    })
    fitted = place()
  }
  return fitted
}
