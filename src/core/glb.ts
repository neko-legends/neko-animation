// Adds animations to a model file without touching anything else in it. Materials, textures, VRM
// data and extensions we do not know about all come out byte for byte as they went in.

interface GltfNode { name?: string; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; mesh?: number; skin?: number; extras?: Record<string, unknown> }
export interface GltfJson {
  asset: { version: string; generator?: string }
  nodes?: GltfNode[]
  buffers?: { byteLength: number; uri?: string }[]
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number }[]
  accessors?: Record<string, unknown>[]
  animations?: unknown[]
}

export interface BakedChannel {
  /** Node number in the file. */
  readonly node: number
  readonly path: 'translation' | 'rotation' | 'scale' | 'weights'
  readonly values: Float32Array
}
export interface BakedAnimation {
  readonly name: string
  readonly times: Float32Array
  readonly channels: readonly BakedChannel[]
  readonly extras?: object
}

const MAGIC = 0x46546c67
const JSON_CHUNK = 0x4e4f534a
const BIN_CHUNK = 0x004e4942
/** How numbers are stored. */
const [BYTE, SHORT, FLOAT] = [5121, 5123, 5126]

export function readGlb(file: ArrayBuffer): { json: GltfJson; bin: Uint8Array } {
  const view = new DataView(file)
  if (file.byteLength < 20 || view.getUint32(0, true) !== MAGIC) throw new Error('Not a GLB file')
  let json: GltfJson | undefined
  let bin = new Uint8Array(0)
  for (let at = 12; at + 8 <= file.byteLength; ) {
    const length = view.getUint32(at, true)
    const type = view.getUint32(at + 4, true)
    const body = new Uint8Array(file, at + 8, Math.min(length, file.byteLength - at - 8))
    if (type === JSON_CHUNK && !json) json = JSON.parse(new TextDecoder().decode(body)) as GltfJson
    else if (type === BIN_CHUNK && !bin.length) bin = body
    at += 8 + length
  }
  if (!json) throw new Error('This GLB file has no contents')
  return { json, bin }
}

export function writeGlb(json: GltfJson, bin: Uint8Array): ArrayBuffer {
  const text = new TextEncoder().encode(JSON.stringify(json))
  const jsonLen = Math.ceil(text.length / 4) * 4
  const binLen = Math.ceil(bin.length / 4) * 4
  const out = new ArrayBuffer(12 + 8 + jsonLen + 8 + binLen)
  const view = new DataView(out)
  const bytes = new Uint8Array(out)
  view.setUint32(0, MAGIC, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, out.byteLength, true)
  view.setUint32(12, jsonLen, true)
  view.setUint32(16, JSON_CHUNK, true)
  bytes.fill(0x20, 20, 20 + jsonLen)
  bytes.set(text, 20)
  view.setUint32(20 + jsonLen, binLen, true)
  view.setUint32(24 + jsonLen, BIN_CHUNK, true)
  bytes.set(bin, 28 + jsonLen)
  return out
}

/** A file with these animations in place of the ones it had, and with notes about springs on its nodes in place of older ones. */
export function injectAnimations(file: ArrayBuffer, animations: readonly BakedAnimation[], springs: ReadonlyMap<number, object[]> = new Map()): ArrayBuffer {
  const { json, bin } = readGlb(file)
  const nodes = (json.nodes ?? []).map((n, i) => {
    const { nekoSprings: old, ...extras } = n.extras ?? {}
    const mine = springs.get(i)
    if (!old && !mine) return { ...n }
    const { extras: _, ...rest } = n
    return { ...rest, ...(mine || Object.keys(extras).length ? { extras: { ...extras, ...(mine ? { nekoSprings: mine } : {}) } } : {}) }
  })
  const end = behind(json, bin)
  const add = (data: Float32Array, type: 'SCALAR' | 'VEC3' | 'VEC4', range: boolean): number => end.add(data, type, range ? { min: [data[0]], max: [data[data.length - 1]] } : {})
  const out = animations
    .filter((a) => a.channels.length)
    .map((a) => {
      const input = add(a.times, 'SCALAR', true)
      const samplers: unknown[] = []
      const channels = a.channels.map((c) => {
        const node = nodes[c.node]
        if (!node) throw new Error(`The file has no node ${c.node}`)
        // An animated node may not be stored as a matrix.
        if (node.matrix) splitMatrix(node)
        const type = c.path === 'weights' ? 'SCALAR' : c.path === 'rotation' ? 'VEC4' : 'VEC3'
        samplers.push({ input, output: add(c.values, type, false), interpolation: 'LINEAR' })
        return { sampler: samplers.length - 1, target: { node: c.node, path: c.path } }
      })
      return { name: a.name, samplers, channels, ...(a.extras ? { extras: a.extras } : {}) }
    })
  const { lists, all } = end.done()
  const next: GltfJson = { ...json, nodes, ...lists, animations: out }
  if (!out.length) delete next.animations
  return writeGlb(next, all)
}

