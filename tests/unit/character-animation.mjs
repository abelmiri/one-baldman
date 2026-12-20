// Run with: node --experimental-strip-types tests/unit/character-animation.mjs
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { CharacterAnimation } from '../../src/game/hero/CharacterAnimation.ts'

const ground = (_position, normal) => {
  normal.set(0, 1, 0)
  return 0.04
}
const rotation = new THREE.Quaternion()
const results = []
for (const fps of [30, 60, 120]) {
  const animation = new CharacterAnimation()
  const pelvis = new THREE.Vector3(0, 1.23, 0)
  const velocity = new THREE.Vector3()
  const dt = 1 / fps
  const step = (contacts = [true, true]) => {
    pelvis.addScaledVector(velocity, dt)
    animation.walk(dt, pelvis, rotation, 0, velocity, false, 0, 0, ground, contacts)
    for (const pose of [animation.left, animation.right]) {
      assert(Object.values(pose).every(Number.isFinite), 'non-finite joint target')
      assert(pose.knee >= 0 && pose.knee <= 2.45, 'knee outside anatomical limits')
    }
  }
  for (let i = 0; i < fps; i++) step()
  assert(
    animation.feet.every(f => !f.swinging),
    'idle must not step',
  )
  velocity.z = 2.4
  const starts = []
  let firstStep = Infinity,
    clearance = 0,
    shoulder = 0
  for (let i = 0; i < fps * 5; i++) {
    const previous = animation.feet.map(f => ({ swinging: f.swinging, position: f.position.clone() }))
    step()
    shoulder = Math.max(shoulder, Math.abs(animation.left.shoulder), Math.abs(animation.right.shoulder))
    assert(animation.feet.filter(f => f.swinging).length <= 1, 'walking lost double-support constraint')
    animation.feet.forEach((f, side) => {
      if (f.swinging && !previous[side].swinging) {
        if (previous[1 - side].swinging) {
          assert(f.position.distanceTo(previous[side].position) < 1e-8, 'walking foot lifted in the touchdown sample')
        }
        firstStep = Math.min(firstStep, i * dt)
        starts.push(side)
      }
      if (!f.swinging && !previous[side].swinging) {
        assert(f.position.distanceTo(previous[side].position) < 1e-8, 'planted target slid')
      }
      clearance = Math.max(clearance, f.position.y - 0.04)
    })
  }
  assert(firstStep < 0.2, 'start dragged both feet before stepping')
  assert(starts.length >= 13 && starts.length <= 18, 'walking cadence does not match the shorter planted stride')
  assert(
    starts.every((side, i) => i === 0 || side !== starts[i - 1]),
    'feet did not alternate',
  )
  assert(clearance > 0.2, 'walk lost its early swing clearance')
  assert(shoulder > 0.4, 'walk lost the shoulder counter-swing during a stride')
  velocity.set(0, 0, 0)
  for (let i = 0; i < fps * 3; i++) step()
  assert(
    animation.feet.every(f => !f.swinging),
    'stopping left a foot in midair',
  )
  assert(Math.abs(animation.left.shoulder) < 0.02 && Math.abs(animation.right.shoulder) < 0.02, 'arms did not settle')
  animation.resetFeet()
  velocity.z = 2.4
  for (let i = 0; i < fps; i++) step([false, false])
  assert(
    animation.feet.every(f => !f.swinging),
    'step began without a supporting contact',
  )
  results.push({ fps, steps: starts.length, firstStep, clearance, shoulder })
}

