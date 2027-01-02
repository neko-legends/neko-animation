import { BufferAttribute, Matrix4, Vector3, type BufferGeometry, type InterleavedBufferAttribute, type SkinnedMesh } from 'three'
import { resetPose } from './pose'
import type { Rig } from './rig'

/** Which joints move each corner of a mesh, and how much: four joints per corner, as numbers in the mesh's own skeleton. */
export interface MeshWeights { readonly joints: Uint16Array; readonly amounts: Float32Array }
/** By the number of the mesh in `rig.meshes`. A mesh without an entry keeps what its file says. Never changed in place. */
export type SkinWeights = ReadonlyMap<number, MeshWeights>

/** Lists of neighbours in one row after another. */
export interface Net { readonly start: Uint32Array; readonly to: Uint32Array; readonly weight: Float64Array }

/** The skin of a character as one surface, as it stands in its resting pose, with its seams closed. */
export interface Skin {
  readonly meshes: readonly { readonly mesh: SkinnedMesh; readonly index: number; readonly start: number; readonly count: number }[]
  /** The point each corner sits on. */
  readonly pointOf: Uint32Array
  readonly points: Float64Array
  readonly normals: Float64Array
  readonly faces: Uint32Array
  /** How much surface each point stands for. */
  readonly area: Float64Array
  /** Which loose piece each point belongs to: a boot, a belt, a knee guard. */
  readonly piece: Int32Array
  readonly pieces: number
  readonly net: Net
  /** Where each part of the rig is in this pose, for those that move a mesh. */
  readonly at: ReadonlyMap<number, Vector3>
  /** Takes a resting point of the skin to where a part carries it, once the rig is posed. */
  readonly carry: ReadonlyMap<number, Matrix4>
}

type Attribute = BufferAttribute | InterleavedBufferAttribute
const pair = (g: BufferGeometry): readonly [Attribute, Attribute] => [g.getAttribute('skinIndex'), g.getAttribute('skinWeight')]
/** What came with a mesh, kept while it shows other weights. */
const files = new WeakMap<BufferGeometry, { readonly file: readonly [Attribute, Attribute]; readonly mine: readonly [BufferAttribute, BufferAttribute] }>()

function read([index, weight]: readonly [Attribute, Attribute]): MeshWeights {
  const [joints, amounts] = [new Uint16Array(index.count * 4), new Float32Array(index.count * 4)]
  for (let i = 0; i < index.count; i++) {
    let all = 0
    for (let k = 0; k < 4; k++) { joints[i * 4 + k] = index.getComponent(i, k); all += amounts[i * 4 + k] = weight.getComponent(i, k) }
    if (all > 0) for (let k = 0; k < 4; k++) amounts[i * 4 + k]! /= all
  }
  return { joints, amounts }
}
/** What the file of a mesh says, whatever it shows right now. */
export const fileWeights = (mesh: SkinnedMesh): MeshWeights => read(files.get(mesh.geometry)?.file ?? pair(mesh.geometry))
/** Gives a mesh these weights, on the screen and for everything that reads it afterwards. Without any it gets back exactly what its file says. */
export function showWeights(mesh: SkinnedMesh, w?: MeshWeights): void {
  const g = mesh.geometry
  let kept = files.get(g)
  if (!kept) {
    if (!w) return
    files.set(g, (kept = { file: pair(g), mine: [new BufferAttribute(new Uint16Array(w.joints.length), 4), new BufferAttribute(new Float32Array(w.amounts.length), 4)] }))
  }
  if (w) {
    kept.mine[0].copyArray(w.joints).needsUpdate = true
    kept.mine[1].copyArray(w.amounts).needsUpdate = true
  }
  const [index, weight] = w ? kept.mine : kept.file
  g.setAttribute('skinIndex', index)
  g.setAttribute('skinWeight', weight)
  // Picking and measuring keep a box that depends on them.
  mesh.boundingBox = null
  mesh.boundingSphere = null
}

