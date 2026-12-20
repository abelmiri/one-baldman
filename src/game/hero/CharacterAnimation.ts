import { standingHeight } from './Proportions.ts'
import * as THREE from 'three'
import { FootPlanner, type GroundSampler } from './locomotion/FootPlanner.ts'

export type { GroundSampler } from './locomotion/FootPlanner.ts'

const { clamp, damp, lerp, smoothstep } = THREE.MathUtils
const TAU = Math.PI * 2

// Four reference poses through the airborne leg recovery: push off, heel fold,
// knee drive, heel reach. Hermite interpolation keeps the motion continuous.
const runSwingFrames = [
  { time: 0, hip: 0.3, knee: 0.28 },
  { time: 0.28, hip: 0.12, knee: 2.15 },
  { time: 0.62, hip: -0.98, knee: 1.6 },
  { time: 1, hip: -0.55, knee: 0.22 },
] as const
function runSwing(t: number, key: 'hip' | 'knee') {
  const index = t < 0.28 ? 0 : t < 0.62 ? 1 : 2
  const from = runSwingFrames[index],
    to = runSwingFrames[index + 1]
  const previous = runSwingFrames[Math.max(0, index - 1)]
  const next = runSwingFrames[Math.min(3, index + 2)]
  const span = to.time - from.time
  const u = clamp((t - from.time) / span, 0, 1)
  const m0 = index === 0 ? 0 : ((to[key] - previous[key]) / (to.time - previous.time)) * span
  const m1 = index === 2 ? 0 : ((next[key] - from[key]) / (next.time - from.time)) * span
  return (
    (2 * u ** 3 - 3 * u ** 2 + 1) * from[key] +
    (u ** 3 - 2 * u ** 2 + u) * m0 +
    (-2 * u ** 3 + 3 * u ** 2) * to[key] +
    (u ** 3 - u ** 2) * m1
  )
}

export type LimbPose = {
  hip: number
  hipRoll: number
  knee: number
  ankle: number
  ankleRoll: number
  foot: number
  shoulder: number
  shoulderRoll: number
  upperArm: number
  elbow: number
  wrist: number
}
const limbPose = (): LimbPose => ({
  hip: 0,
  hipRoll: 0,
  knee: 0.06,
  ankle: 0,
  ankleRoll: 0,
  foot: 0,
  shoulder: 0,
  shoulderRoll: 0,
  upperArm: -0.22,
  elbow: -0.18,
  wrist: -0.04,
})
export type GetUpStyle = 'back' | 'front' | 'left' | 'right'
type RecoveryFrame = {
  time: number
  height: number
  pitch: number
  roll: number
  left: Partial<LimbPose>
  right: Partial<LimbPose>
}
const crouch = { hip: -1.1, knee: 1.9, foot: -0.45, shoulder: -0.4, elbow: -0.7 }
const kneel = { hip: -0.95, knee: 2.1, foot: -0.5, shoulder: -0.7, elbow: -0.8 }
// Bring the trailing foot under the hips before the torso straightens.
const halfSquat = { hip: -0.9, knee: 1.18, ankle: -0.3, foot: -0.26, shoulder: -0.48, elbow: -0.41 }
const riseToStand = [
  { time: 0.81, height: standingHeight - 0.21, pitch: 0.31, roll: 0, left: halfSquat, right: halfSquat },
  { time: 1, height: standingHeight, pitch: 0, roll: 0, left: {}, right: {} },
]

