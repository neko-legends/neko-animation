import { Vector3 } from 'three'
import { worldPos } from '../core/ik'
import { applyPose } from '../core/pose'
import type { Extra } from '../core/bake'
import { swing } from '../core/swing'
import type { Limb, Rig } from '../core/rig'
import type { Clip } from '../core/types'

export interface Finding { readonly what: string; readonly where: string; readonly frames: readonly [number, number]; readonly amount: string }
export interface Report { readonly ok: boolean; readonly findings: readonly Finding[]; readonly measured: string }

/** Looks for the mistakes that make an animation feel wrong, frame by frame. */
export function inspect(rig: Rig, clip: Clip, limbs: readonly Limb[], metres: number, { springs = [], clamp }: Extra = {}): Report {
  const motion = swing(rig, clip, springs, limbs, clamp)
  const frames = clip.length + 1
  const h = rig.height
  const cm = (x: number): string => `${Math.round(x * metres * 1000) / 10} cm`
  const label = (i: number): string => rig.nodes[i]!.label
  const watched = new Set<number>(limbs.map((l) => l.end))
  for (const slot of ['center:hips', 'center:head', 'left:toes', 'right:toes'] as const) {
    const i = rig.human.get(slot)
    if (i !== undefined) watched.add(i)
  }
  const path = new Map([...watched].map((i) => [i, [] as Vector3[]]))
  const missed = new Map<string, number[]>()
  for (let f = 0; f < frames; f++) {
    for (const id of applyPose(rig, clip, f, { limbs, springs: motion })) missed.set(id, [...(missed.get(id) ?? []), f])
    for (const [i, p] of path) p.push(worldPos(rig.nodes[i]!.object))
  }
  const findings: Finding[] = []
  const spans = (hit: readonly number[]): [number, number][] => {
    const out: [number, number][] = []
    for (const f of hit) {
      const last = out.at(-1)
      if (last && f - last[1] <= 1) last[1] = f
      else out.push([f, f])
    }
    return out
  }

  for (const [id, hit] of missed) for (const s of spans(hit)) findings.push({ what: 'Pin out of reach, so it pulls loose', where: id, frames: s, amount: '' })

  const feet = limbs.filter((l) => l.kind === 'leg').flatMap((l) => [l.end, ...[...path.keys()].filter((i) => rig.nodes[i]!.parent === l.end)])
  for (const i of feet) {
    const rest = rig.nodes[i]!.restWorldP.y
    const p = path.get(i)!
    const low = p.flatMap((v, f) => (v.y < rest - h * 0.006 ? [f] : []))
    for (const s of spans(low)) findings.push({ what: 'Goes below the floor', where: label(i), frames: s, amount: cm(rest - Math.min(...p.slice(s[0], s[1] + 1).map((v) => v.y))) })
  }
  for (const l of limbs.filter((x) => x.kind === 'leg')) {
    const rest = rig.nodes[l.end]!.restWorldP.y
    const p = path.get(l.end)!
    // On the floor in both frames, yet it moved sideways.
    const step = (f: number): number => Math.hypot(p[f]!.x - p[f - 1]!.x, p[f]!.z - p[f - 1]!.z)
    const slid = p.flatMap((v, f) => (f > 0 && v.y < rest + h * 0.008 && p[f - 1]!.y < rest + h * 0.008 && step(f) > h * 0.0006 ? [f] : []))
    for (const s of spans(slid)) {
      let far = 0
      for (let f = s[0]; f <= s[1]; f++) far += step(f)
      if (far > h * 0.006) findings.push({ what: 'Slides along the floor (fine for walking on the spot; otherwise pin it)', where: l.id, frames: [s[0] - 1, s[1]], amount: cm(far) })
    }
  }
  for (const [i, p] of path) {
    const jump = p.flatMap((v, f) => {
      if (f < 2 || f > p.length - 2) return []
      const now = v.distanceTo(p[f - 1]!)
      return now > h * 0.05 && now > 4 * Math.max(p[f - 1]!.distanceTo(p[f - 2]!), p[f + 1]!.distanceTo(v)) ? [f] : []
    })
    for (const f of jump) findings.push({ what: 'Sudden jump between two frames', where: label(i), frames: [f - 1, f], amount: cm(p[f]!.distanceTo(p[f - 1]!)) })
    const gap = p.at(-1)!.distanceTo(p[0]!)
    if (clip.loop && gap > h * 0.01) findings.push({ what: 'The loop does not meet: last frame differs from the first', where: label(i), frames: [clip.length, 0], amount: cm(gap) })
  }
  return { ok: findings.length === 0, findings: findings.slice(0, 40), measured: `${frames} frames of ${[...path.keys()].map(label).join(', ')}` }
}