/** Puts points into rooms, to find the ones close to a place. */
export class Rooms {
  private readonly rooms = new Map<string, number[]>()
  constructor(private readonly points: ArrayLike<number>, private readonly size: number) {
    for (let i = 0; i * 3 < points.length; i++) {
      const key = this.key(points[i * 3]!, points[i * 3 + 1]!, points[i * 3 + 2]!)
      const room = this.rooms.get(key)
      if (room) room.push(i)
      else this.rooms.set(key, [i])
    }
  }
  private key(x: number, y: number, z: number, dx = 0, dy = 0, dz = 0): string { return `${Math.floor(x / this.size) + dx},${Math.floor(y / this.size) + dy},${Math.floor(z / this.size) + dz}` }
  /** Calls back for everything in the rooms around a place: surely all within `size`, and some beyond. */
  around(x: number, y: number, z: number, fn: (i: number, distance: number) => void): void {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const i of this.rooms.get(this.key(x, y, z, dx, dy, dz)) ?? []) {
      fn(i, Math.hypot(this.points[i * 3]! - x, this.points[i * 3 + 1]! - y, this.points[i * 3 + 2]! - z))
    }
  }
}

/**
 * How the parts stood when the skin was bound to them, moved to where the character stands now. For a file that shows the
 * character in the middle of a move this is not its resting pose. `into` takes each mesh there from its own space.
 */
export function bindings(rig: Rig, meshes: readonly SkinnedMesh[]): Pick<Skin, 'at' | 'carry'> & { readonly into: readonly Matrix4[] } {
  const at = new Map<number, Vector3>()
  const carry = new Map<number, Matrix4>()
  const hips = rig.human.get('center:hips')
  const into = meshes.map(({ skeleton: { bones, boneInverses } }) => {
    if (!bones.length) return new Matrix4()
    const lead = Math.max(0, hips === undefined ? 0 : bones.findIndex((b) => rig.byObject.get(b) === hips))
    const to = bones[lead]!.matrixWorld.clone().multiply(boneInverses[lead]!)
    const back = to.clone().invert()
    bones.forEach((b, k) => {
      const i = rig.byObject.get(b)
      if (i === undefined || at.has(i)) return
      at.set(i, new Vector3().setFromMatrixPosition(to.clone().multiply(boneInverses[k]!.clone().invert())))
      carry.set(i, boneInverses[k]!.clone().multiply(back))
    })
    return to
  })
  return { at, carry, into }
}

