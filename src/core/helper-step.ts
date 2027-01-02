// How a helper bone stands, with nothing of the editor in it. A game can copy this file and run it live: call `helperTurn` once a
// frame for each helper, after everything else has moved the bones. Exported animations have it baked in already, so only bones
// that the game moves by itself need it, and animations that did not come out of the app.

export type Q4 = readonly [number, number, number, number]

export interface HelperSettings {
  /** How much it takes of a bend, and how much of a twist: 0 is none, 1 all of it. */
  readonly swing: number
  readonly turn: number
  /** What a twist goes round, in the space of the part that both bones hang from. Only there where the two differ. */
  readonly axis?: readonly number[] | undefined
}

const times = ([ax, ay, az, aw]: Q4, [bx, by, bz, bw]: Q4): Q4 => [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]
const back = ([x, y, z, w]: Q4): Q4 => [-x, -y, -z, w]
/** So much of a turn of less than half a circle. */
function share([x, y, z, w]: Q4, t: number): Q4 {
  const size = Math.hypot(x, y, z)
  if (size < 1e-12) return [0, 0, 0, 1]
  const angle = Math.atan2(size, w) * t
  const k = Math.sin(angle) / size
  return [x * k, y * k, z * k, Math.cos(angle)]
}

/** A part of a turn: so much of its bend, and so much of its twist about the axis. */
export function partOfTurn(q: Q4, { swing, turn, axis }: HelperSettings): Q4 {
  const way = q[3] < 0 ? ([-q[0], -q[1], -q[2], -q[3]] as const) : q
  if (!axis || swing === turn) return share(way, turn)
  const [x, y, z] = axis as readonly [number, number, number]
  const along = way[0] * x + way[1] * y + way[2] * z
  const size = Math.hypot(along, way[3])
  // Bent right over there is no telling how much of it is twist.
  const twist: Q4 = size < 1e-9 ? [0, 0, 0, 1] : [(x * along) / size, (y * along) / size, (z * along) / size, way[3] / size]
  return times(share(times(way, back(twist)), swing), share(twist, turn))
}

/**
 * The rotation of a helper, as [x, y, z, w] in the space of its parent like all others here. `now` is the rotation of the bone it
 * follows. `start` and `rest` are those of the bone it follows and of the helper while the skin has the shape it was made in: if
 * the file gives a `from`, that is both, otherwise they are as the file has them.
 */
export const helperTurn = (now: Q4, start: Q4, rest: Q4, helper: HelperSettings): Q4 => times(partOfTurn(times(now, back(start)), helper), rest)
