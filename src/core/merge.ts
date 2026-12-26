import { Bone, SkinnedMesh, type Object3D } from 'three'

/**
 * three.js's FBX loader gives every mesh its own copy of a shared bone, nested inside each other,
 * so a 50-bone character with many meshes ends up with thousands. This makes them one bone again.
 */
export function mergeRepeatedBones(root: Object3D): number {
  const keep = new Map<Object3D, Object3D>()
  const id = (o: Object3D): unknown => (o as { ID?: unknown }).ID
  const same = (a: Object3D, b: Object3D): boolean => (a as Bone).isBone && (b as Bone).isBone && a.name === b.name && id(a) === id(b)
  root.traverse((o) => {
    const p = o.parent
    // The loader leaves the copies exactly on top of the bone they belong to.
    if (p && same(o, p) && o.position.length() < 1e-9 && Math.abs(o.quaternion.w) > 1 - 1e-9) keep.set(o, keep.get(p) ?? p)
  })
  if (!keep.size) return 0
  root.traverse((o) => {
    const s = (o as SkinnedMesh).isSkinnedMesh ? (o as SkinnedMesh).skeleton : undefined
    if (s) s.bones = s.bones.map((b) => (keep.get(b) as Bone | undefined) ?? b)
  })
  for (const [copy, real] of keep) {
    for (const child of [...copy.children]) if (!keep.has(child)) real.add(child)
  }
  for (const copy of keep.keys()) copy.removeFromParent()
  root.updateMatrixWorld(true)
  return keep.size
}
