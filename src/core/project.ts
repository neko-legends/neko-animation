import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { Helper } from './helpers'
import { checkJoint, type JointLimit } from './limits'
import { BUILT_IN, type Prop } from './props'
import type { MeshWeights, SkinWeights } from './skin'
import { checkSpring, type Spring } from './springs'
import { EASES, type Clip, type ClipPicture, type Ease, type Hold, type Pin, type Track } from './types'

export interface ProjectState {
  readonly clips: readonly Clip[]
  readonly active: string
  /** Limbs with IK switched on. */
  readonly ik: readonly string[]
  /** Bones turned into extra IK limbs. */
  readonly customTips: readonly string[]
  readonly props: readonly Prop[]
  /** Older projects have none. */
  readonly springs?: readonly Spring[]
  /** Joints keep to how far they go. */
  readonly natural: boolean
  /** What the person changed about joints, by the key of the bone. */
  readonly joints: Readonly<Record<string, JointLimit>>
  /** Helper bones the model file does not have. The skin weights may use them, in this order, behind the joints of each skeleton. */
  readonly helpers?: readonly Helper[]
  /** Skin weights that are not those of the model file, by the number of the mesh. */
  readonly skin?: SkinWeights
}

/** Models of props and pictures to pose from, by the name their `source` uses. Names of pictures start with this. */
export const PICTURE = 'picture:'
export type PropFiles = ReadonlyMap<string, ArrayBuffer>

/** The model the animation belongs to. `data` is missing for the characters built into the app; the name says which. */
export interface ModelFile {
  readonly name: string
  readonly data?: ArrayBuffer
}

const VERSION = 1

/** One file with everything in it: the animation and the model. */
export function packProject(state: ProjectState, model: ModelFile, files: PropFiles = new Map()): Uint8Array {
  const used = new Set([...state.props.map((p) => p.source), ...state.clips.flatMap((c) => c.pictures?.map((p) => p.source) ?? [])])
  const { skin = new Map<number, MeshWeights>(), ...rest } = state
  const text = JSON.stringify({ format: 'neko-animation', version: VERSION, model: { name: model.name, builtIn: !model.data }, ...rest })
  return zipSync({
    'project.json': [strToU8(text), { level: 6 }],
    ...(model.data ? { 'model.bin': [new Uint8Array(model.data), { level: 0 }] } : {}),
    ...Object.fromEntries([...skin].map(([mesh, w]) => [`weights/${mesh}`, [packWeights(w), { level: 6 }] as [Uint8Array, { level: 6 }]])),
    ...Object.fromEntries([...files].flatMap(([name, data]) => (used.has(name) ? [[`props/${name}`, [new Uint8Array(data), { level: 0 }] as [Uint8Array, { level: 0 }]]] : []))),
  })
}

/** Joints first, then how much each counts. */
function packWeights({ joints, amounts }: MeshWeights): Uint8Array {
  const out = new Uint8Array(joints.byteLength + amounts.byteLength)
  out.set(new Uint8Array(joints.buffer, joints.byteOffset, joints.byteLength))
  out.set(new Uint8Array(amounts.buffer, amounts.byteOffset, amounts.byteLength), joints.byteLength)
  return out
}
function unpackWeights(data: Uint8Array): MeshWeights | undefined {
  const n = data.byteLength / 6
  if (!Number.isInteger(n / 4)) return undefined
  const own = data.slice().buffer
  return { joints: new Uint16Array(own.slice(0, n * 2)), amounts: new Float32Array(own.slice(n * 2)) }
}

