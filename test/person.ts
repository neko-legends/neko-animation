// A human body as a character, and the ninja in an editor, for the tests of skin weights.
import fs from 'node:fs'
import { Bone, BufferAttribute, BufferGeometry, Group, MeshBasicMaterial, Skeleton, SkinnedMesh, Vector3, type Object3D } from 'three'
import { expect } from 'vitest'
import { Editor } from '../src/app/editor'
import { emptyClip } from '../src/core/clip'
import { findHelpers, withHelpers } from '../src/core/helpers'
import type { ProjectState } from '../src/core/project'
import { readBody } from '../src/core/reference'
import { buildRig, type Rig } from '../src/core/rig'
import type { MeshWeights } from '../src/core/skin'
import type { WeightReading } from '../src/core/weights'
import { noGraphics, withoutPictures } from './pumpkin'

const bytes = (path: string): ArrayBuffer => { const b = fs.readFileSync(new URL(path, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer }
export const PERSON = bytes('../public/body/person.bin')
export const NINJA = withoutPictures(new Uint8Array(bytes('../public/characters/ninja.glb')))
export const body = readBody(PERSON)

/** The body itself as a character. `stiff`: every corner hangs on one bone, the way a rig looks before anybody worked on it. */
export function person(stiff: boolean): Rig {
  const NAMES: Record<string, string> = { hips: 'Hips', spine1: 'Spine', spine2: 'Spine1', spine3: 'Spine2', neck: 'Neck', head: 'Head', shoulder: 'Shoulder', upperArm: 'Arm', lowerArm: 'ForeArm', hand: 'Hand', upperLeg: 'UpLeg', lowerLeg: 'Leg', foot: 'Foot', toes: 'ToeBase' }
  const ABOVE: Record<string, string> = { spine1: 'hips', spine2: 'spine1', spine3: 'spine2', neck: 'spine3', head: 'neck', shoulder: 'spine3', upperArm: 'shoulder', lowerArm: 'upperArm', hand: 'lowerArm', upperLeg: 'hips', lowerLeg: 'upperLeg', foot: 'lowerLeg', toes: 'foot' }
  const at = body.joints.T
  const bones = body.slots.map((s, j) => { const [side, part] = s.split(':') as [string, string]; const b = new Bone(); b.name = `${side === 'center' ? '' : side === 'left' ? 'Left' : 'Right'}${NAMES[part]}`; b.position.copy(at[j]!); return b })
  const root = new Group()
  root.add(bones[0]!)
  body.slots.forEach((s, j) => {
    const [side, part] = s.split(':') as [string, string]
    if (!ABOVE[part]) return
    const p = body.slots.findIndex((x) => x === `${side}:${ABOVE[part]}` || x === `center:${ABOVE[part]}`)
    bones[p]!.add(bones[j]!)
    bones[j]!.position.copy(at[j]!).sub(at[p]!)
  })
  const w = body.weights.Tplain
  const amounts = Float32Array.from(w.amounts, (x) => x / 255)
  if (stiff) for (let i = 0; i < amounts.length; i += 4) { const own = [...amounts.subarray(i, i + 4)]; const best = own.indexOf(Math.max(...own)); own.forEach((_, k) => { amounts[i + k] = k === best ? 1 : 0 }) }
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(Float32Array.from(body.shape.T), 3))
  g.setAttribute('skinIndex', new BufferAttribute(Uint16Array.from(w.joints), 4))
  g.setAttribute('skinWeight', new BufferAttribute(amounts, 4))
  g.setIndex(new BufferAttribute(Uint16Array.from(body.faces), 1))
  const mesh = new SkinnedMesh(g, new MeshBasicMaterial())
  mesh.name = 'Skin'
  root.add(mesh)
  root.updateMatrixWorld(true)
  mesh.bind(new Skeleton(bones))
  return buildRig(root)
}
export const mean = (r: readonly WeightReading[], part?: string): number => { const own = r.filter((x) => !part || x.part === part); return own.reduce((s, x) => s + x.mean, 0) / own.length }
export const pose = (r: readonly WeightReading[], name: string): WeightReading => r.find((x) => x.pose.startsWith(name))!

export const open = async (data = NINJA, more: Partial<ProjectState> = {}): Promise<Editor> => {
  const ed = new Editor()
  ed.bodyFile = async () => PERSON
  ed.on((e) => { if (e === 'model' || e === 'doc' || e === 'frame') ed.refresh() })
  const clip = emptyClip('Nothing')
  await ed.restore({ name: 'Ninja.glb', data }, { clips: [clip], active: clip.id, ik: [], customTips: [], props: [], natural: true, joints: {}, ...more }, new Map(), noGraphics)
  return ed
}
/** How much each bone holds of a corner, by its name. */
export const holds = (ed: Editor, mesh: number, w: MeshWeights, corner: number): Map<string, number> => {
  const out = new Map<string, number>()
  for (let k = 0; k < 4; k++) { const a = w.amounts[corner * 4 + k]!; if (a) { const n = ed.rig.nodes[ed.rig.byObject.get(ed.rig.meshes[mesh]!.skeleton.bones[w.joints[corner * 4 + k]!]!)!]!.label.replace('mixamorig:', ''); out.set(n, (out.get(n) ?? 0) + a) } }
  return out
}
export const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true }
/** What a mesh shows right now. */
export const shown = (mesh: SkinnedMesh): MeshWeights => {
  const [index, weight] = [mesh.geometry.getAttribute('skinIndex'), mesh.geometry.getAttribute('skinWeight')]
  return { joints: Uint16Array.from({ length: index.count * 4 }, (_, i) => index.getComponent(i >> 2, i & 3)), amounts: Float32Array.from({ length: index.count * 4 }, (_, i) => weight.getComponent(i >> 2, i & 3)) }
}

/** Where the skin is right now, at every `step`th corner. */
export const skin = (meshes: readonly SkinnedMesh[], step = 5): number[] => meshes.flatMap((m) => {
  const places = m.geometry.getAttribute('position')
  return Array.from({ length: Math.ceil(places.count / step) }, (_, i) => m.localToWorld(m.applyBoneTransform(i * step, new Vector3().fromBufferAttribute(places, i * step))).toArray()).flat()
})
/** How far the two places that are farthest apart are. */
export const apart = (a: readonly number[], b: readonly number[]): number => { expect(a.length).toBe(b.length); let most = 0; for (let i = 0; i < a.length; i += 3) most = Math.max(most, Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!, a[i + 2]! - b[i + 2]!)); return most }
/** The number of a bone. */
export const at = (rig: Rig, name: string): number => { const i = rig.nodes.findIndex((n) => n.label.replace('mixamorig:', '') === name); expect(i, name).toBeGreaterThanOrEqual(0); return i }
/** The same character with all the helper bones it can get. */
export const grown = (rig: Rig): Rig => withHelpers(rig, findHelpers(rig)).rig
export const skinned = (root: Object3D): SkinnedMesh[] => { const out: SkinnedMesh[] = []; root.traverse((o) => { if ((o as SkinnedMesh).isSkinnedMesh) out.push(o as SkinnedMesh) }); return out }

let one: Promise<Editor> | undefined
/** The ninja with helpers, and an animation that bends every joint. Only to look at: it is always the same one. */
export const made = (): Promise<Editor> => (one ??= (async () => { const ed = await open(); await ed.addHelpers(); await ed.addWeightTest(); return ed })())
