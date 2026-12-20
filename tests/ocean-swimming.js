// Vite Playwright test: enter, tread, swim and leave the city sea.
async page => {
  await page.reload()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  const stats = await page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    lab.raf = 0
    lab.settings.playing = false // the test advances fixed steps, not the game RAF
    lab.invalidate = () => {}
    lab.city.stepTraffic = () => {}
    const { ragdoll: h, city, camera } = lab
    const body = k => h.parts.get(k).body
    const point = (a, b, c) => new T.Vector3(a, b, c)
    const at = k => point().copy(body(k).translation())
    const assert = (condition, message) => {
      if (!condition) throw Error(message)
    }
    const go = (x, y, z) => {
      const p = point(x, y, z),
        d = p.clone().sub(at('pelvis'))
      for (const { body } of h.parts.values()) body.setTranslation(point().copy(body.translation()).add(d), true)
      // Teleport the cape with its anchors rather than stretching it across the map.
      for (const body of h.capeBodies.values()) {
        const position = point().copy(body.translation()).add(d)
        body.setTranslation(position, true)
        body.setNextKinematicTranslation(position)
      }
      const vertices = lab.cloth?.particlePositions()
      if (vertices)
        for (let i = 0; i < vertices.length; i += 3)
          lab.cloth.setParticlePosition(i / 3, point(vertices[i], vertices[i + 1], vertices[i + 2]).add(d))
      h.supportTarget.copy(p)
      camera.position.copy(p).add(point(-3, 2, -5))
      camera.lookAt(p.clone().add(point(-3, 2, 0)))
      camera.updateMatrixWorld()
    }
    const steps = n => {
      for (let i = 0; i < n; i++) lab.step()
    }
    const sea = city.oceanWaterHeight(point(510, 0, 0))
    assert(Number.isFinite(sea), 'Offshore surface missing')
    assert(city.oceanWaterHeight(point(0, 0, 0)) === undefined, 'Inland surface treated as ocean')
    go(510, sea + 2, 0)
    h.airborne = true
    h.falling = false
    h.flightAge = 2
    lab.keys.add('KeyC')
    steps(110)
    lab.keys.delete('KeyC')
    steps(120)
    assert(h.flightState === 'swimming', 'Did not enter swimming from flight: ' + h.flightState + ' ' + at('pelvis').y)
    const bob = [at('pelvis').y - sea, at('head').y - sea]
    const idle = at('pelvis')
    steps(120)
    assert(Math.abs(at('pelvis').y - sea + 0.8) < 0.12, 'Did not float stably')
    assert(at('head').y > sea + 0.14, 'Head underwater while treading')
    assert(at('pelvis').distanceTo(idle) < 0.12, 'Drift while treading')
    // Activate the live GPU ocean only after reaching the steady float above,
    // so no entry/fall wake is present in the swimming contact measurements.
    const waterFrame = async () => {
      await new Promise(resolve => requestAnimationFrame(resolve))
      steps(2)
      h.sync(1)
      const p = at('pelvis')
      camera.position.copy(p).add(point(-3, 2, -5))
      camera.lookAt(p.clone().add(point(-3, 2, 0)))
      camera.updateMatrixWorld()
      city.updatePond(1 / 60, camera.position, h.parts, false)
    }
    for (let i = 0; i < 120 && city.cityWater.volume?.state !== 'volumetric'; i++) await waterFrame()
    const volume = city.cityWater.volume
    assert(
      volume?.kind === 'ocean' && volume.state === 'volumetric' && volume.surface.visible,
      'Live GPU ocean not showing',
    )
    const clearance = p => p.y - city.oceanSwimSurface(p)
    const relative = id => at(id).y - sea
    lab.keys.add('KeyW')
    const samples = []
    for (let i = 0; i < 240; i++) {
      await waterFrame()
      if (i % 5 !== 4) continue
      const chest = at('chest'),
        head = at('head'),
        left = at('leftHand'),
        right = at('rightHand')
      const mouth = point(0, -0.05, 0.176)
        .applyQuaternion(new T.Quaternion().copy(body('head').rotation()))
        .add(head)
      samples.push({
        left: relative('leftHand'),
        right: relative('rightHand'),
        lk: relative('leftFoot'),
        rk: relative('rightFoot'),
        head: head.y - sea,
        mouth: mouth.y - sea,
        chest: chest.y - sea,
        pelvis: relative('pelvis'),
        actualChest: clearance(chest),
        actualMouth: clearance(mouth),
        actualLeft: clearance(left),
        actualRight: clearance(right),
      })
    }
    lab.keys.delete('KeyW')
    const travel = at('pelvis').z - idle.z
    assert(travel > 8.75 && travel < 10.3, 'Unexpected swim travel ' + travel)
    assert(
      samples.some(v => v.left - v.right > 0.15) && samples.some(v => v.right - v.left > 0.15),
      'Arms not alternating',
    )
    assert(
      samples.some(v => v.left > 0.02) && samples.some(v => v.right > 0.02),
      'Recovery remained submerged: ' +
        JSON.stringify([Math.max(...samples.map(v => v.left)), Math.max(...samples.map(v => v.right))]),
    )
    assert(samples.some(v => v.lk - v.rk > 0.055) && samples.some(v => v.rk - v.lk > 0.055), 'Feet not alternating')
    const steady = samples.slice(24)
    const range = key => [Math.min(...steady.map(v => v[key])), Math.max(...steady.map(v => v[key]))]
    const immersion = Object.fromEntries(
      ['chest', 'pelvis', 'mouth', 'left', 'right', 'actualChest', 'actualMouth'].map(key => [key, range(key)]),
    )
    const chestWet = steady.filter(v => v.actualChest < 0).length,
      faceClear = steady.filter(v => v.actualMouth > 0.015).length
    assert(
      immersion.chest[1] < -0.12 && immersion.pelvis[1] < -0.3,
      'Skating on the water ' + JSON.stringify(immersion),
    )
    assert(faceClear >= steady.length * 0.75, 'Face stayed submerged ' + JSON.stringify({ immersion, faceClear }))
    assert(chestWet >= steady.length * 0.62, 'Torso did not stay immersed against the live sea ' + chestWet)
    for (const hand of ['actualLeft', 'actualRight']) {
      const [low, high] = range(hand)
      assert(low < -0.24 && high > 0.06, hand + ' hand did not recover above and pull below water')
      assert(
        steady.some((v, i) => v[hand] > 0.02 && steady.slice(i + 1, i + 4).some(w => w[hand] < -0.15)),
        hand + ' hand did not enter on the forward pull',
      )
    }
    lab.keys.add('Space')
    steps(32)
    lab.keys.delete('Space')
    assert(h.flightState === 'flying' && at('pelvis').y > sea + 0.25, 'Space failed to exit water')
    go(0, 4, 0)
    h.airborne = true
    h.falling = false
    lab.keys.add('KeyC')
    steps(180)
    lab.keys.delete('KeyC')
    assert(h.flightState !== 'swimming', 'Inland entered swim')
    return {
      sea,
      bob,
      travel,
      immersion,
      chestWet,
      faceClear,
      swimSamples: steady.length,
      handPeaks: [Math.max(...samples.map(v => v.left)), Math.max(...samples.map(v => v.right))],
      flightExit: true,
      inland: h.flightState,
    }
  })
  if (errors.length) throw Error(errors.join('; '))
  return stats
}
