import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm'
import { LoadingManager, type AnimationClip, type Group, type Object3D, type Texture, type WebGLRenderer } from 'three'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import type { FbxImage } from '../core/fbx'
import { makeMannequin } from '../core/mannequin'
import { mergeRepeatedBones } from '../core/merge'
import type { ModelFile } from '../core/project'
import { buildRig, type HumanSlot, type Rig } from '../core/rig'

export interface LoadedModel {
  readonly file: ModelFile
  readonly rig: Rig
  readonly clips: readonly AnimationClip[]
  /** Node numbers in the file, for models we can write back into unchanged. */
  readonly nodeOf?: (o: Object3D) => number | undefined
  readonly update?: (dt: number) => void
  /** Centimetres in one unit of this model. */
  readonly unit: number
  /** A texture's picture exactly as it is stored in the file, when that can be used elsewhere. */
  readonly storedImage?: (t: Texture) => Promise<FbxImage | undefined>
}

const VRM_SLOTS: Record<string, string> = { hips: 'hips', neck: 'neck', head: 'head', spine: 'spine1', chest: 'spine2', upperChest: 'spine3' }

function vrmBones(vrm: VRM): Map<HumanSlot, Object3D> {
  const out = new Map<HumanSlot, Object3D>()
  for (const [name, bone] of Object.entries(vrm.humanoid.humanBones)) {
    if (!bone) continue
    const sided = /^(left|right)(.+)$/.exec(name)
    let slot: string | undefined
    if (sided) {
      const part = sided[2]!
      const finger = /^(Thumb|Index|Middle|Ring|Little)(Metacarpal|Proximal|Intermediate|Distal)$/.exec(part)
      if (finger) {
        const joints = finger[1] === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal']
        slot = `${sided[1]}:${finger[1]!.toLowerCase()}${joints.indexOf(finger[2]!) + 1}`
      } else slot = `${sided[1]}:${part[0]!.toLowerCase()}${part.slice(1)}`
    } else if (VRM_SLOTS[name]) slot = `center:${VRM_SLOTS[name]}`
    if (slot) out.set(slot as HumanSlot, bone.node)
  }
  return out
}

export function mannequinModel(): LoadedModel {
  return { file: { name: 'Mannequin' }, rig: buildRig(makeMannequin()), clips: [], unit: 100 }
}

export const MODEL_TYPES = ['glb', 'gltf', 'vrm', 'fbx']
export const extension = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toLowerCase()

export async function loadModel(file: ModelFile, renderer: WebGLRenderer): Promise<LoadedModel> {
  if (!file.data) return mannequinModel()
  const type = extension(file.name)
  if (type === 'fbx') {
    // Textures an FBX only points to are not in the file; skip them instead of failing.
    const root: Group = new FBXLoader(new LoadingManager()).parse(file.data, '')
    mergeRepeatedBones(root)
    return { file, rig: buildRig(root, root.animations), clips: root.animations, unit: Number(root.userData.unitScaleFactor) || 1 }
  }
  if (!MODEL_TYPES.includes(type)) throw new Error(`"${file.name}" is not a model I can open. Use GLB, GLTF, VRM or FBX.`)
  const draco = new DRACOLoader()
  const ktx2 = new KTX2Loader().detectSupport(renderer)
  const loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder)
  loader.register((parser) => new VRMLoaderPlugin(parser, { autoUpdateHumanBones: false }))
  try {
    const gltf = await loader.parseAsync(file.data, '')
    const vrm = gltf.userData.vrm as VRM | undefined
    if (vrm) VRMUtils.rotateVRM0(vrm)
    const rig = buildRig(gltf.scene, gltf.animations, vrm ? vrmBones(vrm) : undefined)
    const nodeOf = (o: Object3D): number | undefined => {
      for (let p: Object3D | null = o; p; p = p.parent) {
        const n = gltf.parser.associations.get(p)?.nodes
        if (n !== undefined) return n
        // A mesh with several materials is a group of meshes; the group is the node.
        if (!(p as { isMesh?: boolean }).isMesh) return undefined
      }
      return undefined
    }
    const isGlb = new DataView(file.data).getUint32(0, true) === 0x46546c67
    return {
      file, rig, clips: gltf.animations, unit: 100,
      storedImage: async (t) => {
        const { textures = [], images = [] } = gltf.parser.json as { textures?: { source?: number }[]; images?: { bufferView?: number; mimeType?: string }[] }
        const at = gltf.parser.associations.get(t)?.textures
        const image = at === undefined ? undefined : images[textures[at]?.source ?? -1]
        const ext = image?.mimeType === 'image/png' ? 'png' : image?.mimeType === 'image/jpeg' ? 'jpg' : undefined
        if (image?.bufferView === undefined || !ext) return undefined
        return { data: new Uint8Array((await gltf.parser.getDependency('bufferView', image.bufferView)) as ArrayBuffer), ext }
      },
      ...(isGlb ? { nodeOf } : {}),
      ...(vrm ? { update: (dt: number) => { for (const m of vrm.materials ?? []) (m as unknown as { update?: (d: number) => void }).update?.(dt) } } : {}),
    }
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e)
    if (/Failed to (load|fetch)|Unable to load|URL/i.test(text) && type === 'gltf') throw new Error('This .gltf keeps its data in separate files. Please export it as one .glb file.')
    throw e
  } finally {
    draco.dispose()
    ktx2.dispose()
  }
}