// Four distinct get-ups: sit up from the back, push up from the belly,
// or brace on the lower arm and bring a knee under the body from either side.
const recoveryTracks: Record<GetUpStyle, RecoveryFrame[]> = {
  back: [
    {
      time: 0,
      height: 0.27,
      pitch: -1.5,
      roll: 0,
      left: { hip: -0.35, knee: 0.6, shoulder: -0.6, elbow: -1.1 },
      right: { hip: -0.35, knee: 0.6, shoulder: -0.6, elbow: -1.1 },
    },
    {
      time: 0.32,
      height: 0.43,
      pitch: -0.35,
      roll: 0,
      left: { hip: -1.4, knee: 1.7, shoulder: 0.4, elbow: -0.15 },
      right: { hip: -1.4, knee: 1.7, shoulder: 0.4, elbow: -0.15 },
    },
    { time: 0.65, height: 0.69, pitch: 0.45, roll: -0.12, left: crouch, right: { ...kneel, hip: -0.4 } },
    ...riseToStand,
  ],
  front: [
    {
      time: 0,
      height: 0.27,
      pitch: 1.5,
      roll: 0,
      left: { shoulder: -1.1, elbow: -1.7, knee: 0.25 },
      right: { shoulder: -1.1, elbow: -1.7, knee: 0.25 },
    },
    {
      time: 0.32,
      height: 0.47,
      pitch: 0.95,
      roll: 0,
      left: { ...kneel, shoulder: -1.3, elbow: -0.15 },
      right: { ...kneel, shoulder: -1.3, elbow: -0.15 },
    },
    { time: 0.65, height: 0.76, pitch: 0.4, roll: 0.08, left: { ...kneel, hip: -0.3 }, right: crouch },
    ...riseToStand,
  ],
  left: [
    {
      time: 0,
      height: 0.29,
      pitch: 0.15,
      roll: -1.5,
      left: { shoulder: -0.5, upperArm: 0.9, elbow: -1.5 },
      right: { hip: -0.6, knee: 1.2, shoulder: -0.8 },
    },
    {
      time: 0.32,
      height: 0.48,
      pitch: 0.3,
      roll: -0.65,
      left: { shoulder: -0.8, upperArm: 0.8, elbow: -0.1, knee: 1.9 },
      right: { ...kneel, hipRoll: -0.3 },
    },
    { time: 0.65, height: 0.74, pitch: 0.4, roll: -0.12, left: { ...kneel, hip: -0.35 }, right: crouch },
    ...riseToStand,
  ],
  right: [
    {
      time: 0,
      height: 0.29,
      pitch: 0.15,
      roll: 1.5,
      left: { hip: -0.6, knee: 1.2, shoulder: -0.8 },
      right: { shoulder: -0.5, upperArm: 0.9, elbow: -1.5 },
    },
    {
      time: 0.32,
      height: 0.48,
      pitch: 0.3,
      roll: 0.65,
      left: { ...kneel, hipRoll: 0.3 },
      right: { shoulder: -0.8, upperArm: 0.8, elbow: -0.1, knee: 1.9 },
    },
    { time: 0.65, height: 0.74, pitch: 0.4, roll: 0.12, left: crouch, right: { ...kneel, hip: -0.35 } },
    ...riseToStand,
  ],
}
const recoveryRest = { ...limbPose(), hip: -0.03, upperArm: -0.34, elbow: -0.16 }
// Match velocity across poses, stopping only at a change of direction or an endpoint.
function recoveryCurve(track: RecoveryFrame[], index: number, t: number, read: (frame: RecoveryFrame) => number) {
  const a = track[index - 1],
    b = track[index]
  const span = b.time - a.time
  const u = (t - a.time) / span
  const slope = (i: number) => (read(track[i + 1]) - read(track[i])) / (track[i + 1].time - track[i].time)
  const tangent = (i: number) => {
    if (i === 0 || i === track.length - 1) return 0
    const before = slope(i - 1),
      after = slope(i)
    return before * after > 0 ? (2 * before * after) / (before + after) : 0
  }
  return (
    lerp(read(a), read(b), u * u * (3 - 2 * u)) +
    span * u * (1 - u) * ((1 - u) * tangent(index - 1) - u * tangent(index))
  )
}

/** Generates joint targets for controlled poses and transitions out of ragdoll. */
export class CharacterAnimation {
  readonly left = limbPose()
  readonly right = limbPose()
  pitch = 0
  roll = 0
  twist = 0
  height = 0
  neck = 0
  head = 0
  readonly gait = new FootPlanner(0.225)
  readonly feet = this.gait.feet
  private phase = 0
  private time = 0
  private speed = 0
  private run = 0
  private weight = 0
  private moving = false
  private previousSpeed = 0
  private acceleration = 0
  private travelForward = 0
  private travelSide = 0
  private localVelocity = new THREE.Vector3()
  private airForward = 0
  private airSide = 0
  private airBoost = 0
  private swimPhase = 0
  private swimWeight = 0
  private inverse = new THREE.Quaternion()
  private facing = new THREE.Quaternion()
  private delta = new THREE.Vector3()
  blowWeight = 0

