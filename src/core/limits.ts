// How far joints go. Limits act on edits and on what swings, never on the keys of an animation: nothing here
// is called by applyPose.
//
// Every joint is measured in the directions of the body as the model was built, not in the axes of its
// bones, so rigs with different axes, arms out or arms down, and both sides of the body read the same.
//
// The ranges are those of a flexible, trained person. For comparison, the averages for women of 20 to 44
// in the CDC's Normal Joint Range of Motion Study (Soucie et al., 2011) are: hip extension 18, flexion 134;
// knee flexion 142; ankle up 14, down 62; shoulder flexion 172; elbow flexion 150; forearm 82 and 91.
import { MathUtils, Quaternion, Vector3 } from 'three'
import { builtCurl, hinges } from './hands'
import { setWorldRot, turnInWorld, worldPos, worldRot } from './ik'
import { FINGERS } from './names'
import { reach, swivel } from './pose'
import { facing, findRest, type Rest } from './retarget'
import type { HumanSlot, Limb, Rig } from './rig'
import type { Clamp } from './swing'

const { degToRad: rad, radToDeg: deg } = MathUtils
const PI = Math.PI
/** Closer to a limit than this counts as inside, so limiting twice changes nothing the second time. */
const EXACT = 1e-6

/** Directions are [left, up, forward], from the resting pose. */
export type Direction = readonly [number, number, number]
/** What a person can make of a joint. Angles in degrees, distances in centimetres, all from the resting pose. */
export type JointLimit =
  | { readonly kind: 'free' }
  | { readonly kind: 'fixed' }
  | { readonly kind: 'hinge'; readonly axis: Direction; readonly from: number; readonly to: number }
  | { readonly kind: 'ball'; readonly tip: number; readonly twist: number }
  | { readonly kind: 'slider'; readonly axis: Direction; readonly from: number; readonly to: number }
export type JointKind = JointLimit['kind']
export const JOINT_KINDS: readonly JointKind[] = ['free', 'hinge', 'ball', 'slider', 'fixed']
/** A joint that tips further than this cannot tell tipping from twisting any more. */
export const MAX_TIP = 150

/** A joint read from a file or a command, or undefined when it makes no sense. */
export function checkJoint(raw: unknown): JointLimit | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const j = raw as Record<string, unknown>
  const good = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
  if (j.kind === 'free' || j.kind === 'fixed') return { kind: j.kind }
  if (j.kind === 'ball') return good(j.tip) && good(j.twist) ? { kind: 'ball', tip: MathUtils.clamp(j.tip, 0, MAX_TIP), twist: MathUtils.clamp(j.twist, 0, 180) } : undefined
  if (j.kind !== 'hinge' && j.kind !== 'slider') return undefined
  const { axis: a, from, to } = j
  if (!Array.isArray(a) || a.length !== 3 || !a.every(good) || Math.hypot(...a) < 1e-6 || !good(from) || !good(to)) return undefined
  const far = j.kind === 'hinge' ? 360 : Infinity
  const [lo, hi] = [Math.min(from, to), Math.max(from, to)].map((x) => MathUtils.clamp(x, -far, far)) as [number, number]
  return { kind: j.kind, axis: [a[0], a[1], a[2]] as Direction, from: lo, to: hi }
}

/** One way a joint can move, as a person would say it. */
export interface Reading {
  readonly name: string
  readonly value: number
  readonly from: number
  readonly to: number
  readonly unit: '°' | ' cm'
  /** Can this value be typed? */
  readonly typed: boolean
}
/** A joint that went, or wanted to go, further than it can. */
export interface Stop {
  readonly node: number
  readonly joint: string
  /** Like "bends backwards". */
  readonly says: string
  readonly by: number
  readonly unit: '°' | ' cm'
  /** The end of the range on that side. */
  readonly limit: number
}
/** What the view draws for a joint, as places in the scene around it. */
export interface Outline {
  readonly kind: 'arc' | 'cone' | 'line'
  readonly points: readonly Vector3[]
  readonly now: Vector3
  readonly stopped: boolean
}

interface Range { lo: number; hi: number; readonly name: string; readonly low: string; readonly high: string }
type Way = 'bend' | 'side' | 'twist'
/** A turn as bending, then to the side, then about itself; or as pointing somewhere, then about itself. */
type Shape = {
  readonly pre: Quaternion
  readonly post: Quaternion
  readonly along: Vector3
  readonly twist: Range
} & ({
  readonly kind: 'box'
  /** What bending turns about, and the direction it goes to. */
  readonly axis: Vector3
  readonly toward: Vector3
  readonly bend: Range
  readonly side: Range
  /** The twist comes first: a forearm turns, and the wrist bends along with it. */
  readonly inner: boolean
  /** Shares one range with the bones below it: what they used up is gone. */
  readonly shares?: { readonly below: readonly number[]; readonly total: Readonly<Record<Way, readonly [number, number]>>; readonly least: Readonly<Record<Way, readonly [number, number]>> }
} | {
  readonly kind: 'ring'
  readonly e1: Vector3
  readonly e2: Vector3
  readonly edge: readonly { readonly at: number; readonly far: number }[]
  /** Extra room where the resting pose needs it. */
  readonly room: { at: number; far: number }
  readonly body: { readonly out: Vector3; readonly up: Vector3; readonly forward: Vector3 }
})
type Own = { readonly limit: JointLimit; readonly pre: Quaternion; readonly rest: Quaternion; readonly place: Vector3; readonly axis: Vector3; readonly step: Vector3; readonly shape?: Shape }
interface Joint { readonly node: number; readonly name: string; readonly shape: Shape }

const wrap = (x: number): number => x - 2 * PI * Math.round(x / (2 * PI))
const about = (axis: Vector3, angle: number): Quaternion => new Quaternion().setFromAxisAngle(axis, angle)
const between = (a: Vector3, b: Vector3): Quaternion => new Quaternion().setFromUnitVectors(a, b)
const range = (from: number, to: number, name: string, low: string, high: string): Range => ({ lo: rad(from), hi: rad(to), name, low, high })
const twistAbout = (q: Quaternion, axis: Vector3): number => wrap(2 * Math.atan2(q.x * axis.x + q.y * axis.y + q.z * axis.z, q.w))

/**
 * An angle kept in its range. Round the back there is a place where both ends are equally far; jumping
 * from one end to the other there would make a drag flicker, so the last stretch leads over smoothly.
 */
