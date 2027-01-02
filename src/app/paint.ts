import { BufferAttribute, BufferGeometry, Color, DoubleSide, Group, MeshLambertMaterial, SkinnedMesh } from 'three'
import type { Rig } from '../core/rig'

/** From nothing to all of it: gets brighter all the way, so it also reads without seeing colours. */
export const RAMP = ['#262b45', '#5b2f8c', '#b8377a', '#f8765c', '#fdd58a', '#fffbd0'] as const
const ramp = RAMP.map((c) => new Color(c))
const NOTHING = new Color('#5a5d6b')

/** The skin in colours that say which bone moves it, in place of the model itself. The model stays as it is: this is a copy that bends with it. */
export class Paint {
  readonly root = new Group()
  private rig: Rig | undefined
  private coats: { mesh: SkinnedMesh; coat: SkinnedMesh }[] = []
  private readonly material = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide })

  constructor() { this.root.visible = false }

  /** Colours for one bone, or with -1 a colour for each bone. */
  show(rig: Rig, bone: number): void {
    if (rig !== this.rig) this.dress(rig)
    const c = new Color()
    for (const { mesh, coat } of this.coats) {
      const from = mesh.geometry
      const to = coat.geometry
      for (const name of ['skinIndex', 'skinWeight']) to.setAttribute(name, from.getAttribute(name))
      const [index, weight, color] = [from.getAttribute('skinIndex'), from.getAttribute('skinWeight'), to.getAttribute('color')]
      const nodes = mesh.skeleton.bones.map((b) => rig.byObject.get(b) ?? -1)
      const own = nodes.map((n) => new Color().setHSL((n * 0.618034) % 1, 0.55, n % 2 ? 0.5 : 0.66))
      for (let i = 0; i < index.count; i++) {
        c.setRGB(0, 0, 0)
        let most = 0
        for (let k = 0; k < 4; k++) {
          const w = weight.getComponent(i, k)
          if (!w) continue
          const j = index.getComponent(i, k)
          if (bone < 0) { const o = own[j]; if (o) { c.r += o.r * w; c.g += o.g * w; c.b += o.b * w } } else if (nodes[j] === bone) most += w
        }
        if (bone >= 0) {
          const at = Math.min(1, most) * (ramp.length - 1)
          if (most < 0.004) c.copy(NOTHING)
          else c.lerpColors(ramp[Math.floor(at)]!, ramp[Math.min(ramp.length - 1, Math.floor(at) + 1)]!, at % 1)
        }
        color.setXYZ(i, c.r, c.g, c.b)
      }
      color.needsUpdate = true
    }
  }

  private dress(rig: Rig): void {
    for (const { coat } of this.coats) coat.geometry.dispose()
    this.root.clear()
    this.rig = rig
    this.coats = rig.meshes.map((mesh) => {
      const g = new BufferGeometry()
      const from = mesh.geometry
      for (const name of ['position', 'normal', 'skinIndex', 'skinWeight']) { const a = from.getAttribute(name); if (a) g.setAttribute(name, a) }
      g.setAttribute('color', new BufferAttribute(new Float32Array(from.getAttribute('position').count * 3), 3))
      g.setIndex(from.index)
      g.morphAttributes = from.morphAttributes
      g.morphTargetsRelative = from.morphTargetsRelative
      const coat = new SkinnedMesh(g, this.material)
      coat.bindMode = mesh.bindMode
      coat.bind(mesh.skeleton, mesh.bindMatrix)
      // It is wherever the mesh is, whatever that hangs from.
      coat.matrixWorldAutoUpdate = false
      coat.matrixAutoUpdate = false
      coat.matrixWorld = mesh.matrixWorld
      coat.bindMatrixInverse = mesh.bindMatrixInverse
      if (mesh.morphTargetInfluences) coat.morphTargetInfluences = mesh.morphTargetInfluences
      coat.frustumCulled = false
      coat.castShadow = true
      this.root.add(coat)
      return { mesh, coat }
    })
  }
}