  resetFeet() {
    this.gait.reset()
    // Recovery uses absolute height. Locomotion uses an offset from standing.
    this.height = 0
    this.phase = 0
    this.moving = false
    this.weight = this.speed = this.previousSpeed = this.acceleration = this.run = 0
    this.travelForward = this.travelSide = 0
    this.blowWeight = 0
  }

  blow(dt: number, active: boolean) {
    this.blowWeight = damp(this.blowWeight, active ? 1 : 0, active ? 7 : 5, dt)
    const weight = this.blowWeight
    this.pitch -= 0.1 * weight
    this.neck -= 0.12 * weight
    this.head += 0.16 * weight
    for (const pose of [this.left, this.right]) {
      pose.shoulder = lerp(pose.shoulder, -0.32, weight)
      pose.upperArm = lerp(pose.upperArm, -0.34, weight)
      pose.elbow = lerp(pose.elbow, -0.82, weight)
      pose.wrist = lerp(pose.wrist, -0.08, weight)
    }
  }

  getUp(style: GetUpStyle, progress: number) {
    const track = recoveryTracks[style]
    const t = clamp(progress, 0, 1)
    const index = Math.max(
      1,
      track.findIndex(frame => frame.time >= t),
    )
    const sample = (read: (frame: RecoveryFrame) => number) => recoveryCurve(track, index, t, read)
    this.pitch = sample(frame => frame.pitch)
    this.roll = sample(frame => frame.roll)
    this.height = sample(frame => frame.height)
    const brace = smoothstep(t, 0.12, 0.48) * (1 - smoothstep(t, 0.6, 0.9))
    this.twist = (style === 'left' || style === 'back' ? -0.13 : 0.13) * brace
    this.neck = -this.pitch * 0.18
    this.head = -this.pitch * 0.25
    for (const side of ['left', 'right'] as const) {
      for (const key of Object.keys(recoveryRest) as (keyof LimbPose)[]) {
        this[side][key] = sample(frame => frame[side][key] ?? recoveryRest[key])
      }
    }
  }

