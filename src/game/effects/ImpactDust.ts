import * as THREE from 'three'

const BURSTS = 320, SITES = 32, LAYERS = 12, LIFETIME = 90
const COLLAPSE_OPACITY = .8
const IMPACT_SCALE = 2, COLLAPSE_SCALE = 4
const CAPACITY = BURSTS + SITES * LAYERS

/** Reusable soft dust puffs: one draw call, no per-impact meshes or textures. */
export class ImpactDust {
  readonly mesh: THREE.InstancedMesh
  private texture: THREE.DataTexture
  private smoke = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY), 1)
  private opacity = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY), 1)
  private frustum = new THREE.Frustum()
  private sphere = new THREE.Sphere()
  private clouds = Array.from({ length: SITES }, () => ({
    center: new THREE.Vector3(), width: 0, age: LIFETIME, density: 0,
  }))
  private particles = Array.from({ length: BURSTS }, () => ({
    position: new THREE.Vector3(), velocity: new THREE.Vector3(), age: -1, lifetime: 1, size: 1, smoke: false, collapse: false,
  }))
  private cursor = 0
  private normal = new THREE.Vector3()
  private tangent = new THREE.Vector3()
  private bitangent = new THREE.Vector3()
  private radial = new THREE.Vector3()
  private matrix = new THREE.Matrix4()
  private scale = new THREE.Vector3()

  constructor(scene: THREE.Scene) {
    const size = 64, pixels = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / (size - 1) * 2 - 1, v = y / (size - 1) * 2 - 1
        const radius = Math.hypot(u, v)
        const cloud = .84 + .10 * Math.sin(u * 13 + Math.sin(v * 9)) + .06 * Math.cos(v * 17 - u * 5)
        const alpha = Math.max(0, 1 - radius / cloud) ** 1.4
        pixels.set([255, 255, 255, Math.round(alpha * 255)], (y * size + x) * 4)
      }
    }
    this.texture = new THREE.DataTexture(pixels, size, size)
    this.texture.magFilter = this.texture.minFilter = THREE.LinearFilter
    this.texture.needsUpdate = true
    const geometry = new THREE.PlaneGeometry(1, 1)
    geometry.setAttribute('smoke', this.smoke.setUsage(THREE.DynamicDrawUsage))
    geometry.setAttribute('dustOpacity', this.opacity.setUsage(THREE.DynamicDrawUsage))
    const material = new THREE.ShaderMaterial({
      uniforms: { dustMap: { value: this.texture }, tint: { value: new THREE.Color('#c3aa87') } },
      vertexShader: `attribute float dustOpacity; attribute float smoke;
        varying vec2 vUv; varying float vOpacity; varying float vSmoke;
        void main() { vUv = uv; vOpacity = dustOpacity; vSmoke = smoke;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform sampler2D dustMap; uniform vec3 tint;
        varying vec2 vUv; varying float vOpacity; varying float vSmoke;
        void main() { float alpha = texture2D(dustMap, vUv).a * vOpacity;
          if (alpha < .002) discard;
          gl_FragColor = vec4(mix(tint, vec3(.085, .09, .095), vSmoke) * mix(.85, 1.12, vUv.y), alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false,
    })
    this.mesh = new THREE.InstancedMesh(geometry, material, CAPACITY)
    this.mesh.name = 'impact-dust'
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    scene.add(this.mesh)
  }

  burst = (point: THREE.Vector3Like, surfaceNormal: THREE.Vector3Like, speed: number) => {
    if (speed < 1.4) return
    const power = THREE.MathUtils.clamp(Math.sqrt(speed) / 3, .45, 2.6)
    this.normal.copy(surfaceNormal).normalize()
    this.radial.set(Math.abs(this.normal.y) < .9 ? 0 : 1, Math.abs(this.normal.y) < .9 ? 1 : 0, 0)
    this.tangent.crossVectors(this.normal, this.radial).normalize()
    this.bitangent.crossVectors(this.normal, this.tangent)
    const count = Math.round(16 + power * 12)
    for (let i = 0; i < count; i++) {
      const particle = this.particles[this.cursor++ % BURSTS]
      const angle = Math.random() * Math.PI * 2
      this.radial.copy(this.tangent).multiplyScalar(Math.cos(angle)).addScaledVector(this.bitangent, Math.sin(angle))
      particle.position.copy(point).addScaledVector(this.normal, .06).addScaledVector(this.radial, Math.random() * .16 * power)
      particle.velocity.copy(this.radial).multiplyScalar((.4 + Math.random() * 1.6) * power)
        .addScaledVector(this.normal, (.25 + Math.random() * .8) * power)
      particle.age = 0
      particle.smoke = particle.collapse = false
      particle.lifetime = .7 + Math.random() * .8
      particle.size = (.45 + Math.random() * .7) * power * IMPACT_SCALE
    }
    this.mesh.visible = true
  }

  collapse(point: THREE.Vector3Like, width: number, speed: number) {
    // Keep nearby buildings independent as their visible plumes expand.
    const mergeRadius = width * IMPACT_SCALE * .65
    width *= COLLAPSE_SCALE
    const power = Math.min(1.6, speed / 32)
    let site = this.clouds.find(c => c.age < LIFETIME &&
      Math.hypot(c.center.x - point.x, c.center.z - point.z) < mergeRadius)
    if (!site) {
      site = this.clouds.reduce((oldest, c) => c.age > oldest.age ? c : oldest)
      site.center.copy(point)
      site.width = width
      site.density = 0
    }
    site.width = Math.max(site.width, width)
    site.age = 0
    site.center.y = Math.min(site.center.y, point.y)
    site.density = Math.min(1, site.density + .22)
    for (let i = 0; i < 12; i++) {
      const p = this.particles[this.cursor++ % BURSTS]
      p.collapse = true
      p.smoke = i % 3 === 0
      const sign = i % 4 < 2 ? 1 : -1
      const edge = (Math.random() - .5) * width
      p.position.set(point.x + (i % 2 ? edge : sign * width / 2), point.y + Math.random(),
        point.z + (i % 2 ? sign * width / 2 : edge))
      p.velocity.copy(p.position).sub(point).normalize().multiplyScalar((6 + Math.random() * 9) * power)
      p.velocity.y = p.smoke ? 5 + Math.random() * 4 : Math.random() * 3
      p.size = (8 + Math.random() * 8) * power * COLLAPSE_SCALE
      p.lifetime = (p.smoke ? 4 : 2.5) + Math.random() * 1.8
      p.age = 0
    }
    this.mesh.visible = true
  }

  step(dt: number) {
    if (!this.mesh.visible) return
    for (const cloud of this.clouds) if (cloud.age < LIFETIME) cloud.age += dt
    for (const particle of this.particles) {
      if (particle.age < 0) continue
      particle.age += dt
      if (particle.age >= particle.lifetime) { particle.age = -1; continue }
      particle.velocity.multiplyScalar(Math.exp((particle.collapse ? -.75 : -1.8) * dt))
      particle.velocity.y += (particle.smoke ? 3.5 : .28) * dt
      particle.position.addScaledVector(particle.velocity, dt)
    }
  }

  render(camera: THREE.Camera) {
    if (!this.mesh.visible) return 0
    let active = 0, exposure = 0
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const draw = (position: THREE.Vector3, size: number, opacity: number, smoke: number) => {
      if (opacity < .003 || !this.frustum.intersectsSphere(this.sphere.set(position, size * .7))) return
      this.scale.setScalar(size)
      this.matrix.compose(position, camera.quaternion, this.scale)
      this.mesh.setMatrixAt(active, this.matrix)
      this.smoke.setX(active, smoke)
      this.opacity.setX(active++, opacity)
    }
    let alive = false
    for (const particle of this.particles) {
      if (particle.age < 0) continue
      alive = true
      const t = particle.age / particle.lifetime
      const fade = particle.collapse ? (1 - t) * .85 * COLLAPSE_OPACITY : (1 - t) ** 2
      draw(particle.position, particle.size * (1 + t * 2.6),
        fade * THREE.MathUtils.smoothstep(t, 0, particle.collapse ? .025 : .06), particle.smoke ? 1 : 0)
    }
    // Persist one cloud per site instead of retaining individual floor
    // bursts. Distant sites use three overlapping sprites in the same draw.
    for (const cloud of this.clouds) {
      if (cloud.age >= LIFETIME) continue
      alive = true
      const distance = camera.position.distanceTo(cloud.center)
      const count = distance > 260 ? 3 : distance > 125 ? 6 : LAYERS
      const t = cloud.age / LIFETIME
      const fade = (1 - THREE.MathUtils.smoothstep(t, .48, 1)) * cloud.density * COLLAPSE_OPACITY
      // Match the expanding plume and use the strongest site to bound overlapping haze.
      const radius = cloud.width * (1 + t * .45)
      const inside = 1 - THREE.MathUtils.smoothstep(distance / radius, .35, 1)
      exposure = Math.max(exposure, inside * fade * THREE.MathUtils.smoothstep(cloud.age, 0, .6))
      for (let i = 0; i < count; i++) {
        const angle = i * 2.4 + t * .52
        const spread = cloud.width * (.32 + .12 * (i % 4) + t * .45)
        this.radial.set(Math.sin(angle) * spread, cloud.width * (.12 + i % 3 * .22 + t * .38),
          Math.cos(angle) * spread).add(cloud.center)
        const size = cloud.width * (2.35 + .33 * (i % 3) + t + (count === 3 ? 1 : 0))
        draw(this.radial, size, fade * (count === 3 ? .98 : .83), i % 3 === 2 ? .82 : .12)
      }
    }
    this.mesh.visible = alive
    this.mesh.count = active
    if (active) {
      this.mesh.instanceMatrix.needsUpdate = true
      this.opacity.needsUpdate = this.smoke.needsUpdate = true
    }
    return exposure
  }

  clear() {
    for (const cloud of this.clouds) cloud.age = LIFETIME
    for (const particle of this.particles) particle.age = -1
    this.mesh.visible = false
    this.cursor = 0
  }

  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    const material = this.mesh.material as THREE.Material
    material.dispose()
    this.texture.dispose()
    this.mesh.dispose()
  }
}
