import * as THREE from 'three'

const { clamp, lerp, smoothstep, smootherstep } = THREE.MathUtils
const landingFractions = [1, 0.55, 0]

// The physics adapter can provide a collider as the reference frame for a lock.
export interface GroundFrame {
  isValid(): boolean
  isEnabled(): boolean
  translation(): THREE.Vector3Like
  rotation(): THREE.QuaternionLike
}
export interface GroundHit {
  frame: GroundFrame | null
}
export type GroundSampler = (position: THREE.Vector3, normal: THREE.Vector3, hit?: GroundHit) => number

class FootContact {
  frame: GroundFrame | null = null
  valid = false
  private local = new THREE.Vector3()
  private localRotation = new THREE.Quaternion()
  readonly position = new THREE.Vector3()
  readonly orientation = new THREE.Quaternion()

  set(frame: GroundFrame | null, position: THREE.Vector3, orientation: THREE.Quaternion, inverse: THREE.Quaternion) {
    this.valid = true
    this.frame = frame
    this.position.copy(position)
    this.orientation.copy(orientation)
    this.local.copy(position)
    this.localRotation.copy(orientation)
    if (frame) {
      inverse.copy(frame.rotation()).invert()
      this.local.sub(frame.translation()).applyQuaternion(inverse)
      this.localRotation.premultiply(inverse)
    }
  }

  update(rotation: THREE.Quaternion) {
    if (!this.valid || !this.frame) return
    if (!this.frame.isValid() || !this.frame.isEnabled()) {
      this.valid = false
      return
    }
    rotation.copy(this.frame.rotation())
    this.position.copy(this.local).applyQuaternion(rotation).add(this.frame.translation())
    this.orientation.copy(this.localRotation).premultiply(rotation)
  }
}

class Foot {
  state: 'airborne' | 'stance' | 'swing' = 'airborne'
  get swinging() {
    return this.state === 'swing'
  }
  get initialized() {
    return this.state !== 'airborne'
  }
  readonly lock = new FootContact()
  readonly landing = new FootContact()
  readonly position = new THREE.Vector3()
  readonly orientation = new THREE.Quaternion()
  readonly from = new THREE.Vector3()
  readonly fromRotation = new THREE.Quaternion()
  pitch = 0
  ready = true
  progress = 0
  duration = 0.3
  stanceTime = 0
  liftPitch = 0
  load = 0
}

export class FootPlanner {
  wading = 0
  readonly feet = [new Foot(), new Foot()] as const
  private lastStep = -1
  private candidate = new THREE.Vector3()
  private rest = new THREE.Vector3()
  private normal = new THREE.Vector3()
  private side = new THREE.Vector3()
  private forward = new THREE.Vector3()
  private orientation = new THREE.Quaternion()
  private rotation = new THREE.Quaternion()
  private basis = new THREE.Matrix4()
  private groundHit: GroundHit = { frame: null }

  private readonly width: number

  constructor(width: number) {
    this.width = width
  }

  reset() {
    this.wading = 0
    this.lastStep = -1
    for (const foot of this.feet) {
      foot.state = 'airborne'
      foot.lock.valid = foot.landing.valid = false
      foot.ready = true
      foot.progress = foot.stanceTime = foot.pitch = foot.load = 0
    }
  }

  // Update planted feet in their collider's frame. Carry the body with the
  // supporting platform once, even when both feet are on it.
  refresh(carry?: THREE.Vector3) {
    carry?.set(0, 0, 0)
    let load = -1
    for (const foot of this.feet) {
      if (foot.state !== 'stance') continue
      foot.lock.update(this.rotation)
      if (!foot.lock.valid) {
        foot.state = 'airborne'
        continue
      }
      if (carry && foot.load > load) {
        carry.copy(foot.lock.position).sub(foot.position)
        load = foot.load
      }
      foot.position.copy(foot.lock.position)
      foot.orientation.copy(foot.lock.orientation)
    }
  }