function hold(x: number, r: { lo: number; hi: number }): number {
  const middle = (r.lo + r.hi) / 2
  const v = middle + wrap(x - middle)
  const over = v > r.hi ? v - r.hi : r.lo - v
  if (over <= 0) return v
  const gap = 2 * PI - (r.hi - r.lo)
  const end = v > r.hi ? r.hi : r.lo
  const back = Math.max(0, (over / gap - 0.35) / 0.15)
  return end + (middle - end) * Math.min(1, back)
}
const past = (x: number, r: { lo: number; hi: number }): number => {
  const v = (r.lo + r.hi) / 2 + wrap(x - (r.lo + r.hi) / 2)
  return v > r.hi ? v - r.hi : v < r.lo ? v - r.lo : 0
}
const widen = (r: Range, x: number): void => {
  const v = (r.lo + r.hi) / 2 + wrap(x - (r.lo + r.hi) / 2)
  r.lo = Math.min(r.lo, v - 1e-4)
  r.hi = Math.max(r.hi, v + 1e-4)
}

interface Read { bend: number; side: number; twist: number }
type Box = Extract<Shape, { kind: 'box' }>
type Ring = Extract<Shape, { kind: 'ring' }>

function readBox(s: Box, turn: Quaternion): Read {
  const e = s.inner ? turn.clone().invert() : turn
  const d = s.along.clone().applyQuaternion(e)
  const side = Math.asin(MathUtils.clamp(d.dot(s.axis), -1, 1))
  const bend = Math.atan2(d.dot(s.toward), d.dot(s.along))
  const twist = twistAbout(boxTurn({ ...s, inner: false }, { bend, side, twist: 0 }).invert().multiply(e), s.along)
  return s.inner ? { bend: -bend, side: -side, twist: -twist } : { bend, side, twist }
}
function boxTurn(s: Pick<Box, 'axis' | 'along' | 'toward' | 'inner'>, r: Read): Quaternion {
  const m = s.inner ? -1 : 1
  // Towards the axis is a turn about -toward, because toward = axis x along.
  const q = about(s.axis, r.bend * m).multiply(about(s.toward, -r.side * m)).multiply(about(s.along, r.twist * m))
  return s.inner ? q.invert() : q
}
/** How far it may point in this direction round the middle of its range. */
function edgeAt(s: Ring, at: number): number {
  const n = s.edge.length
  let k = s.edge.findIndex((p) => p.at > at)
  if (k < 0) k = 0
  const [a, b] = [s.edge[(k + n - 1) % n]!, s.edge[k]!]
  const span = wrap(b.at - a.at - PI) + PI
  const t = MathUtils.clamp((wrap(at - a.at - PI) + PI) / span, 0, 1)
  return a.far + (b.far - a.far) * t * t * (3 - 2 * t) + s.room.far * Math.max(0, Math.cos(at - s.room.at)) ** 2
}
function readRing(s: Ring, turn: Quaternion): { at: number; far: number; twist: number; d: Vector3 } {
  const d = s.along.clone().applyQuaternion(turn).normalize()
  const [x, y] = [d.dot(s.e1), d.dot(s.e2)]
  return { d, at: Math.atan2(y, x), far: Math.atan2(Math.hypot(x, y), d.dot(s.along)), twist: twistAbout(between(s.along, d).invert().multiply(turn), s.along) }
}
const ringPoint = (s: Ring, at: number, far: number): Vector3 => s.along.clone().multiplyScalar(Math.cos(far)).addScaledVector(s.e1, Math.cos(at) * Math.sin(far)).addScaledVector(s.e2, Math.sin(at) * Math.sin(far))

/** The nearest allowed turn, or undefined when it is allowed already. */
function keepIn(s: Shape, turn: Quaternion): Quaternion | undefined {
  if (s.kind === 'box') {
    const r = readBox(s, turn)
    if (Math.abs(past(r.bend, s.bend)) < EXACT && Math.abs(past(r.twist, s.twist)) < EXACT && r.side < s.side.hi + EXACT && r.side > s.side.lo - EXACT) return undefined
    // Pointing straight along the axis, there is no telling bending from twisting; both go to their middle on the way there.
    const start = Math.max(rad(60), s.side.hi + 0.05, -s.side.lo + 0.05)
    const k = 1 - MathUtils.clamp((Math.abs(r.side) - start) / (PI / 2 - start), 0, 1)
    const [b, t] = [(s.bend.lo + s.bend.hi) / 2, (s.twist.lo + s.twist.hi) / 2]
    return boxTurn(s, { bend: b + (hold(r.bend, s.bend) - b) * k, side: MathUtils.clamp(r.side, s.side.lo, s.side.hi), twist: t + (hold(r.twist, s.twist) - t) * k })
  }
  const r = readRing(s, turn)
  const edge = edgeAt(s, r.at)
  if (r.far < edge + EXACT && Math.abs(past(r.twist, s.twist)) < EXACT) return undefined
  // Exactly behind there is no nearest side, so on the way there it goes back to the middle.
  const k = r.far <= edge ? 1 : 1 - MathUtils.clamp(((r.far - edge) / (PI - edge) - 0.5) / 0.5, 0, 1)
  const middle = (s.twist.lo + s.twist.hi) / 2
  const to = ringPoint(s, r.at, Math.min(r.far, edge) * k)
  return between(s.along, to).multiply(about(s.along, middle + (hold(r.twist, s.twist) - middle) * k))
}

/** Moves a joint's own turn to the nearest allowed one. Says whether it was outside. */
function holdTurn(s: Shape, q: Quaternion): boolean {
  const to = keepIn(s, turnOf(s, q))
  if (!to) return false
  q.copy(s.pre).invert().multiply(to).multiply(s.post.clone().invert()).normalize()
  return true
}

/** Which way it is too far, and by how much. */
function worst(s: Shape, turn: Quaternion): { says: string; by: number; limit: number } | undefined {
  const all: { says: string; by: number; limit: number }[] = []
  const add = (r: Range, over: number): void => { if (over) all.push({ says: over > 0 ? r.high : r.low, by: Math.abs(over), limit: over > 0 ? r.hi : r.lo }) }
  if (s.kind === 'box') {
    const r = readBox(s, turn)
    add(s.bend, past(r.bend, s.bend))
    add(s.side, r.side > s.side.hi ? r.side - s.side.hi : Math.min(0, r.side - s.side.lo))
    // Near the axis these two only trade places.
    if (Math.abs(r.side) < rad(80)) add(s.twist, past(r.twist, s.twist))
  } else {
    const r = readRing(s, turn)
    const edge = edgeAt(s, r.at)
    if (r.far > edge) {
      const go = r.d.clone().sub(ringPoint(s, r.at, edge))
      const { out, up, forward } = s.body
      const ways: [string, number][] = [['out', go.dot(out)], ['across the body', -go.dot(out)], ['up', go.dot(up)], ['down', -go.dot(up)], ['forward', go.dot(forward)], ['back', -go.dot(forward)]]
      all.push({ says: `goes too far ${ways.sort((a, b) => b[1] - a[1])[0]![0]}`, by: r.far - edge, limit: edge })
    }
    if (r.far < rad(165)) add(s.twist, past(r.twist, s.twist))
  }
  return all.sort((a, b) => b.by - a.by)[0]
}