const runningResults = []
for (const fps of [30, 60, 120]) {
  const animation = new CharacterAnimation()
  const pelvis = new THREE.Vector3(0, 1.23, 0)
  const velocity = new THREE.Vector3(0, 0, 6.40332)
  const dt = 1 / fps
  const starts = []
  let clearance = 0,
    knee = 0,
    steadyRun = false
  const step = running => {
    const previous = animation.feet.map(f => ({
      initialized: f.initialized,
      swinging: f.swinging,
      position: f.position.clone(),
    }))
    pelvis.addScaledVector(velocity, dt)
    animation.walk(dt, pelvis, rotation, 0, velocity, running, 0, 0, ground)
    for (const pose of [animation.left, animation.right]) {
      assert(Object.values(pose).every(Number.isFinite), 'non-finite running pose')
      assert(pose.knee >= 0 && pose.knee <= 2.45, 'running knee outside limits')
      knee = Math.max(knee, pose.knee)
    }
    animation.feet.forEach((foot, side) => {
      if (steadyRun && foot.swinging && foot.progress >= 0.25 && foot.progress <= 0.62) {
        const pose = side === 0 ? animation.left : animation.right
        assert(pose.knee > 1.4, 'running recovery locked the knee on a long stride')
        if (foot.progress > 0.55) assert(pose.hip < -0.7, 'running knee drive did not bring the thigh forward')
      }
      if (foot.swinging && !previous[side].swinging) {
        if (previous[1 - side].swinging) {
          assert(
            foot.position.distanceTo(previous[side].position) < 1e-8,
            'outgoing foot lifted in the touchdown sample',
          )
        }
        starts.push(side)
      }
      if (previous[side].initialized && !foot.swinging && !previous[side].swinging) {
        assert(foot.position.distanceTo(previous[side].position) < 1e-8, 'running support foot slid')
      }
      clearance = Math.max(clearance, foot.position.y - 0.04)
    })
    assert(animation.feet.filter(f => f.swinging).length <= 1, 'running swung both feet at once')
  }
  for (let i = 0; i < fps * 6; i++) {
    steadyRun = i >= fps
    step(true)
  }
  steadyRun = false
  assert(
    starts.every((side, i) => !i || side !== starts[i - 1]),
    'running steps did not alternate',
  )
  assert(starts.length >= 24 && starts.length <= 34, 'running cadence does not keep pace with ground speed')
  assert(clearance > 0.4 && knee > 1.9, 'run lost the reference heel fold and high knee')
  assert(animation.pitch > 0.2 && animation.left.elbow < -1, 'run lost the forward lean and bent elbows')
  const runSteps = starts.length
  for (let i = 0; i < fps * 2; i++) {
    // Toggle the run input during both stance and swing, with a continuous
    // change in actual movement speed.
    const sprint = Math.floor(i / (fps * 0.35)) % 2 === 1
    velocity.z = THREE.MathUtils.damp(velocity.z, sprint ? 6.40332 : 2.4, 8, dt)
    step(sprint)
  }
  assert(
    starts.every((side, i) => !i || side !== starts[i - 1]),
    'feet lost alternating order across gait transitions',
  )
  velocity.set(0, 0, 0)
  for (let i = 0; i < fps * 3; i++) step(false)
  assert(
    animation.feet.every(f => !f.swinging),
    'run-to-idle left a suspended foot',
  )
  assert(
    Math.abs(animation.left.shoulder) < 0.02 && Math.abs(animation.right.shoulder) < 0.02,
    'run-to-idle arms did not settle',
  )
  runningResults.push({ fps, steps: runSteps, clearance, knee })
}