export function unpackProject(file: Uint8Array): { state: ProjectState; model: ModelFile; files: PropFiles } {
  let parts: Record<string, Uint8Array>
  try {
    parts = unzipSync(file)
  } catch {
    throw new Error('This is not a Neko Animator project, or the file is damaged.')
  }
  const text = parts['project.json']
  if (!text) throw new Error('This is not a Neko Animator project.')
  const raw = JSON.parse(strFromU8(text)) as Record<string, unknown>
  if (raw.format !== 'neko-animation') throw new Error('This is not a Neko Animator project.')
  if (typeof raw.version !== 'number' || raw.version > VERSION) throw new Error('This project was made with a newer Neko Animator. Please update the app.')
  const model = raw.model as { name?: unknown; builtIn?: unknown } | undefined
  const data = parts['model.bin']
  if (!data && !model?.builtIn) throw new Error('The model is missing from this project file.')
  const files = new Map(Object.entries(parts).flatMap(([name, d]) => (name.startsWith('props/') ? [[name.slice(6), d.slice().buffer] as const] : [])))
  const skin = new Map(Object.entries(parts).flatMap(([name, d]) => { const w = /^weights\/\d+$/.test(name) ? unpackWeights(d) : undefined; return w ? [[Number(name.slice(8)), w] as const] : [] }))
  const state = checkState({ ...raw, skin })
  return {
    state: { ...state, clips: state.clips.map((c) => (c.pictures ? { ...c, pictures: c.pictures.filter((p) => files.has(p.source)) } : c)), props: state.props.filter((p) => p.source === BUILT_IN || files.has(p.source)) },
    files,
    model: { name: String(model?.name ?? 'model.glb'), ...(data ? { data: data.slice().buffer } : {}) },
  }
}

const num = (v: unknown, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : or)
const vec = (v: unknown, size: number): boolean => Array.isArray(v) && v.length === size && v.every((x) => Number.isFinite(x))

/** Reads saved state carefully: a hand-edited or damaged file must not break the editor. */
export function checkState(raw: Record<string, unknown>): ProjectState {
  const clips = (Array.isArray(raw.clips) ? raw.clips : []).map((c, i) => checkClip(c as Record<string, unknown>, i))
  if (!clips.length) throw new Error('This project has no animation in it.')
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  return {
    clips,
    active: clips.some((c) => c.id === raw.active) ? String(raw.active) : clips[0]!.id,
    ik: strings(raw.ik),
    customTips: strings(raw.customTips),
    props: (Array.isArray(raw.props) ? (raw.props as Record<string, unknown>[]) : []).flatMap((p, i): Prop[] => {
      if (!p || typeof p.bone !== 'string' || typeof p.source !== 'string' || !vec(p.at, 3) || !vec(p.turn, 3)) return []
      return [{ id: typeof p.id === 'string' ? p.id : `prop-${i}`, name: String(p.name ?? 'Prop'), bone: p.bone, source: p.source, at: p.at as Prop['at'], turn: p.turn as Prop['turn'], size: Math.max(1e-4, num(p.size, 1)) }]
    }),
    ...(Array.isArray(raw.springs) ? { springs: (raw.springs as unknown[]).flatMap((x) => checkSpring(x) ?? []) } : {}),
    natural: raw.natural !== false,
    joints: Object.fromEntries(Object.entries((raw.joints ?? {}) as Record<string, unknown>).flatMap(([key, j]) => { const good = checkJoint(j); return good ? [[key, good]] : [] })),
    ...(Array.isArray(raw.helpers) && raw.helpers.length ? { helpers: (raw.helpers as Record<string, unknown>[]).flatMap((x): Helper[] => {
      const part = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1
      if (!x || typeof x.name !== 'string' || typeof x.follows !== 'string' || !part(x.swing) || !part(x.turn) || !vec(x.at, 3) || !vec(x.from, 4) || (x.swing !== x.turn && !vec(x.axis, 3))) return []
      return [{ name: x.name, follows: x.follows, swing: x.swing, turn: x.turn, ...(vec(x.axis, 3) ? { axis: x.axis as number[] } : {}), at: x.at as number[], from: x.from as number[] }]
    }) } : {}),
    ...(raw.skin instanceof Map && raw.skin.size ? { skin: new Map([...(raw.skin as Map<unknown, unknown>)].flatMap(([mesh, w]) => (Number.isInteger(mesh) && goodWeights(w) ? [[mesh as number, w] as const] : []))) } : {}),
  }
}
function goodWeights(w: unknown): w is MeshWeights {
  const { joints, amounts } = (w ?? {}) as Partial<MeshWeights>
  return joints instanceof Uint16Array && amounts instanceof Float32Array && joints.length === amounts.length && amounts.every((x) => x >= 0 && x <= 1.001)
}