export interface LimitOptions {
  /** What the person changed, by the key of the bone. */
  readonly own?: Readonly<Record<string, JointLimit>>
  /** Off gives every joint full freedom. */
  readonly on?: boolean
  /** Centimetres in one unit of the scene. */
  readonly unit?: number
  /** The skin shows how the body was built (FBX). */
  readonly skinInScene?: boolean
}

export class Limits {
  readonly on: boolean
  private readonly natural = new Map<number, Joint>()
  private readonly own = new Map<number, Own>()
  private readonly rest: Rest
  private readonly unit: number

  constructor(private readonly rig: Rig, o: LimitOptions = {}) {
    this.on = o.on ?? true
    this.unit = o.unit ?? 100
    this.rest = findRest(rig, o.skinInScene === true).rest
    this.measureBody()
    for (const [key, limit] of Object.entries(o.own ?? {})) {
      const i = rig.byKey.get(key)
      if (i !== undefined) this.own.set(i, this.make(i, limit))
    }
  }

  // ---------- using them ----------

  /**
   * Moves a bone's own turn and place to the nearest allowed ones. Says whether they were outside.
   * Steady: doing it twice is the same as once, and a small change of the input is a small change of the result.
   */
  clamp(node: number, q: Quaternion, p: Vector3): boolean {
    if (!this.on) return false
    const own = this.own.get(node)
    if (own) return this.clampOwn(own, q, p)
    const shape = this.shapeOf(node)
    return shape !== undefined && holdTurn(shape, q)
  }
  /**
   * What holds a joint while it swings in its angle or its place. Unlike `clamp` it goes by the joint alone and
   * not by how the model stands at the moment, so a file gets the same swing as the window. That is why bones
   * of the spine count one by one here.
   */
  readonly swings: Clamp = (node, kind) => {
    const own = this.own.get(node)
    if (!this.on || own?.limit.kind === 'free') return undefined
    if (own) return kind === 'turn' ? (q) => this.holdOwnTurn(own, q) : (_, p) => this.holdOwnPlace(own, p)
    const shape = kind === 'turn' ? this.natural.get(node)?.shape : undefined
    return shape && ((q) => holdTurn(shape, q))
  }
  /** The room a joint has now. Spine bones share theirs, and so do neck and head. */
  private shapeOf(node: number): Shape | undefined {
    const own = this.own.get(node)
    if (own) return own.shape
    const s = this.natural.get(node)?.shape
    if (s?.kind !== 'box' || !s.shares) return s
    const { below, total, least } = s.shares
    const used = below.flatMap((i) => { const b = this.natural.get(i)!.shape; return b.kind === 'box' ? [readBox(b, turnOf(b, this.rig.nodes[i]!.object.quaternion))] : [] })
    const left = (w: Way): Range => {
      const gone = used.reduce((n, r) => n + r[w], 0)
      return { ...s[w], lo: Math.min(least[w][0], Math.max(s[w].lo, total[w][0] - gone)), hi: Math.max(least[w][1], Math.min(s[w].hi, total[w][1] - gone)) }
    }
    return { ...s, bend: left('bend'), side: left('side'), twist: left('twist') }
  }
  private clampOwn(own: Own, q: Quaternion, p: Vector3): boolean {
    const moved = this.holdOwnPlace(own, p)
    return this.holdOwnTurn(own, q) || moved
  }
  private holdOwnPlace({ limit, place, step }: Own, p: Vector3): boolean {
    if (limit.kind === 'free') return false
    const at = limit.kind === 'slider' ? place.clone().addScaledVector(step, MathUtils.clamp(along(p, place, step), limit.from, limit.to)) : place
    if (p.distanceTo(at) <= EXACT * step.length() * 100) return false
    p.copy(at)
    return true
  }
  private holdOwnTurn({ limit, shape, pre, rest, axis }: Own, q: Quaternion): boolean {
    if (limit.kind === 'free') return false
    if (shape) return holdTurn(shape, q)
    if (limit.kind === 'hinge') {
      const turn = pre.clone().multiply(q).multiply(rest.clone().invert()).multiply(pre.clone().invert())
      const r = { lo: rad(limit.from), hi: rad(limit.to) }
      const now = twistAbout(turn, axis)
      // Tipped right over there is no telling how far it has turned, so on the way there it goes to the middle.
      const sure = Math.min(1, Math.hypot(turn.x * axis.x + turn.y * axis.y + turn.z * axis.z, turn.w) / 0.3)
      const middle = (r.lo + r.hi) / 2
      const kept = r.hi - r.lo >= 2 * PI - EXACT ? wrap(now) * sure : middle + (hold(now, r) - middle) * sure
      const wanted = about(axis, kept)
      if (2 * Math.acos(Math.min(1, Math.abs(wanted.dot(turn)))) <= EXACT * 10) return false
      q.copy(pre).invert().multiply(wanted).multiply(pre).multiply(rest).normalize()
      return true
    }
    if (2 * Math.acos(Math.min(1, Math.abs(q.dot(rest)))) <= EXACT * 10) return false
    q.copy(rest)
    return true
  }

  /** Does the same to bones of the model as it is posed now, from the body outwards. Says which had to give way, and why. */
  settle(nodes: readonly number[]): Stop[] {
    const out: Stop[] = []
    for (const i of [...nodes].sort((a, b) => this.rig.nodes[a]!.depth - this.rig.nodes[b]!.depth)) {
      const o = this.rig.nodes[i]!.object
      const was = this.tooFar(i)
      if (!this.clamp(i, o.quaternion, o.position)) continue
      o.updateMatrixWorld(true)
      if (was) out.push(was)
    }
    return out
  }

  /**
   * Like `reach`, but with joints that keep to their limits. When one gives way the others try again, so a
   * hand still gets there if there is any natural way. Otherwise it stops short.
   */
  reach(limb: Limb, at: Vector3, angle?: Quaternion): { reached: boolean; stops: Stop[] } {
    const bones = [limb.upper, limb.middle, limb.end]
    const turns = (): Quaternion[] => bones.map((i) => this.rig.nodes[i]!.object.quaternion.clone())
    const back = (q: readonly Quaternion[]): void => { bones.forEach((i, k) => this.rig.nodes[i]!.object.quaternion.copy(q[k]!)); this.rig.nodes[limb.upper]!.object.updateMatrixWorld(true) }
    const end = this.rig.nodes[limb.end]!.object
    const start = turns()
    let stops: Stop[] = []
    let near = true
    for (let k = 0; k < 16; k++) {
      near = reach(this.rig, limb, at, angle)
      stops = this.settle(bones)
      if (!stops.length) break
    }
    let reached = near && worldPos(end).distanceTo(at) < this.rig.height * 1e-3
    if (near && !reached) {
      // Swing the elbow or knee out of the way, as little as possible.
      const short = turns()
      back(start)
      reach(this.rig, limb, at, angle)
      const plain = turns()
      for (let k = 1; k <= 60 && !reached; k++) {
        back(plain)
        swivel(this.rig, limb, rad(k % 2 ? 3 * (k + 1) : -3 * k))
        reached = !this.tooFar(limb.upper) && !this.tooFar(limb.middle)
      }
      if (reached) stops = this.settle([limb.end])
      else back(short)
    }
    if (!reached && stops.length) {
      // Not there, then as near as it gets: on from the pose it was in, so it slides along its edge during a drag.
      // Only when another way round is clearly nearer it goes there.
      const far = (): number => worldPos(end).distanceTo(at)
      let [best, short] = [far(), turns()]
      back(start)
      reach(this.rig, limb, at, angle)
      const plain = turns()
      for (let k = 0; k < 12; k++) {
        back(plain)
        swivel(this.rig, limb, rad(30 * k))
        this.settle(bones)
        if (far() < best) [best, short] = [far(), turns()]
      }
      back(short)
      best = this.nearest(limb, at)
      short = turns()
      back(start)
      this.settle(bones)
      if (this.nearest(limb, at) > best + this.rig.height * 0.03) back(short)
      if (angle) setWorldRot(end, angle)
      this.settle([limb.end])
    }
    // A joint on the way that found another way round did not stop anything.
    return { reached, stops: reached ? stops.filter((s) => s.node === limb.end) : stops }
  }