const WIDE = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 } as const
/** Puts more data behind what a file already holds. */
function behind(json: GltfJson, bin: Uint8Array) {
  const views = [...(json.bufferViews ?? [])]
  const accessors = [...(json.accessors ?? [])]
  const parts: Uint8Array[] = [bin]
  let size = bin.length
  const pad = (): void => {
    const gap = (4 - (size % 4)) % 4
    if (gap) parts.push(new Uint8Array(gap))
    size += gap
  }
  return {
    add(data: Float32Array | Uint16Array | Uint8Array, type: keyof typeof WIDE, more: object = {}, view: object = {}): number {
      pad()
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      views.push({ buffer: 0, byteOffset: size, byteLength: bytes.length, ...view })
      parts.push(bytes)
      size += bytes.length
      accessors.push({ bufferView: views.length - 1, componentType: data instanceof Float32Array ? FLOAT : data instanceof Uint16Array ? SHORT : BYTE, count: data.length / WIDE[type], type, ...more })
      return accessors.length - 1
    },
    done(): { lists: Pick<GltfJson, 'buffers' | 'bufferViews' | 'accessors'>; all: Uint8Array } {
      pad()
      const all = new Uint8Array(size)
      let at = 0
      for (const p of parts) {
        all.set(p, at)
        at += p.length
      }
      return { lists: { buffers: [{ ...(json.buffers?.[0] ?? {}), byteLength: size }, ...(json.buffers ?? []).slice(1)], bufferViews: views, accessors }, all }
    },
  }
}

/** A bone that a file does not have yet. `parent` is a node of the file. */
export interface NewBone { readonly name: string; readonly parent: number; readonly place: readonly number[]; readonly turn: readonly number[]; readonly size: readonly number[]; readonly extras: object }
/** The skin of a node gets new joints behind its own: which of the new bones, and the bind matrices of all its joints. */
export interface MoreJoints { readonly node: number; readonly bones: readonly number[]; readonly inverses: Float32Array }

/** A file with more bones in it. They come behind all other nodes, in the order they are given, and nothing else gets another number. */
export function injectBones(file: ArrayBuffer, bones: readonly NewBone[], skins: readonly MoreJoints[]): { readonly file: ArrayBuffer; readonly first: number } {
  const { json, bin } = readGlb(file)
  const nodes = (json.nodes ?? []).map((n) => ({ ...n }))
  const first = nodes.length
  if (!bones.length) return { file, first }
  bones.forEach((b, k) => {
    const up = nodes[b.parent]
    if (!up) throw new Error(`The file has no node ${b.parent}`)
    up.children = [...(up.children ?? []), first + k]
    const plain = b.size.every((x) => Math.abs(x - 1) < 1e-6)
    nodes.push({ name: b.name, translation: [...b.place], rotation: [...b.turn], ...(plain ? {} : { scale: [...b.size] }), extras: b.extras as Record<string, unknown> })
  })
  const all = [...((json as { skins?: { joints: number[]; inverseBindMatrices?: number }[] }).skins ?? [])]
  const end = behind(json, bin)
  const done = new Set<number>()
  for (const s of skins) {
    const at = nodes[s.node]?.skin
    // Several meshes can share one skin.
    if (at === undefined || !s.bones.length || done.has(at)) continue
    done.add(at)
    const joints = [...all[at]!.joints, ...s.bones.map((k) => first + k)]
    if (joints.length * 16 !== s.inverses.length) throw new Error('The helper bones do not fit the skeleton in this file.')
    all[at] = { ...all[at]!, joints, inverseBindMatrices: end.add(s.inverses, 'MAT4') }
  }
  const { lists, all: data } = end.done()
  return { file: writeGlb({ ...json, nodes, ...lists, skins: all } as GltfJson, data), first }
}

/** New weights for one part of a mesh: which joints of its skin move each corner, and how much. Four of each. */
export interface FileWeights { readonly mesh: number; readonly primitive: number; readonly joints: Uint16Array; readonly amounts: Float32Array }
interface Accessor { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; sparse?: unknown; normalized?: boolean; min?: number[]; max?: number[] }