// Direction is relative to the facing, including when the camera turns.
const directionalResults = []
for (const fps of [30, 60, 120]) {
  for (const heading of [0, 1.2]) {
    for (const [name, x, z] of [
      ['back', 0, -1],
      ['left', 1, 0],
      ['right', -1, 0],
      ['forward diagonal', 0.707, 0.707],
      ['back diagonal', -0.707, -0.707],
    ]) {
      for (const boosted of [false, true]) {
        const animation = new CharacterAnimation()
        const facing = new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, heading)
        const pelvis = new THREE.Vector3(0, 1.23, 0)
        const velocity = new THREE.Vector3(x, 0, z)
          .normalize()
          .multiplyScalar(boosted ? 6.40332 : 2.4)
          .applyQuaternion(facing)
        const starts = []
        let clearance = 0
        const step = () => {
          const previous = animation.feet.map(f => ({
            swinging: f.swinging,
            position: f.position.clone(),
            initialized: f.initialized,
          }))
          pelvis.addScaledVector(velocity, 1 / fps)
          animation.walk(1 / fps, pelvis, facing, heading, velocity, boosted, 0, 0, ground)
          for (const pose of [animation.left, animation.right]) {
            assert(Object.values(pose).every(Number.isFinite), `${name}: non-finite pose`)
            assert(pose.knee >= 0 && pose.knee <= 2.45, `${name}: knee outside limits`)
            assert(Math.abs(pose.ankleRoll) <= 0.28, `${name}: ankle outside roll limits`)
          }
          animation.feet.forEach((foot, side) => {
            if (foot.swinging && !previous[side].swinging) starts.push(side)
            if (previous[side].initialized && !foot.swinging && !previous[side].swinging) {
              assert(foot.position.distanceTo(previous[side].position) < 1e-8, `${name}: support foot slid`)
            }
            clearance = Math.max(clearance, foot.position.y - 0.04)
          })
        }
        for (let i = 0; i < fps * 5; i++) step()
        assert(starts.length >= 8, `${name}: feet did not keep stepping`)
        assert(
          starts.every((side, i) => !i || side !== starts[i - 1]),
          `${name}: steps did not alternate`,
        )
        assert(clearance > 0.07, `${name}: foot did not clear ground`)
        if (z <= 0) {
          assert(animation.feet.filter(f => f.swinging).length <= 1, `${name}: shuffle used airborne sprint`)
          assert(Math.abs(animation.pitch) < 0.1, `${name}: used forward sprint lean`)
          assert(animation.left.elbow > -0.8, `${name}: used sprint arms`)
        }
        if (z === 0) assert(Math.sign(animation.roll) === -Math.sign(x), `${name}: body did not lean into side step`)
        // Reverse direction while moving, then settle back to a planted idle.
        velocity.negate()
        for (let i = 0; i < fps; i++) step()
        velocity.set(0, 0, 0)
        for (let i = 0; i < fps * 3; i++) step()
        assert(
          animation.feet.every(f => !f.swinging),
          `${name}: transition left foot suspended`,
        )
        directionalResults.push({ fps, heading, name, boosted, steps: starts.length })
      }
    }
  }
}

