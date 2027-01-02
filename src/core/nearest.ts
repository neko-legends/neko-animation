/** The nearest place on a surface made of triangles. */
export interface Place {
  /** -1 when there is nothing within reach. */
  face: number
  /** How much each corner of the face counts there. */
  a: number
  b: number
  c: number
  distance: number
  /** Cosine between the wanted direction and the way the face looks. */
  facing: number
}

const LEAF = 6

/** A surface that can be asked for the place nearest to a point, as often as needed. */
export class Surface {
  /** The way each face looks. */
  readonly normals: Float64Array
  private readonly order: Uint32Array
  /** Lowest and highest corner of each box of triangles. */
  private readonly boxes: Float64Array
  private readonly from: Int32Array
  private readonly count: Int32Array
  private readonly right: Int32Array
  private made = 0

  constructor(readonly points: ArrayLike<number>, readonly faces: ArrayLike<number>) {
    const n = Math.floor(faces.length / 3)
    this.normals = new Float64Array(n * 3)
    const middle = new Float64Array(n * 3)
    const low = new Float64Array(n * 3)
    const high = new Float64Array(n * 3)
    const at = (f: number, k: number, c: number): number => points[faces[f * 3 + k]! * 3 + c]!
    for (let f = 0; f < n; f++) {
      for (let c = 0; c < 3; c++) {
        const [p, q, r] = [at(f, 0, c), at(f, 1, c), at(f, 2, c)]
        middle[f * 3 + c] = (p + q + r) / 3
        low[f * 3 + c] = Math.min(p, q, r)
        high[f * 3 + c] = Math.max(p, q, r)
      }
      const [ux, uy, uz] = [0, 1, 2].map((c) => at(f, 1, c) - at(f, 0, c)) as [number, number, number]
      const [vx, vy, vz] = [0, 1, 2].map((c) => at(f, 2, c) - at(f, 0, c)) as [number, number, number]
      const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
      const l = Math.hypot(x, y, z) || 1
      this.normals.set([x / l, y / l, z / l], f * 3)
    }
    this.order = Uint32Array.from({ length: n }, (_, f) => f)
    const most = Math.max(1, 2 * n)
    this.boxes = new Float64Array(most * 6)
    this.from = new Int32Array(most)
    this.count = new Int32Array(most)
    this.right = new Int32Array(most)
    if (n) this.split(0, n, middle, low, high)
  }

  private split(from: number, to: number, middle: Float64Array, low: Float64Array, high: Float64Array): number {
    const me = this.made++
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    const span = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    for (let i = from; i < to; i++) {
      const f = this.order[i]!
      for (let c = 0; c < 3; c++) {
        box[c] = Math.min(box[c]!, low[f * 3 + c]!)
        box[c + 3] = Math.max(box[c + 3]!, high[f * 3 + c]!)
        span[c] = Math.min(span[c]!, middle[f * 3 + c]!)
        span[c + 3] = Math.max(span[c + 3]!, middle[f * 3 + c]!)
      }
    }
    this.boxes.set(box, me * 6)
    this.from[me] = from
    if (to - from <= LEAF) { this.count[me] = to - from; return me }
    const size = [0, 1, 2].map((c) => span[c + 3]! - span[c]!)
    const along = size.indexOf(Math.max(...size))
    const part = this.order.subarray(from, to)
    part.sort((a, b) => middle[a * 3 + along]! - middle[b * 3 + along]!)
    const half = (from + to) >> 1
    this.split(from, half, middle, low, high)
    this.right[me] = this.split(half, to, middle, low, high)
    return me
  }

  /**
   * The place nearest to x, y, z. With a direction (nx, ny, nz), faces that look another way count as
   * `turned` further away at a right angle, so the front of a leg does not land on its back.
   */
  nearest(x: number, y: number, z: number, out: Place, nx = 0, ny = 0, nz = 0, turned = 0, most = Infinity): Place {
    out.face = -1
    out.distance = most
    let best = most
    if (!this.made) return out
    const { boxes, points, faces, normals } = this
    const away = (b: number): number => {
      const k = b * 6
      const dx = Math.max(boxes[k]! - x, 0, x - boxes[k + 3]!)
      const dy = Math.max(boxes[k + 1]! - y, 0, y - boxes[k + 4]!)
      const dz = Math.max(boxes[k + 2]! - z, 0, z - boxes[k + 5]!)
      return Math.sqrt(dx * dx + dy * dy + dz * dz)
    }
    const stack: number[] = [0]
    while (stack.length) {
      const me = stack.pop()!
      if (away(me) >= best) continue
      const n = this.count[me]!
      if (!n) {
        const [l, r] = [me + 1, this.right[me]!]
        // The nearer one is looked at first.
        if (away(l) < away(r)) stack.push(r, l)
        else stack.push(l, r)
        continue
      }
      for (let i = this.from[me]!; i < this.from[me]! + n; i++) {
        const f = this.order[i]!
        const facing = nx * normals[f * 3]! + ny * normals[f * 3 + 1]! + nz * normals[f * 3 + 2]!
        const extra = turned * (1 - facing)
        if (extra >= best) continue
        const [pa, pb, pc] = [faces[f * 3]! * 3, faces[f * 3 + 1]! * 3, faces[f * 3 + 2]! * 3]
        // Nearest place on one triangle (Ericson, Real-Time Collision Detection, 5.1.5).
        const ax = points[pa]!, ay = points[pa + 1]!, az = points[pa + 2]!
        const abx = points[pb]! - ax, aby = points[pb + 1]! - ay, abz = points[pb + 2]! - az
        const acx = points[pc]! - ax, acy = points[pc + 1]! - ay, acz = points[pc + 2]! - az
        const apx = x - ax, apy = y - ay, apz = z - az
        const d1 = abx * apx + aby * apy + abz * apz
        const d2 = acx * apx + acy * apy + acz * apz
        let v = 0
        let w = 0
        if (d1 > 0 || d2 > 0) {
          const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz
          const d3 = abx * bpx + aby * bpy + abz * bpz
          const d4 = acx * bpx + acy * bpy + acz * bpz
          if (d3 >= 0 && d4 <= d3) v = 1
          else {
            const vc = d1 * d4 - d3 * d2
            if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 === d3 ? 0 : d1 / (d1 - d3)
            else {
              const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz
              const d5 = abx * cpx + aby * cpy + abz * cpz
              const d6 = acx * cpx + acy * cpy + acz * cpz
              if (d6 >= 0 && d5 <= d6) w = 1
              else {
                const vb = d5 * d2 - d1 * d6
                if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 === d6 ? 0 : d2 / (d2 - d6)
                else {
                  const va = d3 * d6 - d5 * d4
                  const [s, t] = [d4 - d3, d5 - d6]
                  if (va <= 0 && s >= 0 && t >= 0) { w = s + t ? s / (s + t) : 0; v = 1 - w }
                  else { const all = va + vb + vc; if (all) { v = vb / all; w = vc / all } }
                }
              }
            }
          }
        }
        const dx = apx - v * abx - w * acx, dy = apy - v * aby - w * acy, dz = apz - v * abz - w * acz
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
        if (d + extra >= best) continue
        best = d + extra
        out.face = f
        out.a = 1 - v - w
        out.b = v
        out.c = w
        out.distance = d
        out.facing = facing
      }
    }
    return out
  }
}

export const nowhere = (): Place => ({ face: -1, a: 0, b: 0, c: 0, distance: Infinity, facing: 0 })
