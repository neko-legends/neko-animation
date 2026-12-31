// One step of a spring, with nothing of the editor in it. A game can copy this file and run it live:
// call `stepSpring` once a frame for each part, and add `x` times the amount to where the animation
// puts the part. Baking uses the same formulas, so both give the same motion.

export type V3 = readonly [number, number, number]
export type Q4 = readonly [number, number, number, number]

export interface SpringSettings {
  /** 'turn' swings the angle, 'move' swings the place. */
  readonly kind: 'turn' | 'move'
  /** Swings per second. */
  readonly speed: number
  /** 0 stops without overshoot, 1 swings on for long. */
  readonly bounce: number
}

/** Where the animation wants a part to be, in the scene. */
export interface Goal {
  readonly q: Q4
  readonly p: V3
  /** From the pivot to the middle of everything that hangs from the part. Leave out for a part that only lags when it is turned itself. */
  readonly arm?: V3
  /** How far that is spread around its own middle. */
  readonly spread?: number
}

export interface SpringState {
  /** How far the part is from its goal: a turn about an axis (its length in radians), or a distance. */
  readonly x: V3
  readonly v: V3
  readonly goal?: Goal
  /** How fast the goal turned (radians a second) and moved since the step before. */
  readonly pace?: { readonly w: V3; readonly u: V3 }
}
export const CALM: SpringState = { x: [0, 0, 0], v: [0, 0, 0] }

/** The part of critical damping that goes with a bounce. Half a swing later, about `bounce` of it is left. */
export function damping(bounce: number): number {
  const left = Math.min(1, Math.max(0, bounce)) * 0.92
  if (left < 1e-6) return 1
  const l = Math.log(left)
  return -l / Math.sqrt(Math.PI ** 2 + l * l)
}

/**
 * Swinging freely for `dt` seconds, solved exactly, so it is stable whatever the frame time is.
 * Gives a, b, c, d for: x = a·x + b·v and v = c·x + d·v.
 */
export function coast(speed: number, bounce: number, dt: number): [number, number, number, number] {
  const w = Math.PI * 2 * speed
  const z = damping(bounce)
  const e = Math.exp(-z * w * dt)
  const own = w * Math.sqrt(Math.max(0, 1 - z * z))
  const cos = Math.cos(own * dt)
  const sin = own > w * 1e-4 ? Math.sin(own * dt) / own : dt
  return [e * (cos + z * w * sin), e * sin, -e * w * w * sin, e * (cos - z * w * sin)]
}

/**
 * The change of a spring's own speed when the pace of its goal changes. For a turn that is the change of
 * turning, and the push of being carried: whatever sticks out stays behind when its pivot speeds up.
 */
export function kick(kind: 'turn' | 'move', dw: V3, du: V3, arm: V3 = [0, 0, 0], spread = 0): [number, number, number] {
  if (kind === 'move') return [-du[0], -du[1], -du[2]]
  const long = Math.max(arm[0] ** 2 + arm[1] ** 2 + arm[2] ** 2, spread * spread)
  const k = long > 0 ? 1 / long : 0
  return [
    -dw[0] - (arm[1] * du[2] - arm[2] * du[1]) * k,
    -dw[1] - (arm[2] * du[0] - arm[0] * du[2]) * k,
    -dw[2] - (arm[0] * du[1] - arm[1] * du[0]) * k,
  ]
}

/** The turn from one angle to another, the short way, as an axis with its length in radians. */
export function turnBetween(a: Q4, b: Q4): [number, number, number] {
  // b times the inverse of a.
  let w = b[3] * a[3] + b[0] * a[0] + b[1] * a[1] + b[2] * a[2]
  let x = -b[3] * a[0] + b[0] * a[3] - b[1] * a[2] + b[2] * a[1]
  let y = -b[3] * a[1] + b[1] * a[3] - b[2] * a[0] + b[0] * a[2]
  let z = -b[3] * a[2] + b[2] * a[3] - b[0] * a[1] + b[1] * a[0]
  if (w < 0) [w, x, y, z] = [-w, -x, -y, -z]
  const s = Math.hypot(x, y, z)
  const k = s < 1e-9 ? 2 : (2 * Math.atan2(s, w)) / s
  return [x * k, y * k, z * k]
}

/** The spring after one frame of `dt` seconds, in which the animation brought the part to `goal`. Changes nothing it is given. */
export function stepSpring(s: SpringState, goal: Goal, o: SpringSettings, dt: number): SpringState {
  if (!s.goal || !(dt > 0)) return { ...s, goal }
  const { goal: was } = s
  const pace = {
    w: turnBetween(was.q, goal.q).map((x) => x / dt) as unknown as V3,
    u: goal.p.map((x, k) => (x - was.p[k]!) / dt) as unknown as V3,
  }
  const before = s.pace ?? pace
  const less = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const push = kick(o.kind, less(pace.w, before.w), less(pace.u, before.u), was.arm, was.spread)
  const [a, b, c, d] = coast(o.speed, o.bounce, dt)
  const v = s.v.map((x, k) => x + push[k]!)
  return {
    x: s.x.map((x, k) => a * x + b * v[k]!) as unknown as V3,
    v: s.x.map((x, k) => c * x + d * v[k]!) as unknown as V3,
    goal, pace,
  }
}