  /** Moves the two upper joints bit by bit, always inside their limits, until the end is as near as it gets. Says how near. */
  private nearest(limb: Limb, at: Vector3): number {
    const [upper, middle, end] = [limb.upper, limb.middle, limb.end].map((i) => this.rig.nodes[i]!.object) as [Rig['root'], Rig['root'], Rig['root']]
    const far = (): number => worldPos(end).distanceTo(at)
    let best = far()
    for (let size = 0.4; size > 0.004;) {
      const was = best
      for (const [o, i] of [[upper, limb.upper], [middle, limb.middle]] as const) {
        const arm = worldPos(end).sub(worldPos(o))
        const pull = arm.clone().cross(at.clone().sub(worldPos(o)))
        for (const axis of [pull, arm, new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)]) for (const s of [size, -size]) {
          if (axis.lengthSq() < 1e-18) continue
          const q = o.quaternion.clone()
          turnInWorld(o, new Quaternion().setFromAxisAngle(axis.clone().normalize(), s))
          this.clamp(i, o.quaternion, o.position)
          o.updateMatrixWorld(true)
          const now = far()
          // Hardly nearer is no reason to move: that would only make it tremble.
          if (now < best - this.rig.height * 1e-5) best = now
          else { o.quaternion.copy(q); o.updateMatrixWorld(true) }
        }
      }
      if (was - best < this.rig.height * 1e-3) size /= 2
    }
    return best
  }

  /**
   * Swings the knee or elbow round while the hand or foot stays. Where that would turn the shoulder, hip or
   * elbow too far, it stops at the last good angle on the way. The wrist or ankle gives way instead.
   */
  swivel(limb: Limb, angle: number): Stop[] {
    const { nodes } = this.rig
    const all = [limb.upper, limb.middle, limb.end]
    const start = all.map((i) => nodes[i]!.object.quaternion.clone())
    const go = (t: number): Stop[] => {
      all.forEach((i, k) => nodes[i]!.object.quaternion.copy(start[k]!))
      nodes[limb.upper]!.object.updateMatrixWorld(true)
      swivel(this.rig, limb, angle * t)
      return this.on ? [limb.upper, limb.middle].flatMap((i) => this.tooFar(i) ?? []) : []
    }
    const stops = go(1)
    if (!this.on) return []
    if (stops.length) {
      const steps = Math.max(2, Math.ceil(Math.abs(angle) / rad(3)))
      let k = steps - 1
      while (k >= 0 && go(k / steps).length) k--
      if (k < 0) {
        // It was too far to begin with, so the limb finds its own way.
        go(0)
        const o = nodes[limb.end]!.object
        this.reach(limb, worldPos(o), worldRot(o))
        return stops
      }
      let [good, bad] = [k / steps, (k + 1) / steps]
      for (let n = 0; n < 12; n++) { const t = (good + bad) / 2; if (go(t).length) bad = t; else good = t }
      go(good)
    }
    return [...stops, ...this.settle([limb.end])]
  }
  /** The whole body as posed now. Hands and feet stay where they are if a natural arm or leg can reach that. */
  settleBody(limbs: readonly Limb[]): Stop[] {
    if (!this.on) return []
    const ends = limbs.map((limb) => { const o = this.rig.nodes[limb.end]!.object; return { limb, at: worldPos(o), angle: worldRot(o) } })
    const inLimbs = new Set(limbs.flatMap((l) => [l.upper, l.middle, l.end]))
    const out = this.settle(this.nodes.filter((i) => !inLimbs.has(i)))
    for (const { limb, at, angle } of ends) out.push(...this.reach(limb, at, angle).stops)
    return out
  }

  // ---------- reading them ----------

  /** Has this joint any limits? */
  has(node: number): boolean { return this.own.has(node) || this.natural.has(node) }
  /** Bones with limits, from the body outwards. */
  get nodes(): number[] { return [...new Set([...this.natural.keys(), ...this.own.keys()])].sort((a, b) => a - b) }
  ownOf(node: number): JointLimit | undefined { return this.own.get(node)?.limit }
  isNatural(node: number): boolean { return this.natural.has(node) }
  nameOf(node: number): string { return this.natural.get(node)?.name ?? this.rig.nodes[node]!.label }

  /** What is wrong with this joint as it is posed now, also when the limits are switched off. */
  tooFar(node: number, q: Quaternion = this.rig.nodes[node]!.object.quaternion, p: Vector3 = this.rig.nodes[node]!.object.position): Stop | undefined {
    const own = this.own.get(node)
    const joint = this.nameOf(node)
    const angle = (w: { says: string; by: number; limit: number }): Stop => ({ node, joint, says: w.says, by: deg(w.by), limit: deg(w.limit), unit: '°' })
    if (!own) {
      const shape = this.shapeOf(node)
      const w = shape && worst(shape, turnOf(shape, q))
      return w && w.by > EXACT ? angle(w) : undefined
    }
    const { limit, shape } = own
    if (limit.kind === 'free') return undefined
    if (shape) { const w = worst(shape, turnOf(shape, q)); if (w && w.by > EXACT) return angle(w) }
    if (limit.kind === 'hinge') {
      const r = { lo: rad(limit.from), hi: rad(limit.to) }
      const over = past(this.hingeAt(own, q), r)
      if (Math.abs(over) > EXACT && r.hi - r.lo < 2 * PI) return angle({ says: 'turns too far', by: Math.abs(over), limit: over > 0 ? r.hi : r.lo })
    }
    if (limit.kind === 'slider') {
      const at = along(p, own.place, own.step)
      if (at > limit.to + 1e-4 || at < limit.from - 1e-4) return { node, joint, says: 'slides too far', by: at > limit.to ? at - limit.to : limit.from - at, limit: at > limit.to ? limit.to : limit.from, unit: ' cm' }
    }
    const [a, b] = [q.clone(), p.clone()]
    const on = this.on
    if (!(on ? this.clamp(node, a, b) : this.clampOwn(own, a, b))) return undefined
    const off = deg(2 * Math.acos(Math.min(1, Math.abs(a.dot(q)))))
    if (off > 0.01) return { node, joint, says: limit.kind === 'hinge' ? 'turns another way than its hinge' : 'turns, but it is held', by: off, limit: 0, unit: '°' }
    return { node, joint, says: limit.kind === 'slider' ? 'leaves its track' : 'moves from its place', by: b.distanceTo(p) / own.step.length(), limit: 0, unit: ' cm' }
  }
  /**
   * Like `tooFar`, but only what is clearly wrong. Skeletons do not agree to the degree on what an elbow or
   * knee turns about, so bent ones may lie a little beside the plane we expect. That looks like an arm that
   * is turned, not like a broken one.
   */
  clearlyTooFar(node: number): Stop | undefined {
    const s = this.shapeOf(node)
    const stop = this.tooFar(node)
    if (!stop || stop.says !== 'bends sideways' || this.own.has(node) || s?.kind !== 'box') return stop
    const r = readBox(s, turnOf(s, this.rig.nodes[node]!.object.quaternion))
    const bent = Math.acos(MathUtils.clamp(Math.cos(r.bend) * Math.cos(r.side), -1, 1))
    const room = Math.asin(Math.sin(bent) * Math.sin(rad(50)))
    if (Math.abs(r.side) > room) return stop
    // Something else may be wrong with it all the same.
    const w = worst(s, boxTurn(s, { ...r, side: 0 }))
    return w && w.by > EXACT ? { ...stop, says: w.says, by: deg(w.by), limit: deg(w.limit) } : undefined
  }
  /**
   * For a change that counts on more frames than the one on screen: a turn that was fine stays inside, and
   * one that was too far already may stay as far, but not go further.
   */
  noWorse(node: number, before: Quaternion, after: Quaternion): Quaternion | undefined {
    const now = this.on ? this.tooFar(node, after) : undefined
    if (now?.unit !== '°') return undefined
    const was = this.tooFar(node, before)?.by ?? 0
    if (now.by <= was + 1e-3) return undefined
    const kept = after.clone()
    this.clamp(node, kept, this.rig.nodes[node]!.object.position.clone())
    return kept.slerp(after, was / now.by)
  }
  private hingeAt({ pre, rest, axis }: Own, q: Quaternion): number { return twistAbout(pre.clone().multiply(q).multiply(rest.clone().invert()).multiply(pre.clone().invert()), axis) }

  /** Where this joint is and how far it goes, in plain numbers. Without a turn and place, as the model stands now. */
  read(node: number, q: Quaternion = this.rig.nodes[node]!.object.quaternion, p: Vector3 = this.rig.nodes[node]!.object.position): Reading[] {
    const own = this.own.get(node)
    if (own?.limit.kind === 'hinge') {
      const { from, to } = own.limit
      const middle = rad((from + to) / 2)
      return [{ name: 'Turn', value: deg(middle + wrap(this.hingeAt(own, q) - middle)), from, to, unit: '°', typed: true }]
    }
    if (own?.limit.kind === 'slider') return [{ name: 'Slide', value: along(p, own.place, own.step), from: own.limit.from, to: own.limit.to, unit: ' cm', typed: true }]
    const shape = this.shapeOf(node)
    if (!shape) return []
    const line = (r: Range, value: number, typed = true): Reading => ({ name: r.name, value: deg((r.lo + r.hi) / 2 + wrap(value - (r.lo + r.hi) / 2)), from: deg(r.lo), to: deg(r.hi), unit: '°', typed })
    const turn = turnOf(shape, q)
    if (shape.kind === 'box') { const r = readBox(shape, turn); return [line(shape.bend, r.bend), line(shape.side, r.side), line(shape.twist, r.twist)] }
    const r = readRing(shape, turn)
    return [{ name: 'Tip', value: deg(r.far), from: 0, to: deg(edgeAt(shape, r.at)), unit: '°', typed: false }, line(shape.twist, r.twist)]
  }
  /** The turn and place with one of those numbers changed. It may be too far; `clamp` sees to that. */
  typed(node: number, name: string, value: number): { q: Quaternion; p: Vector3 } {
    const n = this.rig.nodes[node]!
    const [q, p] = [n.object.quaternion.clone(), n.object.position.clone()]
    const own = this.own.get(node)
    if (own?.limit.kind === 'hinge') return { q: own.pre.clone().invert().multiply(about(own.axis, rad(value))).multiply(own.pre).multiply(own.rest), p }
    if (own?.limit.kind === 'slider') return { q, p: own.place.clone().addScaledVector(own.step, value) }
    const shape = this.shapeOf(node)
    if (!shape) return { q, p }
    const turn = turnOf(shape, q)
    let to: Quaternion
    if (shape.kind === 'box') {
      const way = (['bend', 'side', 'twist'] as Way[]).find((w) => shape[w].name === name)
      if (!way) return { q, p }
      to = boxTurn(shape, { ...readBox(shape, turn), [way]: rad(value) })
    } else to = between(shape.along, readRing(shape, turn).d).multiply(about(shape.along, rad(value)))
    return { q: shape.pre.clone().invert().multiply(to).multiply(shape.post.clone().invert()).normalize(), p }
  }

  /** Turned about a direction, or moved along it, from the resting pose: for setting a hinge or slider from what is on screen. */
  along(node: number, kind: 'hinge' | 'slider', axis: Direction): number {
    const { quaternion: q, position: p } = this.rig.nodes[node]!.object
    const own = this.make(node, { kind, axis, from: 0, to: 0 })
    return kind === 'hinge' ? deg(this.hingeAt(own, q)) : along(p, own.place, own.step)
  }

  /** A hinge like the natural one, to start from when a person wants to change it. */
  hingeLike(node: number): Extract<JointLimit, { kind: 'hinge' }> {
    const shape = this.natural.get(node)?.shape
    if (shape?.kind !== 'box') return { kind: 'hinge', axis: [1, 0, 0], from: -180, to: 180 }
    const { leftward: l, forward: f } = this.rig
    const now = readBox(shape, turnOf(shape, this.rig.nodes[node]!.rest.q)).bend
    const round = (x: number): number => Math.round(x * 1000) / 1000 + 0
    return { kind: 'hinge', axis: [round(shape.axis.dot(l)), round(shape.axis.y), round(shape.axis.dot(f))], from: Math.round(deg(shape.bend.lo - now)), to: Math.round(deg(shape.bend.hi - now)) }
  }

  /** The room a joint has, drawn around it as it is posed now. */
  outline(node: number, size: number): Outline | undefined {
    const n = this.rig.nodes[node]!
    const own = this.own.get(node)
    if (own?.limit.kind === 'free' || own?.limit.kind === 'fixed') return undefined
    const parent = n.object.parent ? worldRot(n.object.parent) : new Quaternion()
    const centre = worldPos(n.object)
    const over = this.tooFar(node) !== undefined
    const close = (r: Reading): boolean => r.to - r.from < 359.9 && (r.value > r.to - 0.6 || r.value < r.from + 0.6)
    const read = this.read(node)
    if (own?.limit.kind === 'slider') {
      const spot = (cm: number): Vector3 => { const v = own.place.clone().addScaledVector(own.step, cm); return n.object.parent ? n.object.parent.localToWorld(v) : v }
      const r = read[0]!
      return { kind: 'line', points: [spot(r.from), spot(r.to)], now: spot(MathUtils.clamp(r.value, r.from, r.to)), stopped: over || r.value > r.to - 0.05 || r.value < r.from + 0.05 }
    }
    const shape = this.shapeOf(node)
    const pre = own && !shape ? own.pre : shape!.pre
    const show = (v: Vector3): Vector3 => v.clone().applyQuaternion(pre.clone().invert()).applyQuaternion(parent).normalize().multiplyScalar(size).add(centre)
    if (own?.limit.kind === 'hinge') {
      // The piece itself swings round the axis; a wheel shows any direction across it.
      const line = this.pieceOf(node)
      const flat = line.clone().projectOnPlane(own.axis)
      if (flat.length() < 0.2) flat.copy(Math.abs(own.axis.y) < 0.9 ? new Vector3(0, 1, 0) : this.rig.forward).projectOnPlane(own.axis)
      flat.normalize()
      const { from, to } = own.limit
      const steps = Math.max(2, Math.ceil(Math.min(360, to - from) / 6))
      const at = (x: number): Vector3 => show(flat.clone().applyQuaternion(about(own.axis, rad(x))))
      return { kind: 'arc', points: Array.from({ length: steps + 1 }, (_, k) => at(from + (Math.min(360, to - from) * k) / steps)), now: at(read[0]!.value), stopped: over || close(read[0]!) }
    }
    const s = shape!
    const turn = turnOf(s, n.object.quaternion)
    if (s.kind === 'ring') {
      const r = readRing(s, turn)
      return { kind: 'cone', points: Array.from({ length: 49 }, (_, k) => { const at = -PI + (2 * PI * k) / 48; return show(ringPoint(s, at, edgeAt(s, at))) }), now: show(r.d), stopped: over || r.far > edgeAt(s, r.at) - 0.01 || close(read[1]!) }
    }
    const r = readBox(s, turn)
    const point = (bend: number, side: number): Vector3 => show(s.along.clone().applyQuaternion(boxTurn({ ...s, inner: false }, { bend, side, twist: 0 })))
    // With the twist inside, the range turns along with it.
    const seen = s.inner ? (v: Vector3): Vector3 => v.sub(centre).applyQuaternion(parent.clone().invert()).applyQuaternion(s.pre).applyQuaternion(about(s.along, r.twist)).applyQuaternion(s.pre.clone().invert()).applyQuaternion(parent).add(centre) : (v: Vector3): Vector3 => v
    const line = (a: [number, number], b: [number, number]): Vector3[] => { const m = Math.max(2, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / 0.1)); return Array.from({ length: m }, (_, k) => seen(point(a[0] + ((b[0] - a[0]) * k) / m, a[1] + ((b[1] - a[1]) * k) / m))) }
    const stopped = over || read.some(close)
    const now = seen(point(r.bend, r.side))
    if (s.side.hi - s.side.lo < rad(24)) return { kind: 'arc', points: [...line([s.bend.lo, r.side], [s.bend.hi, r.side]), seen(point(s.bend.hi, r.side))], now, stopped }
    const [[a, b], [c, d]] = [[s.bend.lo, s.bend.hi], [s.side.lo, s.side.hi]]
    return { kind: 'cone', points: [...line([a, c], [b, c]), ...line([b, c], [b, d]), ...line([b, d], [a, d]), ...line([a, d], [a, c]), seen(point(a, c))], now, stopped }
  }

  // ---------- making them ----------

  /** Where the piece that hangs on this joint points, as the model was built. */
  private pieceOf(i: number): Vector3 {
    const from = this.rig.nodes[i]!.restWorldP
    const child = this.rig.nodes.find((n) => n.parent === i && n.restWorldP.distanceTo(from) > this.rig.height * 1e-4)
    return child ? child.restWorldP.clone().sub(from).normalize() : new Vector3(0, 1, 0)
  }
  private make(i: number, limit: JointLimit): Own {
    const { nodes, leftward, forward } = this.rig
    const n = nodes[i]!
    const pre = n.restWorldQ.clone().multiply(n.rest.q.clone().invert())
    const way = 'axis' in limit ? limit.axis : ([0, 1, 0] as const)
    const axis = leftward.clone().multiplyScalar(way[0]).addScaledVector(forward, way[2])
    axis.y += way[1]
    axis.normalize()
    const size = n.object.parent ? n.object.parent.getWorldScale(new Vector3()).x : 1
    const base = { limit, pre, axis, rest: n.rest.q, place: n.rest.p, step: axis.clone().applyQuaternion(pre.clone().invert()).divideScalar(this.unit * (size || 1)) }
    if (limit.kind !== 'ball') return base
    const piece = this.pieceOf(i)
    const e1 = piece.clone().cross(Math.abs(piece.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)).normalize()
    const far = rad(Math.min(MAX_TIP, limit.tip))
    return { ...base, shape: {
      kind: 'ring', pre, post: n.rest.q.clone().invert().multiply(pre.clone().invert()), along: piece, e1, e2: piece.clone().cross(e1), edge: [0, 1, 2].map((k) => ({ at: (k - 1) * 2, far })), room: { at: 0, far: 0 },
      twist: range(-limit.twist, limit.twist, 'Twist', 'twists too far', 'twists too far'), body: { out: leftward, up: new Vector3(0, 1, 0), forward },
    } }
  }

  /** Works out the joints of a body from how it was built. */
  private measureBody(): void {
    const { rig, rest } = this
    const { human } = rig
    const axes = facing(rig, rest)
    const [left, up, ahead] = axes ? [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map((v) => v.applyQuaternion(axes)) as [Vector3, Vector3, Vector3] : [rig.leftward, new Vector3(0, 1, 0), rig.forward]
    const place = (slot: HumanSlot): Vector3 | undefined => { const i = human.get(slot); return i === undefined ? undefined : rest.p[i] }
    const line = (a: HumanSlot, b: HumanSlot): Vector3 | undefined => { const [x, y] = [place(a), place(b)]; return x && y && x.distanceTo(y) > rig.height * 1e-5 ? y.clone().sub(x).normalize() : undefined }

    /** `zero` is the turn from the resting pose to where the joint counts as straight. */
    const frame = (i: number, zero: Quaternion): { pre: Quaternion; post: Quaternion } => {
      const n = rig.nodes[i]!
      // How the piece above stood in the resting pose; plain nodes between two bones do not turn.
      const loaded = n.restWorldQ.clone().multiply(n.rest.q.clone().invert())
      const pre = n.parent < 0 ? loaded : rest.q[n.parent]!.clone().multiply(rig.nodes[n.parent]!.restWorldQ.clone().invert()).multiply(loaded)
      return { pre, post: rest.q[i]!.clone().invert().multiply(zero.clone().invert()) }
    }
    const allowed = (i: number): Quaternion[] => {
      const { pre } = frame(i, new Quaternion())
      return [pre.clone().invert().multiply(rest.q[i]!), rig.nodes[i]!.rest.q]
    }
    const box = (i: number, name: string, along: Vector3, toward: Vector3, [bend, side, twist]: [Range, Range, Range], zero = new Quaternion(), inner = false): void => {
      const t = toward.clone().projectOnPlane(along).normalize()
      const shape: Shape = { kind: 'box', ...frame(i, zero), along, toward: t, axis: along.clone().cross(t), bend, side, twist, inner }
      for (const q of allowed(i)) {
        const r = readBox(shape, turnOf(shape, q))
        widen(bend, r.bend); widen(side, r.side); widen(twist, r.twist)
      }
      this.natural.set(i, { node: i, name, shape })
    }
    const ring = (i: number, name: string, middle: Vector3, points: readonly Vector3[], twist: Range, zero: Quaternion, body: Ring['body']): void => {
      const e1 = body.up.clone().projectOnPlane(middle).normalize()
      const e2 = middle.clone().cross(e1)
      const edge = points.map((v) => { const d = v.clone().normalize(); return { at: Math.atan2(d.dot(e2), d.dot(e1)), far: d.angleTo(middle) } }).sort((a, b) => a.at - b.at)
      const shape: Ring & Shape = { kind: 'ring', ...frame(i, zero), along: middle, e1, e2, edge, room: { at: 0, far: 0 }, twist, body }
      for (const q of allowed(i)) {
        const r = readRing(shape, turnOf(shape, q))
        widen(twist, r.twist)
        const over = r.far - edgeAt(shape, r.at)
        if (over > -1e-4) Object.assign(shape.room, { at: r.at, far: Math.min(PI - rad(20) - r.far, 0) + over + shape.room.far + 1e-4 })
      }
      this.natural.set(i, { node: i, name, shape })
    }
    const both = (n: number, name: string, says: string): Range => range(-n, n, name, says, says)
    /** Bones that bend together. Each may do a good part of the whole, but not all of them at once. */
    const trunk = (bones: readonly { i: number; name: string; part: number }[], [forward, back, side, turn]: readonly [number, number, number, number]): void => bones.forEach(({ i, name, part }, k) => {
      const total = { bend: [rad(-back), rad(forward)], side: [rad(-side), rad(side)], twist: [rad(-turn), rad(turn)] } as const
      box(i, name, up, ahead, [range(-back * part, forward * part, 'Forward', 'leans too far back', 'leans too far forward'), both(side * part, 'Side', 'leans too far to the side'), both(turn * part, 'Turn', 'turns too far')])
      const shape = this.natural.get(i)!.shape as Box
      const rests = allowed(i).map((q) => readBox(shape, turnOf(shape, q)))
      const least = (w: Way): [number, number] => [Math.min(0, ...rests.map((r) => r[w])) - 1e-4, Math.max(0, ...rests.map((r) => r[w])) + 1e-4]
      if (k) this.natural.set(i, { node: i, name, shape: { ...shape, shares: { below: bones.slice(0, k).map((b) => b.i), total, least: { bend: least('bend'), side: least('side'), twist: least('twist') } } } })
    })

    const spine: number[] = []
    for (let k = 1; human.has(`center:spine${k}`); k++) spine.push(human.get(`center:spine${k}`)!)
    trunk(spine.map((i, k) => ({ i, name: spine.length > 1 ? `Spine ${k + 1}` : 'Spine', part: Math.min(1, 1.5 / spine.length) })), SPINE)
    const [neck, head] = [human.get('center:neck'), human.get('center:head')]
    trunk([...(neck === undefined ? [] : [{ i: neck, name: 'Neck', part: head === undefined ? 1 : 0.5 }]), ...(head === undefined ? [] : [{ i: head, name: 'Head', part: neck === undefined ? 1 : 0.8 }])], NECK)

    for (const side of ['left', 'right'] as const) {
      const s = side === 'left' ? 1 : -1
      const Side = side === 'left' ? 'Left' : 'Right'
      const out = left.clone().multiplyScalar(s)
      const body = { out, up, forward: ahead }
      const go = ([o, u, f]: Direction): Vector3 => out.clone().multiplyScalar(o).addScaledVector(up, u).addScaledVector(ahead, f).normalize()
      const node = (part: string): number | undefined => human.get(`${side}:${part}` as HumanSlot)
      const [collar, upperArm, lowerArm, hand] = ['shoulder', 'upperArm', 'lowerArm', 'hand'].map(node)
      const [upperLeg, lowerLeg, foot, toes] = ['upperLeg', 'lowerLeg', 'foot', 'toes'].map(node)
      const down = up.clone().negate()

      const blade = line(`${side}:shoulder`, `${side}:upperArm`)
      if (collar !== undefined && blade && Math.abs(blade.dot(up)) < 0.9) box(collar, `${Side} shoulder blade`, blade, up, [range(-20, 45, 'Up', 'goes too far down', 'goes too far up'), both(45, 'Forward', 'goes too far forward or back'), both(40, 'Twist', 'twists too far')])

      const arm = line(`${side}:upperArm`, `${side}:lowerArm`)
      if (upperArm !== undefined && arm) {
        const middle = go(ARM.middle)
        ring(upperArm, `${Side} shoulder`, middle, ARM.edge.map(go), range(-ARM.twist, ARM.twist, 'Twist', 'twists too far', 'twists too far'),
          about(middle, rad(ARM.neutral * s)).multiply(between(down, middle)).multiply(between(arm, down)), body)
      }
      const thigh = line(`${side}:upperLeg`, `${side}:lowerLeg`)
      if (upperLeg !== undefined && thigh) {
        const middle = go(LEG.middle)
        ring(upperLeg, `${Side} hip`, middle, LEG.edge.map(go), range(-LEG.twist, LEG.twist, 'Twist', 'twists too far', 'twists too far'),
          about(middle, rad(LEG.neutral * s)).multiply(between(down, middle)).multiply(between(thigh, down)), body)
      }

      /** Which way an elbow or knee closes. The model itself says so when it was built clearly bent. */
      const closes = (upper: Vector3, lower: Vector3, usual: Vector3, else_: Vector3): Vector3 => {
        const t = usual.clone().projectOnPlane(upper)
        if (t.length() < 0.2) t.copy(else_).projectOnPlane(upper)
        t.normalize()
        const built = lower.clone().projectOnPlane(upper)
        const angle = deg(upper.angleTo(lower))
        if (built.length() < 1e-6) return t
        built.normalize()
        if (angle > 15) return built
        return built.dot(t) > 0 ? t.lerp(built, MathUtils.smoothstep(angle, 5, 15)).normalize() : t
      }
      const forearm = line(`${side}:lowerArm`, `${side}:hand`)
      let palmWay = s > 0 ? down : up
      if (lowerArm !== undefined && arm && forearm) {
        const toward = closes(arm, forearm, ahead, up)
        palmWay = arm.clone().cross(toward).multiplyScalar(s)
        box(lowerArm, `${Side} elbow`, arm, toward, [range(0, 155, 'Bend', 'bends backwards', 'bends too far'), both(10, 'Side', 'bends sideways'), both(95, 'Twist', 'twists too far')], between(forearm, arm))
      }
      const shin = line(`${side}:lowerLeg`, `${side}:foot`)
      if (lowerLeg !== undefined && thigh && shin) {
        const toward = closes(thigh, shin, ahead.clone().negate(), down)
        box(lowerLeg, `${Side} knee`, thigh, toward, [range(0, 160, 'Bend', 'bends backwards', 'bends too far'), both(12, 'Side', 'bends sideways'), both(25, 'Twist', 'twists too far')], between(shin, thigh))
      }

      if (hand !== undefined && forearm) {
        const knuckles = (['middle1', 'index1', 'ring1'] as const).map((f) => line(`${side}:hand`, `${side}:${f}`)).find((v) => v)
        const across = line(`${side}:little1`, `${side}:index1`) ?? line(`${side}:ring1`, `${side}:index1`)
        const zero = between(knuckles ?? forearm, forearm)
        const palm = knuckles && across ? knuckles.clone().cross(across).multiplyScalar(s).applyQuaternion(zero).projectOnPlane(forearm).normalize() : undefined
        const usual = palmWay.clone().projectOnPlane(forearm).normalize()
        const toward = palm && palm.length() > 0.5 ? palm : usual
        // A hand built palm down or palm forward has turned its forearm by that much already.
        const built = MathUtils.clamp(Math.atan2(usual.clone().cross(toward).dot(forearm), usual.dot(toward)), -rad(60), rad(60))
        // Turning the palm up goes a little further than turning it down.
        const twist = range(s > 0 ? -110 : -85, s > 0 ? 85 : 110, 'Twist', 'twists too far', 'twists too far')
        twist.lo -= built; twist.hi -= built
        const [thumb, little] = [35, 50]
        box(hand, `${Side} wrist`, forearm, toward, [range(-80, 85, 'Bend', 'bends too far back', 'bends too far down'), range(s > 0 ? -thumb : -little, s > 0 ? little : thumb, 'Side', 'bends too far to the side', 'bends too far to the side'), twist], zero, true)
      }
      const toe = line(`${side}:foot`, `${side}:toes`)?.projectOnPlane(up)
      const sole = toe && toe.length() > 0.2 ? toe.normalize() : ahead
      if (foot !== undefined) box(foot, `${Side} ankle`, sole, up, [range(-65, 50, 'Up', 'points too far down', 'bends too far up'), both(35, 'Turn', 'turns too far'), both(40, 'Tilt', 'tilts too far')])
      if (toes !== undefined) box(toes, `${Side} toes`, sole, up, [range(-50, 80, 'Up', 'bend too far down', 'bend too far up'), both(20, 'Side', 'bend sideways'), both(20, 'Twist', 'twist too far')])

      for (const [finger, joints] of hinges(rig, side)) for (const j of joints) {
        const world = (v: Vector3): Vector3 => v.clone().applyQuaternion(rest.q[j.node]!)
        const f = FINGERS.indexOf(finger)
        const [close, open, lean, turn] = (f === 0 ? THUMB : FINGER)[j.k]!
        // A hand built with its fingers curled can still open them all the way.
        const curl = Math.max(0, builtCurl(rig, side, finger, j.k))
        const names = ['knuckle', 'middle joint', 'tip'] as const
        box(j.node, `${Side} ${finger} ${names[j.k]}`, world(j.dir), world(j.toward), [range(-open - deg(curl), close, 'Bend', 'bends too far back', 'closes too far'), both(lean, 'Side', 'bends sideways'), both(turn, 'Twist', 'twists too far')])
      }
    }
  }
}

