import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'
import type { BreathField } from './BlowEffect'
import { LaserSteam, type WaterContact } from './LaserSteam'
import { eyeOrigin } from '../hero/Portrait'
import type { LaserDestruction } from '../destruction/LaserDestruction'

const RANGE = 250
const MARK_SPACING = 0.55
const QUERY_INTERVAL = 1 / 30
const isScenery = (collider: RAPIER.Collider) => !!((collider.collisionGroups() >>> 16) & 1)
type BeamImpact = {
  collider: RAPIER.Collider
  point: THREE.Vector3
  direction: THREE.Vector3
  normal: THREE.Vector3
  head: THREE.Vector3
}

/** Two pooled eye beams. Ray queries stop at the first solid city surface. */
export class HeatVision {
  readonly group = new THREE.Group()
  private beams: THREE.Group[] = []
  private impacts: THREE.Mesh[] = []
  private eyes: THREE.Mesh[] = []
  private light = new THREE.PointLight('#ff2020', 0, 7, 2)
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 })
  private origin = new THREE.Vector3()
  private direction = new THREE.Vector3()
  private lastAim = new THREE.Vector3()
  private cameraDirection = new THREE.Vector3()
  private aim = new THREE.Vector3()
  private headPosition = new THREE.Vector3()
  private eyePosition = new THREE.Vector3()
  private up = new THREE.Vector3(0, 1, 0)
  private time = 0
  private queryTime = 0
  private trail: (BeamImpact | undefined)[] = [undefined, undefined]
  private firstImpacts: (BeamImpact | undefined)[] = [undefined, undefined]

  private steam?: LaserSteam

  private waterPoint = new THREE.Vector3()

  constructor(
    scene: THREE.Scene,
    private waterContact?: WaterContact,
    breath?: BreathField,
  ) {
    if (waterContact) this.steam = new LaserSteam(scene, waterContact, breath)
    this.group.name = 'heat-vision'
    this.group.visible = false
    const glow = new THREE.MeshBasicMaterial({
      color: '#ff172b',
      transparent: true,
      opacity: 0.25,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
    const core = new THREE.MeshBasicMaterial({ color: '#fff2cf', toneMapped: false })
    const red = new THREE.MeshBasicMaterial({ color: '#ff2436', toneMapped: false })
    const beamGeometry = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true)
    const sphere = new THREE.SphereGeometry(1, 12, 8)
    for (let i = 0; i < 2; i++) {
      const beam = new THREE.Group()
      for (const [radius, mat] of [
        [0.005, core],
        [0.014, red],
        [0.045, glow],
      ] as const) {
        const mesh = new THREE.Mesh(beamGeometry, mat)
        mesh.scale.set(radius, 1, radius)
        mesh.renderOrder = 3
        beam.add(mesh)
      }
      const eye = new THREE.Mesh(sphere, red)
      eye.scale.set(0.026, 0.021, 0.024)
      const impact = new THREE.Mesh(sphere, glow)
      this.beams.push(beam)
      this.eyes.push(eye)
      this.impacts.push(impact)
      this.group.add(beam, eye, impact)
    }
    this.group.add(this.light)
    scene.add(this.group)
  }

  stop() {
    this.group.visible = false
    this.light.intensity = 0
    this.queryTime = 0
    this.firstImpacts.fill(undefined)
    this.trail.fill(undefined)
  }

  get isHittingSurface() {
    return this.group.visible && this.impacts.some(impact => impact.visible)
  }

  update(
    dt: number,
    active: boolean,
    head: THREE.Object3D | undefined,
    camera: THREE.Camera,
    world: RAPIER.World | null,
    destruction?: LaserDestruction,
  ) {
    this.updateBeams(dt, active, head, camera, world, destruction)
    this.steam?.update(dt, camera, this.eyes, this.impacts, this.group.visible)
  }

  private updateBeams(
    dt: number,
    active: boolean,
    head: THREE.Object3D | undefined,
    camera: THREE.Camera,
    world: RAPIER.World | null,
    destruction?: LaserDestruction,
  ) {
    destruction?.updateBurns(dt)
    if (!active || !head || !world) {
      this.stop()
      destruction?.endStroke()
      return
    }
    this.time += dt
    this.queryTime += dt
    camera.getWorldDirection(this.cameraDirection)
    const turning = this.lastAim.dot(this.cameraDirection) < 0.99999998
    if (!turning && this.group.visible && this.queryTime < QUERY_INTERVAL - 1e-8) {
      // Keep the eye end welded to the animated head, including in slow motion.
      for (let i = 0; i < 2; i++) this.positionBeam(i, head)
      return
    }
    this.queryTime = Math.max(0, this.queryTime - QUERY_INTERVAL) % QUERY_INTERVAL
    if (turning) this.lastAim.copy(this.cameraDirection)
    this.group.visible = true
    camera.getWorldPosition(this.origin)
    head.getWorldPosition(this.headPosition)
    for (let i = 0; i < 2; i++) {
      const first = this.firstImpacts[i]
      if (first && (turning || first.head.distanceToSquared(this.headPosition) > 0.12 ** 2)) {
        this.firstImpacts[i] = undefined
      }
    }
    if (this.firstImpacts.includes(undefined)) {
      // Start on the plane of the hero so scenery behind the hero cannot become a target.
      const projection = this.direction.subVectors(this.headPosition, this.origin).dot(this.cameraDirection)
      this.origin.addScaledVector(this.cameraDirection, Math.max(0, projection))
      this.ray.origin = this.origin
      this.ray.dir = this.cameraDirection
      // A flying head can be inside an uncommitted wall for a few ticks.
      // Seek the exit face there instead of accepting a zero-length hit.
      const target = world.castRay(
        this.ray,
        RANGE,
        false,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        isScenery,
      )
      this.aim.copy(this.origin).addScaledVector(this.cameraDirection, target?.timeOfImpact ?? RANGE)
    }
    const ignitions: BeamImpact[] = []
    for (let i = 0; i < 2; i++) {
      const first = this.firstImpacts[i]
      head.localToWorld(this.eyePosition.set(i === 0 ? -eyeOrigin.x : eyeOrigin.x, eyeOrigin.y, eyeOrigin.z))
      // Keep a shot at its first contact until the player changes aim or
      // releases it. A melted section cannot suddenly expose a second target.
      this.direction.copy(first?.point ?? this.aim).sub(this.eyePosition)
      const reach = Math.min(RANGE, this.direction.length())
      this.direction.normalize()
      this.ray.origin = this.eyePosition
      this.ray.dir = this.direction
      const hit = world.castRayAndGetNormal(
        this.ray,
        reach + 1e-4,
        false,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        isScenery,
      )
      const length = Math.min(hit?.timeOfImpact ?? reach, reach)
      const impact = this.impacts[i]
      impact.position.copy(this.eyePosition).addScaledVector(this.direction, length)
      const wet = hit && this.submerged(impact.position)
      impact.visible = !!hit && !wet
      impact.scale.setScalar(0.11 + Math.sin(this.time * 47 + i) * 0.025)
      this.positionBeam(i, head)
      if (!hit || wet) {
        this.trail[i] = undefined
        continue
      }
      if (!first) {
        const contact = {
          collider: hit.collider,
          point: impact.position.clone(),
          direction: this.direction.clone(),
          normal: new THREE.Vector3().copy(hit.normal),
          head: this.headPosition.clone(),
        }
        if (hit.collider.containsPoint(this.eyePosition) && contact.normal.dot(this.direction) < 0)
          contact.normal.negate()
        this.firstImpacts[i] = contact
        const last = this.trail[i]
        // Keep the last sampled point across frames, even when the beam moves
        // less than one spacing. Validate intermediate hits against occlusion.
        if (
          last &&
          last.collider.handle === hit.collider.handle &&
          last.normal.dot(contact.normal) > 0.999 &&
          !hit.collider.parent()?.isDynamic()
        ) {
          const distance = last.point.distanceTo(contact.point)
          if (distance < MARK_SPACING) continue
          if (distance <= 16 * MARK_SPACING) {
            for (let step = MARK_SPACING; step <= distance; step += MARK_SPACING) {
              const point = last.point.clone().lerp(contact.point, step / distance)
              if (this.submerged(point)) continue
              const direction = point.clone().sub(this.eyePosition)
              const reach = direction.length()
              this.ray.dir = direction.normalize()
              const sample = world.castRay(
                this.ray,
                reach + 0.01,
                false,
                RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
                undefined,
                undefined,
                undefined,
                isScenery,
              )
              if (sample?.collider.handle === hit.collider.handle && Math.abs(sample.timeOfImpact - reach) < 0.02) {
                const mark = { ...contact, point, direction }
                this.trail[i] = mark
                ignitions.push(mark)
              }
            }
            if (this.trail[i] !== last) continue
          }
        }
        this.trail[i] = contact
        ignitions.push(contact)
      }
    }
    // Query both eyes before changing colliders referenced by this frame's hits.
    for (const hit of ignitions) destruction?.ignite(hit.collider, hit.point, hit.direction, hit.normal)
    this.light.position.copy(this.eyes[0].position).lerp(this.eyes[1].position, 0.5)
    this.light.intensity = 2.4 + Math.sin(this.time * 41) * 0.5
  }

  // A beam can leave the water and hit a dry object. Test only the impact itself.
  private submerged(point: THREE.Vector3) {
    return this.waterContact?.(point, point, this.waterPoint)
  }

  private positionBeam(i: number, head: THREE.Object3D) {
    const eye = this.eyes[i].position
    head.localToWorld(eye.set(i === 0 ? -eyeOrigin.x : eyeOrigin.x, eyeOrigin.y, eyeOrigin.z))
    const end = this.impacts[i].position
    const beam = this.beams[i]
    beam.position.lerpVectors(eye, end, 0.5)
    beam.scale.y = eye.distanceTo(end)
    beam.quaternion.setFromUnitVectors(this.up, this.direction.subVectors(end, eye).normalize())
  }

  dispose() {
    this.group.removeFromParent()
    const geometries = new Set<THREE.BufferGeometry>()
    const materials = new Set<THREE.Material>()
    this.group.traverse(object => {
      if (object instanceof THREE.Mesh) {
        geometries.add(object.geometry)
        materials.add(object.material)
      }
    })
    geometries.forEach(geometry => geometry.dispose())
    materials.forEach(material => material.dispose())
    this.steam?.dispose()
    this.light.dispose()
  }
}
