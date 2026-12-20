import * as THREE from 'three'
import { uploadInstances } from './InstanceUpdates.ts'

type Fire = {
  point: THREE.Vector3
  age: number
  duration: number
  size: number
  flames: number
  explosion: boolean
  anchors?: THREE.Vector3[]
  owner?: object
}
const MAX_FIRES = 96
const GROUND_FLAMES = 40
const SMOKE = 12
const CAPACITY = MAX_FIRES * (GROUND_FLAMES + SMOKE)

/** Bounded billboard pool shared by vegetation fires and vehicle explosions. */
export class FireEffects {
  private fires: Fire[] = []
  private mesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private pose = new THREE.Object3D()
  private colors = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4)
  constructor(root: THREE.Group) {
    const geometry = new THREE.PlaneGeometry(1, 1)
    geometry.setAttribute('fireColor', this.colors)
    const material = new THREE.ShaderMaterial({
      vertexShader: `attribute vec4 fireColor; varying vec2 p; varying vec4 tint;
        void main() {
          p = uv * 2.0 - 1.0; tint = fireColor;
          vec4 center = modelViewMatrix * instanceMatrix * vec4(0.,0.,0.,1.);
          center.xy += position.xy * vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
          gl_Position = projectionMatrix * center;
        }`,
      fragmentShader: `varying vec2 p; varying vec4 tint;
        void main() {
          float alpha = (1.0 - smoothstep(.15, 1.0, length(p))) * tint.a;
          if (alpha < .005) discard;
          gl_FragColor = vec4(tint.rgb, alpha);
        }`,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    })
    this.mesh = new THREE.InstancedMesh(geometry, material, CAPACITY)
    this.mesh.name = 'vegetation-fire-and-car-explosions'
    this.mesh.userData.worldSpaceEffect = true
    this.mesh.frustumCulled = false
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.colors.setUsage(THREE.DynamicDrawUsage)
    this.mesh.count = 0
    root.add(this.mesh)
  }
  isBurning(owner: object) {
    return this.fires.some(fire => fire.owner === owner)
  }

  get canSpread() {
    // Reserve room for direct hits and explosions.
    return this.fires.length < MAX_FIRES - 12
  }

  igniteGround(point: THREE.Vector3) {
    return this.addFire(point, 1.85, GROUND_FLAMES, 1.6)
  }

  ignite(point: THREE.Vector3, size: number, explosion = false, anchors?: THREE.Vector3[], owner?: object) {
    this.addFire(point, size, 24, 2.5, explosion, anchors, owner)
  }

  private addFire(
    point: THREE.Vector3,
    size: number,
    flames: number,
    spacing: number,
    explosion = false,
    anchors?: THREE.Vector3[],
    owner?: object,
  ) {
    if (owner && this.fires.some(fire => fire.owner === owner)) return
    if (
      !owner &&
      !explosion &&
      this.fires.some(fire => !fire.owner && !fire.explosion && fire.point.distanceToSquared(point) < spacing ** 2)
    )
      return
    if (this.fires.length >= MAX_FIRES) this.fires.shift()
    this.fires.push({
      point: point.clone(),
      age: 0,
      duration: explosion ? 1.2 : 14,
      size,
      flames,
      explosion,
      anchors,
      owner,
    })
    return true
  }
  update(dt: number) {
    if (!this.fires.length) return
    const elapsed = Math.max(0, dt)
    let live = 0
    let index = 0
    for (const fire of this.fires) {
      fire.age += elapsed
      if (fire.age >= fire.duration) continue
      this.fires[live++] = fire
      const growth = fire.owner || fire.flames === GROUND_FLAMES ? THREE.MathUtils.smoothstep(fire.age, 0, 0.75) : 1
      const fade = Math.min(1, (fire.duration - fire.age) / 2) * (0.25 + 0.75 * growth)
      const scale = fire.size * (0.45 + 0.55 * growth)
      for (let i = 0; i < fire.flames + SMOKE; i++) {
        const phase = (fire.age * (fire.explosion ? 0.7 : 0.85) + i * 0.618) % 1
        const angle = i * 2.4 + fire.age * 0.3
        const smoke = i >= fire.flames
        const radius = scale * (fire.explosion ? fire.age * 3 : 0.35 + phase * 0.25)
        const anchor =
          fire.anchors?.[Math.floor((smoke ? (i - fire.flames) / SMOKE : i / fire.flames) * fire.anchors.length)]
        this.pose.position.copy(anchor ?? fire.point)
        if (anchor) {
          // Flames remain against the tree; only smoke travels above its surface.
          this.pose.position.x += Math.sin(angle) * scale * 0.08
          this.pose.position.z += Math.cos(angle) * scale * 0.08
          this.pose.position.y += phase * scale * (smoke ? 2.5 : 0.65)
        } else {
          this.pose.position.x += Math.sin(angle) * radius
          this.pose.position.z += Math.cos(angle) * radius
          this.pose.position.y += fire.explosion ? 0.3 + Math.sin(i * 1.7) * radius : phase * scale * (smoke ? 4 : 2)
        }
        const size = scale * (fire.explosion ? 0.7 + fire.age * 2 : (smoke ? 1.1 : 0.6) * (1 - phase * 0.4))
        this.pose.scale.set(size, size * (smoke || fire.explosion ? 1 : 1.8), 1)
        this.pose.updateMatrix()
        this.mesh.setMatrixAt(index, this.pose.matrix)
        this.colors.setXYZW(
          index++,
          smoke ? 0.12 : 1.8,
          smoke ? 0.11 : 0.25 + (1 - phase) * 0.65,
          smoke ? 0.1 : 0.025,
          fade * (fire.explosion ? 1 - fire.age / fire.duration : (1 - phase) * 0.85),
        )
      }
    }
    this.fires.length = live
    this.mesh.count = index
    if (index) {
      uploadInstances(this.mesh.instanceMatrix, index)
      uploadInstances(this.colors, index)
    }
  }
  reset() {
    this.fires.length = 0
    this.mesh.count = 0
  }
  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.mesh.dispose()
  }
}