/** A file with these weights in place of the ones it had. Written over the old ones where they fit, and behind everything else where not. */
export function injectWeights(file: ArrayBuffer, list: readonly FileWeights[]): ArrayBuffer {
  if (!list.length) return file
  const read = readGlb(file)
  const json = structuredClone(read.json) as GltfJson & { meshes?: { primitives: { attributes: Record<string, number>; extensions?: Record<string, { attributes?: Record<string, number> }> }[] }[] }
  const bin = read.bin.slice()
  const accessors = (json.accessors ?? []) as unknown as Accessor[]
  const views = (json.bufferViews ?? []) as { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; extensions?: unknown }[]
  const jobs = list.map((w) => {
    const part = json.meshes?.[w.mesh]?.primitives[w.primitive]
    const old = [part?.attributes.JOINTS_0, part?.attributes.WEIGHTS_0]
    if (!part || old.some((k) => k === undefined || accessors[k]?.count !== w.joints.length / 4)) throw new Error('The weights do not fit the model in this file.')
    let top = 0
    for (const j of w.joints) top = Math.max(top, j)
    return { w, part, old: old as [number, number], top }
  })
  const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true }
  const users = (k: number): unknown[] => (json.meshes ?? []).flatMap((m) => m.primitives.filter((p) => Object.values(p.attributes).includes(k)))
  const reach = (a: Accessor): [number, number] => { const from = a.byteOffset ?? 0; return [from, from + a.count * 4 * (a.componentType === FLOAT ? 4 : a.componentType === SHORT ? 2 : 1)] }
  /** Where the old numbers are, when the new ones can take exactly their place and nothing else looks there. */
  const room = (k: number, data: ArrayLike<number>, of: (w: FileWeights) => ArrayLike<number>): number | undefined => {
    const a = accessors[k]!
    const v = a.bufferView === undefined ? undefined : views[a.bufferView]
    if (!v || a.sparse || v.buffer || v.byteStride || v.extensions || a.type !== 'VEC4') return undefined
    if (users(k).some((p) => !jobs.some((j) => j.part === p && same(of(j.w), data)))) return undefined
    const [from, to] = reach(a)
    if (accessors.some((b, n) => { if (n === k || b.bufferView !== a.bufferView) return false; const [f, t] = reach(b); return f < to && t > from })) return undefined
    return (v.byteOffset ?? 0) + from
  }
  const end = behind(json, bin)
  const made: { old: number; data: ArrayLike<number>; now: number }[] = []
  const put = (k: number, data: Uint16Array | Float32Array, fits: boolean, of: (w: FileWeights) => ArrayLike<number>, type: number): number => {
    const known = made.find((m) => m.old === k && same(m.data, data))
    if (known) return known.now
    const at = fits ? room(k, data, of) : undefined
    const numbers = type === BYTE ? Uint8Array.from(data) : data
    let now = k
    if (at === undefined) now = end.add(numbers, 'VEC4', {}, { target: 34962 })
    else {
      bin.set(new Uint8Array(numbers.buffer, numbers.byteOffset, numbers.byteLength), at)
      const { min: _, max: __, ...a } = accessors[k]!
      accessors[k] = a
    }
    made.push({ old: k, data, now })
    return now
  }
  for (const { w, part, old, top } of jobs) {
    const was = accessors[old[0]]!.componentType
    const type = top > 255 ? SHORT : was === SHORT ? SHORT : BYTE
    const [j, a] = [put(old[0], w.joints, type === was, (x) => x.joints, type), put(old[1], w.amounts, accessors[old[1]]!.componentType === FLOAT, (x) => x.amounts, FLOAT)]
    // Four joints are all it has now. More of them, or squeezed copies, would count on top.
    for (const set of [part.attributes, ...Object.values(part.extensions ?? {}).flatMap((x) => (x.attributes ? [x.attributes] : []))]) for (const k of Object.keys(set)) if (/^(JOINTS|WEIGHTS)_\d+$/.test(k)) delete set[k]
    Object.assign(part.attributes, { JOINTS_0: j, WEIGHTS_0: a })
  }
  // Numbers written in place are in the first piece already.
  const { lists, all } = end.done()
  accessors.forEach((a, k) => { lists.accessors![k] = a as unknown as Record<string, unknown> })
  return writeGlb({ ...json, ...lists }, all)
}

