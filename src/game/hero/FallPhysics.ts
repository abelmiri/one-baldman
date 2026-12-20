import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'

type Link = {
  parent: { body: RAPIER.RigidBody }
  child: { body: RAPIER.RigidBody; mesh: THREE.Mesh }
  anchor1: THREE.Vector3
  anchor2: THREE.Vector3
} & ({ axis: THREE.Vector3; limits: [number, number] } | { axis?: undefined; limits: [number, number, number] })

type Drive = { joint: RAPIER.ImpulseJoint; pose: (strength: number, side: number) => void }
const axes = [RAPIER.JointAxis.AngX, RAPIER.JointAxis.AngY, RAPIER.JointAxis.AngZ]

/** A temporary articulated body. Rapier solves limits, contacts and muscles together. */
export class FallPhysics {
  private drives: Drive[] = []
  private hold = 0
  private side = 0
  private ray = new RAPIER.Ray(new THREE.Vector3(), new THREE.Vector3())
  private inverse = new THREE.Quaternion()
  private velocity = new THREE.Vector3()
  supported = false
  strength = 0

  constructor(
    private world: RAPIER.World,
    links: Link[],
    private chest: RAPIER.RigidBody,
  ) {
    for (const link of links) this.connect(link)
  }

  private connect(link: Link) {
    const { parent, child, anchor1, anchor2 } = link
    const id: string = child.mesh.userData.partId
    const sign = id.startsWith('left') ? 1 : -1
    if (link.axis) {
      const joint = this.world.createImpulseJoint(
        RAPIER.JointData.revolute(anchor1, anchor2, link.axis),
        parent.body,
        child.body,
        true,
      ) as RAPIER.RevoluteImpulseJoint
      joint.setContactsEnabled(false)
      joint.setLimits(...link.limits)
      joint.configureMotorModel(RAPIER.MotorModel.AccelerationBased)
      const flexion = id.endsWith('Forearm') ? -2.25 : id.endsWith('Shin') ? 1.08 : -0.18
      this.drives.push({
        joint,
        pose: (strength, side) => {
          const curl = strength * (1 + sign * side * 0.06)
          joint.configureMotorPosition(flexion * curl, 950 * strength, 42 * strength)
          joint.setMotorMaxForce(65 * strength)
        },
      })
      return
    }

    const binding = this.world.createImpulseJoint(
      RAPIER.JointData.spherical(anchor1, anchor2),
      parent.body,
      child.body,
      true,
    )
    binding.setContactsEnabled(false)
    const raw = this.world.impulseJoints.raw
    const joint = new RAPIER.SphericalImpulseJoint(raw, this.world.bodies, binding.handle)
    axes.forEach((axis, i) => {
      // The typed spherical wrapper only exposes motors in Rapier 0.21.
      raw.jointSetLimits(joint.handle, Number(axis), -link.limits[i], link.limits[i])
      joint.configureMotorModel(axis, RAPIER.MotorModel.AccelerationBased)
    })
    const shoulder = id.endsWith('Shoulder')
    const hip = id.endsWith('Thigh')
    const flex = shoulder
      ? -1.78
      : hip
        ? -0.58
        : id === 'head'
          ? 0.35
          : id === 'chest' || id === 'abdomen'
            ? 0.19
            : 0.06
    const target = new THREE.Quaternion()
    const angles = new THREE.Euler()
    this.drives.push({
      joint,
      pose: (strength, side) => {
        angles.set(
          flex * strength * (1 + (hip || shoulder ? sign * side * 0.1 : 0)),
          shoulder ? -sign * 0.8 * strength : 0,
          shoulder ? -sign * 0.85 * strength : hip ? 0.1 * sign * strength : 0,
        )
        target.setFromEuler(angles)
        for (let i = 0; i < 3; i++) {
          // Angular coordinates in Rapier are 2 asin(q_i) in the parent frame.
          const position = 2 * Math.asin(i === 0 ? target.x : i === 1 ? target.y : target.z)
          joint.configureMotorPosition(axes[i], position, 1100 * strength, 48 * strength)
          joint.setMotorMaxForce(axes[i], 90 * strength)
        }
      },
    })
  }

  brace(normal: THREE.Vector3Like, speed: number) {
    this.hold = Math.max(this.hold, THREE.MathUtils.clamp(speed / 18, 0.28, 0.72))
    this.inverse.copy(this.chest.rotation()).invert()
    this.side = -this.velocity.copy(normal).applyQuaternion(this.inverse).x
  }

  update(dt: number, filter: (collider: RAPIER.Collider) => boolean) {
    this.hold = Math.max(0, this.hold - dt)
    const velocity = this.velocity.copy(this.chest.linvel())
    const speed = velocity.length()
    const falling = !this.supported && velocity.y < -0.9
    if (speed > 2) {
      this.ray.origin = this.chest.translation()
      this.ray.dir = velocity.divideScalar(speed)
      const hit = this.world.castRayAndGetNormal(
        this.ray,
        0.32 + speed * 0.27,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        filter,
      )
      if (hit && this.velocity.dot(hit.normal) < -0.2) this.brace(hit.normal, speed)
    }
    const target = this.hold > 0 ? 1 : falling ? 0.94 : 0
    if (!target && !this.strength) return
    this.strength = THREE.MathUtils.damp(this.strength, target, target ? 15 : 4, dt)
    if (this.strength < 0.01) this.strength = 0
    for (const drive of this.drives) drive.pose(this.strength, this.side)
  }

  dispose() {
    for (const { joint } of this.drives) this.world.removeImpulseJoint(joint, true)
    this.drives.length = 0
  }
}