  private findContact(target: FootContact, sample: GroundSampler, heading: THREE.Quaternion) {
    this.groundHit.frame = null
    const y = sample(this.candidate, this.normal, this.groundHit)
    if (!Number.isFinite(y)) return false
    this.candidate.y = y
    this.forward.set(0, 0, 1).applyQuaternion(heading).projectOnPlane(this.normal).normalize()
    this.side.crossVectors(this.normal, this.forward).normalize()
    this.basis.makeBasis(this.side, this.normal, this.forward)
    target.set(this.groundHit.frame, this.candidate, this.orientation.setFromRotationMatrix(this.basis), this.rotation)
    return true
  }

  private planLanding(
    target: FootContact,
    sample: GroundSampler,
    heading: THREE.Quaternion,
    velocity: THREE.Vector3,
    prediction: number,
  ) {
    for (const fraction of landingFractions) {
      this.candidate.copy(this.rest).addScaledVector(velocity, prediction * fraction)
      if (this.findContact(target, sample, heading)) return true
      if (prediction === 0) break
    }
    return false
  }

  update(
    dt: number,
    root: THREE.Vector3,
    heading: THREE.Quaternion,
    velocity: THREE.Vector3,
    phase: number,
    frequency: number,
    stance: number,
    run: number,
    lateral: number,
    backwards: number,
    weight: number,
    moving: boolean,
    sprintingForward: boolean,
    sample: GroundSampler,
    contacts: readonly boolean[],
  ) {
    let started = false
    const speed = Math.hypot(velocity.x, velocity.z)
    const footRoll = (1 - lateral * 0.85) * (1 - backwards * 1.7)
    const heelStrike = lerp(-0.24, -0.08, run) * footRoll * weight
    for (let i = 0; i < this.feet.length; i++) {
      const foot = this.feet[i]
      if (foot.state !== 'airborne' || !contacts[i]) continue
      this.candidate
        .set((i === 0 ? 1 : -1) * this.width, 0, 0)
        .applyQuaternion(heading)
        .add(root)
      if (this.findContact(foot.lock, sample, heading)) {
        foot.position.copy(foot.lock.position)
        foot.orientation.copy(foot.lock.orientation)
        foot.state = 'stance'
        foot.stanceTime = 0.2
      }
    }
    // If both steps share one physics tick, keep the outgoing sole at its
    // contact for that sample so interpolation cannot lift both soles.
    const planted = this.feet.map(foot => foot.state === 'stance')
    for (let i = 0; i < this.feet.length; i++) {
      const foot = this.feet[i],
        other = this.feet[1 - i]
      let liftAfterContact = false
      const cycle = (phase + i * 0.5) % 1
      this.rest
        .set((i === 0 ? 1 : -1) * this.width, 0, 0)
        .applyQuaternion(heading)
        .add(root)
      if (foot.state === 'stance') {
        if (cycle < stance) foot.ready = true
        const reach = Math.hypot(foot.position.x - this.rest.x, foot.position.z - this.rest.z)
        this.forward.set(0, 0, 1).applyQuaternion(foot.orientation).setY(0).normalize()
        this.side.set(0, 0, 1).applyQuaternion(heading)
        const turned = this.forward.dot(this.side) < Math.cos(0.58)
        const recenter = !moving && (reach > 0.17 || turned)
        const overdue = moving && (reach > lerp(0.55, 0.65, run) || turned)
        const scheduled = moving && foot.ready && cycle >= stance
        // The other foot must finish its swing before this one can lift.
        const support = contacts[1 - i] && other.state === 'stance'
        if (!started && support && (!moving || this.lastStep !== i) && (scheduled || overdue || recenter)) {
          const stepTime = 0.5 / Math.max(frequency, 0.6)
          const swingRatio = Math.min((1 - stance) * 2, 0.88)
          // During a sprint start the measured cadence is still catching up.
          const upperDuration = sprintingForward ? 0.22 : 0.33
          const duration = moving ? clamp(stepTime * swingRatio, 0.11, upperDuration) : 0.24
          // Start with the predicted point; shorten the stride if it would land over an edge.
          const lead = moving
            ? Math.min(
                duration + stance / (2 * Math.max(frequency, 0.6)),
                duration + lerp(0.32, 0.68, run) / Math.max(speed, 0.1),
              )
            : 0
          if (this.planLanding(foot.landing, sample, heading, velocity, lead)) {
            liftAfterContact = !planted[1 - i]
            foot.state = 'swing'
            foot.from.copy(foot.position)
            foot.fromRotation.copy(foot.orientation)
            foot.liftPitch = foot.pitch
            foot.progress = 0
            foot.duration = duration
            foot.ready = false
            this.lastStep = i
            started = true
          }
        }
      }
      if (foot.swinging) {
        let recoveryRate = 1
        if (other.state === 'stance') {
          // A reversal can leave the support far behind a swing already in
          // progress. Bring the incoming foot down before support runs out.
          this.side
            .set((i === 0 ? -1 : 1) * this.width, 0, 0)
            .applyQuaternion(heading)
            .add(root)
            .sub(other.position)
            .setY(0)
          if (this.side.dot(velocity) > 0) {
            recoveryRate += 2.5 * smoothstep(this.side.length(), lerp(0.42, 0.48, run), lerp(0.65, 0.71, run))
          }
        }
        foot.progress = Math.min(1, foot.progress + Math.min(0.45, (dt * recoveryRate) / foot.duration))
        if (liftAfterContact) {
          foot.load = 0
          continue
        }
        const t = foot.progress
        foot.landing.update(this.rotation)
        if (t <= 0.6 || !foot.landing.valid) {
          this.candidate.copy(this.rest)
          if (moving) {
            const lead = Math.min(
              stance / (2 * Math.max(frequency, 0.6)) + (1 - t) * foot.duration,
              (1 - t) * foot.duration + lerp(0.32, 0.68, run) / Math.max(speed, 0.1),
            )
            this.candidate.addScaledVector(velocity, lead)
          }
          if (!this.findContact(foot.landing, sample, heading) && !foot.landing.valid) {
            this.candidate.copy(this.rest)
            this.findContact(foot.landing, sample, heading)
          }
        }
        // Lift the heel before advancing, then reach with the heel as the
        // knee extends. A slower approach makes the next contact readable.
        const travel = lerp(smootherstep(t, 0.02, 0.98), smootherstep(t, 0.05, 1), run)
        foot.position.lerpVectors(foot.from, foot.landing.position, travel)
        foot.orientation.slerpQuaternions(foot.fromRotation, foot.landing.orientation, travel)
        const walkLift = smoothstep(t, 0, 0.37) * (1 - smoothstep(t, 0.37, 1))
        const runLift = smoothstep(t, 0, 0.39) * (1 - smoothstep(t, 0.39, 1))
        foot.position.y += lerp(walkLift * lerp(0.215, 0.16, lateral) * lerp(0.7, 1, weight), runLift * 0.47, run)
        foot.position.y += walkLift * this.wading * 0.115 * weight
        const toeOff = lerp(0.4, 0.72, run) * footRoll * weight
        foot.pitch = lerp(lerp(foot.liftPitch, toeOff, smoothstep(t, 0, 0.24)), heelStrike, smoothstep(t, 0.24, 0.92))
        if (t === 1) {
          // Revalidate the actual touchdown, including a collider removed during swing.
          this.candidate.copy(foot.position)
          if (foot.landing.valid && this.findContact(foot.lock, sample, foot.landing.orientation)) {
            foot.state = 'stance'
            foot.position.copy(foot.lock.position)
            foot.orientation.copy(foot.lock.orientation)
            foot.stanceTime = 0
          } else {
            foot.state = 'airborne'
          }
        }
      }
      if (foot.state === 'stance') {
        foot.stanceTime += dt
        const stancePhase = clamp((foot.stanceTime * frequency) / stance, 0, 1)
        const heel = heelStrike * (1 - smoothstep(foot.stanceTime, 0, 0.115))
        const toe = lerp(0.39, 0.48, run) * smoothstep(stancePhase, 0.56, 0.96)
        foot.pitch = heel + toe * footRoll * weight
        const loading = smoothstep(stancePhase, 0, 0.2)
        const unloading = 1 - smoothstep(stancePhase, 0.63, 1)
        foot.load = lerp(0.5, 0.12 + 0.88 * loading * unloading, weight)
      } else {
        foot.load = 0
      }
    }
  }
}

export type PlannedFoot = Foot
