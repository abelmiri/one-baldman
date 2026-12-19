import * as THREE from 'three'
import { CapePattern } from './CapePattern'
import RAPIER from '@dimforge/rapier3d'

const MAX_STRETCH = 1.035
// Let the cloth approach the frontmost collar point, but never flip over the wearer.
const FORWARD_ALLOWANCE = .025

/** Simulate flutter relative to the wearer, instead of dragging cloth through a stationary frame. */
export class CapeMotion {
  private carrierVelocity = new THREE.Vector3()
  private previousCarrierVelocity = new THREE.Vector3()
  private velocity = new THREE.Vector3()
  private position = new THREE.Vector3()
  private forward = new THREE.Vector3()
  private carrierRotation = new THREE.Quaternion()
  private carrierPosition = new THREE.Vector3()
  private carrierAngularVelocity = new THREE.Vector3()
  private boundaryVelocity = new THREE.Vector3()
  private particleVelocity = new THREE.Vector3()
  private normal = new THREE.Vector3()
  private across = new THREE.Vector3()
  private down = new THREE.Vector3()
  private areaNormals: Float32Array
  private airVelocity = new THREE.Vector3()
  private relativeAir = new THREE.Vector3()
  private edges: { a: number; b: number; length: number }[] = []
  private attachments: { particle: number; body: RAPIER.RigidBody; anchor: THREE.Vector3 }[] = []
  private original: Float32Array
  private dampedVelocities: Float32Array
  private count: number
  private warpLength: Float32Array

  constructor(private cloth: RAPIER.SoftBody, private carrier: RAPIER.RigidBody, private pattern: CapePattern) {
    this.count = pattern.count
    this.areaNormals = new Float32Array(pattern.rest.length)
    this.original = new Float32Array(pattern.rest.length)
    this.dampedVelocities = new Float32Array(pattern.rest.length)
    this.warpLength = new Float32Array(pattern.count ** 2)
    for (let i = 1; i < pattern.ids.length; i++) {
      this.warpLength[pattern.ids[i]] = this.position.fromArray(pattern.rest, i * 3)
        .distanceTo(this.velocity.fromArray(pattern.rest, (i - 1) * 3)) * MAX_STRETCH
    }
    this.readEdges()
    const rest = cloth.particlePositions()
    for (let i = 0; i < cloth.numAttachments(); i++) {
      const particle = cloth.attachmentParticle(i)
      const body = cloth.attachmentBody(i)
      const anchor = new THREE.Vector3().fromArray(rest, particle * 3)
        .sub(body.translation()).applyQuaternion(this.carrierRotation.copy(body.rotation()).invert())
      this.attachments.push({ particle, body, anchor })
    }
  }

  private readEdges() {
    this.edges.length = 0
    const cloth = this.cloth
    const edges = cloth.edges()
    for (let i = 0; i < edges.length / 2; i++) {
      if (cloth.isEdgeBend(i)) continue
      this.edges.push({ a: edges[i * 2], b: edges[i * 2 + 1], length: cloth.edgeRestLength(i) * MAX_STRETCH })
    }
  }

  // Evaluate strain once per damaging impact, before the stretch limiter
  // projects the cloth. Prefer loaded warp threads near the impact point.
  tearOrigin(strike: number) {
    const positions = this.cloth.particlePositions()
    const n = this.count - 1
    const target = THREE.MathUtils.clamp(strike, 0, 1) * n
    let best = -Infinity, origin = target
    for (const { a, b, length } of this.edges) {
      const first = this.pattern.ids[a], second = this.pattern.ids[b]
      if (Math.abs(first - second) !== 1 || Math.min(first, second) % this.count < 2) continue
      const column = Math.floor(first / this.count)
      const distance = Math.abs(column - target)
      if (distance > 2.5) continue
      const span = this.position.fromArray(positions, a * 3).distanceTo(this.velocity.fromArray(positions, b * 3))
      const strain = Math.max(0, span * MAX_STRETCH / length - 1)
      const score = Math.min(strain, .24) - distance * .035
      if (score > best) {
        best = score
        origin = column
      }
    }
    return origin / n
  }

