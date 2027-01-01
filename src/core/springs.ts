// Springs belong to the character: an antenna is as stiff in one animation as in the next. This file says
// what a spring is and puts a finished swing on the model, or takes it out again. `swing.ts` works it out.
import { Matrix4, Quaternion, Vector3, type Object3D } from 'three'
import { turnInside } from './ik'
import type { Rig } from './rig'
import type { Channel } from './types'

export interface Spring {
  readonly id: string
  /** Key of the part that swings. */
  readonly node: string
  /** Its angle, or its place. */
  readonly kind: 'turn' | 'move'
  /** Swings per second. */
  readonly speed: number
  /** 0 stops without overshoot, 1 swings on for long. */
  readonly bounce: number
  /** 1 is what the physics gives. */
  readonly amount: number
  /** Everything that hangs from it swings too, each piece a little slower than the one before. */
  readonly chain: boolean
}

export const SPRING_RANGE = { speed: [0.1, 12], bounce: [0, 1], amount: [0, 3] } as const
export type SpringShape = Pick<Spring, 'kind' | 'speed' | 'bounce' | 'amount' | 'chain'>
export const PRESETS: Readonly<Record<string, SpringShape>> = {
  Turret: { kind: 'turn', speed: 2.2, bounce: 0.45, amount: 1, chain: false },
  Antenna: { kind: 'turn', speed: 3, bounce: 0.75, amount: 1, chain: true },
  Suspension: { kind: 'move', speed: 2.5, bounce: 0.35, amount: 1, chain: false },
  Tail: { kind: 'turn', speed: 1.4, bounce: 0.5, amount: 1, chain: true },
  Soft: { kind: 'turn', speed: 2.5, bounce: 0.2, amount: 1, chain: true },
}

/** The ready-made choice that suits a part, going by its name. */
export function presetFor(label: string): string {
  const n = label.toLowerCase()
  if (/antenna|aerial|whip|mast|wire/.test(n)) return 'Antenna'
  if (/tail|cable|hose|rope|chain|hair|scarf|ribbon|(^|[^a-z])ears?([^a-z]|$)/.test(n)) return 'Tail'
  if (/barrel|hull|chassis|body|suspension|wheel|hips|pelvis/.test(n)) return 'Suspension'
  if (/belly|breast|cheek|jelly|soft/.test(n)) return 'Soft'
  return 'Turret'
}

const within = (v: number, [a, b]: readonly [number, number]): number => Math.min(b, Math.max(a, v))
export const inRange = (s: Spring): Spring => ({ ...s, speed: within(s.speed, SPRING_RANGE.speed), bounce: within(s.bounce, SPRING_RANGE.bounce), amount: within(s.amount, SPRING_RANGE.amount) })

/** One part that swings: the part with the spring itself, or one that hangs from it. */
export interface Piece {
  readonly spring: Spring
  readonly node: number
  /** The piece it hangs from, when both swing by the same spring. */
  readonly parent: Piece | undefined
  /** How many pieces of this spring come before it. */
  readonly depth: number
  /** Every part above it. */
  readonly above: ReadonlySet<number>
  /** For every frame, how far it is from where the keys put it, as a turn or a distance in the scene. */
  readonly x: Float64Array
}

/** A finished swing, for one animation. Parts come before what hangs from them. */
export interface Motion {
  readonly pieces: readonly Piece[]
  /** Last frame. */
  readonly length: number
}

/** The frame a moment comes after, and how far it is on the way to the next. */
function moment(p: Piece, f: number): [number, number] {
  const last = p.x.length / 3 - 1
  const at = Math.min(last, Math.max(0, f))
  const k = Math.max(0, Math.min(last - 1, Math.floor(at)))
  return [k, at - k]
}
const off = (p: Piece, k: number): Vector3 => new Vector3().fromArray(p.x, k * 3)

export function fromTurn(v: Vector3, out = new Quaternion()): Quaternion {
  const angle = v.length()
  const k = angle < 1e-9 ? 0.5 : Math.sin(angle / 2) / angle
  return out.set(v.x * k, v.y * k, v.z * k, Math.cos(angle / 2))
}

const IDENTITY = new Matrix4()