/** Adds notes to the animations of a finished file, by name. */
export function noteAnimations(file: ArrayBuffer, notes: ReadonlyMap<string, object>): ArrayBuffer {
  const { json, bin } = readGlb(file)
  const animations = (json.animations as { name?: string; extras?: object }[] | undefined)?.map((a) => ({ ...a, extras: { ...a.extras, ...notes.get(a.name ?? '') } }))
  return writeGlb({ ...json, ...(animations ? { animations } : {}) }, bin)
}

type Loose = Record<string, any>

/** Hangs everything in one GLB under a node of another, like a sword in a hand. The first file stays as it was. */
export function attachGlb(file: ArrayBuffer, part: ArrayBuffer, parent: number): ArrayBuffer {
  const [a, b] = [readGlb(file), readGlb(part)]
  const [into, add] = [a.json as Loose, structuredClone(b.json) as Loose]
  const next: Loose = { ...into }
  const start = (list: string): number => (into[list] as unknown[] | undefined)?.length ?? 0
  const shift = (o: Loose, key: string, list: string): void => { if (typeof o[key] === 'number') o[key] += start(list) }
  const base = Math.ceil(a.bin.length / 4) * 4
  for (const v of add.bufferViews ?? []) { v.buffer = 0; v.byteOffset = (v.byteOffset ?? 0) + base }
  for (const x of add.accessors ?? []) {
    shift(x, 'bufferView', 'bufferViews')
    if (x.sparse) for (const s of [x.sparse.indices, x.sparse.values]) shift(s, 'bufferView', 'bufferViews')
  }
  for (const x of add.images ?? []) shift(x, 'bufferView', 'bufferViews')
  for (const x of add.textures ?? []) { shift(x, 'source', 'images'); shift(x, 'sampler', 'samplers') }
  // In a material only pictures are numbered, whatever extension they belong to.
  const pictures = (o: Loose): void => { for (const v of Object.values(o)) if (v && typeof v === 'object') { shift(v, 'index', 'textures'); pictures(v) } }
  for (const m of add.materials ?? []) pictures(m)
  for (const m of add.meshes ?? []) for (const p of m.primitives) {
    for (const set of [p.attributes, ...(p.targets ?? [])]) for (const k of Object.keys(set)) shift(set, k, 'accessors')
    shift(p, 'indices', 'accessors')
    shift(p, 'material', 'materials')
  }
  for (const n of add.nodes ?? []) { shift(n, 'mesh', 'meshes'); if (n.children) n.children = n.children.map((c: number) => c + start('nodes')) }
  for (const list of ['bufferViews', 'accessors', 'images', 'samplers', 'textures', 'materials', 'meshes', 'nodes']) if (add[list]?.length) next[list] = [...(into[list] ?? []), ...add[list]]
  for (const list of ['extensionsUsed', 'extensionsRequired']) if (add[list]?.length) next[list] = [...new Set([...(into[list] ?? []), ...add[list]])]
  const roots = (add.scenes?.[add.scene ?? 0]?.nodes ?? []).map((n: number) => n + start('nodes'))
  next.nodes = next.nodes.map((n: Loose, i: number) => (i === parent ? { ...n, children: [...(n.children ?? []), ...roots] } : n))
  const bin = new Uint8Array(base + b.bin.length)
  bin.set(a.bin)
  bin.set(b.bin, base)
  next.buffers = [{ ...(into.buffers?.[0] ?? {}), byteLength: bin.length }, ...(into.buffers ?? []).slice(1)]
  return writeGlb(next as GltfJson, bin)
}

function splitMatrix(node: GltfNode): void {
  const m = node.matrix!
  const len = (i: number): number => Math.hypot(m[i]!, m[i + 1]!, m[i + 2]!)
  const [sy, sz] = [len(4), len(8)]
  let sx = len(0)
  const det = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!)
  if (det < 0) sx = -sx
  const r = [m[0]! / sx, m[1]! / sx, m[2]! / sx, m[4]! / sy, m[5]! / sy, m[6]! / sy, m[8]! / sz, m[9]! / sz, m[10]! / sz] as const
  const [m00, m10, m20, m01, m11, m21, m02, m12, m22] = r
  const t = m00 + m11 + m22
  let q: number[]
  if (t > 0) {
    const s = 0.5 / Math.sqrt(t + 1)
    q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s]
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22)
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22)
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11)
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]
  }
  node.translation = [m[12]!, m[13]!, m[14]!]
  node.rotation = q
  node.scale = [sx, sy, sz]
  delete node.matrix
}