  walk(
    dt: number,
    pelvis: THREE.Vector3,
    rotation: THREE.Quaternion,
    heading: number,
    velocity: THREE.Vector3,
    running: boolean,
    turnRate: number,
    impact: number,
    sampleGround: GroundSampler,
    contacts: readonly boolean[] = [true, true],
  ) {
    this.time += dt
    this.facing.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, heading)
    this.inverse.copy(this.facing).invert()
    this.localVelocity.copy(velocity).setY(0).applyQuaternion(this.inverse)
    const groundSpeed = this.localVelocity.length()
    const directionScale = 1 / Math.max(groundSpeed, 0.001)
    this.travelForward = damp(this.travelForward, this.localVelocity.z * directionScale, 12, dt)
    this.travelSide = damp(this.travelSide, this.localVelocity.x * directionScale, 12, dt)
    const lateral = Math.abs(this.travelSide)
    const backward = Math.max(0, -this.travelForward)
    const forwardRun = smoothstep(this.travelForward, 0.55, 0.95)
    this.speed = damp(this.speed, Math.min(groundSpeed, 13.2), 10, dt)
    this.run = damp(this.run, running ? forwardRun : 0, 5, dt)
    this.weight = damp(this.weight, smoothstep(this.speed, 0.025, 0.3), 10, dt)
    this.acceleration = damp(this.acceleration, (this.speed - this.previousSpeed) / dt, 6, dt)
    this.previousSpeed = this.speed
    // Advance by travelled distance, so accelerating and blocked bodies don't walk in place.
    const run = this.run * smoothstep(this.speed, 0.6, 2.8)
    const stepDistance = lerp(lerp(0.83, 0.67, backward), 0.61, lateral)
    const cadence = lerp(clamp(this.speed / stepDistance, 1.5, 6), clamp(this.speed / 1.47, 2.8, 4.65), run)
    const frequency = cadence * 0.5 * smoothstep(this.speed, 0.06, 0.4)
    // Begin with a step, instead of dragging both planted feet until the first
    // distance-driven cycle reaches its swing interval.
    if (!this.moving && this.speed > 0.12) this.phase = 0.62
    this.moving = this.speed > (this.moving ? 0.06 : 0.12)
    const settling = this.speed < 0.1 && this.feet.some(foot => foot.swinging)
    this.phase = (this.phase + Math.max(frequency, settling ? 0.8 : 0) * dt) % 1
    const wave = Math.sin(this.phase * TAU)
    this.pitch =
      this.weight * lerp(0.073 * this.travelForward, 0.24, run) +
      clamp(this.acceleration * 0.018, -0.07, 0.08) * this.travelForward +
      Math.sin(this.time * 1.8) * 0.006 * (1 - this.weight)
    const stance = lerp(0.6 + backward * 0.04 + lateral * 0.04, 0.39, run)
    const sprintingForward = running && this.localVelocity.z * directionScale > 0.8
    this.gait.update(
      dt,
      pelvis,
      this.facing,
      velocity,
      this.phase,
      frequency,
      stance,
      run,
      lateral,
      backward,
      this.weight,
      this.moving,
      sprintingForward,
      sampleGround,
      contacts,
    )
    const [leftFoot, rightFoot] = this.feet
    const supportBias = (leftFoot.load - rightFoot.load) / Math.max(1, leftFoot.load + rightFoot.load)
    this.roll = damp(
      this.roll,
      (-supportBias * lerp(0.112, 0.073, run) - this.travelSide * 0.095) * this.weight -
        clamp(turnRate * this.speed * 0.016, -0.08, 0.08),
      14,
      dt,
    )
    // The leading hip turns into the step while the chest counters it.
    const split =
      leftFoot.initialized && rightFoot.initialized
        ? this.delta.subVectors(leftFoot.position, rightFoot.position).applyQuaternion(this.inverse).z
        : 0
    const twist = clamp(split / 0.78, -1, 1) * lerp(0.15 * (1 - lateral * 0.65), 0.17, run) * this.weight
    this.twist = damp(this.twist, twist, 16, dt)
    // Absorb the landing, then rise over the planted leg. Timing follows
    // actual touchdown even when the next step is delayed or shortened.
    const leftAge = leftFoot.state === 'stance' ? leftFoot.stanceTime : Infinity
    const rightAge = rightFoot.state === 'stance' ? rightFoot.stanceTime : Infinity
    const loading = Math.min(1, Math.min(leftAge, rightAge) * Math.max(0.6, frequency * 2))
    const compression = smoothstep(loading, 0, 0.22) * (1 - smoothstep(loading, 0.22, 0.58))
    const rise = smoothstep(loading, 0.42, 0.78) * (1 - smoothstep(loading, 0.83, 1))
    const walkHeight = -0.018 - compression * 0.064 + rise * 0.043
    const runHeight = -0.085 - compression * 0.072 + rise * 0.054
    this.pitch += this.weight * (compression - rise) * lerp(0.012, 0.032, run)
    const height = lerp(walkHeight, runHeight, run) * this.weight - lateral * 0.045 * this.weight - impact * 0.13
    this.height = damp(this.height, height, 20, dt)
    this.neck = -this.pitch * 0.4
    this.head = -this.pitch * 0.25