function moveAt(p: Piece, f: number): Vector3 {
  const [k, t] = moment(p, f)
  return t ? off(p, k).lerp(off(p, k + 1), t) : off(p, k)
}
/** From one frame to the next it goes the short way, also for a part that was flung right round. */
function turnAt(p: Piece, f: number): Quaternion {
  const [k, t] = moment(p, f)
  return t ? fromTurn(off(p, k)).slerp(fromTurn(off(p, k + 1)), t) : fromTurn(off(p, k))
}

/** What a piece adds on top of the one it hangs from. */
const extraTurn = (p: Piece, f: number): Quaternion => {
  const q = turnAt(p, f)
  return p.parent ? q.multiply(turnAt(p.parent, f).invert()) : q
}
function extraMove(p: Piece, f: number, m: Matrix4): Vector3 {
  const v = moveAt(p, f)
  if (p.parent) v.sub(moveAt(p.parent, f))
  const inside = m.clone().invert()
  inside.setPosition(0, 0, 0)
  return v.applyMatrix4(inside)
}
const above = (o: Object3D): Matrix4 => o.parent?.matrixWorld ?? IDENTITY

/** Swings one piece. Everything above it must be in place already. */
export function applyPiece(rig: Rig, p: Piece, f: number): void {
  const o = rig.nodes[p.node]!.object
  if (p.spring.kind === 'move') o.position.add(extraMove(p, f, above(o)))
  else o.quaternion.premultiply(turnInside(above(o), extraTurn(p, f)))
  o.updateMatrixWorld(true)
}

/**
 * A value of a part as the keys have it: what the model shows, with the spring taken out. This is the
 * only way a shown pose becomes a key.
 */
export function withoutSpring(rig: Rig, motion: Motion | undefined, i: number, channel: Channel, f: number): number[] {
  const o = rig.nodes[i]!.object
  const p = motion?.pieces.find((x) => x.node === i && (x.spring.kind === 'turn' ? 'q' : 'p') === channel)
  if (channel === 'q') return (p ? turnInside(above(o), extraTurn(p, f)).invert().multiply(o.quaternion) : o.quaternion).toArray()
  if (channel === 'p') return (p ? o.position.clone().sub(extraMove(p, f, above(o))) : o.position).toArray()
  return o.scale.toArray()
}

/** The springs that count in an animation. */
export const activeSprings = (rig: Rig, springs: readonly Spring[], off: readonly string[] | undefined): Spring[] => {
  const seen = new Set<string>()
  return springs.filter((s) => {
    const own = `${s.node}|${s.kind}`
    if (off?.includes(s.id) || s.amount === 0 || !rig.byKey.has(s.node) || seen.has(own)) return false
    seen.add(own)
    return true
  })
}

/** What a game needs to swing the parts itself, for each part with a spring. `middle` and `spread` are its weight, in the part's own space. */
export function springNotes(rig: Rig, springs: readonly Spring[], bodies: readonly ({ readonly middle: Vector3; readonly spread: number } | undefined)[]): Map<number, object[]> {
  const out = new Map<number, object[]>()
  for (const { node, kind, speed, bounce, amount, chain } of springs) {
    const i = rig.byKey.get(node)
    if (i === undefined) continue
    const b = bodies[i]
    out.set(i, [...(out.get(i) ?? []), { kind, speed, bounce, amount, chain, ...(b ? { middle: b.middle.toArray(), spread: b.spread } : {}) }])
  }
  return out
}
/** Reads those notes back from an opened file. Whatever does not fit is left out. */
export function readNotes(rig: Rig): Spring[] {
  return rig.nodes.flatMap((n) => {
    const all = n.object.userData.nekoSprings as unknown
    delete n.object.userData.nekoSprings
    return Array.isArray(all) ? all.flatMap((x, k) => checkSpring({ ...(x as object), id: `spring-${n.key}-${k}`, node: n.key }) ?? []) : []
  })
}
/** A spring from a file, or undefined when it makes no sense. */
export function checkSpring(raw: unknown): Spring | undefined {
  const s = raw as Record<string, unknown> | null
  if (!s || typeof s !== 'object' || typeof s.node !== 'string' || (s.kind !== 'turn' && s.kind !== 'move')) return undefined
  const num = (v: unknown, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : or)
  return inRange({ id: typeof s.id === 'string' ? s.id : `spring-${s.node}-${s.kind}`, node: s.node, kind: s.kind, speed: num(s.speed, 2), bounce: num(s.bounce, 0.5), amount: num(s.amount, 1), chain: s.chain === true })
}