  replaceCloth(cloth: RAPIER.SoftBody, next: CapePattern) {
    const positions = this.cloth.particlePositions()
    const velocities = this.cloth.particleVelocities()
    for (let i = 0; i < next.ids.length; i++) {
      const source = this.pattern.particle[next.ids[i]]
      cloth.setParticlePosition(i, this.position.fromArray(positions, source * 3))
      cloth.setParticleVelocity(i, this.velocity.fromArray(velocities, source * 3))
    }
    for (const seam of this.attachments) seam.particle = next.particle[this.pattern.ids[seam.particle]]
    this.attachments = this.attachments.filter(seam => seam.particle >= 0)
    this.pattern = next
    // Rebuild each seam from the original bone-local anchor to avoid drift across switches.
    for (const { particle, body, anchor } of this.attachments) {
      this.position.copy(anchor).applyQuaternion(this.carrierRotation.copy(body.rotation())).add(body.translation())
      cloth.setParticlePosition(particle, this.position)
      cloth.attachParticle(particle, body)
    }
    this.cloth = cloth
    this.readEdges()
  }

  beforeStep(dt: number, wind = 0, windDirection = 0, time = 0, forwardGroundSpeed = 0) {
    this.carrierVelocity.copy(this.carrier.nextTranslation()).sub(this.carrier.translation()).divideScalar(dt)
    const drag = Math.exp(-.3 * dt)
    const velocities = this.cloth.particleVelocities()
    const positions = this.cloth.particlePositions()
    this.dampedVelocities.set(velocities)
    // Internal fabric friction removes short-wavelength chatter without
    // resisting the cape's shared motion or pulling its folds flat.
    // Read a snapshot so damping is independent of edge traversal order.
    const smoothing = .5 * (1 - Math.exp(-12 * dt))
    for (const { a, b } of this.edges) {
      if (this.pattern.ids[a] % this.count === 0 || this.pattern.ids[b] % this.count === 0) continue
      for (let axis = 0; axis < 3; axis++) {
        const ai = a * 3 + axis, bi = b * 3 + axis
        const exchange = (velocities[bi] - velocities[ai]) * smoothing
        this.dampedVelocities[ai] += exchange
        this.dampedVelocities[bi] -= exchange
      }
    }
    // Sum oriented triangle areas. Folded faces shield each other, and
    // particles on a torn edge catch less air for the same particle mass.
    this.areaNormals.fill(0)
    const faces = this.pattern.indices
    for (let f = 0; f < faces.length; f += 3) {
      const a = faces[f] * 3, b = faces[f + 1] * 3, c = faces[f + 2] * 3
      this.position.fromArray(positions, a)
      this.down.fromArray(positions, b).sub(this.position)
      this.across.fromArray(positions, c).sub(this.position)
      this.normal.crossVectors(this.down, this.across)
      for (let j = f; j < f + 3; j++) {
        const at = faces[j] * 3
        this.areaNormals[at] += this.normal.x
        this.areaNormals[at + 1] += this.normal.y
        this.areaNormals[at + 2] += this.normal.z
      }
    }
    // Each face contributes one third of its area (half the cross product).
    const meanArea = 1.67 * (1.38 + .924) / 2 / this.count ** 2
    const angle = windDirection * Math.PI / 180
    const windX = Math.cos(angle), windZ = Math.sin(angle)
    const windSpeed = Math.max(0, wind) * .29
    // Air entering under the hem makes the cloth stream back as the hero
    // strides forward, exposing the boots without changing the resting cut.
    const groundStride = THREE.MathUtils.smoothstep(forwardGroundSpeed, .25, 2.4)
    for (let i = 0; i < this.pattern.ids.length; i++) {
      if (this.pattern.ids[i] % this.count === 0) continue // Sewn particles are owned by their rigid anchors.
      const row = this.pattern.ids[i] % this.count
      const exposure = row / (this.count - 1)
      this.velocity.fromArray(this.dampedVelocities, i * 3)
      // Carry most of a fast translation with the wearer to keep the coarse
      // solver stable, retaining inertia instead of instantly matching a stop.
      // The shoulders follow the wearer closely while the hem lags behind,
      // letting starts, braking and turns send a broad wave down the fabric.
      const carry = THREE.MathUtils.lerp(.88, .62, THREE.MathUtils.smoothstep(exposure, 0, 1))
      this.velocity.addScaledVector(this.carrierVelocity, carry)
        .addScaledVector(this.previousCarrierVelocity, -carry)
        .sub(this.carrierVelocity).multiplyScalar(drag).add(this.carrierVelocity)

      this.normal.fromArray(this.areaNormals, i * 3)
      const area = this.normal.length()
      if (area > 0) this.normal.multiplyScalar(1 / area)
      const pressureScale = Math.min(1.6, area / (6 * meanArea))
      this.position.fromArray(positions, i * 3)
      // Advect gusts along the wind, with a slower crosswind eddy and
      // independent vertical fluctuations at the exposed hem.
      const along = windX * this.position.x + windZ * this.position.z
      const side = windX * this.position.z - windZ * this.position.x
      const phase = time * 2.1 - along * .72
      const eddy = phase * 1.83 + side * 2.4 - this.position.y * 1.7
      const gust = 1 + .16 * Math.sin(phase) + .09 * Math.sin(eddy)
      this.airVelocity.set(windX, 0, windZ).multiplyScalar(windSpeed * gust)
      const flutter = windSpeed * exposure * (.16 * Math.sin(eddy) + .07 * Math.sin(phase * 3 - side))
      this.airVelocity.x -= windZ * flutter
      this.airVelocity.z += windX * flutter
      this.airVelocity.y = windSpeed * exposure * (.09 + .19 * Math.sin(eddy * .8 - exposure * 3)
        + .08 * Math.sin(phase * 2.7 + side)) + 2.3 * groundStride * exposure ** 2
      this.relativeAir.copy(this.velocity).sub(this.airVelocity)
      const normalSpeed = this.relativeAir.dot(this.normal)
      // Implicit quadratic drag cannot overshoot the air velocity at full boost.
      // Normal pressure dominates; light tangential drag lets cloth stream out.
      const normalDrag = pressureScale * (.85 + 3.7 * groundStride * exposure) * Math.abs(normalSpeed) * dt
      const skinDrag = pressureScale * (.025 + .08 * exposure * Math.min(1, windSpeed / 4)) * this.relativeAir.length() * dt
      this.relativeAir.addScaledVector(this.normal, -normalSpeed * normalDrag / (1 + normalDrag))
        .multiplyScalar(1 / (1 + skinDrag))
      this.velocity.copy(this.airVelocity).add(this.relativeAir)
      this.cloth.setParticleVelocity(i, this.velocity)
    }
    this.previousCarrierVelocity.copy(this.carrierVelocity)
  }