    this.inverse.copy(rotation).invert()
    for (let i = 0; i < this.feet.length; i++) {
      const sign = i === 0 ? 1 : -1
      const pose = i === 0 ? this.left : this.right
      const foot = this.feet[i]
      this.delta.copy(foot.position).sub(pelvis).applyQuaternion(this.inverse)
      const legDrive = foot.initialized ? Math.atan2(this.delta.z, 0.9) : 0
      // Use the stride separation so both arms stay opposed even when the
      // pelvis leans forward or the planted foot falls behind the body.
      const stride = clamp(split / lerp(0.79, 1.18, run), -1, 1)
      const armSwing = sign * stride * lerp(0.61, 1.02, run) - 0.07 * run
      pose.shoulder = damp(pose.shoulder, armSwing * this.weight, lerp(12, 24, run), dt)
      pose.shoulderRoll = -sign * this.twist * 0.4 + this.travelSide * wave * 0.055 * this.weight
      pose.upperArm = lerp(-0.34 - lateral * 0.06, -0.13, run) + Math.min(Math.abs(turnRate), 3) * 0.025
      const elbow = -0.16 - this.weight * lerp(0.16, 1.12, run) + pose.shoulder * lerp(0.27, 0.38, run)
      pose.elbow = damp(pose.elbow, elbow, lerp(14, 25, run), dt)
      pose.wrist = lerp(-0.04, -0.1, run) - pose.shoulder * 0.12
      // Base pose for sitting blends and feet without a valid target. The
      // grounded rig solves its final joints against the planned sole.
      const recovery = foot.swinging
        ? run * smoothstep(foot.progress, 0, 0.2) * (1 - smoothstep(foot.progress, 0.72, 1))
        : 0
      pose.hip = lerp(-legDrive, runSwing(foot.progress, 'hip'), recovery)
      pose.knee = lerp(0.1 + impact * 0.35, runSwing(foot.progress, 'knee'), recovery)
      pose.hipRoll = pose.ankle = pose.ankleRoll = pose.foot = 0
    }
  }

  startSwim() {
    this.swimPhase = this.swimWeight = 0
  }

  swim(dt: number, speed: number) {
    this.swimWeight = damp(this.swimWeight, smoothstep(speed, 0.15, 1.9), 5, dt)
    const motion = this.swimWeight
    this.swimPhase = (this.swimPhase + dt * lerp(0.64, 1.15, motion)) % 1
    const wave = Math.sin(this.swimPhase * TAU)
    this.pitch = damp(this.pitch, lerp(0.14, 1.1, motion), 5.5, dt)
    this.roll = damp(this.roll, wave * motion * 0.17, 8, dt)
    this.twist = damp(this.twist, 0, 10, dt)
    this.height = Math.cos(this.swimPhase * TAU * 2) * lerp(0.045, 0.024, motion)
    // Raise the face rather than turning the swimmer's gaze into the water.
    this.neck = -0.47 * this.pitch
    this.head = -0.47 * this.pitch + (wave * 0.056 - 0.3) * motion
    for (let i = 0; i < 2; i++) {
      const sign = i === 0 ? 1 : -1
      const pose = i === 0 ? this.left : this.right
      const phase = (this.swimPhase + i * 0.5) % 1
      // Catch, pull below the chest, then bend the elbow for recovery.
      const pull = smoothstep(phase, 0, 0.53)
      const lift = smoothstep(phase, 0.49, 0.69)
      const recover = smoothstep(phase, 0.69, 1)
      const arm = lerp(lerp(-2.62, 0.25 + lift * 1.16, pull), -2.62, recover)
      const out = Math.sin(recover * Math.PI)
      const kick = Math.sin((phase * 3 + 0.12) * TAU)
      const tread = Math.sin(phase * TAU)
      pose.shoulder = lerp(-0.78 + tread * 0.32, arm, motion)
      pose.shoulderRoll = -sign * lerp(0.55 + tread * 0.2, 0.08 + out * 1.28, motion)
      pose.upperArm = lerp(-0.28 - tread * 0.18, -0.12 + out * 0.65, motion)
      pose.elbow = lerp(-0.66 + tread * 0.24, -0.24 - 0.57 * Math.sin(pull * Math.PI) - out * 0.86, motion)
      pose.wrist = lerp(-0.1, -0.04 + 0.15 * out, motion)
      pose.hip = lerp(-0.23 + tread * 0.29, 0.07 + kick * 0.24, motion)
      pose.hipRoll = -sign * lerp(0.19 + 0.11 * tread, 0.045, motion)
      pose.knee = lerp(0.58 - tread * 0.35, 0.2 + Math.max(0, -kick) * 0.38, motion)
      pose.ankle = lerp(-0.04, 0.14, motion)
      pose.ankleRoll = -pose.hipRoll * 0.3
      pose.foot = lerp(0.11, 0.38 - kick * 0.1, motion)
    }
  }

  fly(
    dt: number,
    glide: number,
    pitchInput: number,
    bank: number,
    verticalSpeed: number,
    launch: number,
    approach: number,
    speed: number,
    forward = 1,
    side = 0,
    boost = 1,
  ) {
    this.time += dt
    const breath = Math.sin(this.time * 2.1) * 0.012
    const landing = smoothstep(approach, 0, 1)
    const cruise = glide * (1 - landing)
    this.airForward = damp(this.airForward, clamp(forward, -1, 1), 7, dt)
    this.airSide = damp(this.airSide, clamp(side, -1, 1), 7, dt)
    this.airBoost = damp(this.airBoost, clamp(boost, 0, 1), 5, dt)
    const fast = this.airBoost
    const ahead = Math.max(0, this.airForward)
    const back = Math.max(0, -this.airForward)
    const lateral = Math.abs(this.airSide)
    const drive = cruise * fast
    // Slow flight stays upright, with a small lean into travel. Fast forward
    // flight stretches into the Superman pose; reverse and side flight brace
    // against the airflow while leaving room for the head to track the view.
    const travelPitch = clamp(
      this.airForward * lerp(0.22, 1.25, fast) + pitchInput * ahead * fast,
      pitchInput - 1.2,
      pitchInput + 1.25,
    )
    this.pitch = damp(
      this.pitch,
      lerp(-0.06, travelPitch, cruise) - clamp(verticalSpeed * 0.008, -0.04, 0.06) + landing * 0.1,
      4.5,
      dt,
    )
    // Reverse flight uses a seated brace instead of leaning past the neck's reach.
    this.pitch = Math.max(-0.48, Math.min(1.3, this.pitch))
    this.roll = damp(this.roll, bank * 0.5 - this.airSide * cruise * lerp(0.18, 0.48, fast), 4, dt)
    this.twist = damp(this.twist, -bank * 0.13 - this.airSide * cruise * 0.08, 5, dt)
    this.height = 0
    // Counter-rotate the head so the character looks ahead during a glide.
    this.neck = clamp(-this.pitch * 0.24, -0.3, 0.12)
    this.head = clamp(-this.pitch * 0.4, -0.52, 0.15)
    for (let i = 0; i < 2; i++) {
      const sign = i === 0 ? 1 : -1
      const pose = i === 0 ? this.left : this.right
      const trail = Math.sin(this.time * 2.4 + i * 1.3) * 0.025 * smoothstep(speed, 1, 12)
      // Reference silhouette: one long trailing leg and one softly tucked
      // knee. Keep that asymmetry stable instead of pedalling in midair.
      const leading = lateral > 0.1 ? smoothstep(sign * this.airSide, -0.4, 0.4) : i === 0 ? 1 : 0
      const tucked = lerp(i === 0 ? 1 : 0, 1 - leading, lateral)
      pose.hip = lerp(
        0.08 -
          tucked * 0.34 -
          launch * 0.18 +
          drive * ahead * 0.06 -
          back * cruise * lerp(0.2, 0.46, fast) -
          leading * lateral * drive * 0.12 +
          trail,
        -0.12,
        landing,
      )
      pose.hipRoll =
        (-sign * (0.025 + lateral * cruise * 0.08) + this.airSide * cruise * 0.14 + bank * 0.04) * (1 - landing)
      pose.knee = lerp(
        0.14 +
          tucked * 0.44 +
          launch * 0.28 -
          drive * ahead * 0.06 +
          back * cruise * lerp(0.12, 0.32, fast) +
          lateral * drive * 0.1,
        0.24,
        landing,
      )
      pose.ankle = lerp(0.06, -0.04, landing)
      pose.ankleRoll = clamp(-pose.hipRoll * 0.5, -0.28, 0.28)
      pose.foot = lerp(0.24 + drive * 0.1 - tucked * 0.08 - back * cruise * 0.18, -0.12, landing)
      // Superman silhouette: one fist reaches forward in cruise, the other
      // arm bends alongside the torso; hovering returns to relaxed arms.
      pose.shoulder = lerp(
        -0.12 -
          drive * ahead * (i === 0 ? 2.55 : 0.3) -
          back * cruise * lerp(0.25, 0.65, fast) -
          leading * lateral * drive * 0.55 +
          sign * bank * 0.14 +
          breath,
        -0.12,
        landing,
      )
      pose.shoulderRoll = (-sign * (0.025 + lateral * cruise * lerp(0.12, 0.32, fast)) + bank * 0.04) * (1 - landing)
      pose.upperArm = -0.16 + landing * 0.16 + sign * bank * 0.07
      pose.elbow =
        -0.14 -
        (i === 1 ? drive * ahead * 0.8 : 0) -
        back * cruise * 0.55 -
        (1 - leading) * lateral * cruise * lerp(0.18, 0.65, fast) -
        launch * 0.12 -
        landing * 0.18 -
        sign * bank * 0.06
      pose.wrist = lerp(-0.04, -0.06, landing)
    }
  }
}
