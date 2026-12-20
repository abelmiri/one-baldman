// Run in the app with playwright-cli run-code --filename tests/park-structures.js
async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const { default: R } = await import('/tests/helpers/rapier.js')
    const { Ragdoll } = await import('/src/game/hero/Ragdoll.ts')
    const assert = (ok, message) => {
      if (!ok) throw Error(message)
    }
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    const city = lab.city,
      destruction = city.destruction
    const pavilion = destruction.objects.find(
      o => o.kind === 'building' && o.parts.length === 13 && Math.abs(o.parts[0].matrix.elements[12] + 22.5) < 0.01,
    )
    assert(pavilion && pavilion.colliders.length === 13, 'pavilion missing physical parts')
    // Copy actual city colliders into a small fixture so walking is tested
    // against the authored geometry without unrelated benches or traffic.
    const world = new R.World({ x: 0, y: -9.81, z: 0 })
    world.createCollider(R.ColliderDesc.cuboid(100, 0.1, 100).setTranslation(0, -0.01, 0))
    for (const c of pavilion.colliders)
      world.createCollider(
        new R.ColliderDesc(c.shape)
          .setTranslation(c.translation().x + 22.5, c.translation().y, c.translation().z + 18)
          .setRotation(c.rotation()),
      )
    const hero = new Ragdoll(world, new T.Scene(), 0, true)
    const angle = Math.PI / 8,
      heading = new T.Vector3(Math.sin(angle), 0, Math.cos(angle))
    const offset = heading.clone().multiplyScalar(-11)
    for (const { body } of hero.parts.values())
      body.setTranslation(new T.Vector3().copy(body.translation()).add(offset), true)
    hero.supportTarget.add(offset)
    hero.onImpact = () => {
      throw Error('walkable pavilion emitted collision')
    }
    const step = (forward, running = false) => {
      hero.setFlight(false, 0, 0, 0.09)
      hero.setFlightAim(heading, 1)
      hero.setMovement(heading.x * forward, heading.z * forward, running, false)
      hero.step(1 / 60)
      world.step()
      hero.checkForImpact()
      assert(
        !hero.isReleased && !hero.isAirborne,
        'pavilion caused fall: ' + JSON.stringify(hero.parts.get('pelvis').body.translation()),
      )
    }
    try {
      let max = 0
      for (let i = 0; i < 250; i++) {
        step(1)
        max = Math.max(max, hero.groundHeight)
      }
      assert(max > 0.99, 'pavilion top was not reached: ' + max)
      assert(hero.groundHeight > 0.99, 'hero sank through platform')
      for (let i = 0; i < 250; i++) step(-1)
      assert(hero.groundHeight < 0.13, 'hero did not descend')
      for (let i = 0; i < 104; i++) step(1, true)
      assert(hero.groundHeight > 0.99, 'running did not climb the pavilion')
      for (let i = 0; i < 55; i++) step(0)
      assert(hero.groundHeight > 0.99, 'standing lost pavilion support')
    } finally {
      hero.dispose()
      world.free()
    }
    const normal = new T.Vector3(0, 0, -1),
      direction = normal.clone().negate()
    const cutPavilion = async tool => {
      lab.reset()
      lab.world.step()
      const column = pavilion.colliders[3]
      const origin = new T.Vector3().copy(column.translation()).addScaledVector(normal, 2)
      const ray = new R.Ray(origin, direction)
      const hit = column.castRayAndGetNormal(ray, 3, true)
      assert(hit, 'pavilion column missing ray collision')
      const point = origin.clone().addScaledVector(direction, hit.timeOfImpact)
      if (tool === 'impact') destruction.queueContact(column, point, new T.Vector3().copy(hit.normal), 55)
      if (tool === 'laser') destruction.ignite(column, point, direction, hit.normal)
      if (tool === 'wind') destruction.blow(origin, direction, 4, 80)
      for (let i = 0; i < 500 && (destruction.burns.length || destruction.carveJob); i++) {
        destruction.updateBurns(1 / 60)
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      assert(pavilion.damaged, 'pavilion did not respond to ' + tool)
      assert(
        destruction.chunks.some(c => c.owner === pavilion && c.colliders.length),
        'pavilion lost physical fragments',
      )
    }
    for (const tool of ['impact', 'laser', 'wind']) await cutPavilion(tool)
    const props = destruction.objects.filter(o => o.kind === 'prop')
    assert(
      props.every(o => o.parts.length && o.colliders.length),
      'unregistered fixture',
    )
    const fountain = city.fountain
    const lamp = city.streetLampPools.owners[0]
    for (const owner of [fountain, lamp]) {
      const collider = owner.colliders[0],
        hit = new T.Vector3().copy(collider.translation())
      destruction.ignite(collider, hit, normal.clone().negate(), normal)
      assert(
        owner.damaged && destruction.chunks.some(c => c.owner === owner && c.body),
        'fixture failed laser destruction',
      )
    }
    const debris = destruction.chunks.filter(c => c.owner === fountain)
    assert(debris.length > 12, 'fountain was merged into large slabs')
    for (const piece of debris) {
      assert(piece.body && piece.colliders.length, 'fountain fragment missing physics')
      for (const cell of piece.solids) {
        const size = cell.bounds.getSize(new T.Vector3())
        assert(Math.max(size.x, size.z) < 4.5, 'intact fountain disc')
        assert(cell.structural, 'water became solid debris')
      }
    }
    city.update(1)
    assert(!city.jets.visible, 'destroyed fountain still spraying')
    lab.reset()
    assert(!fountain.damaged && fountain.colliders.length, 'reset failed to restore fountain')
    assert(!pavilion.damaged && pavilion.colliders.length === 13 && !lamp.damaged, 'reset failed to restore map')
    return { passed: true, pavilion: true, tools: ['impact', 'laser', 'wind'], fixtures: props.length }
  })
}