/** Reads the skin of the chosen meshes, or of all. Leaves the rig in its resting pose. */
export function readSkin(rig: Rig, only?: readonly number[]): Skin {
  resetPose(rig)
  rig.root.updateMatrixWorld(true)
  const meshes: { mesh: SkinnedMesh; index: number; start: number; count: number }[] = []
  let corners = 0
  rig.meshes.forEach((mesh, index) => {
    if (only && !only.includes(index)) return
    const count = mesh.geometry.getAttribute('position')?.count ?? 0
    if (!count || !mesh.geometry.getAttribute('skinIndex') || !mesh.geometry.getAttribute('skinWeight')) return
    meshes.push({ mesh, index, start: corners, count })
    corners += count
  })
  // The pose it was bound in. Weights do not matter there.
  const { at, carry, into } = bindings(rig, meshes.map((m) => m.mesh))
  const all = new Float64Array(corners * 3)
  const v = new Vector3()
  meshes.forEach(({ mesh, start, count }, k) => {
    const place = into[k]!.clone().multiply(mesh.bindMatrix)
    const position = mesh.geometry.getAttribute('position')
    for (let i = 0; i < count; i++) v.fromBufferAttribute(position, i).applyMatrix4(place).toArray(all, (start + i) * 3)
  })

  // One point for all corners at the same place.
  const fine = rig.height * 2e-5
  const known = new Map<string, number>()
  const pointOf = new Uint32Array(corners)
  const places: number[] = []
  for (let i = 0; i < corners; i++) {
    const [x, y, z] = [all[i * 3]!, all[i * 3 + 1]!, all[i * 3 + 2]!]
    const key = `${Math.round(x / fine)},${Math.round(y / fine)},${Math.round(z / fine)}`
    let p = known.get(key)
    if (p === undefined) { p = places.length / 3; known.set(key, p); places.push(x, y, z) }
    pointOf[i] = p
  }
  const points = Float64Array.from(places)
  const n = points.length / 3

  const list: number[] = []
  for (const { mesh, start, count } of meshes) {
    const index = mesh.geometry.index
    const total = Math.floor((index?.count ?? count) / 3) * 3
    for (let i = 0; i < total; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => pointOf[start + (index ? index.getX(i + k) : i + k)]!) as [number, number, number]
      if (a !== b && b !== c && c !== a) list.push(a, b, c)
    }
  }
  const faces = Uint32Array.from(list)
  const normals = new Float64Array(n * 3)
  const area = new Float64Array(n)
  const parent = Int32Array.from({ length: n }, (_, i) => i)
  const top = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]! } return i }
  const links = new Map<number, number>()
  for (let f = 0; f < faces.length; f += 3) {
    const t = [faces[f]!, faces[f + 1]!, faces[f + 2]!] as const
    const [ux, uy, uz] = [0, 1, 2].map((c) => points[t[1] * 3 + c]! - points[t[0] * 3 + c]!) as [number, number, number]
    const [vx, vy, vz] = [0, 1, 2].map((c) => points[t[2] * 3 + c]! - points[t[0] * 3 + c]!) as [number, number, number]
    const cross = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    const size = Math.hypot(cross[0]!, cross[1]!, cross[2]!) / 2
    for (const p of t) {
      area[p]! += size / 3
      for (let c = 0; c < 3; c++) normals[p * 3 + c]! += cross[c]!
    }
    for (const [a, b] of [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]] as const) {
      const [ra, rb] = [top(a), top(b)]
      if (ra !== rb) parent[ra] = rb
      const key = Math.min(a, b) * n + Math.max(a, b)
      links.set(key, (links.get(key) ?? 0) + size / 3)
    }
  }
  // Evened over the neighbours within a centimetre or so: a sliver or a small fold does not say which way the cloth faces.
  const sharp = normals.slice()
  const wide2 = (rig.height * 0.006) ** 2
  for (const key of links.keys()) {
    const [a, b] = [Math.floor(key / n), key % n]
    const d2 = (points[a * 3]! - points[b * 3]!) ** 2 + (points[a * 3 + 1]! - points[b * 3 + 1]!) ** 2 + (points[a * 3 + 2]! - points[b * 3 + 2]!) ** 2
    const s = Math.exp(-d2 / wide2)
    for (let c = 0; c < 3; c++) { normals[a * 3 + c]! += s * sharp[b * 3 + c]!; normals[b * 3 + c]! += s * sharp[a * 3 + c]! }
  }
  for (let i = 0; i < n; i++) {
    const l = Math.hypot(normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!) || 1
    for (let c = 0; c < 3; c++) normals[i * 3 + c]! /= l
  }
  const numbers = new Map<number, number>()
  const piece = Int32Array.from({ length: n }, (_, i) => { const r = top(i); if (!numbers.has(r)) numbers.set(r, numbers.size); return numbers.get(r)! })
  const pairs: [number, number, number][] = []
  for (const [key, size] of links) {
    const [a, b] = [Math.floor(key / n), key % n]
    const d2 = (points[a * 3]! - points[b * 3]!) ** 2 + (points[a * 3 + 1]! - points[b * 3 + 1]!) ** 2 + (points[a * 3 + 2]! - points[b * 3 + 2]!) ** 2
    pairs.push([a, b, size / Math.max(d2, fine * fine)])
  }
  return { meshes, pointOf, points, normals, faces, area, piece, pieces: numbers.size, net: makeNet(n, pairs), at, carry }
}

export function makeNet(n: number, pairs: readonly (readonly [number, number, number])[]): Net {
  const start = new Uint32Array(n + 1)
  for (const [a, b] of pairs) { start[a + 1]!++; start[b + 1]!++ }
  for (let i = 0; i < n; i++) start[i + 1]! += start[i]!
  const to = new Uint32Array(pairs.length * 2)
  const weight = new Float64Array(pairs.length * 2)
  const next = start.slice()
  for (const [a, b, w] of pairs) {
    to[next[a]!] = b; weight[next[a]!++] = w
    to[next[b]!] = a; weight[next[b]!++] = w
  }
  return { start, to, weight }
}
