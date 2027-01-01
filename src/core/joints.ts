// Finds joints that go further than they can in a finished animation, and puts them right.
import { Quaternion, Vector3 } from 'three'
import { sampleTrack } from './curve'
import { worldPos, worldRot } from './ik'
import type { Limits, Stop } from './limits'
import { rewrite } from './moves'
import { applyPose, readChannel, restValue } from './pose'
import type { Limb, Rig } from './rig'
import { trackId, type Channel, type Clip } from './types'

/** A joint that is clearly wrong for some frames, as far as it is on the worst of them. */
export interface Fault extends Stop { readonly from: number; readonly to: number; readonly worst: number }

/** Less than this may as well be how the skeleton was made. */
const CLEAR = { '°': 5, ' cm': 0.5 } as const
/** One frame alone cannot be seen. */
const FRAMES = 2

/** Joints that are clearly too far, for at least two frames in a row. */
export function findFaults(rig: Rig, clip: Clip, limits: Limits, limbs: readonly Limb[], from = 0, to = clip.length): Fault[] {
  const out: Fault[] = []
  const open = new Map<number, Fault>()
  const close = (node: number): void => {
    const f = open.get(node)
    if (f && f.to - f.from + 1 >= FRAMES) out.push(f)
    open.delete(node)
  }
  const { nodes } = limits
  for (let f = from; f <= to; f++) {
    applyPose(rig, clip, f, { limbs })
    for (const i of nodes) {
      const s = limits.clearlyTooFar(i)
      if (!s || s.by <= CLEAR[s.unit]) { close(i); continue }
      const now = open.get(i)
      open.set(i, !now ? { ...s, from: f, to: f, worst: f } : s.by > now.by ? { ...s, from: now.from, to: f, worst: f } : { ...now, to: f })
    }
  }
  for (const i of [...open.keys()]) close(i)
  return out.sort((a, b) => a.from - b.from || b.by - a.by)
}

/**
 * Brings the joints that are clearly too far back to where they can go, only between two frames. Hands and
 * feet stay where they were if a natural arm or leg can reach that.
 */
export function mendJoints(rig: Rig, clip: Clip, limits: Limits, limbs: readonly Limb[], from = 0, to = clip.length): { clip: Clip; fixed: Fault[]; left: Fault[] } {
  const found = findFaults(rig, clip, limits, limbs, from, to)
  if (!found.length) return { clip, fixed: [], left: [] }
  // A joint goes a little too far before it is clearly too far, so those frames belong to it and the change starts from nothing.
  const wrong = new Map<number, Set<number>>()
  const add = (f: number, node: number): void => { wrong.set(f, (wrong.get(f) ?? new Set()).add(node)) }
  for (const { node, from: a, to: b } of found) {
    for (let f = a; f <= b; f++) add(f, node)
    for (const [start, step] of [[a - 1, -1], [b + 1, 1]] as const) for (let f = start; f >= from && f <= to; f += step) {
      applyPose(rig, clip, f, { limbs })
      if (!limits.clearlyTooFar(node)) break
      add(f, node)
    }
  }

  const values = new Map<string, Map<number, readonly number[]>>()
  for (const [f, nodes] of wrong) {
    applyPose(rig, clip, f, { limbs })
    const held = limbs.filter((l) => nodes.has(l.upper) || nodes.has(l.middle)).map((limb) => {
      const o = rig.nodes[limb.end]!.object
      return { limb, at: worldPos(o), angle: worldRot(o) }
    })
    const before = new Map([...new Set([...nodes, ...held.flatMap(({ limb: l }) => [l.upper, l.middle, l.end])])].map((i) => [i, rig.nodes[i]!.object.quaternion.clone()]))
    limits.settle([...nodes])
    for (const { limb, at, angle } of held) limits.reach(limb, at, angle)
    const keep = (i: number, c: Channel): void => {
      const id = trackId(rig.nodes[i]!.key, c)
      values.set(id, (values.get(id) ?? new Map<number, readonly number[]>()).set(f, readChannel(rig, i, c)))
    }
    for (const [i, q] of before) if (q.angleTo(rig.nodes[i]!.object.quaternion) > 1e-5) keep(i, 'q')
    for (const i of nodes) if (limits.ownOf(i) && clip.tracks[trackId(rig.nodes[i]!.key, 'p')]) keep(i, 'p')
  }

  let next = clip
  for (const [id, at] of values) for (const [a, b] of runs([...at.keys()])) {
    const i = rig.byKey.get(id.slice(0, -2))!
    const channel = id.slice(-1) as Channel
    const track = clip.tracks[id]
    const loop = clip.loop ? clip.length : undefined
    const was = (f: number): readonly number[] => (track ? sampleTrack(track, f, channel === 'q', loop) : restValue(rig, i, channel))
    const [start, end] = [ramp(was, (f) => at.get(f)!, channel, a, 1, b, from > 0), ramp(was, (f) => at.get(f)!, channel, b, -1, a, to < clip.length)]
    next = rewrite(rig, next, id, a, b, (f, now) => {
      const w = Math.min(start ? soft((f - a + 1) / (start + 1)) : 1, end ? soft((b - f + 1) / (end + 1)) : 1)
      return mix(now, at.get(f)!, w, channel)
    }, restValue(rig, i, channel), 0.3)
  }
  const left = findFaults(rig, next, limits, limbs, from, to)
  return { clip: next, fixed: found.filter((x) => !left.some((l) => l.node === x.node && l.from <= x.to && l.to >= x.from)), left }
}

const soft = (t: number): number => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x) }
const mix = (a: readonly number[], b: readonly number[], w: number, channel: Channel): number[] =>
  (channel === 'q' ? new Quaternion().fromArray(a as number[]).slerp(new Quaternion().fromArray(b as number[]), w).toArray() : new Vector3().fromArray(a as number[]).lerp(new Vector3().fromArray(b as number[]), w).toArray())
const apart = (a: readonly number[], b: readonly number[], channel: Channel): number =>
  (channel === 'q' ? new Quaternion().fromArray(a as number[]).angleTo(new Quaternion().fromArray(b as number[])) : new Vector3().fromArray(a as number[]).distanceTo(new Vector3().fromArray(b as number[])))

/** How many frames at an end to lead in over, when the chosen frames stop in the middle of a fault. */
function ramp(was: (f: number) => readonly number[], now: (f: number) => readonly number[], channel: Channel, at: number, step: 1 | -1, other: number, inside: boolean): number {
  if (!inside) return 0
  const jump = apart(was(at), now(at), channel)
  // The motion itself jumps there: a sudden fault is taken away as suddenly.
  if (jump < (channel === 'q' ? 0.03 : 1e-6) || apart(was(at), was(at - step), channel) > jump * 0.5) return 0
  return Math.min(4, Math.floor(Math.abs(other - at) * 0.75))
}

function runs(frames: number[]): [number, number][] {
  const out: [number, number][] = []
  for (const f of frames.sort((a, b) => a - b)) {
    const last = out.at(-1)
    if (last && f === last[1] + 1) last[1] = f
    else out.push([f, f])
  }
  return out
}
