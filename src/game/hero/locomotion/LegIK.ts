import * as THREE from 'three'
import type { PlannedFoot } from './FootPlanner'

interface Transform {
  targetPosition: THREE.Vector3
  targetRotation: THREE.Quaternion
}
interface Joint {
  parent: Transform
  child: Transform
  anchor1: THREE.Vector3
  anchor2: THREE.Vector3
}

const down = new THREE.Vector3(0, -1, 0)
const xAxis = new THREE.Vector3(1, 0, 0)

const calibration = (joint: Joint, next: Joint) => {
  const offset = new THREE.Vector3().subVectors(next.anchor1, joint.anchor2)
  return {
    length: offset.length(),
    rotation: new THREE.Quaternion().setFromUnitVectors(offset.normalize(), down),
  }
}

/** Solves the two leg segments using the actual joint anchors of the rigid-piece rig. */
export class LegIK {
  private upper
  private lower
  private soleVertices: Float32Array
  private ankleFromFoot: THREE.Vector3
  private hip = new THREE.Vector3()
  private knee = new THREE.Vector3()
  private ankle = new THREE.Vector3()
  private direction = new THREE.Vector3()
  private pole = new THREE.Vector3(0, 0, 1)
  private previousPole = new THREE.Vector3(0, 0, 1)
  private side = new THREE.Vector3()
  private up = new THREE.Vector3()
  private forward = new THREE.Vector3()
  private position = new THREE.Vector3()
  private soleNormal = new THREE.Vector3()
  private localNormal = new THREE.Vector3()
  private pivot = new THREE.Vector3()
  private localRotation = new THREE.Quaternion()
  private footRotation = new THREE.Quaternion()
  private footPosition = new THREE.Vector3()
  private basis = new THREE.Matrix4()
  reachError = 0

  constructor(
    private thigh: Joint,
    private shin: Joint,
    private ankleJoint: Joint,
    private boot: Joint,
    sole: THREE.Mesh,
  ) {
    this.upper = calibration(thigh, shin)
    this.lower = calibration(shin, ankleJoint)
    this.ankleFromFoot = boot.anchor2.clone().sub(boot.anchor1).add(ankleJoint.anchor2)
    const vertices = sole.geometry.getAttribute('position')
    this.soleVertices = new Float32Array(vertices.count * 3)
    for (let i = 0; i < vertices.count; i++) {
      this.position
        .fromBufferAttribute(vertices, i)
        .add(sole.position)
        .toArray(this.soleVertices, i * 3)
    }
  }

  private target(foot: PlannedFoot) {
    this.localRotation.setFromAxisAngle(xAxis, foot.pitch)
    this.footRotation.copy(foot.orientation).multiply(this.localRotation)
    this.localNormal.set(0, Math.cos(foot.pitch), -Math.sin(foot.pitch))
    // Use the extremal sole point in the contact normal. Its horizontal
    // coordinates define the heel/toe pivot on the unrolled support plane.
    let lowest = Infinity
    for (let i = 0; i < this.soleVertices.length; i += 3) {
      this.position.fromArray(this.soleVertices, i)
      const height = this.position.dot(this.localNormal)
      if (height < lowest) {
        lowest = height
        this.pivot.copy(this.position)
      }
    }
    this.soleNormal.set(0, 1, 0).applyQuaternion(foot.orientation)
    this.footPosition.copy(foot.position).addScaledVector(this.soleNormal, 0.002)
    this.position.set(0, 0, this.pivot.z).applyQuaternion(foot.orientation)
    this.pivot.set(0, this.pivot.y, this.pivot.z).applyQuaternion(this.footRotation)
    this.footPosition.add(this.position).sub(this.pivot)
    this.ankle.copy(this.ankleFromFoot).applyQuaternion(this.footRotation).add(this.footPosition)
  }

  prepare(foot: PlannedFoot) {
    if (!foot.initialized) return 0
    this.target(foot)
    if (foot.state !== 'stance') return 0
    const pelvis = this.thigh.parent
    this.hip.copy(this.thigh.anchor1).applyQuaternion(pelvis.targetRotation).add(pelvis.targetPosition)
    const reach = this.upper.length + this.lower.length - 0.012
    const horizontalSq = (this.hip.x - this.ankle.x) ** 2 + (this.hip.z - this.ankle.z) ** 2
    return Math.max(0, this.hip.y - this.ankle.y - Math.sqrt(Math.max(0, reach ** 2 - horizontalSq)))
  }

  solve(foot: PlannedFoot, heading: number) {
    this.reachError = 0
    if (!foot.initialized) return
    const { parent } = this.thigh
    this.hip.copy(this.thigh.anchor1).applyQuaternion(parent.targetRotation).add(parent.targetPosition)
    const upper = this.upper.length,
      lower = this.lower.length
    this.direction.subVectors(this.ankle, this.hip)
    const requested = this.direction.length()
    const min = Math.sqrt(upper ** 2 + lower ** 2 + 2 * upper * lower * Math.cos(2.45))
    const distance = THREE.MathUtils.clamp(requested, min, upper + lower - 0.001)
    this.reachError = Math.abs(distance - requested)
    if (requested > 0.0001) this.direction.divideScalar(requested)
    else this.direction.copy(down)
    this.pole.set(Math.sin(heading), 0, Math.cos(heading)).projectOnPlane(this.direction)
    if (this.pole.lengthSq() < 1e-5) this.pole.copy(this.previousPole).projectOnPlane(this.direction)
    if (this.pole.lengthSq() < 1e-5) this.pole.copy(down).projectOnPlane(this.direction)
    this.pole.normalize()
    this.previousPole.copy(this.pole)
    this.side.crossVectors(this.pole, this.direction).normalize()
    const along = (upper ** 2 - lower ** 2 + distance ** 2) / (2 * distance)
    const bend = Math.sqrt(Math.max(0, upper ** 2 - along ** 2))
    this.knee.copy(this.hip).addScaledVector(this.direction, along).addScaledVector(this.pole, bend)
    this.ankle.copy(this.hip).addScaledVector(this.direction, distance)
    this.placeSegment(this.thigh, this.hip, this.knee, this.upper.rotation)
    this.placeSegment(this.shin, this.knee, this.ankle, this.lower.rotation)
    this.ankleJoint.child.targetRotation.copy(this.footRotation)
    this.ankleJoint.child.targetPosition
      .copy(this.ankle)
      .sub(this.position.copy(this.ankleJoint.anchor2).applyQuaternion(this.footRotation))
    this.boot.child.targetRotation.copy(this.footRotation)
    this.boot.child.targetPosition
      .copy(this.ankleJoint.child.targetPosition)
      .add(this.position.subVectors(this.boot.anchor1, this.boot.anchor2).applyQuaternion(this.footRotation))
  }

  private placeSegment(joint: Joint, start: THREE.Vector3, end: THREE.Vector3, rest: THREE.Quaternion) {
    this.up.subVectors(start, end).normalize()
    this.forward.crossVectors(this.side, this.up).normalize()
    this.basis.makeBasis(this.side, this.up, this.forward)
    joint.child.targetRotation.setFromRotationMatrix(this.basis).multiply(rest)
    joint.child.targetPosition
      .copy(start)
      .sub(this.position.copy(joint.anchor2).applyQuaternion(joint.child.targetRotation))
  }
}
