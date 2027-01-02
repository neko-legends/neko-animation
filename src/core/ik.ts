import { Matrix4, Quaternion, Vector3, type Object3D } from 'three'
import { partOfTurn } from './helper-step'

export interface LimbSolve {
  /** Turn to apply to the upper bone, then to the middle bone, in world space. */
  readonly upper: Quaternion
  readonly middle: Quaternion
  /** False when the target is further than the limb is long. */
  readonly reached: boolean
}

const basis = (dir: Vector3, normal: Vector3): Quaternion => {
  const x = dir.clone().normalize()
  const z = normal.clone().addScaledVector(x, -normal.dot(x)).normalize()
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, new Vector3().crossVectors(z, x), z))
}

function perpendicular(v: Vector3): Vector3 {
  const other = Math.abs(v.y) < 0.9 * v.length() ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)
  return other.addScaledVector(v, -other.dot(v) / v.lengthSq()).normalize()
}

/**
 * Two-bone IK. Bends the limb a-b-c so that c lands on `target`.
 *
 * The bend keeps the direction the limb already bends in. A nearly straight limb has no such
 * direction, so `hint` (which way this knee or elbow naturally points) takes over smoothly;
 * that is what stops knees from flipping.
 */
export function solveTwoBone(a: Vector3, b: Vector3, c: Vector3, target: Vector3, hint: Vector3): LimbSolve {
  const upperLen = b.distanceTo(a)
  const lowerLen = c.distanceTo(b)
  const size = upperLen + lowerLen
  const toTarget = target.clone().sub(a)
  const wanted = toTarget.length()
  const longest = size * 0.99995
  const shortest = Math.abs(upperLen - lowerLen) + size * 1e-4
  const dist = Math.min(longest, Math.max(shortest, wanted))

  const line = c.clone().sub(a)
  if (line.length() < size * 1e-5) line.copy(b).sub(a)
  line.normalize()
  const aim = wanted < size * 1e-6 ? line.clone() : toTarget.divideScalar(wanted)

  const bent = b.clone().sub(a)
  bent.addScaledVector(line, -bent.dot(line))
  const pull = hint.clone().addScaledVector(line, -hint.dot(line))
  if (pull.length() > 1e-6) pull.normalize()
  const pole = bent.divideScalar(size)
  // 0 when clearly bent, 1 when straight.
  const straight = 1 - Math.min(1, pole.length() / 0.06)
  pole.addScaledVector(pull, 0.06 * straight * straight + 1e-7)
  if (pole.length() < 1e-9) pole.copy(perpendicular(line))
  pole.normalize()

  const swing = new Quaternion().setFromUnitVectors(line, aim)
  const newPole = pole.clone().applyQuaternion(swing)
  const cos = Math.min(1, Math.max(-1, (upperLen * upperLen + dist * dist - lowerLen * lowerLen) / (2 * upperLen * dist)))
  const sin = Math.sqrt(1 - cos * cos)
  const elbow = a.clone().addScaledVector(aim, cos * upperLen).addScaledVector(newPole, sin * upperLen)
  const end = a.clone().addScaledVector(aim, dist)

  const oldNormal = new Vector3().crossVectors(line, pole)
  const newNormal = new Vector3().crossVectors(aim, newPole)
  const turn = (from: Vector3, to: Vector3): Quaternion => basis(to, newNormal).multiply(basis(from, oldNormal).invert())
  const upper = turn(b.clone().sub(a), elbow.clone().sub(a))
  const lower = turn(c.clone().sub(b), end.clone().sub(elbow))
  return {
    upper,
    // The upper bone already carries the middle one along, so take that part out again.
    middle: lower.multiply(upper.clone().invert()),
    reached: wanted <= size * 1.0005,
  }
}

const parentQ = new Quaternion()
const worldQ = new Quaternion()
const square = new Matrix4()
const [side0, side1, side2] = [new Vector3(), new Vector3(), new Vector3()]

/**
 * Where a part faces. The sides of a part that turns inside a stretched one are not square to each other. Read
 * as they are, that would be no clean turn, and it would jump while the part turns evenly.
 */
export function facingOf(m: Matrix4, to: Quaternion = new Quaternion()): Quaternion {
  const size = m.determinant()
  if (!size) return to.identity()
  side0.setFromMatrixColumn(m, 0).normalize()
  if (size < 0) side0.negate()
  side1.setFromMatrixColumn(m, 1)
  side1.addScaledVector(side0, -side0.dot(side1)).normalize()
  return to.setFromRotationMatrix(square.makeBasis(side0, side1, side2.crossVectors(side0, side1)))
}

export const worldPos = (o: Object3D): Vector3 => new Vector3().setFromMatrixPosition(o.matrixWorld)
export const worldRot = (o: Object3D, to?: Quaternion): Quaternion => { o.updateWorldMatrix(true, false); return facingOf(o.matrixWorld, to) }

/** A turn of the scene, as the same turn seen from inside a part. Also right for parts that are mirrored. */
export function turnInside(m: Matrix4, turn: Quaternion): Quaternion {
  const flip = m.determinant() < 0 ? -1 : 1
  side0.setFromMatrixColumn(m, 0).normalize()
  side1.setFromMatrixColumn(m, 1).normalize()
  side2.setFromMatrixColumn(m, 2).normalize()
  const v = new Vector3(turn.x, turn.y, turn.z)
  return new Quaternion(v.dot(side0) * flip, v.dot(side1) * flip, v.dot(side2) * flip, turn.w).normalize()
}

/** The way back from `turnInside`: a turn seen from inside a part, as the turn of the scene that it is. */
export function turnOutside(m: Matrix4, turn: Quaternion): Quaternion {
  side0.setFromMatrixColumn(m, 0).normalize()
  side1.setFromMatrixColumn(m, 1).normalize()
  side2.setFromMatrixColumn(m, 2).normalize()
  // The sides of a part that is stretched at an angle are not square to each other.
  const [a, b, c] = [side1.clone().cross(side2), side2.clone().cross(side0), side0.clone().cross(side1)]
  const k = (m.determinant() < 0 ? -1 : 1) / side0.dot(a)
  const v = a.multiplyScalar(turn.x).addScaledVector(b, turn.y).addScaledVector(c, turn.z).multiplyScalar(k)
  return new Quaternion(v.x, v.y, v.z, turn.w).normalize()
}

/** Sets a node's rotation so that it faces `q` in the world. Its parent must be up to date. */
export function setWorldRot(o: Object3D, q: Quaternion): void {
  if (o.parent && o.parent.matrixWorld.determinant() < 0) {
    // Inside a mirrored part a turn goes the other way round.
    o.updateMatrixWorld(true)
    worldRot(o, parentQ)
    o.quaternion.premultiply(turnInside(o.parent.matrixWorld, q.clone().multiply(parentQ.invert()))).normalize()
    o.updateMatrixWorld(true)
    return
  }
  if (o.parent) worldRot(o.parent, parentQ)
  else parentQ.identity()
  o.quaternion.copy(parentQ.invert().multiply(q)).normalize()
  o.updateMatrixWorld(true)
}

/** A part of a turn: so much of its bend, and so much of its twist about an axis. Without an axis both go the same part of the way. */
export const partOf = (q: Quaternion, swing: number, turn: number, axis?: Vector3): Quaternion => new Quaternion(...partOfTurn(q.toArray(), { swing, turn, axis: axis?.toArray() }))

/** Turns a node by a world-space rotation, about its own joint. */
export function turnInWorld(o: Object3D, turn: Quaternion): void {
  worldRot(o, worldQ)
  setWorldRot(o, turn.clone().multiply(worldQ))
}