function checkClip(c: Record<string, unknown>, n: number): Clip {
  const length = Math.max(1, Math.round(num(c.length, 60)))
  const tracks: Record<string, Track> = {}
  for (const [id, keys] of Object.entries((c.tracks ?? {}) as Record<string, unknown>)) {
    const size = { q: 4, p: 3, s: 3, w: 1 }[id.slice(id.lastIndexOf('|') + 1)]
    if (!size || !Array.isArray(keys)) continue
    const seen = new Set<number>()
    const good = (keys as Record<string, unknown>[])
      .filter((k) => Number.isInteger(k.f) && (k.f as number) >= 0 && (k.f as number) <= length && Array.isArray(k.v) && k.v.length === size && k.v.every((x) => Number.isFinite(x)))
      .map((k) => ({ f: k.f as number, v: k.v as number[], e: EASES.includes(k.e as Ease) ? (k.e as Ease) : ('auto' as const) }))
      .sort((a, b) => a.f - b.f)
      .filter((k) => !seen.has(k.f) && seen.add(k.f))
    if (good.length) tracks[id] = good
  }
  const pins = (Array.isArray(c.pins) ? (c.pins as Record<string, unknown>[]) : [])
    .filter((p) => typeof p.limb === 'string' && Number.isFinite(p.start) && vec(p.pos, 3) && vec(p.rot, 4))
    .map((p, i): Pin => ({
      id: typeof p.id === 'string' ? p.id : `pin-${n}-${i}`,
      limb: p.limb as string,
      start: p.start as number,
      end: Number.isFinite(p.end) ? (p.end as number) : null,
      pos: p.pos as unknown as Pin['pos'],
      rot: p.rot as unknown as Pin['rot'],
      lockRot: p.lockRot !== false,
      ease: Math.max(0, num(p.ease, 0)),
    }))
  const holds = (Array.isArray(c.holds) ? (c.holds as Record<string, unknown>[]) : [])
    .filter((x) => x && typeof x.prop === 'string' && Number.isInteger(x.f) && (x.f as number) >= 0 && (x.f as number) <= length && (x.bone === null || typeof x.bone === 'string') && vec(x.at, 3) && vec(x.turn, 3))
    .map((x): Hold => ({ prop: x.prop as string, f: x.f as number, bone: x.bone as string | null, at: x.at as Hold['at'], turn: x.turn as Hold['turn'] }))
    .sort((a, b) => a.f - b.f)
  const pictures = (Array.isArray(c.pictures) ? (c.pictures as Record<string, unknown>[]) : []).flatMap((p, i): ClipPicture[] => {
    if (!p || typeof p.source !== 'string' || !Number.isInteger(p.f) || (p.f as number) < 0 || (p.f as number) > length || !(num(p.width, 0) > 0) || !(num(p.height, 0) > 0)) return []
    const points = Object.entries((p.points ?? {}) as Record<string, unknown>).filter(([, v]) => vec(v, 2) || vec(v, 3)) as [string, number[]][]
    const fit = p.fit as Record<string, unknown> | undefined
    return [{
      id: typeof p.id === 'string' ? p.id : `picture-${n}-${i}`, f: p.f as number, source: p.source, width: p.width as number, height: p.height as number, view: num(p.view, 0),
      ...(Number.isFinite(p.facing) ? { facing: p.facing as number } : {}),
      ...(points.length ? { points: Object.fromEntries(points) } : {}),
      ...(fit && num(fit.scale, 0) > 0 ? { fit: { view: num(fit.view, 0), scale: fit.scale as number, x: num(fit.x, 0), y: num(fit.y, 0) } } : {}),
    }]
  })
  return {
    id: typeof c.id === 'string' ? c.id : `clip-${n}`,
    name: typeof c.name === 'string' ? c.name : `Animation ${n + 1}`,
    fps: Math.min(240, Math.max(1, Math.round(num(c.fps, 30)))),
    length,
    loop: c.loop !== false,
    tracks,
    pins,
    ...(holds.length ? { holds } : {}),
    ...(pictures.length ? { pictures } : {}),
    ...(Array.isArray(c.springsOff) && c.springsOff.length ? { springsOff: c.springsOff.filter((x): x is string => typeof x === 'string') } : {}),
  }
}
