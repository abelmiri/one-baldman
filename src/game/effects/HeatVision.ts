import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'
import type { LaserDestruction } from '../destruction/LaserDestruction'

const RANGE = 250
const QUERY_INTERVAL = 1 / 30
const isScenery = (collider: RAPIER.Collider) => !!((collider.collisionGroups() >>> 16) & 1)
type BeamImpact = {
  collider: RAPIER.Collider; point: THREE.Vector3; direction: THREE.Vector3; normal: THREE.Vector3
  aim: THREE.Vector3; head: THREE.Vector3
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
  private cameraDirection = new THREE.Vector3()
  private aim = new THREE.Vector3()
  private headPosition = new THREE.Vector3()
  private eyePosition = new THREE.Vector3()
  private up = new THREE.Vector3(0, 1, 0)
  private time = 0
  private queryTime = 0
  private firstImpacts: (BeamImpact | undefined)[] = [undefined, undefined]

  constructor(scene: THREE.Scene) {
    this.group.name = 'heat-vision'
    this.group.visible = false
    const glow = new THREE.MeshBasicMaterial({ color: '#ff172b', transparent: true,
      opacity: .25, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })
    const core = new THREE.MeshBasicMaterial({ color: '#fff2cf', toneMapped: false })
    const red = new THREE.MeshBasicMaterial({ color: '#ff2436', toneMapped: false })
    const beamGeometry = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true)
    const sphere = new THREE.SphereGeometry(1, 12, 8)
    for (let i = 0; i < 2; i++) {
      const beam = new THREE.Group()
      for (const [radius, mat] of [[.005, core], [.014, red], [.045, glow]] as const) {
        const mesh = new THREE.Mesh(beamGeometry, mat)
        mesh.scale.set(radius, 1, radius)
        mesh.renderOrder = 3
        beam.add(mesh)
      }
      const eye = new THREE.Mesh(sphere, red)
      eye.scale.set(.026, .021, .024)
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
    this.group.visible = false; this.light.intensity = 0; this.queryTime = 0
    this.firstImpacts.fill(undefined)
  }

  get isHittingSurface() { return this.group.visible && this.impacts.some(impact => impact.visible) }

  update(dt: number, active: boolean, head: THREE.Object3D | undefined,
    camera: THREE.Camera, world: RAPIER.World | null, destruction?: LaserDestruction) {
    destruction?.updateBurns(dt)
    if (!active || !head || !world) { this.stop(); destruction?.endStroke(); return }
    this.time += dt
    this.queryTime += dt
    if (this.group.visible && this.queryTime < QUERY_INTERVAL - 1e-8) return
    this.queryTime = Math.max(0, this.queryTime - QUERY_INTERVAL) % QUERY_INTERVAL
    this.group.visible = true
    camera.getWorldPosition(this.origin)
    camera.getWorldDirection(this.cameraDirection)
    head.getWorldPosition(this.headPosition)
    for (let i = 0; i < 2; i++) {
      const first = this.firstImpacts[i]
      if (first && (first.aim.dot(this.cameraDirection) < .999995 || first.head.distanceToSquared(this.headPosition) > .12 ** 2)) {
        this.firstImpacts[i] = undefined
      }
    }
    if (this.firstImpacts.includes(undefined)) {
      // Start on the plane of the hero so scenery behind the hero cannot become a target.
      const projection = this.direction.subVectors(this.headPosition, this.origin).dot(this.cameraDirection)
      this.origin.addScaledVector(this.cameraDirection, Math.max(0, projection))
      this.ray.origin = this.origin
      this.ray.dir = this.cameraDirection
      const target = world.castRay(this.ray, RANGE, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined, undefined, undefined, isScenery)
      this.aim.copy(this.origin).addScaledVector(this.cameraDirection, target?.timeOfImpact ?? RANGE)
    }
    let ignitions: BeamImpact[] | undefined
    for (let i = 0; i < 2; i++) {
      const first = this.firstImpacts[i]
      head.localToWorld(this.eyePosition.set(i === 0 ? -.070 : .070, .025, .191))
      // Keep a shot at its first contact until the player changes aim or
      // releases it. A melted section cannot suddenly expose a second target.
      this.direction.copy(first?.point ?? this.aim).sub(this.eyePosition)
      const reach = Math.min(RANGE, this.direction.length())
      this.direction.normalize()
      this.ray.origin = this.eyePosition
      this.ray.dir = this.direction
      const hit = world.castRayAndGetNormal(this.ray, reach + 1e-4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined, undefined, undefined, isScenery)
      const length = Math.min(hit?.timeOfImpact ?? reach, reach)
      const beam = this.beams[i]
      beam.position.copy(this.eyePosition).addScaledVector(this.direction, length * .5)
      beam.quaternion.setFromUnitVectors(this.up, this.direction)
      beam.scale.y = length
      this.eyes[i].position.copy(this.eyePosition)
      const impact = this.impacts[i]
      impact.visible = !!hit
      impact.position.copy(this.eyePosition).addScaledVector(this.direction, length)
      impact.scale.setScalar(.11 + Math.sin(this.time * 47 + i) * .025)
      if (hit && !first) {
        const contact = { collider: hit.collider, point: impact.position.clone(), direction: this.direction.clone(),
          normal: new THREE.Vector3().copy(hit.normal), aim: this.cameraDirection.clone(), head: this.headPosition.clone() }
        this.firstImpacts[i] = contact
        if (destruction) (ignitions ??= []).push(contact)
        destruction?.endStroke(i)
      }
    }
    // Query both eyes before changing colliders referenced by this frame's hits.
    if (ignitions) for (const hit of ignitions) destruction?.ignite(hit.collider, hit.point, hit.direction, hit.normal)
    this.light.position.copy(this.eyes[0].position).lerp(this.eyes[1].position, .5)
    this.light.intensity = 2.4 + Math.sin(this.time * 41) * .5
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
    this.light.dispose()
  }
}