  afterStep(dt: number) {
    const positions = this.cloth.particlePositions()
    this.original.set(positions)
    this.carrierPosition.copy(this.carrier.translation())
    this.carrierAngularVelocity.copy(this.carrier.angvel())
    this.forward.set(0, 0, 1).applyQuaternion(this.carrierRotation.copy(this.carrier.rotation()))
    // Use the sewn collar to define a rear half-space in the chest's frame.
    // It follows pitch, banking and ragdoll rotation instead of world axes.
    let forwardLimit = -Infinity
    for (const { particle } of this.attachments) {
      this.position.fromArray(positions, particle * 3).sub(this.carrierPosition)
      forwardLimit = Math.max(forwardLimit, this.position.dot(this.forward))
    }
    // Leave half a millimetre for Float32 rounding during the subsequent
    // length projections, especially far from the city origin in flight.
    forwardLimit += FORWARD_ALLOWANCE - .0005
    for (let i = 0; i < this.pattern.ids.length; i++) {
      if (this.pattern.ids[i] % this.count === 0) continue
      const at = i * 3
      this.position.fromArray(positions, at)
      const excess = this.velocity.copy(this.position).sub(this.carrierPosition).dot(this.forward) - forwardLimit
      if (excess > 0) this.position.addScaledVector(this.forward, -excess).toArray(positions, at)
    }
    // The following length corrections only move points toward their neighbors,
    // so they preserve this half-space, including at the fixed collar.
    // Tension-only constraints preserve folds and prevent rubber-like extension.
    for (let pass = 0; pass < 8; pass++) {
      for (const { a, b, length } of this.edges) {
        const ai = a * 3, bi = b * 3
        const dx = positions[bi] - positions[ai], dy = positions[bi + 1] - positions[ai + 1], dz = positions[bi + 2] - positions[ai + 2]
        const distanceSq = dx * dx + dy * dy + dz * dz
        if (distanceSq <= length * length) continue
        const wa = this.pattern.ids[a] % this.count === 0 ? 0 : 1, wb = this.pattern.ids[b] % this.count === 0 ? 0 : 1
        if (wa + wb === 0) continue
        const correction = (1 - length / Math.sqrt(distanceSq)) / (wa + wb)
        for (let axis = 0; axis < 3; axis++) {
          const delta = (positions[bi + axis] - positions[ai + axis]) * correction
          positions[ai + axis] += delta * wa
          positions[bi + axis] -= delta * wb
        }
      }
    }
    // A final top-down projection only along surviving warp threads.
    for (let i = 0; i < this.pattern.ids.length; i++) {
      const parent = this.pattern.neighbors[i * 4 + 2]
      if (parent === i) continue
      const at = i * 3, above = parent * 3
      this.position.fromArray(positions, at).sub(this.velocity.fromArray(positions, above))
      const length = this.warpLength[this.pattern.ids[i]]
      if (this.position.lengthSq() > length * length) {
        this.position.setLength(length).add(this.velocity).toArray(positions, at)
      }
    }
    const velocities = this.cloth.particleVelocities()
    for (let i = 0; i < this.pattern.ids.length; i++) {
      if (this.pattern.ids[i] % this.count === 0) continue
      const at = i * 3
      this.position.fromArray(positions, at)
      this.velocity.fromArray(this.original, at).sub(this.position)
      const corrected = this.velocity.lengthSq() >= 1e-12
      const atBoundary = this.boundaryVelocity.copy(this.position).sub(this.carrierPosition)
        .dot(this.forward) >= forwardLimit - 1e-5
      if (!corrected && !atBoundary) continue
      if (corrected) this.cloth.setParticlePosition(i, this.position)
      this.particleVelocity.fromArray(velocities, at)
      if (corrected) {
        this.particleVelocity.addScaledVector(this.velocity, -.5 / dt).sub(this.carrierVelocity)
          .clampLength(0, 18).add(this.carrierVelocity)
      }
      if (atBoundary) {
        // Stop only forward motion relative to the moving, rotating boundary;
        // retain tangential flutter and allow the cloth to fall back freely.
        this.boundaryVelocity.cross(this.carrierAngularVelocity).negate().add(this.carrierVelocity)
        const forwardSpeed = this.velocity.copy(this.particleVelocity).sub(this.boundaryVelocity).dot(this.forward)
        if (forwardSpeed > 0) this.particleVelocity.addScaledVector(this.forward, -forwardSpeed)
      }
      this.cloth.setParticleVelocity(i, this.particleVelocity)
    }
  }
}
