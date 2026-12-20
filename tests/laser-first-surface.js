// Run with the app open: playwright-cli run-code --filename tests/laser-first-surface.js
async page => {
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const { default: R } = await import('/tests/helpers/rapier.js')
    const { HeatVision } = await import('/src/game/effects/HeatVision.ts')
    const assert = (condition, message) => {
      if (!condition) throw Error(message)
    }
    const heat = new HeatVision(new T.Scene())
    const world = new R.World({ x: 0, y: 0, z: 0 })
    const front = world.createCollider(R.ColliderDesc.cuboid(2, 2, 0.2).setTranslation(0, 0, 5))
    const rear = world.createCollider(R.ColliderDesc.cuboid(2, 2, 0.2).setTranslation(0, 0, 6))
    const head = new T.Object3D()
    const camera = new T.PerspectiveCamera()
    camera.position.set(0, 0, -4)
    camera.lookAt(0, 0, 5)
    const hits = []
    const destruction = {
      updateBurns() {},
      endStroke() {},
      ignite(collider, point) {
        hits.push({ handle: collider.handle, z: point.z })
      },
    }
    let queries = 0
    const cast = world.castRayAndGetNormal.bind(world)
    world.castRayAndGetNormal = (...args) => {
      queries++
      return cast(...args)
    }
    const tick = (active = true) => heat.update(1 / 120, active, head, camera, world, destruction)
    try {
      world.step()
      for (let frame = 0; frame < 120; frame++) tick()
      assert(
        hits.length === 2 && hits.every(hit => hit.handle === front.handle && hit.z < 5),
        'the held shot repeated damage or reached past the first surface',
      )
      assert(queries <= 62, 'laser rays were queried at display refresh instead of 30 Hz')
      const queriesAt120Hz = queries
      const firstLength = heat.beams.map(beam => beam.scale.y)
      world.removeCollider(front, true)
      world.step()
      for (let frame = 0; frame < 24; frame++) tick()
      assert(
        hits.length === 2 && heat.beams.every((beam, i) => Math.abs(beam.scale.y - firstLength[i]) < 1e-4),
        'an already held shot continued behind its first destroyed surface',
      )
      tick(false)
      tick()
      assert(
        hits.length === 4 && hits.slice(2).every(hit => hit.handle === rear.handle),
        'a new shot could not hit the newly exposed wall',
      )
      return { passed: true, firstSurfaceOnly: true, queriesAt120Hz }
    } finally {
      heat.dispose()
      world.free()
    }
  })
}
