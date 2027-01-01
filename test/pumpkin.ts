// The jack-o'-lantern as the window has it, without its pictures, and what goes through what on a frame.
import fs from 'node:fs'
import { Matrix4, Vector3, type WebGLRenderer } from 'three'
import { Editor } from '../src/app/editor'
import { readGlb, writeGlb } from '../src/core/glb'
import type { Rig } from '../src/core/rig'
import { checkState, type ProjectState } from '../src/core/project'

/** Node cannot unpack pictures, and nothing here looks at them. */
export function withoutPictures(file: Uint8Array): ArrayBuffer {
  const { json, bin } = readGlb(file.slice().buffer)
  const bare = json as unknown as Record<string, unknown> & { materials?: unknown[] }
  delete bare.images
  delete bare.textures
  bare.materials = bare.materials?.map(() => ({ name: 'Plain' })) ?? []
  return writeGlb(bare as unknown as typeof json, bin)
}
export const MODEL = new URL('../public/characters/pumpkin.glb', import.meta.url)
export const MOVES = new URL('../public/characters/pumpkin.json', import.meta.url)
/** Enough of a renderer for a loader that only asks what the graphics card can do. */
export const noGraphics = { extensions: { has: () => false, get: () => null }, capabilities: {} } as unknown as WebGLRenderer

export const readMoves = (): ProjectState => checkState(JSON.parse(fs.readFileSync(MOVES, 'utf8')) as Record<string, unknown>)
export async function openPumpkin(state: ProjectState = readMoves()): Promise<Editor> {
  const ed = new Editor()
  await ed.restore({ name: 'Pumpkin.glb', data: withoutPictures(fs.readFileSync(MODEL)) }, state, new Map(), noGraphics)
  ed.refresh()
  return ed
}

// ---------- the shape of it, in metres, in the closed box at rest ----------

const INSIDE = 0.1235
const OUTSIDE = 0.15
const FLOOR = 0.0122
const RIM = 0.268
/** The lid as built closed: a frame all round, and a shallow well with cloth in the middle. */
const LID = { wide: 0.1595, half: 0.1555, low: 0.272, high: 0.302, frame: 0.1255, cloth: 0.278 }
const HINGE = new Vector3(0, 0.2735, -0.1535)
export const OPEN = 139

export interface Ring { readonly points: readonly number[]; readonly weight: number }
export interface Parts {
  /** Corners of the pumpkin with its stem, leaf and ears, of the wire, of the lid and of the crank. */
  readonly pumpkin: readonly number[]
  readonly ears: readonly number[]
  readonly wire: readonly number[]
  readonly lid: readonly number[]
  readonly crank: readonly number[]
  readonly rings: readonly Ring[]
}