const flightDirections = []
for (const fps of [30, 60, 120])
  for (const boosted of [false, true]) {
    const signatures = []
    for (let octant = 0; octant < 8; octant++) {
      const animation = new CharacterAnimation()
      const angle = (octant * Math.PI) / 4
      for (let i = 0; i < fps * 4; i++) {
        animation.fly(1 / fps, 1, 0, 0, 0, 0, 0, boosted ? 110 : 11, Math.cos(angle), Math.sin(angle), Number(boosted))
        for (const pose of [animation.left, animation.right]) {
          assert(Object.values(pose).every(Number.isFinite), 'non-finite directional flight pose')
          assert(pose.knee >= 0 && pose.knee <= 2.45, 'directional flight knee outside limits')
        }
      }
      if (!boosted) assert(Math.abs(animation.pitch) < 0.3, 'slow flight used the fast-flight pose')
      if (Math.abs(Math.sin(angle)) > 0.1)
        assert(Math.sign(animation.roll) === -Math.sign(Math.sin(angle)), 'flight bank opposes lateral travel')
      if (octant === 0 && boosted)
        assert(animation.pitch > 1.1 && animation.left.shoulder < -2.4, 'forward sprint lost its Superman pose')
      if (octant === 4)
        assert(animation.pitch < -0.15 && animation.left.knee > 0.5, 'reverse flight lost its braced pose')
      signatures.push(
        [
          animation.pitch,
          animation.roll,
          animation.left.hip,
          animation.right.hip,
          animation.left.shoulder,
          animation.right.shoulder,
        ]
          .map(v => v.toFixed(2))
          .join(','),
      )
      // Reverse while boosting, then return to hover without a pose snap.
      let previousPitch = animation.pitch,
        previousRoll = animation.roll
      for (let i = 0; i < fps * 2; i++) {
        animation.fly(1 / fps, 1, 0, 0, 0, 0, 0, 11, -Math.cos(angle), -Math.sin(angle), 0)
        assert(
          Math.abs(animation.pitch - previousPitch) < 0.15 && Math.abs(animation.roll - previousRoll) < 0.15,
          'flight direction change snapped the body',
        )
        previousPitch = animation.pitch
        previousRoll = animation.roll
      }
      for (let i = 0; i < fps * 3; i++) animation.fly(1 / fps, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
      assert(
        Math.abs(animation.roll) < 0.01 && Math.abs(animation.pitch) < 0.1,
        'directional flight did not return to hover',
      )
      flightDirections.push({ fps, boosted, octant })
    }
    assert(new Set(signatures).size === 8, 'flight directions did not have eight distinct poses')
  }

const flight = new CharacterAnimation()
for (const glide of [0, 0.5, 1]) {
  for (const bank of [-0.5, 0, 0.5]) {
    for (let i = 0; i < 180; i++) flight.fly(1 / 60, glide, 0, bank, 3.5, 0, 0, 11 * glide)
    assert(flight.left.knee > flight.right.knee, 'flight lost its tucked/trailing-leg silhouette')
    for (const pose of [flight.left, flight.right]) {
      assert(Object.values(pose).every(Number.isFinite))
      assert(pose.upperArm < 0.1, 'flight reverted to outstretched wings')
      assert(pose.shoulder >= -2.8 && pose.shoulder <= 0.2, 'flight shoulder exceeds anatomical reach')
      assert(Math.abs(pose.wrist) < 0.15, 'flight fist is not aligned with forearm')
    }
    if (glide === 1) {
      assert(flight.left.shoulder < -2.4, 'cruise must extend the leading fist')
      assert(flight.right.elbow < -0.8, 'cruise must tuck the other arm')
      assert(flight.pitch > 1.1, 'cruise must use the Superman horizontal pose')
    }
  }
}
for (let i = 0; i < 120; i++) flight.fly(1 / 60, 0, 0, 0, -1, 0, 1, 0)
assert(Math.abs(flight.left.hip - flight.right.hip) < 0.01, 'landing legs not aligned')
assert(Math.abs(flight.left.knee - flight.right.knee) < 0.01, 'landing knees not aligned')
assert(Math.abs(flight.pitch) < 0.15, 'landing torso not upright')
for (const style of ['back', 'front', 'left', 'right']) {
  for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
    flight.getUp(style, progress)
    assert(Object.values(flight.left).every(Number.isFinite))
    assert(Object.values(flight.right).every(Number.isFinite))
  }
}
const breath = new CharacterAnimation()
const breathPelvis = new THREE.Vector3(0, 1.23, 0)
for (let i = 0; i < 60; i++) {
  breath.walk(1 / 60, breathPelvis, rotation, 0, new THREE.Vector3(), false, 0, 0, ground)
  breath.blow(1 / 60, true)
}
assert(breath.blowWeight > 0.9 && breath.left.elbow < -0.7, 'super-breath pose did not engage')
for (let i = 0; i < 120; i++) {
  breath.walk(1 / 60, breathPelvis, rotation, 0, new THREE.Vector3(), false, 0, 0, ground)
  breath.blow(1 / 60, false)
}
assert(breath.blowWeight < 0.02 && Math.abs(breath.left.shoulder) < 0.02, 'super-breath pose did not recover')
console.log(
  JSON.stringify(
    {
      passed: true,
      walking: results,
      running: runningResults,
      directionalCases: directionalResults.length,
      flightDirectionCases: flightDirections.length,
      flight: 'hover, cruise, banks, landing and recovery passed',
      superBreath: 'engagement and recovery passed',
    },
    null,
    2,
  ),
)
