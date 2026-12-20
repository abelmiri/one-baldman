import { armScale, armX, armY, legY, standingHeight, torsoY } from './Proportions'
import { movingSurfaces } from '../destruction/FallingStoreys'
import { HARD_IMPACT } from '../ImpactTime'
import { FallPhysics } from './FallPhysics'
import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { CharacterAnimation, type GetUpStyle, type LimbPose } from './CharacterAnimation'
import { addHeroAppearance } from './HeroAppearance'
import { LegIK } from './locomotion/LegIK'
import type { GroundHit } from './locomotion/FootPlanner'

export type WaterBodyPart = {
  body: RAPIER.RigidBody
  waterAxis: THREE.Vector3
  waterRadius: number
  waterBox?: THREE.Vector3 // inner half-extents of the rounded Rapier collider
}
type Part = WaterBodyPart & {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  label: string
  previousPosition: THREE.Vector3
  previousRotation: THREE.Quaternion
  previousVelocity: THREE.Vector3
  targetPosition: THREE.Vector3
  targetRotation: THREE.Quaternion
}
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const STAND_HEIGHT = standingHeight + 0.04
const MAX_STEP_HEIGHT = 0.4
const RUN_SPEED = 6.40332
const FLIGHT_BOOST_DURATION = 3.5
const FLIGHT_BOOST_RELEASE_DURATION = 0.65

type PoseLink = {
  parent: Part
  child: Part
  anchor1: THREE.Vector3
  anchor2: THREE.Vector3
} & ({ axis: THREE.Vector3; limits: [number, number] } | { axis?: undefined; limits: [number, number, number] })

// Physical bodies never collide with the cape. Kinematic copies provide its
// collision surface and collar anchors, including while the real body ragdolls.
const BODY_GROUPS = 0x0004000d // scenery, other limbs and falling storeys
const GROUND_MOVEMENT_GROUPS = 0x00040001
const CAPE_PROXY_GROUPS = 0x00080002
const CAPE_CHEST_PROXY_GROUPS = 0x00280002
const COLLAR_PROXY_GROUPS = 0x00100002

type OceanSurface = (position: THREE.Vector3Like) => number | undefined

type ImpactHandler = (point: THREE.Vector3Like, normal: THREE.Vector3Like, speed: number) => void
type ContactHandler = (
  collider: RAPIER.Collider,
  point: THREE.Vector3Like,
  normal: THREE.Vector3Like,
  speed: number,
) => void
type FlightContactHandler = (
  collider: RAPIER.Collider,
  from: THREE.Vector3Like,
  to: THREE.Vector3Like,
  normal: THREE.Vector3Like,
  speed: number,
) => void

/** Animated kinematic character; switches to a dynamic ragdoll on impact or X. */
export class Ragdoll {
  readonly parts = new Map<string, Part>()
  readonly meshes: THREE.Object3D[] = []
  private fall?: FallPhysics
  private poseLinks: PoseLink[] = []
  private legs: LegIK[]
  private controller: RAPIER.KinematicCharacterController
  readonly capeBodies = new Map<string, RAPIER.RigidBody>()
  private released = false
  private collisionProtected = false
  private heldSupportHeight: number | null = null
  private breakingFlight = false
  private flightContact?: FlightContactHandler
  private impactPassThrough?: (collider: RAPIER.Collider, speed: number) => boolean
  private flightBuilding?: (collider: RAPIER.Collider) => object | undefined
  private flightSweepShape = new RAPIER.Ball(1.65)
  private flightSweepHits = new Set<object>()
  private flightFrom = new THREE.Vector3()
  private flightTo = new THREE.Vector3()
  private recovery: {
    style: GetUpStyle
    age: number
    duration: number
    height: number
    rotation: THREE.Quaternion
  } | null = null
  private releasePose = new Map<Part, THREE.Quaternion>()
  private blendAge = Infinity
  private direction = new THREE.Vector3()
  private moveVelocity = new THREE.Vector3()
  private running = false
  private flightHeld = false
  private ascentHeld = false
  private descending = false
  private viewDirection = new THREE.Vector3(0, 0, 1)
  private flightBoost = 0
  private aiming = false
  private airborne = false
  private swimming = false
  private swimStep = new THREE.Vector3()
  private swimWaterOffset = 0
  private swimMouth = new THREE.Vector3()
  private swimLookAhead = new THREE.Vector3()
  private falling = false
  private flightBlend = 0
  private flightPitch = 0
  private flightBank = 0
  private flightAge = 0
  private verticalVelocity = 0
  private landingImpact = 0
  private turnRate = 0
  private animation = new CharacterAnimation()
  private measuredVelocity = new THREE.Vector3()
  private pelvisPosition = new THREE.Vector3()
  private pelvisRotation = new THREE.Quaternion()
  private platformDelta = new THREE.Vector3()
  private previousPlatformDelta = new THREE.Vector3()
  private groundMove = new THREE.Vector3()
  private reachDrop = 0
  private poseDt = 1 / 60
  private poseResponse = 14
  private ballTargets = new Map<string, THREE.Vector3>()
  private hingeTargets = new Map<string, number>()
  private ballLimits = new Map<string, [number, number, number]>()
  private hingeLimits = new Map<string, [number, number]>()
  private ownBodies = new Set<number>()
  private ownColliders = new Set<number>()
  private movementPassThrough = new Set<number>()
  private movementFilter = (collider: RAPIER.Collider) =>
    !this.ownColliders.has(collider.handle) && !this.movementPassThrough.has(collider.handle)
  private groundRay = new RAPIER.Ray(v(0, 0, 0), v(0, -1, 0))
  private groundHeight = 0.04
  private reportedGroundHeight = 0.04
  private flightRotation = new THREE.Quaternion()
  private flightTravel = new THREE.Vector3()
  private headAim = new THREE.Quaternion()
  private headShare = new THREE.Quaternion()
  private headEuler = new THREE.Euler(0, 0, 0, 'XYZ')
  private flightEuler = new THREE.Euler(0, 0, 0, 'YXZ')
  private sitting = false
  private blowing = false
  private sitBlend = 0
  private heading = 0
  private standHeight = STAND_HEIGHT
  private torsoTarget = new THREE.Quaternion()
  private seat: THREE.Group
  private seatBody: RAPIER.RigidBody
  private seatVisible = false
  private seatColliding = false
  private supportTarget: THREE.Vector3
  private standing = false
  private q1 = new THREE.Quaternion()
  private q2 = new THREE.Quaternion()
  private velocity = new THREE.Vector3()
  private position = new THREE.Vector3()
  private impactTime = 0
  private lastImpactTime = -Infinity
  private lastImpactPosition = new THREE.Vector3()
  private impactPoint = new THREE.Vector3()
  private impactNormal = new THREE.Vector3()
  private contactPoint = new THREE.Vector3()
  private contactNormal = new THREE.Vector3()
  private impactVelocity = new THREE.Vector3()
  readonly appearance: ReturnType<typeof addHeroAppearance>

  /** Muscle engagement, useful for inspecting the physical protective reflex. */
  get protectionStrength() {
    return this.fall?.strength ?? 0
  }