export class Body {
  readonly at: Float64Array
  private readonly skin
  private readonly rest: ArrayLike<number>
  private readonly joints: ArrayLike<number>
  private readonly weights: ArrayLike<number>
  readonly parts: Parts
  constructor(readonly ed: Editor) {
    this.skin = ed.rig.meshes[0]!
    const g = this.skin.geometry
    this.rest = g.getAttribute('position').array
    this.joints = g.getAttribute('skinIndex').array
    this.weights = g.getAttribute('skinWeight').array
    this.at = new Float64Array(this.rest.length)
    this.parts = this.sort()
  }
  get count(): number { return this.at.length / 3 }
  node(name: string): Rig['nodes'][number] { return this.ed.rig.nodes.find((n) => n.label === name)! }
  bone(name: string): Matrix4 { return this.node(name).object.matrixWorld }
  private sort(): Parts {
    const index = this.skin.geometry.index!.array
    // Corners that share a place are one, whatever the seams in the texture say.
    const same = new Map<string, number>()
    const group = Array.from({ length: this.count }, (_, v) => {
      const key = [0, 1, 2].map((c) => Math.round(this.rest[v * 3 + c]! * 1e5)).join()
      if (!same.has(key)) same.set(key, v)
      return same.get(key)!
    })
    const top = (v: number): number => { while (group[v] !== v) v = group[v]!; return v }
    for (let k = 0; k < index.length; k += 3) for (const o of [1, 2]) group[top(index[k + o]!)] = top(index[k]!)
    const names = this.skin.skeleton.bones.map((b) => this.ed.rig.nodes[this.ed.rig.byObject.get(b)!]!.label)
    const weight = (v: number, name: string): number => [0, 1, 2, 3].reduce((n, k) => n + (names[this.joints[v * 4 + k]!] === name ? this.weights[v * 4 + k]! : 0), 0)
    const all = [...Array(this.count).keys()]
    const mixed = new Set(all.filter((v) => weight(v, 'Box') > 0.01 && weight(v, 'Pumpkin') > 0.01).map(top))
    const wire = all.filter((v) => mixed.has(top(v)))
    const of = (...bones: string[]): number[] => all.filter((v) => !mixed.has(top(v)) && bones.some((b) => weight(v, b) > 0.5))
    const rings = new Map<number, number[]>()
    for (const v of wire) { const w = Math.round(weight(v, 'Pumpkin') * 1e5); rings.set(w, [...(rings.get(w) ?? []), v]) }
    return { pumpkin: of('Pumpkin', 'Stem', 'Leaf', 'Left ear', 'Right ear'), ears: of('Left ear', 'Right ear', 'Stem', 'Leaf'), wire, lid: of('Lid'), crank: of('Crank'), rings: [...rings].sort((a, b) => a[0] - b[0]).map(([w, points]) => ({ points, weight: w / 1e5 })) }
  }
  /** Works out where every corner is now. */
  pose(f: number): void {
    this.ed.pose(f)
    this.ed.rig.root.updateMatrixWorld(true)
    const m = this.skin.skeleton.bones.map((b, k) => b.matrixWorld.clone().multiply(this.skin.skeleton.boneInverses[k]!).elements)
    const { at, rest, joints, weights } = this
    for (let v = 0; v < this.count; v++) {
      const [x, y, z] = [rest[v * 3]!, rest[v * 3 + 1]!, rest[v * 3 + 2]!]
      let [a, b, c] = [0, 0, 0]
      for (let k = 0; k < 4; k++) {
        const w = weights[v * 4 + k]!
        if (!w) continue
        const e = m[joints[v * 4 + k]!]!
        a += w * (e[0]! * x + e[4]! * y + e[8]! * z + e[12]!)
        b += w * (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!)
        c += w * (e[2]! * x + e[6]! * y + e[10]! * z + e[14]!)
      }
      at[v * 3] = a; at[v * 3 + 1] = b; at[v * 3 + 2] = c
    }
  }
  /** How deep the worst corner sits in the wood of the box, the lid or the ground, in metres. 0 or less is free. */
  deepest(): { box: number; lid: number; lidInBox: number; ground: number } {
    const out = { box: -1, lid: -1, lidInBox: -1, ground: -1 }
    const p = new Vector3()
    const box = this.bone('Box').clone().invert()
    const { pumpkin, wire, lid } = this.parts
    const inWall = (q: Vector3): number => {
      const side = Math.max(Math.abs(q.x), Math.abs(q.z))
      if (side > OUTSIDE || q.y > RIM) return -Math.max(side - OUTSIDE, q.y - RIM)
      return Math.max(FLOOR - q.y, Math.min(side - INSIDE, OUTSIDE - side, RIM - q.y))
    }
    for (const v of [...pumpkin, ...wire]) out.box = Math.max(out.box, inWall(p.fromArray(this.at, v * 3).applyMatrix4(box)))
    // The knuckles of the hinge sit in the rim on purpose.
    for (const v of lid) if (Math.hypot(this.rest[v * 3 + 1]! - HINGE.y, this.rest[v * 3 + 2]! - HINGE.z) > 0.0085) out.lidInBox = Math.max(out.lidInBox, inWall(p.fromArray(this.at, v * 3).applyMatrix4(box)))
    const shut = new Matrix4().makeTranslation(HINGE).multiply(new Matrix4().makeRotationX((OPEN * Math.PI) / 180))
    const toLid = shut.multiply(this.bone('Lid').clone().invert())
    for (const v of pumpkin) {
      p.fromArray(this.at, v * 3).applyMatrix4(toLid)
      const [x, z] = [Math.abs(p.x), Math.abs(p.z)]
      const low = Math.max(x, z) > LID.frame ? LID.low : LID.cloth
      out.lid = Math.max(out.lid, Math.min(p.y - low, LID.high - p.y, LID.wide - x, LID.half - z))
    }
    for (let v = 0; v < this.count; v++) out.ground = Math.max(out.ground, -this.at[v * 3 + 1]!)
    return out
  }
  /** The thinnest the wire gets outside the box and below the pumpkin, as a part of how it was made. */
  thinnest(): number {
    let least = 1
    const box = this.bone('Box').clone().invert()
    const head = this.bone('Pumpkin').clone().invert()
    const [p, a, b] = [new Vector3(), new Vector3(), new Vector3()]
    for (const { points } of this.parts.rings) {
      const seen = points.some((v) => p.fromArray(this.at, v * 3).applyMatrix4(box).y > RIM && p.fromArray(this.at, v * 3).applyMatrix4(head).y < 0.03)
      if (!seen) continue
      // Across a ring, opposite corners are as far apart as the wire is thick.
      for (const v of points) {
        let far = 0
        for (const w of points) {
          const was = a.fromArray(this.rest as never, v * 3).distanceTo(b.fromArray(this.rest as never, w * 3))
          if (was > far) { far = was; least = Math.min(least, was > 0.016 ? p.fromArray(this.at, v * 3).distanceTo(b.fromArray(this.at, w * 3)) / was : 1) }
        }
      }
    }
    return least
  }
}
