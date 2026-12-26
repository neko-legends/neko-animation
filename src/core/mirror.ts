import { Quaternion, Vector3 } from 'three'
import { setWorldRot, worldRot } from './ik'
import type { Rig } from './rig'

/** Rotation as seen in a mirror whose surface faces along `n`. */
export function mirrorQuat(q: Quaternion, n: Vector3): Quaternion {
  const v = new Vector3(q.x, q.y, q.z)
  v.addScaledVector(n, -2 * v.dot(n)).negate()
  return new Quaternion(v.x, v.y, v.z, q.w)
}

/**
 * Flips the pose on the model. 'swap' trades left and right; 'toRight' and 'toLeft' copy one side
 * onto the other and leave the rest alone. Returns the nodes that changed.
 */
export function mirrorPose(rig: Rig, mode: 'swap' | 'toRight' | 'toLeft'): number[] {
  const n = rig.leftward
  const turns = rig.nodes.map((node) => worldRot(node.object).multiply(node.restWorldQ.clone().invert()))
  const isLeft = (i: number): boolean => {
    const other = rig.mirror[i]!
    return rig.nodes[i]!.restWorldP.dot(n) > rig.nodes[other]!.restWorldP.dot(n)
  }
  const changed: number[] = []
  const hips = rig.human.get('center:hips')
  if (mode === 'swap' && hips !== undefined) {
    const node = rig.nodes[hips]!
    const parent = node.object.parent ? worldRot(node.object.parent) : new Quaternion()
    const move = node.object.position.clone().sub(node.rest.p).applyQuaternion(parent)
    move.addScaledVector(n, -2 * move.dot(n)).applyQuaternion(parent.invert())
    node.object.position.copy(node.rest.p).add(move)
    node.object.updateMatrixWorld(true)
  }
  rig.nodes.forEach((node, i) => {
    const from = rig.mirror[i]!
    if (mode !== 'swap' && (from === i || isLeft(i) !== (mode === 'toLeft'))) return
    setWorldRot(node.object, mirrorQuat(turns[from]!, n).multiply(node.restWorldQ))
    changed.push(i)
  })
  return changed
}