const turnOf = (s: Shape, q: Quaternion): Quaternion => s.pre.clone().multiply(q).multiply(s.post)
const along = (p: Vector3, place: Vector3, step: Vector3): number => p.clone().sub(place).dot(step) / step.lengthSq()

// ---------- the numbers, in degrees ----------

/** Forward, back, to each side, turned. All spine bones share one, neck and head the other. */
const SPINE = [100, 60, 45, 60] as const
const NECK = [60, 70, 50, 90] as const
/** Closed, back, to the side, twist: knuckle, middle joint, tip. */
const FINGER = [[95, 35, 25, 40], [120, 20, 15, 35], [85, 30, 15, 25]] as const
const THUMB = [[60, 40, 45, 50], [80, 25, 25, 30], [95, 35, 25, 25]] as const
/**
 * Upper arm and upper leg point almost anywhere. The edge runs through directions that are just possible,
 * as [out, up, forward]; the middle is where such a limb is most at ease, and its twist counts from there.
 */
const ARM = {
  middle: [0.6, -0.35, 0.72] as Direction, twist: 100, neutral: 0,
  edge: [
    [0, -0.34, -0.94], // straight back 70
    [0.55, -0.1, -0.83], [0.6, 0.55, -0.58], // out and back
    [0.1, 0.94, -0.34], // up, and a little behind the head
    [-0.45, 0.85, 0.28], [-0.77, 0.1, 0.64], // across the chest 50
    [-0.66, -0.6, 0.45], [-0.35, -0.9, -0.25], // low across, and behind the back
  ] as readonly Direction[],
}
const LEG = {
  middle: [0.4, -0.65, 0.65] as Direction, twist: 65, neutral: -15,
  edge: [
    [0, -0.5, -0.87], // back 60
    [0.6, -0.4, -0.69], [0.95, 0, -0.3], // out and back
    [0.98, 0.17, 0], // out 100
    [0.85, 0.5, 0.2], [0.45, 0.85, 0.3],
    [0, 0.87, 0.5], // forward 150
    [-0.5, 0.45, 0.74], [-0.71, -0.2, 0.68], [-0.71, -0.71, 0], // in 45
    [-0.45, -0.68, -0.58],
  ] as readonly Direction[],
}
