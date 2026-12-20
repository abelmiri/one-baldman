// Run with the Vite app open: playwright-cli run-code --filename tests/foot-locking.js
async page => {
  const harness = new URL('/locomotion-test', page.url()).href
  await page.route(harness, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto(harness)
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const { default: R } = await import('/tests/helpers/rapier.js')
    const { standingHeight } = await import('/src/game/hero/Proportions.ts')
    const pelvisOnGround = standingHeight + 0.04
    const { Ragdoll } = await import('/src/game/hero/Ragdoll.ts')
    const assert = (condition, message) => {
      if (!condition) throw Error(message)
    }
    const up = new T.Vector3(0, 1, 0)
    const sides = ['left', 'right']
    function fixture(fps, { slope = 0, elevated = false, moving = false } = {}) {
      const dt = 1 / fps
      const world = new R.World({ x: 0, y: -9.81, z: 0 })
      world.timestep = dt
      world.createCollider(R.ColliderDesc.cuboid(100, 0.1, 100).setTranslation(0, -0.06, 0))
      const ground = elevated ? 0.85 : 0.04
      const rotation = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), slope)
      let platform, collider
      if (slope || elevated) {
        const center = new T.Vector3(0, -0.1, 0).applyQuaternion(rotation).add(new T.Vector3(0, ground, 0))
        platform = world.createRigidBody(
          (moving ? R.RigidBodyDesc.kinematicPositionBased() : R.RigidBodyDesc.fixed())
            .setTranslation(center.x, center.y, center.z)
            .setRotation(rotation),
        )
        collider = world.createCollider(R.ColliderDesc.cuboid(5, 0.1, 8), platform)
      }
      const hero = new Ragdoll(world, new T.Scene(), 0, true)
      const pelvis = hero.parts.get('pelvis').body
      if (elevated)
        for (const { body } of hero.parts.values()) {
          body.setTranslation(new T.Vector3().copy(body.translation()).add(new T.Vector3(0, ground - 0.04, 0)), true)
        }
      world.step()
      const step = (x = 0, z = 0, run = false, heading = 0) => {
        hero.setFlight(false, 0, 0, ground)
        hero.setFlightAim(new T.Vector3(Math.sin(heading), 0, Math.cos(heading)), 0, true)
        hero.setMovement(x, z, run, false)
        hero.step(dt)
        world.step()
        hero.checkForImpact()
        assert(!hero.isReleased, 'support caused an impact')
        assert(
          hero.animation.feet.some(foot => !foot.swinging),
          'both feet started swinging together',
        )
      }
      return {
        world,
        hero,
        pelvis,
        platform,
        collider,
        step,
        dispose() {
          hero.dispose()
          world.free()
        },
      }
    }

    function contactError(hero, index) {
      const foot = hero.animation.feet[index]
      const { mesh, body } = hero.parts.get(sides[index] + 'Foot')
      const sole = mesh.getObjectByName('boot-sole')
      const vertices = sole.geometry.getAttribute('position')
      const normal = up.clone().applyQuaternion(foot.orientation)
      const tangent = new T.Vector3(0, 0, 1).applyQuaternion(foot.orientation)
      const side = new T.Vector3(1, 0, 0).applyQuaternion(foot.orientation)
      const expected = new T.Vector3(),
        actual = new T.Vector3()
      let gap = Infinity,
        drift = 0
      for (let i = 0; i < vertices.count; i++) {
        const vertex = expected.fromBufferAttribute(vertices, i).add(sole.position)
        actual.copy(vertex).applyQuaternion(body.rotation()).add(body.translation()).sub(foot.position)
        const height = actual.dot(normal)
        if (height < gap) {
          gap = height
          drift = Math.hypot(actual.dot(side) - vertex.x, actual.dot(tangent) - vertex.z)
        }
      }
      return { gap, drift, reach: hero.legs[index].reachError }
    }

    const tracks = []
    for (const fps of [30, 60, 120])
      for (const condition of ['flat', 'slope', 'run']) {
        const f = fixture(fps, condition === 'slope' ? { slope: -0.16, elevated: true } : {})
        try {
          for (let i = 0; i < fps; i++) f.step()
          let gap = 0,
            drift = 0,
            reach = 0,
            samples = 0
          for (let i = 0; i < fps * (condition === 'slope' ? 2 : 3); i++) {
            f.step(0, 1, condition === 'run')
            assert(!f.hero.isAirborne, condition + ' lost ground support')
            f.hero.animation.feet.forEach((foot, index) => {
              if (foot.state !== 'stance') return
              const error = contactError(f.hero, index)
              gap = Math.max(gap, Math.abs(error.gap))
              drift = Math.max(drift, error.drift)
              reach = Math.max(reach, error.reach)
              samples++
            })
          }
          assert(samples > fps, condition + ' gait did not generate enough contacts')
          assert(gap < 0.01 && drift < 0.02 && reach < 0.01, JSON.stringify({ fps, condition, gap, drift, reach }))
          tracks.push({ fps, condition, gap, drift, reach })
        } finally {
          f.dispose()
        }
      }

    const turns = fixture(60)
    let turnSlip = 0
    try {
      for (let i = 0; i < 60; i++) turns.step()
      for (let i = 0; i < 330; i++) {
        const previous = turns.hero.animation.feet.map(foot => ({
          planted: foot.state === 'stance',
          position: foot.position.clone(),
          orientation: foot.orientation.clone(),
        }))
        if (i < 60) turns.step(0, 1)
        else if (i < 120) turns.step(0, -1)
        else if (i < 200) turns.step(1, 0, false, Math.PI / 2)
        else turns.step(0, 0, false, Math.PI)
        for (const [index, foot] of turns.hero.animation.feet.entries()) {
          if (foot.state !== 'stance') continue
          const error = contactError(turns.hero, index)
          turnSlip = Math.max(turnSlip, error.drift)
          if (!previous[index].planted) continue
          assert(foot.position.distanceTo(previous[index].position) < 1e-6, 'locked foot moved during a turn')
          assert(foot.orientation.angleTo(previous[index].orientation) < 1e-6, 'locked foot rotated during a turn')
        }
      }
      assert(turnSlip < 0.02, 'turned stance lost reach: ' + turnSlip)
      assert(
        turns.hero.animation.feet.every(foot => foot.state === 'stance'),
        'feet did not return to planted idle',
      )
    } finally {
      turns.dispose()
    }

    const ride = fixture(60, { elevated: true, moving: true })
    try {
      for (let i = 0; i < 60; i++) ride.step()
      const initial = new T.Vector3().copy(ride.pelvis.translation())
      let steps = 0
      for (let i = 0; i < 90; i++) {
        ride.platform.setNextKinematicTranslation({ x: (i + 1) * 0.01, y: 0.75, z: 0 })
        ride.step()
        steps += ride.hero.animation.feet.filter(foot => foot.swinging).length
      }
      assert(Math.abs(ride.pelvis.translation().x - initial.x - 0.89) < 0.02, 'idle hero did not ride the platform')
      assert(steps === 0, 'platform movement triggered an idle gait')
      ride.world.removeCollider(ride.collider, true)
      ride.step()
      assert(
        ride.hero.animation.feet.every(foot => foot.state !== 'stance'),
        'a removed platform retained a foot lock',
      )
      for (let i = 0; i < 90; i++) ride.step()
      assert(
        ride.hero.flightState === 'grounded' && Math.abs(ride.pelvis.translation().y - pelvisOnGround) < 0.07,
        'hero did not land after platform removal',
      )
    } finally {
      ride.dispose()
    }

    const ledge = fixture(60, { elevated: true })
    try {
      for (let i = 0; i < 60; i++) ledge.step()
      let falling = false
      for (let i = 0; i < 300; i++) {
        ledge.step(0, 1)
        if (!ledge.hero.isAirborne) continue
        falling = true
        assert(
          ledge.hero.animation.feet.every(foot => foot.state === 'airborne'),
          'ledge fall kept a foot planted',
        )
      }
      assert(
        falling &&
          ledge.hero.flightState === 'grounded' &&
          Math.abs(ledge.pelvis.translation().y - pelvisOnGround) < 0.07,
        'hero did not fall from the ledge and recover on the ground',
      )
    } finally {
      ledge.dispose()
    }

    const fall = fixture(60)
    try {
      fall.step()
      fall.hero.release()
      for (let i = 0; i < 150; i++) {
        fall.hero.step(1 / 60)
        fall.world.step()
      }
      fall.hero.regainControl()
      assert(fall.hero.isRecovering, 'fall skipped the get-up sequence')
      for (let i = 0; i < 190 && fall.hero.isRecovering; i++) fall.step()
      assert(fall.hero.flightState === 'grounded', 'get-up did not finish')
      for (let i = 0; i < 30; i++) {
        fall.step()
        assert(Math.abs(fall.pelvis.translation().y - pelvisOnGround) < 0.07, 'pelvis jumped after get-up')
      }
    } finally {
      fall.dispose()
    }

    return { passed: true, tracks, turnSlip, movingPlatform: true, ledgeFall: true, getUp: true }
  })
}