  constructor(
    private world: RAPIER.World,
    private scene: THREE.Scene,
    z: number,
    standing: boolean,
    private onImpact: ImpactHandler = () => {},
    onAppearanceReady = () => {},
  ) {
    const point = (x: number, y: number, depth = 0) => v(x, y, z + depth)
    const box = (
      id: string,
      label: string,
      center: THREE.Vector3,
      size: THREE.Vector3,
      mass: number,
      color: string,
    ) => {
      const round = 0.025
      const core = size.clone().addScalar(-round)
      return this.addPart(
        id,
        label,
        center,
        new RoundedBoxGeometry(size.x * 2, size.y * 2, size.z * 2, 3, 0.045),
        RAPIER.ColliderDesc.roundCuboid(core.x, core.y, core.z, round),
        mass,
        color,
        round,
        undefined,
        core,
      )
    }
    const ball = (id: string, label: string, center: THREE.Vector3, radius: number, mass: number, color: string) =>
      this.addPart(
        id,
        label,
        center,
        new THREE.SphereGeometry(radius, 24, 16),
        RAPIER.ColliderDesc.ball(radius),
        mass,
        color,
        radius,
      )
    const limb = (id: string, label: string, a: THREE.Vector3, b: THREE.Vector3, radius: number, mass: number) => {
      const length = a.distanceTo(b)
      const rotation = new THREE.Quaternion().setFromUnitVectors(v(0, 1, 0), b.clone().sub(a).normalize())
      const geometry = new THREE.CapsuleGeometry(radius, Math.max(0.01, length - radius * 2), 6, 16)
      geometry.applyQuaternion(rotation)
      return this.addPart(
        id,
        label,
        a.clone().add(b).multiplyScalar(0.5),
        geometry,
        RAPIER.ColliderDesc.capsule(Math.max(0.005, length / 2 - radius), radius).setRotation(rotation),
        mass,
        '#234db2',
        radius,
        b
          .clone()
          .sub(a)
          .normalize()
          .multiplyScalar(Math.max(0.005, length / 2 - radius)),
      )
    }

    const pelvis = box('pelvis', 'لگن', point(0, torsoY(1.13)), v(0.265, 0.145, 0.16), 9, '#234db2')
    const abdomen = box('abdomen', 'شکم و کمر', point(0, torsoY(1.43)), v(0.215, 0.103, 0.135), 6, '#234db2')
    const chest = box('chest', 'سینه', point(0, 1.77), v(0.3, 0.2, 0.17), 12, '#234db2')
    const neck = ball('neck', 'گردن', point(0, 2.055), 0.085, 0.8, '#efad87')
    const head = ball('head', 'سر', point(0, 2.295), 0.19, 4, '#efad87')
    this.spherical(pelvis, abdomen, point(0, torsoY(1.3)), [0.45, 0.5, 0.35])
    this.spherical(abdomen, chest, point(0, torsoY(1.565)), [0.4, 0.5, 0.35])
    this.spherical(chest, neck, point(0, 1.99), [0.45, 0.55, 0.35])
    this.spherical(neck, head, point(0, 2.12), [1.05, 0.8, 0.5])

    for (const sign of [-1, 1]) {
      const side = sign === -1 ? 'right' : 'left'
      const label = sign === -1 ? 'راست' : 'چپ'
      const shoulder = ball(`${side}Shoulder`, `شانهٔ ${label}`, point(sign * 0.385, 1.91), 0.13, 1, '#234db2')
      const elbow = point(sign * armX(0.68), armY(1.48))
      const wrist = point(sign * armX(0.82), armY(1.12))
      const upperArm = limb(
        `${side}UpperArm`,
        `بازوی ${label}`,
        point(sign * 0.445, 1.86),
        elbow,
        0.112 * armScale,
        2.3,
      )
      const forearm = limb(`${side}Forearm`, `ساعد ${label}`, elbow, wrist, 0.087 * armScale, 1.4)
      const hand = box(
        `${side}Hand`,
        `دست و مچ ${label}`,
        point(sign * armX(0.85), armY(0.995), 0.015),
        v(0.075, 0.1, 0.055).multiplyScalar(armScale),
        0.6,
        '#efad87',
      )
      this.spherical(chest, shoulder, point(sign * 0.3, 1.91), [2.8, 1.3, 1.5])
      this.hinge(shoulder, upperArm, point(sign * 0.445, 1.86), v(0, 0, sign), -0.35, 1.65)
      this.hinge(upperArm, forearm, elbow, v(1, 0, 0), -2.5, 0.08)
      this.spherical(forearm, hand, wrist, [0.9, 0.55, 0.6])

      const hip = point(sign * 0.17, legY(1.055))
      const knee = point(sign * 0.205, legY(0.6))
      const anklePoint = point(sign * 0.225, 0.15)
      const thigh = limb(`${side}Thigh`, `ران ${label}`, hip, knee, 0.135, 5.5)
      const shin = limb(`${side}Shin`, `ساق ${label}`, knee, anklePoint, 0.1, 3)
      const ankle = ball(`${side}Ankle`, `مچ پای ${label}`, anklePoint, 0.068, 0.45, '#bc2334')
      const foot = box(
        `${side}Foot`,
        `کف پای ${label}`,
        point(sign * 0.225, 0.015, 0.1),
        v(0.105, 0.09, 0.205),
        0.9,
        '#bc2334',
      )
      this.spherical(pelvis, thigh, hip, [1.55, 0.7, 0.75])
      this.hinge(thigh, shin, knee, v(1, 0, 0), -0.05, 2.45)
      this.spherical(shin, ankle, anklePoint, [0.3, 0.45, 0.3])
      this.hinge(ankle, foot, point(sign * 0.225, 0.1), v(1, 0, 0), -0.65, 0.75)
    }
    this.appearance = addHeroAppearance(this.parts, onAppearanceReady)
    this.legs = ['left', 'right'].map(side => {
      const links = this.poseLinks.filter(({ child }) =>
        ['Thigh', 'Shin', 'Ankle', 'Foot'].some(limb => child.mesh.userData.partId === side + limb),
      )
      const [thigh, shin, ankle, boot] = links
      return new LegIK(thigh, shin, ankle, boot, boot.child.mesh.getObjectByName('boot-sole') as THREE.Mesh)
    })
    this.controller = world.createCharacterController(0.012)
    this.createCapeBodies()

    this.supportTarget = point(0, STAND_HEIGHT)
    this.seat = new THREE.Group()
    const seatMaterial = new THREE.MeshStandardMaterial({ color: '#67768a', roughness: 0.65 })
    const seatTop = new THREE.Mesh(new RoundedBoxGeometry(0.7, 0.08, 0.58, 2, 0.025), seatMaterial)
    seatTop.position.set(0, 0.43, -0.06)
    seatTop.castShadow = seatTop.receiveShadow = true
    this.seat.add(seatTop)
    this.seatBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setEnabled(false))
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.35, 0.04, 0.29).setTranslation(0, 0.43, -0.06).setFriction(0.8),
      this.seatBody,
    )
    const legGeometry = new THREE.BoxGeometry(0.055, 0.51, 0.055)
    for (const x of [-0.27, 0.27]) {
      for (const z of [-0.28, 0.16]) {
        const leg = new THREE.Mesh(legGeometry, seatMaterial)
        leg.position.set(x, 0.135, z)
        leg.castShadow = true
        this.seat.add(leg)
        world.createCollider(
          RAPIER.ColliderDesc.cuboid(0.0275, 0.255, 0.0275).setTranslation(x, 0.135, z),
          this.seatBody,
        )
      }
    }
    for (let i = 0; i < this.seatBody.numColliders(); i++) this.ownColliders.add(this.seatBody.collider(i).handle)
    this.seat.visible = false
    scene.add(this.seat)
    this.standing = !standing
    this.setStanding(standing)
    this.sync()
  }

  private addPart(
    id: string,
    label: string,
    position: THREE.Vector3,
    geometry: THREE.BufferGeometry,
    collider: RAPIER.ColliderDesc,
    mass: number,
    color: string,
    waterRadius: number,
    waterAxis = new THREE.Vector3(),
    waterBox?: THREE.Vector3,
  ): Part {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(position.x, position.y, position.z)
        .setLinearDamping(0.2)
        .setAngularDamping(1.4)
        .setCcdEnabled(true)
        .setAdditionalSolverIterations(5),
    )
    const shape = this.world.createCollider(
      collider
        .setMass(mass)
        .setFriction(0.8)
        .setRestitution(0)
        .setCollisionGroups(BODY_GROUPS)
        .setActiveCollisionTypes(RAPIER.ActiveCollisionTypes.ALL),
      body,
    )
    this.ownColliders.add(shape.handle)
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.03 }))
    mesh.name = label
    mesh.userData.partId = id
    mesh.castShadow = mesh.receiveShadow = true
    this.scene.add(mesh)
    const part = {
      body,
      mesh,
      label,
      waterAxis,
      waterRadius,
      waterBox,
      previousPosition: position.clone(),
      previousRotation: new THREE.Quaternion(),
      previousVelocity: new THREE.Vector3(),
      targetPosition: position.clone(),
      targetRotation: new THREE.Quaternion(),
    }
    this.parts.set(id, part)
    this.ownBodies.add(body.handle)
    this.meshes.push(mesh)
    return part
  }

  private spherical(parent: Part, child: Part, point: THREE.Vector3, limits: [number, number, number]) {
    this.ballLimits.set(child.mesh.userData.partId, limits)
    this.poseLinks.push({
      parent,
      child,
      limits,
      anchor1: point.clone().sub(parent.targetPosition),
      anchor2: point.clone().sub(child.targetPosition),
    })
  }

  private hinge(parent: Part, child: Part, point: THREE.Vector3, axis: THREE.Vector3, min: number, max: number) {
    const limits: [number, number] = [min, max]
    this.hingeLimits.set(child.mesh.userData.partId, limits)
    this.poseLinks.push({
      parent,
      child,
      axis,
      limits,
      anchor1: point.clone().sub(parent.targetPosition),
      anchor2: point.clone().sub(child.targetPosition),
    })
  }

  setMovement(x: number, z: number, running: boolean, sitting: boolean, y = 0) {
    if (this.released || this.recovery) return
    this.direction.set(x, y, z).clampLength(0, 1)
    this.running = running
    if (sitting !== this.sitting) this.standHeight = this.groundHeight + STAND_HEIGHT - 0.04
    this.sitting = sitting
  }

  setFlight(held: boolean, pitch: number, bank: number, groundHeight: number, descending = false) {
    const controlled = this.standing && !this.released && !this.recovery
    if (controlled && (held || descending)) this.heldSupportHeight = null
    this.ascentHeld = held && controlled
    this.descending = descending && controlled
    // Taking off latches flight; releasing Space holds altitude until C is held.
    this.flightHeld = controlled && (held || (this.airborne && !this.falling)) && !this.descending
    this.flightPitch = pitch
    this.flightBank = bank
    this.reportedGroundHeight = groundHeight
    if (this.ascentHeld && !this.airborne) {
      this.swimming = false
      this.airborne = true
      this.flightAge = 0
      this.flightBoost = 0
      this.verticalVelocity = 0
      this.animation.resetFeet()
      this.previousPlatformDelta.set(0, 0, 0)
      this.reachDrop = 0
      this.sitting = false
      this.sitBlend = 0
      this.seatVisible = this.seat.visible = false
      this.setSeatCollision(false)
    }
    if (this.ascentHeld) this.falling = false
  }

  setFlightAim(direction: THREE.Vector3, _forward: number, aiming = false) {
    this.viewDirection.copy(direction).normalize()
    this.aiming = aiming
  }

  setBlowing(active: boolean) {
    this.blowing = active && this.standing && !this.released && !this.recovery
  }

  get feet() {
    return this.animation.feet
  }
  get isAirborne() {
    return this.airborne
  }
  get isSwimming() {
    return this.swimming
  }

  get viewHeading() {
    return this.heading
  }

  get flightState(): 'grounded' | 'flying' | 'landing' | 'released' | 'recovering' | 'swimming' {
    if (this.released) return 'released'
    if (this.recovery) return 'recovering'
    if (this.swimming) return 'swimming'
    return !this.airborne ? 'grounded' : this.flightHeld ? 'flying' : 'landing'
  }

  get isReleased() {
    return this.released
  }
  get isBreakingFlight() {
    return this.breakingFlight
  }
  copyFlightSegment(from: THREE.Vector3, to: THREE.Vector3) {
    if (!this.breakingFlight) return false
    from.copy(this.flightFrom)
    to.copy(this.flightTo)
    return true
  }
  configureFlightDestruction(
    contact: FlightContactHandler,
    building: (collider: RAPIER.Collider) => object | undefined,
  ) {
    this.flightContact = contact
    this.flightBuilding = building
  }
  configureImpactPassThrough(filter: (collider: RAPIER.Collider, speed: number) => boolean) {
    this.impactPassThrough = filter
  }
  get protectedFloor() {
    return this.collisionProtected && !this.airborne && !this.swimming ? this.groundHeight : undefined
  }

  get isCollisionProtected() {
    return this.collisionProtected
  }
  get isRecovering() {
    return this.recovery !== null
  }

  setCollisionProtection(enabled: boolean) {
    this.collisionProtected = enabled && !this.released
    this.appearance.protection.value = Number(this.collisionProtected)
  }
  get altitude() {
    return Math.max(0, this.parts.get('pelvis')!.body.translation().y - STAND_HEIGHT)
  }
  get forwardGroundSpeed() {
    if (!this.standing || this.airborne || this.swimming || this.recovery || this.sitBlend > 0.12) return 0
    return Math.max(
      0,
      this.measuredVelocity.x * Math.sin(this.heading) + this.measuredVelocity.z * Math.cos(this.heading),
    )
  }

  get speed() {
    return this.velocity.copy(this.parts.get('pelvis')!.body.linvel()).length()
  }

  renderFocus(target: THREE.Vector3) {
    target.copy(this.parts.get('pelvis')!.mesh.position)
    target.y += 0.17
    return target
  }

  controlFocus(target: THREE.Vector3) {
    if (this.released || this.recovery) {
      target.copy(this.parts.get('pelvis')!.body.translation())
      target.y += 0.17
      return target
    }
    return target.set(this.supportTarget.x, this.supportTarget.y + 0.17 - this.sitBlend * 0.45, this.supportTarget.z)
  }

  release() {
    if (this.released) return
    this.setCollisionProtection(false)
    this.breakingFlight = false
    this.recovery = null
    this.setStanding(false)
    this.released = true
    this.direction.set(0, 0, 0)
    this.sitting = false
    this.sitBlend = 0
    this.seatVisible = this.seat.visible = false
    this.setSeatCollision(false)
  }

  regainControl(preserveHeight = false, oceanHeight?: number) {
    if (!this.released) return
    const pelvis = this.parts.get('pelvis')!.body
    const chest = this.parts.get('chest')!.body
    const position = pelvis.translation()
    const momentum = this.velocity.copy(pelvis.linvel()).clone()
    const rotation = new THREE.Quaternion().copy(chest.rotation())
    const forward = v(0, 0, 1).applyQuaternion(rotation)
    const side = v(1, 0, 0).applyQuaternion(rotation)
    let distance = Infinity
    // Ignore downward exits when a fallen body overlaps a car or another obstacle.
    this.world.intersectionsWithRay(
      new RAPIER.Ray(v(position.x, position.y + 0.1, position.z), v(0, -1, 0)),
      500,
      false,
      hit => {
        if (hit.normal.y > 0.65) distance = Math.min(distance, hit.timeOfImpact)
        return true
      },
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      this.isGroundCollider,
    )
    const physicalGround = Number.isFinite(distance) ? position.y + 0.1 - distance : this.groundHeight
    if (
      preserveHeight &&
      this.heldSupportHeight === null &&
      Number.isFinite(distance) &&
      position.y - physicalGround < 1.6
    ) {
      this.heldSupportHeight = physicalGround
    }
    const ground = Math.max(physicalGround, this.heldSupportHeight ?? -Infinity)
    this.groundHeight = ground
    const grounded = (Number.isFinite(distance) || this.heldSupportHeight !== null) && position.y - ground < 1.6
    if (Math.hypot(forward.x, forward.z) > 0.3) this.heading = Math.atan2(forward.x, forward.z)
    const style: GetUpStyle =
      Math.abs(side.y) > Math.abs(forward.y) ? (side.y < 0 ? 'left' : 'right') : forward.y < 0 ? 'front' : 'back'
    this.released = false
    this.blendAge = 0
    this.releasePose.clear()
    for (const { parent, child } of this.poseLinks) {
      const local = new THREE.Quaternion()
        .copy(parent.body.rotation())
        .invert()
        .multiply(this.q1.copy(child.body.rotation()))
      this.releasePose.set(child, local)
    }
    this.releasePose.set(this.parts.get('pelvis')!, new THREE.Quaternion().copy(pelvis.rotation()))
    pelvis.setEnabledTranslations(true, true, true, true)
    this.setStanding(true, true)
    if (oceanHeight !== undefined && position.y <= oceanHeight + 0.28) {
      this.enterSwim()
      this.moveVelocity.copy(momentum).setY(0).clampLength(0, 4)
    } else if (grounded) {
      this.recovery = { style, age: 0, duration: style === 'back' ? 3 : 2.6, height: position.y, rotation }
      this.torsoTarget.copy(rotation)
    } else {
      // Catch the body where it is, preserving travel and altitude in midair.
      this.airborne = true
      this.falling = true
      this.flightAge = 1
      this.moveVelocity.copy(momentum).setY(0)
      this.verticalVelocity = momentum.y
      this.torsoTarget.copy(rotation)
    }
  }

  private updateRecovery(dt: number) {
    const recovery = this.recovery!
    recovery.age += dt
    const t = Math.min(1, recovery.age / recovery.duration)
    this.animation.getUp(recovery.style, t)
    this.flightEuler.set(this.animation.pitch, this.heading, this.animation.roll, 'YXZ')
    this.flightRotation.setFromEuler(this.flightEuler)
    // Begin at the actual fallen orientation and height, then brace, kneel and rise.
    const engage = THREE.MathUtils.smoothstep(t, 0, 0.22)
    this.torsoTarget.copy(recovery.rotation).slerp(this.flightRotation, engage)
    this.supportTarget.y = THREE.MathUtils.lerp(recovery.height, this.groundHeight + this.animation.height, engage)
    this.applyLimbPose('left', this.animation.left)
    this.applyLimbPose('right', this.animation.right)
    this.applyHeadPose()
    if (t === 1) {
      this.recovery = null
      this.heldSupportHeight = null
      this.groundHeight = this.groundBelow(this.supportTarget, this.supportTarget.y + 0.1)
      this.standHeight = this.groundHeight + STAND_HEIGHT - 0.04
      this.animation.resetFeet()
    }
  }

  private enterSwim() {
    this.swimming = true
    this.airborne = this.falling = this.flightHeld = this.descending = false
    this.flightBoost = this.flightBlend = this.landingImpact = this.reachDrop = 0
    this.verticalVelocity = THREE.MathUtils.clamp(this.verticalVelocity, -4, 0)
    this.moveVelocity.clampLength(0, 4)
    this.heldSupportHeight = null
    this.previousPlatformDelta.set(0, 0, 0)
    this.sitting = false
    this.sitBlend = 0
    this.seatVisible = this.seat.visible = false
    this.setSeatCollision(false)
    this.animation.resetFeet()
    this.animation.startSwim()
    this.swimWaterOffset = 0
  }

  private updateSwim(dt: number, ocean: OceanSurface, localWater?: OceanSurface) {
    const actual = this.parts.get('pelvis')!.body.translation()
    const direction = this.position.copy(this.direction).setY(0)
    const steering = direction.lengthSq() > 0.001
    const wants = steering ? Math.atan2(direction.x, direction.z) : this.heading
    const turn = Math.atan2(Math.sin(wants - this.heading), Math.cos(wants - this.heading))
    this.heading += THREE.MathUtils.clamp(turn, -6.5 * dt, 6.5 * dt)
    const speed = this.running ? 3.6 : 2.55
    this.moveVelocity.lerp(direction.multiplyScalar(speed), 1 - Math.exp(-5 * dt))
    this.supportTarget.copy(actual)
    this.swimStep.copy(actual).addScaledVector(this.moveVelocity, dt)
    let surface = ocean(this.swimStep)
    if (surface === undefined) {
      // At a sheer shoreline stay on the water side and slide along the bank.
      // Shallow ramps can be walked onto if the standing pose can reach them.
      const coast = ocean(actual)
      const ground = this.groundBelow(this.swimStep, (coast ?? actual.y) + 0.55, undefined, 1.8)
      if (coast === undefined || (ground >= coast - 0.42 && ground <= coast + 0.25)) {
        this.swimming = false
        this.groundHeight = ground
        this.standHeight = ground + STAND_HEIGHT - 0.04
        this.animation.resetFeet()
        this.verticalVelocity = 0
        return
      }
      this.swimStep.z = actual.z
      surface = ocean(this.swimStep)
      if (surface === undefined) {
        this.swimStep.set(actual.x, actual.y, actual.z + this.moveVelocity.z * dt)
        surface = ocean(this.swimStep)
      }
      if (surface === undefined) {
        this.swimStep.copy(actual)
        surface = coast
      }
    }
    if (surface === undefined) return
    this.supportTarget.x = this.swimStep.x
    this.supportTarget.z = this.swimStep.z
    const swimSpeed = Math.hypot(this.supportTarget.x - actual.x, this.supportTarget.z - actual.z) / dt
    this.animation.swim(dt, swimSpeed)
    // Tread upright, then let the chest and hips sink into their wake as the
    // stroke flattens. The head and neck extend to keep the mouth above water.
    const lean = THREE.MathUtils.smoothstep(this.animation.pitch, 0.72, 1.1)
    if (localWater) {
      const chest = this.parts.get('chest')!.body.translation()
      const head = this.parts.get('head')!.body
      const mouth = this.swimMouth
        .set(0, -0.05, 0.176)
        .applyQuaternion(this.q1.copy(head.rotation()))
        .add(head.translation())
      const ahead = this.swimLookAhead.copy(mouth).addScaledVector(this.moveVelocity, 0.075)
      const chestWater = (localWater(chest) ?? surface) - surface
      const mouthWater = localWater(mouth) ?? surface
      const faceWater = Math.max(mouthWater, THREE.MathUtils.lerp(mouthWater, localWater(ahead) ?? mouthWater, 0.55))
      // Follow local troughs/crests, but don't snap to individual texture
      // samples or chase a trough under the torso if the face is in a crest.
      const breathLift = THREE.MathUtils.clamp(faceWater + 0.055 - mouth.y, 0, 0.15)
      const drift = Math.max(chestWater * 0.94, faceWater - surface - 0.107) + breathLift * 0.32
      this.swimWaterOffset = THREE.MathUtils.damp(
        this.swimWaterOffset,
        THREE.MathUtils.clamp(drift, -0.34, 0.18),
        14,
        dt,
      )
    }
    const floatHeight =
      surface +
      0.23 -
      0.225 * lean -
      1.03 * Math.cos(this.animation.pitch) +
      this.swimWaterOffset +
      this.animation.height
    const buoyancy = THREE.MathUtils.clamp(38 * (floatHeight - actual.y) - 11 * this.verticalVelocity, -16, 24)
    this.verticalVelocity = THREE.MathUtils.clamp(this.verticalVelocity + buoyancy * dt, -3, 3)
    this.supportTarget.y = actual.y + this.verticalVelocity * dt
    this.flightEuler.set(this.animation.pitch, this.heading, this.animation.roll, 'YXZ')
    this.torsoTarget.setFromEuler(this.flightEuler)
    this.applyLimbPose('left', this.animation.left)
    this.applyLimbPose('right', this.animation.right)
    this.ballPose('neck', this.animation.neck)
    this.ballPose('head', this.animation.head)
  }

  private updateFlight(dt: number, ocean?: OceanSurface, localWater?: OceanSurface) {
    this.flightAge += dt
    if (Math.hypot(this.viewDirection.x, this.viewDirection.z) > 0.001) {
      const heading = Math.atan2(this.viewDirection.x, this.viewDirection.z)
      const turn = Math.atan2(Math.sin(heading - this.heading), Math.cos(heading - this.heading))
      const rotation = THREE.MathUtils.clamp(turn, -7 * dt, 7 * dt)
      this.heading += rotation
      this.turnRate = THREE.MathUtils.damp(this.turnRate, rotation / dt, 6, dt)
    } else this.turnRate = THREE.MathUtils.damp(this.turnRate, 0, 6, dt)
    const boosting = this.running && this.direction.lengthSq() > 0.001 && !this.falling
    this.flightBoost = THREE.MathUtils.clamp(
      this.flightBoost + dt * (boosting ? 1 / FLIGHT_BOOST_DURATION : -1 / FLIGHT_BOOST_RELEASE_DURATION),
      0,
      1,
    )
    // Ease in and out of acceleration instead of jumping straight to the 10x target.
    const speed = this.falling
      ? this.running
        ? RUN_SPEED
        : 2.4
      : 11 * THREE.MathUtils.lerp(1, 10, THREE.MathUtils.smootherstep(this.flightBoost, 0, 1))
    const travel = speed * THREE.MathUtils.smoothstep(this.flightAge, 0.05, 0.4)
    this.position.copy(this.direction).setY(0).multiplyScalar(travel)
    this.moveVelocity.lerp(this.position, 1 - Math.exp(-8 * dt))
    this.supportTarget.addScaledVector(this.moveVelocity, dt)
    const breaking =
      !!this.flightContact && !this.falling && Math.hypot(this.moveVelocity.length(), this.verticalVelocity) * 3.6 > 200
    this.groundHeight = this.groundBelow(this.supportTarget, this.supportTarget.y + 0.1, undefined, 500, breaking)
    const landing = this.groundHeight + STAND_HEIGHT - 0.04
    const clearance = Math.max(0, this.supportTarget.y - landing)
    const launch = this.flightHeld ? Math.sin(Math.PI * THREE.MathUtils.clamp(this.flightAge / 0.65, 0, 1)) : 0
    const vertical =
      this.direction.y * travel +
      (this.ascentHeld ? 6 : 0) -
      (this.descending ? 6 : 0) +
      (this.flightAge < 0.3 && !this.descending ? 3 : 0)
    // No gravity or residual vertical drift in controlled hover.
    this.verticalVelocity = this.falling
      ? this.verticalVelocity - 9.8 * dt
      : vertical === 0
        ? 0
        : THREE.MathUtils.damp(this.verticalVelocity, vertical, 10, dt)
    this.supportTarget.y = Math.max(landing, Math.min(300, this.supportTarget.y + this.verticalVelocity * dt))
    const sea = ocean?.(this.supportTarget)
    if (
      ocean &&
      sea !== undefined &&
      !this.ascentHeld &&
      this.verticalVelocity <= 0 &&
      this.supportTarget.y <= sea + 0.28
    ) {
      this.enterSwim()
      this.updateSwim(dt, ocean, localWater)
      return
    }
    const approach =
      this.descending || this.falling || vertical < 0 ? 1 - THREE.MathUtils.smoothstep(clearance, 0.2, 3.4) : 0
    const glide =
      THREE.MathUtils.smoothstep(this.moveVelocity.length(), 1, 9) *
      THREE.MathUtils.smoothstep(this.flightAge, 0.25, 1.05) *
      (1 - approach)
    this.flightBlend = THREE.MathUtils.damp(this.flightBlend, glide, 5, dt)
    // Bank follows the actual turn, with a smaller input-driven trim.
    const bank = THREE.MathUtils.clamp(-this.turnRate * 0.16 - this.flightBank * 0.08, -0.5, 0.5) * this.flightBlend
    this.flightPitch = -Math.asin(THREE.MathUtils.clamp(this.viewDirection.y, -1, 1))
    // Measure travel in the view-facing frame, so diagonal and reverse inputs
    // blend their own poses instead of reusing the forward-flight silhouette.
    this.flightTravel.copy(this.moveVelocity).setY(0)
    if (this.flightTravel.lengthSq() > 0.001) this.flightTravel.normalize()
    else this.flightTravel.set(0, 0, 0)
    this.q1.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, -this.heading)
    this.flightTravel.applyQuaternion(this.q1)
    this.animation.fly(
      dt,
      this.falling ? 0 : this.flightBlend,
      this.flightPitch,
      bank,
      this.verticalVelocity,
      launch,
      this.falling ? 1 : approach,
      this.moveVelocity.length(),
      this.flightTravel.z,
      this.flightTravel.x,
      THREE.MathUtils.smootherstep(this.flightBoost, 0, 1),
    )
    this.animation.blow(dt, this.blowing)
    this.flightEuler.set(this.animation.pitch, this.heading, this.animation.roll, 'YXZ')
    this.flightRotation.setFromEuler(this.flightEuler)
    this.torsoTarget.copy(this.flightRotation)
    this.applyLimbPose('left', this.animation.left)
    this.applyLimbPose('right', this.animation.right)
    // Airborne head targets are calculated after the chest transform is known.
    if (
      !this.ascentHeld &&
      this.verticalVelocity <= 0 &&
      this.supportTarget.y <= landing + 0.01 &&
      this.parts.get('pelvis')!.body.translation().y < landing + 0.22
    ) {
      this.airborne = false
      this.falling = false
      this.flightHeld = false
      this.flightBoost = 0
      this.emitImpact(
        this.contactPoint.set(this.supportTarget.x, this.groundHeight, this.supportTarget.z),
        THREE.Object3D.DEFAULT_UP,
        Math.abs(this.verticalVelocity),
      )
      this.landingImpact = THREE.MathUtils.clamp(-this.verticalVelocity / 4.5, 0.15, 1)
      this.verticalVelocity = 0
      this.animation.resetFeet()
      this.standHeight = landing
      this.supportTarget.y = landing
    }
  }

  private ballPose(id: string, angle: number, yaw = 0, roll = 0, response = this.poseResponse) {
    const limits = this.ballLimits.get(id)!
    let angles = this.ballTargets.get(id)
    if (!angles) this.ballTargets.set(id, (angles = new THREE.Vector3()))
    this.position.set(angle, yaw, roll)
    for (let i = 0; i < 3; i++) {
      const value = THREE.MathUtils.clamp(this.position.getComponent(i), -limits[i] * 0.95, limits[i] * 0.95)
      angles.setComponent(i, THREE.MathUtils.damp(angles.getComponent(i), value, response, this.poseDt))
    }
  }

  private hingePose(id: string, angle: number) {
    const limits = this.hingeLimits.get(id)!
    const target = THREE.MathUtils.clamp(angle, limits[0], limits[1])
    this.hingeTargets.set(
      id,
      THREE.MathUtils.damp(this.hingeTargets.get(id) ?? 0, target, this.poseResponse, this.poseDt),
    )
  }

  private applyLimbPose(side: 'left' | 'right', pose: LimbPose, sitting = 0) {
    this.ballPose(`${side}Thigh`, THREE.MathUtils.lerp(pose.hip, -1.45, sitting), 0, pose.hipRoll * (1 - sitting))
    this.ballPose(`${side}Ankle`, pose.ankle * (1 - sitting), 0, pose.ankleRoll * (1 - sitting))
    this.ballPose(
      `${side}Shoulder`,
      THREE.MathUtils.lerp(pose.shoulder, -0.25, sitting),
      0,
      pose.shoulderRoll * (1 - sitting),
    )
    this.ballPose(`${side}Hand`, pose.wrist * (1 - sitting))
    this.hingePose(`${side}UpperArm`, THREE.MathUtils.lerp(pose.upperArm, -0.12, sitting))
    this.hingePose(`${side}Shin`, THREE.MathUtils.lerp(pose.knee, 1.5, sitting))
    this.hingePose(`${side}Foot`, pose.foot * (1 - sitting))
    this.hingePose(`${side}Forearm`, THREE.MathUtils.lerp(pose.elbow, -0.85, sitting))
  }

  private applyHeadPose(chestRotation?: THREE.Quaternion) {
    if (this.airborne && chestRotation) {
      const yaw =
        Math.hypot(this.viewDirection.x, this.viewDirection.z) > 0.001
          ? Math.atan2(this.viewDirection.x, this.viewDirection.z)
          : this.heading
      const pitch = -Math.asin(THREE.MathUtils.clamp(this.viewDirection.y, -1, 1)) + this.animation.blowWeight * 0.12
      this.headEuler.set(pitch, yaw, 0, 'YXZ')
      this.headAim.setFromEuler(this.headEuler).premultiply(this.q2.copy(chestRotation).invert())
      // Split the complete relative rotation across neck and head. This also
      // cancels body bank and twist, keeping the eyes level with camera aim.
      for (const [id, share] of [
        ['neck', 0.32],
        ['head', 0.68],
      ] as const) {
        this.headShare.identity().slerp(this.headAim, share)
        this.headEuler.setFromQuaternion(this.headShare, 'XYZ')
        // The body is already smoothed. Counter-rotation must follow it in the
        // same frame, otherwise the eyes drift off target during direction changes.
        this.ballPose(id, this.headEuler.x, this.headEuler.y, this.headEuler.z, Infinity)
      }
      return
    }
    if (this.airborne || this.aiming) {
      const pitch = -Math.asin(THREE.MathUtils.clamp(this.viewDirection.y, -1, 1)) - this.animation.pitch
      const yaw = Math.atan2(this.viewDirection.x, this.viewDirection.z) - this.heading
      const turn = Math.atan2(Math.sin(yaw), Math.cos(yaw))
      this.ballPose('neck', pitch * 0.32 - this.animation.blowWeight * 0.08, turn * 0.4)
      this.ballPose('head', pitch * 0.68 + this.animation.blowWeight * 0.16, turn * 0.6)
    } else {
      this.ballPose('neck', this.animation.neck * (1 - this.sitBlend))
      this.ballPose('head', this.animation.head * (1 - this.sitBlend))
    }
  }

  private sampleGround = (position: THREE.Vector3, normal: THREE.Vector3, hit?: GroundHit) => {
    return this.queryGround(
      position,
      this.groundHeight + MAX_STEP_HEIGHT + 0.03,
      MAX_STEP_HEIGHT + 0.59,
      false,
      normal,
      hit,
    )
  }

  private groundBelow(
    position: THREE.Vector3,
    ceiling: number,
    normal?: THREE.Vector3,
    distance = 500,
    ignoreBuildings = false,
  ) {
    const height = this.queryGround(position, ceiling, distance, ignoreBuildings, normal)
    return Math.max(Number.isFinite(height) ? height : this.reportedGroundHeight, this.heldSupportHeight ?? -Infinity)
  }

  private queryGround(
    position: THREE.Vector3,
    ceiling: number,
    distance: number,
    ignoreBuildings = false,
    normal?: THREE.Vector3,
    contact?: GroundHit,
  ) {
    this.groundRay.origin.x = position.x
    this.groundRay.origin.y = ceiling
    this.groundRay.origin.z = position.z
    let nearest = Infinity
    normal?.set(0, 1, 0)
    if (contact) contact.frame = null
    // Ignore downward exits when the ray starts inside a wall or rooftop fixture.
    this.world.intersectionsWithRay(
      this.groundRay,
      distance,
      false,
      hit => {
        if (hit.normal.y > 0.65 && hit.timeOfImpact < nearest) {
          nearest = hit.timeOfImpact
          normal?.copy(hit.normal)
          if (contact) contact.frame = hit.collider
        }
        return true
      },
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      ignoreBuildings ? this.isFlightGroundCollider : this.isGroundCollider,
    )
    return ceiling - nearest
  }

  private isGroundCollider = (collider: RAPIER.Collider) => {
    if (!((collider.collisionGroups() >>> 16) & 1)) return false
    const parent = collider.parent()
    return !parent || (!this.ownBodies.has(parent.handle) && parent.handle !== this.seatBody.handle)
  }
  private isFlightGroundCollider = (collider: RAPIER.Collider) =>
    this.isGroundCollider(collider) && !this.flightBuilding?.(collider)

  private setSeatCollision(enabled: boolean) {
    if (enabled === this.seatColliding) return
    this.seatColliding = enabled
    this.seatBody.setEnabled(enabled)
  }

  private moveOnGround(collider: RAPIER.Collider, dt: number, isDestructible?: (collider: RAPIER.Collider) => boolean) {
    this.groundMove.copy(this.moveVelocity).multiplyScalar(dt).setY(0)
    if (this.groundMove.lengthSq() <= 1e-8) return
    // Keep the existing impact/destruction rules while using Rapier's corrected
    // root movement. Collect exceptions after the WASM query releases its borrows.
    this.movementPassThrough.clear()
    for (let attempt = 0; attempt < 3; attempt++) {
      this.controller.computeColliderMovement(
        collider,
        this.groundMove,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        GROUND_MOVEMENT_GROUPS,
        this.movementFilter,
      )
      if (attempt === 2) break
      const hits = this.controller.numComputedCollisions()
      const previous = this.movementPassThrough.size
      for (let index = 0; index < hits; index++) {
        const obstacle = this.controller.computedCollision(index)?.collider
        if (
          obstacle &&
          ((this.collisionProtected && isDestructible?.(obstacle)) ||
            this.impactPassThrough?.(obstacle, this.moveVelocity.length()))
        ) {
          this.movementPassThrough.add(obstacle.handle)
        }
      }
      if (this.movementPassThrough.size === previous) break
    }
    this.supportTarget.add(this.controller.computedMovement())
  }

  private updatePose(
    dt: number,
    contactFilter?: (collider: RAPIER.Collider) => boolean,
    ocean?: OceanSurface,
    localWater?: OceanSurface,
    waterSurface?: OceanSurface,
  ) {
    this.poseDt = dt
    this.poseResponse = this.falling
      ? 96
      : this.airborne || this.swimming || this.recovery
        ? 14
        : this.running
          ? 96
          : 22
    const active = this.standing
    if (!active) {
      this.moveVelocity.multiplyScalar(Math.exp(-12 * dt))
      return
    }
    if (this.recovery) {
      this.updateRecovery(dt)
      return
    }
    if (this.airborne) {
      this.updateFlight(dt, ocean, localWater)
      return
    }
    const pelvisPosition = this.parts.get('pelvis')!.body.translation()
    const sea = ocean?.(pelvisPosition)
    if (ocean && (this.swimming || (sea !== undefined && pelvisPosition.y <= sea + 0.28))) {
      if (!this.swimming) this.enterSwim()
      this.updateSwim(dt, ocean, localWater)
      if (this.swimming) return
    }
    if (this.sitting && !this.seatVisible) {
      this.seatVisible = true
      this.moveVelocity.set(0, 0, 0)
      this.seat.position.set(this.supportTarget.x, this.groundHeight - 0.04, this.supportTarget.z)
      this.seat.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, this.heading)
      this.seatBody.setTranslation(this.seat.position, true)
      this.seatBody.setRotation(this.seat.quaternion, true)
      this.setSeatCollision(false)
    }
    this.sitBlend = THREE.MathUtils.damp(this.sitBlend, this.sitting ? 1 : 0, 5, dt)
    if (this.seatVisible) {
      // Fold the legs before inserting a solid seat beneath them.
      this.seat.visible = this.sitting ? this.sitBlend > 0.65 : this.sitBlend > 0.45
      this.setSeatCollision(this.sitting ? this.sitBlend > 0.9 : this.sitBlend > 0.45)
    }
    if (!this.sitting && this.sitBlend < 0.45 && this.seatVisible) {
      this.seatVisible = false
      this.seat.visible = false
      this.setSeatCollision(false)
    }
    const hasDirection = this.direction.lengthSq() > 0.001 && !this.sitting && this.sitBlend < 0.12
    if (hasDirection || this.aiming) {
      this.standHeight = this.groundHeight + STAND_HEIGHT - 0.04
      // Keep facing the view so backward and lateral inputs produce actual
      // backsteps and strafing instead of turning every input into a run.
      const targetHeading =
        Math.hypot(this.viewDirection.x, this.viewDirection.z) > 0.001
          ? Math.atan2(this.viewDirection.x, this.viewDirection.z)
          : this.heading
      const difference = Math.atan2(Math.sin(targetHeading - this.heading), Math.cos(targetHeading - this.heading))
      const rotation = THREE.MathUtils.clamp(difference, -3.8 * dt, 3.8 * dt)
      this.heading += rotation
      this.turnRate = THREE.MathUtils.damp(this.turnRate, rotation / dt, 8, dt)
    } else this.turnRate = THREE.MathUtils.damp(this.turnRate, 0, 8, dt)
    const surface = waterSurface?.(pelvisPosition)
    const depth = surface === undefined ? 0 : surface - this.groundHeight
    const gait = this.animation.gait
    gait.wading = THREE.MathUtils.damp(gait.wading, THREE.MathUtils.smoothstep(depth, 0.02, 1), 9, dt)
    const speed = THREE.MathUtils.lerp(this.running ? RUN_SPEED : 2.4, this.running ? 1.75 : 1.12, gait.wading)
    this.position.copy(this.direction).multiplyScalar(hasDirection ? speed : 0)
    this.moveVelocity.lerp(this.position, 1 - Math.exp(-(8 + 4 * gait.wading) * dt))
    const pelvis = this.parts.get('pelvis')!.body
    // Measure the movement Rapier actually completed on the preceding tick.
    // Platform translation belongs to the support, so riding it doesn't start a gait.
    this.measuredVelocity
      .copy(pelvis.linvel())
      .sub(this.position.copy(this.previousPlatformDelta).divideScalar(dt))
      .setY(0)
    if (this.sitBlend > 0.12) this.measuredVelocity.set(0, 0, 0)
    this.animation.gait.refresh(this.platformDelta)
    this.previousPlatformDelta.copy(this.platformDelta)
    this.supportTarget.copy(pelvis.translation()).add(this.platformDelta)
    this.moveOnGround(pelvis.collider(0), dt, contactFilter)
    const ceiling = Math.max(this.groundHeight + MAX_STEP_HEIGHT + 0.015, this.supportTarget.y - 0.69)
    let ground = this.queryGround(this.supportTarget, ceiling, 500)
    // Keep trailing support over an edge only while a planted foot is reachable.
    for (const foot of this.animation.feet) {
      if (
        foot.state === 'stance' &&
        Math.hypot(foot.position.x - this.supportTarget.x, foot.position.z - this.supportTarget.z) < 0.57
      ) {
        ground = Math.max(ground, foot.position.y)
      }
    }
    this.groundHeight = Math.max(ground, this.heldSupportHeight ?? -Infinity)
    if (!Number.isFinite(this.groundHeight)) this.groundHeight = this.reportedGroundHeight
    this.standHeight = this.groundHeight + STAND_HEIGHT - 0.04
    if (
      ((!Number.isFinite(ground) && this.heldSupportHeight === null && this.impactTime > dt) ||
        this.supportTarget.y - this.standHeight > 0.55) &&
      this.sitBlend < 0.12
    ) {
      this.airborne = this.falling = true
      this.flightHeld = false
      this.flightAge = 1
      this.verticalVelocity = 0
      this.animation.resetFeet()
      this.previousPlatformDelta.set(0, 0, 0)
      this.reachDrop = 0
      return
    }
    // Choose a reachable baseline when the feet straddle a curb or side slope.
    let support = this.groundHeight
    for (const side of [-1, 1]) {
      this.position
        .set(side * 0.225 * Math.cos(this.heading), 0, -side * 0.225 * Math.sin(this.heading))
        .add(this.supportTarget)
      const height = this.sampleGround(this.position, this.contactNormal)
      if (this.groundHeight - height < 0.44) support = Math.min(support, height)
    }
    this.standHeight = support + STAND_HEIGHT - 0.04
    this.pelvisPosition.copy(this.supportTarget)
    this.pelvisRotation.copy(pelvis.rotation())
    this.landingImpact = THREE.MathUtils.damp(this.landingImpact, 0, 7, dt)
    this.animation.walk(
      dt,
      this.pelvisPosition,
      this.pelvisRotation,
      this.heading,
      this.measuredVelocity,
      this.running,
      this.turnRate,
      this.landingImpact,
      this.sampleGround,
    )
    this.animation.blow(dt, this.blowing)
    const lowerBlend = THREE.MathUtils.smoothstep(this.sitBlend, 0.65, 0.98)
    const poseBlend = THREE.MathUtils.smoothstep(this.sitBlend, 0, 0.7)
    this.flightEuler.set(
      THREE.MathUtils.lerp(this.animation.pitch, 0.04, poseBlend),
      this.heading,
      this.animation.roll * (1 - poseBlend),
      'YXZ',
    )
    this.torsoTarget.setFromEuler(this.flightEuler)
    this.applyLimbPose('left', this.animation.left, poseBlend)
    this.applyLimbPose('right', this.animation.right, poseBlend)
    this.applyHeadPose()
    const height = THREE.MathUtils.lerp(this.standHeight + this.animation.height, this.groundHeight + 0.68, lowerBlend)
    this.supportTarget.y = THREE.MathUtils.damp(this.supportTarget.y + this.reachDrop, height, 8, dt)
    this.reachDrop = THREE.MathUtils.damp(this.reachDrop, 0, 30, dt)
    if (this.sitBlend < 0.12) {
      const root = this.parts.get('pelvis')!
      root.targetPosition.copy(this.supportTarget)
      root.targetRotation
        .copy(this.torsoTarget)
        .multiply(this.q1.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, -this.animation.twist))
      for (let i = 0; i < this.legs.length; i++) {
        this.reachDrop = Math.max(this.reachDrop, Math.min(0.32, this.legs[i].prepare(this.animation.feet[i])))
      }
    }
    this.supportTarget.y -= this.reachDrop
  }

  setStanding(enabled: boolean, preserveHeight = false) {
    if (!enabled && this.heldSupportHeight !== null) {
      this.heldSupportHeight = null
      this.parts.get('pelvis')!.body.setEnabledTranslations(true, true, true, true)
    }
    if (this.released && enabled) return
    if (enabled === this.standing) return
    this.standing = enabled
    this.ballTargets.clear()
    this.hingeTargets.clear()
    this.fall?.dispose()
    this.fall = undefined
    this.airborne = this.swimming = this.falling = this.flightHeld = this.ascentHeld = this.descending = false
    this.flightBlend = this.verticalVelocity = this.landingImpact = this.turnRate = 0
    this.flightBoost = 0
    this.moveVelocity.set(0, 0, 0)
    this.previousPlatformDelta.set(0, 0, 0)
    this.reachDrop = 0
    this.animation.resetFeet()
    this.parts.forEach(({ body }) => {
      body.setBodyType(enabled ? RAPIER.RigidBodyType.KinematicPositionBased : RAPIER.RigidBodyType.Dynamic, true)
      body.resetForces(false)
      body.resetTorques(false)
    })
    if (enabled) {
      this.seatVisible = false
      this.seat.visible = false
      this.setSeatCollision(false)
      const pelvis = this.parts.get('pelvis')!
      // Re-enable at the current location without teleporting a fallen body.
      this.supportTarget.copy(pelvis.body.translation())
      this.standHeight = this.groundHeight + STAND_HEIGHT - 0.04
      if (!preserveHeight) this.supportTarget.y = this.standHeight
    }
    if (!enabled) this.fall = new FallPhysics(this.world, this.poseLinks, this.parts.get('chest')!.body)
  }

  private createCapeBodies() {
    for (const [id, { body }] of this.parts) {
      const position = body.translation()
      const proxy = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(position.x, position.y, position.z),
      )
      this.ownBodies.add(proxy.handle)
      this.capeBodies.set(id, proxy)
      for (let i = 0; i < body.numColliders(); i++) {
        const collider = body.collider(i)
        const local = collider.translationWrtParent()!
        const groups =
          id === 'chest' ? CAPE_CHEST_PROXY_GROUPS : id.endsWith('Shoulder') ? COLLAR_PROXY_GROUPS : CAPE_PROXY_GROUPS
        this.world.createCollider(
          new RAPIER.ColliderDesc(collider.shape)
            .setTranslation(local.x, local.y, local.z)
            .setRotation(collider.rotationWrtParent()!)
            .setFriction(0.8)
            .setMass(0)
            .setCollisionGroups(groups),
          proxy,
        )
      }
    }
  }

  private animateBodies() {
    const pelvis = this.parts.get('pelvis')!
    pelvis.targetPosition.copy(this.supportTarget)
    this.q1.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, -this.animation.twist)
    pelvis.targetRotation.copy(this.torsoTarget).multiply(this.q1)
    // Blend in joint space so the hand-off cannot stretch limbs or turn a
    // pose change into a high-speed contact with nearby scenery.
    this.blendAge += this.poseDt
    if (this.blendAge >= 0.28 && this.releasePose.size) this.releasePose.clear()
    this.blendFromRelease(pelvis, pelvis.targetRotation)
    // Links are constructed from torso to fingertips/toes, in parent-first order.
    for (const link of this.poseLinks) {
      if (this.airborne && link.child.mesh.userData.partId === 'neck') this.applyHeadPose(link.parent.targetRotation)
      this.animateLink(link)
    }
    if (!this.airborne && !this.swimming && !this.recovery && this.sitBlend < 0.12) {
      this.legs.forEach((leg, index) => leg.solve(this.animation.feet[index], this.heading))
    }
  }

  private blendFromRelease(part: Part, target: THREE.Quaternion) {
    const start = this.releasePose.get(part)
    if (start) target.slerp(start, 1 - THREE.MathUtils.smoothstep(this.blendAge, 0, 0.28))
  }

  private animateLink({ parent, child, anchor1, anchor2, axis }: PoseLink) {
    const id = child.mesh.userData.partId as string
    if (axis) this.q1.setFromAxisAngle(axis, this.hingeTargets.get(id) ?? 0)
    else {
      const angles = this.ballTargets.get(id)
      this.flightEuler.set(
        angles?.x ?? 0,
        (angles?.y ?? 0) + (id === 'abdomen' || id === 'chest' ? this.animation.twist : 0),
        angles?.z ?? 0,
        'XYZ',
      )
      this.q1.setFromEuler(this.flightEuler)
    }
    this.blendFromRelease(child, this.q1)
    child.targetRotation.copy(parent.targetRotation).multiply(this.q1)
    child.targetPosition
      .copy(anchor1)
      .applyQuaternion(parent.targetRotation)
      .add(parent.targetPosition)
      .sub(this.position.copy(anchor2).applyQuaternion(child.targetRotation))
  }

  private isSupportContact(normal: RAPIER.Vector) {
    // Ordinary foot support and a controlled landing must not count as crashes.
    return (
      normal.y > 0.65 &&
      (!this.airborne || !this.flightHeld || this.flightAge < 0.3 || (!this.ascentHeld && this.verticalVelocity <= 0))
    )
  }

  private isFootSupport(surface: RAPIER.Collider, foot: RAPIER.Collider) {
    const position = foot.translation()
    if (position.y > this.groundHeight + 0.45) return false
    this.groundRay.origin.x = position.x
    this.groundRay.origin.y = position.y + 0.1
    this.groundRay.origin.z = position.z
    const hit = surface.castRayAndGetNormal(this.groundRay, 0.65, true)
    return (
      !!hit &&
      this.isSupportContact(hit.normal) &&
      Math.abs(this.groundRay.origin.y - hit.timeOfImpact - this.groundHeight) < 0.08
    )
  }

  private isLowerLeg(id: string) {
    return id.endsWith('Foot') || id.endsWith('Ankle') || id.endsWith('Shin')
  }

  private isWalkableStep(surface: RAPIER.Collider, point: THREE.Vector3Like, normal: THREE.Vector3Like) {
    if (!this.standing || this.released || this.airborne || this.swimming) return false
    // A low contact alone is not enough: a tall wall can also touch a boot.
    // Confirm a reachable upward-facing top just inside the contacted surface.
    const base = this.groundHeight
    if (point.y > base + MAX_STEP_HEIGHT + 0.03) return false
    const parent = surface.parent()
    if (parent && !parent.isFixed()) return false
    this.groundRay.origin.x = point.x - normal.x * 0.03
    this.groundRay.origin.y = base + MAX_STEP_HEIGHT + 0.03
    this.groundRay.origin.z = point.z - normal.z * 0.03
    const hit = surface.castRayAndGetNormal(this.groundRay, MAX_STEP_HEIGHT + 0.13, false)
    return !!hit && hit.normal.y > 0.65
  }

  // A fast slab hitting an idle hero must never count as a fast hero.
  private breakMovingSurface(other: RAPIER.Collider, point: THREE.Vector3Like) {
    const surface = movingSurfaces.get(other)
    if (!surface || !this.standing || this.released) return false
    const speed = Math.hypot(this.moveVelocity.length(), this.verticalVelocity)
    if (!this.collisionProtected && !this.breakingFlight && speed < HARD_IMPACT) return false
    surface.hit(point, this.breakingFlight ? 2.6 : 1.6, Math.max(HARD_IMPACT, speed))
    return true
  }

  private sweepForImpact(dt: number, onContact?: ContactHandler) {
    for (const [id, { body, targetPosition }] of this.parts) {
      this.velocity.copy(targetPosition).sub(body.translation()).divideScalar(dt)
      if (this.velocity.lengthSq() < 1e-6) continue
      for (let i = 0; i < body.numColliders(); i++) {
        const collider = body.collider(i)
        const hit = this.world.castShape(
          collider.translation(),
          collider.rotation(),
          this.velocity,
          collider.shape,
          0,
          dt,
          false,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          undefined,
          undefined,
          other => {
            if (movingSurfaces.has(other)) return true
            if (!this.isGroundCollider(other)) return false
            if (this.breakingFlight && this.flightBuilding?.(other)) return false
            this.impactVelocity.copy(this.velocity)
            const obstacle = other.parent()
            if (obstacle) this.impactVelocity.sub(obstacle.velocityAtPoint(collider.translation()))
            if (
              this.impactPassThrough?.(
                other,
                Math.max(this.impactVelocity.length(), Math.hypot(this.moveVelocity.length(), this.verticalVelocity)),
              )
            )
              return false
            if (id.endsWith('Foot') && this.isFootSupport(other, collider)) return false
            // An initially penetrating sole can give a degenerate sweep normal.
            // Use its existing contact normal to exclude ordinary support first.
            const contact = other.contactCollider(collider, 0.01)
            return !contact || !this.isSupportContact(contact.normal1)
          },
        )
        if (hit && this.breakMovingSurface(hit.collider, hit.witness1)) continue
        if (
          hit &&
          (movingSurfaces.has(hit.collider) ||
            (!this.isSupportContact(hit.normal1) &&
              !(this.isLowerLeg(id) && this.isWalkableStep(hit.collider, hit.witness1, hit.normal1))))
        ) {
          this.contactNormal.copy(hit.normal1)
          this.impactVelocity.copy(this.velocity)
          const obstacle = hit.collider.parent()
          if (obstacle) this.impactVelocity.sub(obstacle.velocityAtPoint(hit.witness1))
          const closing = Math.max(0, -this.impactVelocity.dot(this.contactNormal))
          if (closing <= 0.001 && this.isLowerLeg(id)) continue
          onContact?.(hit.collider, hit.witness1, hit.normal1, closing)
          this.emitImpact(hit.witness1, hit.normal1, closing)
          return true
        }
      }
    }
    return false
  }

  private sweepForDestructiveContacts(
    dt: number,
    onContact: ContactHandler,
    filter: (collider: RAPIER.Collider) => boolean,
  ) {
    for (const [id, { body, targetPosition }] of this.parts) {
      this.velocity.copy(targetPosition).sub(body.translation()).divideScalar(dt)
      if (this.velocity.lengthSq() < 1e-6) continue
      for (let i = 0; i < body.numColliders(); i++) {
        const collider = body.collider(i)
        const hit = this.world.castShape(
          collider.translation(),
          collider.rotation(),
          this.velocity,
          collider.shape,
          0,
          dt,
          true,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          undefined,
          undefined,
          other =>
            (this.collisionProtected && movingSurfaces.has(other)) || (this.isGroundCollider(other) && filter(other)),
        )
        if (!hit || this.breakMovingSurface(hit.collider, hit.witness1)) continue
        // During recovery the contact height decides what to clear, including
        // upward-facing ledges that would normally count as walkable support.
        if (
          this.protectedFloor === undefined &&
          (this.isSupportContact(hit.normal1) ||
            (id.endsWith('Foot') && this.isFootSupport(hit.collider, collider)) ||
            (this.isLowerLeg(id) && this.isWalkableStep(hit.collider, hit.witness1, hit.normal1)))
        )
          continue
        this.impactVelocity.copy(this.velocity)
        const obstacle = hit.collider.parent()
        if (obstacle) this.impactVelocity.sub(obstacle.velocityAtPoint(hit.witness1))
        onContact(hit.collider, hit.witness1, hit.normal1, Math.max(0, -this.impactVelocity.dot(hit.normal1)))
      }
    }
  }

  private sweepForFlightDestruction(dt: number) {
    const pelvis = this.parts.get('pelvis')!
    const from = pelvis.body.translation(),
      to = pelvis.targetPosition
    this.velocity.copy(to).sub(from).divideScalar(dt)
    const speed = this.velocity.length()
    this.breakingFlight = !!this.flightContact && this.airborne && !this.falling && !this.recovery && speed * 3.6 > 200
    if (!this.breakingFlight) return
    this.flightFrom.copy(from)
    this.flightTo.copy(to)
    this.flightSweepHits.clear()
    // One contact queues a cut through the entire building, even when its walls
    // or debris span multiple colliders inside this sweep.
    const filter = (collider: RAPIER.Collider) => {
      const owner = this.flightBuilding?.(collider)
      return !!owner && !this.flightSweepHits.has(owner)
    }
    for (let i = 0; i < 12; i++) {
      const hit = this.world.castShape(
        from,
        pelvis.body.rotation(),
        this.velocity,
        this.flightSweepShape,
        0,
        dt,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        filter,
      )
      if (!hit) break
      this.flightSweepHits.add(this.flightBuilding!(hit.collider)!)
      this.flightContact!(hit.collider, from, to, hit.normal1, speed)
    }
  }

  // Run after world.step as well: a moving car can hit an idle character.
  checkForImpact(onContact?: ContactHandler) {
    const clearing = this.protectedFloor !== undefined
    const canRelease = this.standing && !this.released && !this.recovery && !this.collisionProtected
    let impact = false
    let strongest = 0
    if (this.fall) this.fall.supported = false
    for (const [id, { body, previousVelocity }] of this.parts) {
      const collider = body.collider(0)
      this.world.contactPairsWith(collider, other => {
        const moving = movingSurfaces.has(other)
        if (!moving && (!this.isGroundCollider(other) || (this.breakingFlight && this.flightBuilding?.(other)))) return
        const obstacle = other.parent()
        const footSupport = !clearing && this.standing && id.endsWith('Foot') && this.isFootSupport(other, collider)
        this.world.contactPair(collider, other, (manifold, flipped) => {
          this.contactNormal.copy(manifold.normal()).multiplyScalar(flipped ? 1 : -1)
          if (this.fall && this.contactNormal.y > 0.5 && manifold.numContacts()) this.fall.supported = true
          // The same upward normal is ordinary support when walking and a
          // real impact when a free body lands on a rooftop.
          if (!moving && !clearing && this.standing && (footSupport || this.isSupportContact(this.contactNormal)))
            return
          let deepest = -1,
            distance = 0.001
          for (let j = 0; j < manifold.numContacts(); j++) {
            const separation = manifold.contactDist(j)
            if (separation <= distance) {
              deepest = j
              distance = separation
            }
          }
          if (deepest < 0) return
          const local = flipped ? manifold.localContactPoint1(deepest) : manifold.localContactPoint2(deepest)
          if (!local) return
          this.contactPoint.copy(local).applyQuaternion(this.q1.copy(other.rotation())).add(other.translation())
          if (moving && this.breakMovingSurface(other, this.contactPoint)) return
          if (
            !moving &&
            !clearing &&
            this.isLowerLeg(id) &&
            this.isWalkableStep(other, this.contactPoint, this.contactNormal)
          )
            return
          this.impactVelocity.copy(previousVelocity)
          if (obstacle) this.impactVelocity.sub(obstacle.velocityAtPoint(this.contactPoint))
          const closing = Math.max(0, -this.impactVelocity.dot(this.contactNormal))
          // A trailing boot can brush the lip of a roof as it moves away.
          if (!clearing && closing <= 0.001 && this.isLowerLeg(id)) return
          onContact?.(other, this.contactPoint, this.contactNormal, closing)
          if (
            this.standing &&
            this.impactPassThrough?.(
              other,
              Math.max(this.impactVelocity.length(), Math.hypot(this.moveVelocity.length(), this.verticalVelocity)),
            )
          )
            return
          impact = true
          if (closing > strongest) {
            strongest = closing
            this.impactPoint.copy(this.contactPoint)
            this.impactNormal.copy(this.contactNormal)
          }
        })
      })
    }
    if (canRelease && impact) this.release()
    if (strongest >= 1.4) {
      this.fall?.brace(this.impactNormal, strongest)
      this.emitImpact(this.impactPoint, this.impactNormal, strongest)
    }
  }

  private emitImpact(point: THREE.Vector3Like, normal: THREE.Vector3Like, speed: number) {
    if (speed < 1.4) return
    // Several limbs can hit the same patch in one collision; emit one cloud there.
    if (this.impactTime - this.lastImpactTime < 0.16 && this.lastImpactPosition.distanceToSquared(point) < 2.25) return
    this.lastImpactTime = this.impactTime
    this.lastImpactPosition.copy(point)
    this.onImpact(point, normal, speed)
  }

  step(
    dt: number,
    onContact?: ContactHandler,
    contactFilter?: (collider: RAPIER.Collider) => boolean,
    ocean?: OceanSurface,
    localWater?: OceanSurface,
    waterSurface?: OceanSurface,
  ) {
    this.appearance.animateFace(dt, this.animation.blowWeight)
    this.breakingFlight = false
    this.impactTime += dt
    this.parts.forEach(({ body, previousPosition, previousRotation, previousVelocity }) => {
      previousPosition.copy(body.translation())
      previousRotation.copy(body.rotation())
      previousVelocity.copy(body.linvel())
    })
    this.updatePose(dt, contactFilter, ocean, localWater, waterSurface)
    if (this.standing) {
      this.animateBodies()
      this.sweepForFlightDestruction(dt)
      // Get-up animation moves kinematic limbs too; catch thin scenery crossed between poses.
      if (onContact && contactFilter && (this.airborne || this.collisionProtected || this.recovery))
        this.sweepForDestructiveContacts(dt, onContact, contactFilter)
      this.parts.forEach(({ body, targetPosition, previousVelocity }) => {
        previousVelocity.copy(targetPosition).sub(body.translation()).divideScalar(dt)
      })
      if (!this.recovery && !this.collisionProtected && this.sweepForImpact(dt, onContact)) this.release()
      else {
        for (const { body, targetPosition, targetRotation } of this.parts.values()) {
          body.setNextKinematicTranslation(targetPosition)
          body.setNextKinematicRotation(targetRotation)
        }
      }
    }
    this.fall?.update(dt, this.isGroundCollider)
    // Copies are always kinematic: cape contacts and attachment forces can never
    // feed back into the real body, even during a fall or a collision.
    for (const [id, proxy] of this.capeBodies) {
      const { body, targetPosition, targetRotation } = this.parts.get(id)!
      if (this.standing) {
        proxy.setNextKinematicTranslation(targetPosition)
        proxy.setNextKinematicRotation(targetRotation)
      } else {
        this.position.copy(body.translation()).addScaledVector(this.velocity.copy(body.linvel()), dt)
        this.velocity.copy(body.angvel())
        const speed = this.velocity.length()
        this.q1.setFromAxisAngle(this.velocity.divideScalar(speed || 1), speed * dt)
        this.q2.copy(body.rotation()).premultiply(this.q1)
        proxy.setNextKinematicTranslation(this.position)
        proxy.setNextKinematicRotation(this.q2)
      }
    }
  }

  sync(alpha = 1) {
    this.parts.forEach(({ body, mesh, previousPosition, previousRotation }) => {
      mesh.position.lerpVectors(previousPosition, this.position.copy(body.translation()), alpha)
      mesh.quaternion.slerpQuaternions(previousRotation, this.q1.copy(body.rotation()), alpha)
    })
  }

  dispose() {
    this.fall?.dispose()
    this.world.removeCharacterController(this.controller)
    this.appearance.dispose()
    const geometries = new Set<THREE.BufferGeometry>()
    const materials = new Set<THREE.Material>()
    for (const object of [...this.meshes, this.seat]) {
      this.scene.remove(object)
      object.traverse(child => {
        if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
          geometries.add(child.geometry)
          for (const material of Array.isArray(child.material) ? child.material : [child.material])
            materials.add(material)
        }
      })
    }
    geometries.forEach(geometry => geometry.dispose())
    materials.forEach(material => material.dispose())
  }
}
