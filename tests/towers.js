async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    const { city } = lab
    const { CITY_SCALE } = await import('/src/game/world/cityLayout.ts')
    const towers = city.mapBuildings.filter(b => b.height >= 40 * 1.6)
    const heights = towers.map(b => Math.round(b.height / 1.6)).sort((a, b) => a - b)
    if (heights.join() !== '40,42,44,46,48,50,52,55,58,60,62,64,65,68,70,72,74,80')
      throw Error('Unexpected tower floors ' + heights)
    const roofs = []
    for (const tower of towers) {
      const center = tower.corners.reduce((v, p) => v.add(p), new T.Vector3()).multiplyScalar(CITY_SCALE / 4)
      const deck = (tower.height + 0.14) * CITY_SCALE
      center.y = deck + 5
      const level = city.groundHeightAt(center)
      const rise = Math.round((level - deck) * 100)
      roofs.push(rise)
      const owner = city.buildingAt(center.clone().setY(deck - 2))
      if (!owner) throw Error('Missing tower shell')
      const slabs = owner.colliders.filter(
        c => c.shape.halfExtents?.x > 10 && Math.abs(c.shape.halfExtents.y - 0.08 * CITY_SCALE) < 0.001,
      )
      if (slabs.length !== Math.round(tower.height / 1.6)) throw Error('Wrong slab count ' + slabs.length)
    }
    if (roofs.sort((a, b) => a - b).join() !== '0,0,0,0,0,18,18,18,18,18,18,24,24,24,24,24,24,24')
      throw Error('Unexpected roof supports ' + roofs)
    const d = city.destruction
    const tower = d.objects.find(o => o.tower?.floors === 80)
    const assert = (ok, msg) => {
      if (!ok) throw Error(msg)
    }
    const { default: R } = await import('/tests/helpers/rapier.js')
    const { world, impactDust } = lab
    const advance = n => {
      for (let i = 0; i < n; i++) {
        d.updateDebris(1 / 30)
        impactDust.step(1 / 30)
        for (let tick = 0; tick < 4; tick++) {
          world.step()
          d.afterPhysicsStep()
          for (const { owner, body } of d.chunks) {
            if (body && (owner.kind === 'building' || owner.towerDebris)) assert(body.linvel().y <= 0, 'Wall rebounded')
          }
          for (const collapse of d.collapses.values()) {
            for (const stack of collapse.detached)
              for (const section of stack.sections) {
                if (section.broken) assert(section.body.linvel().y <= 0, 'Slab rebounded ' + section.body.linvel().y)
              }
            for (const piece of collapse.flying) assert(piece.body.linvel().y <= 0, 'Concrete launched')
          }
        }
      }
    }
    const normal = new T.Vector3(0, 0, 1)
    const point = tower.tower.center.clone().setY(52)
    const front = point.clone().addScaledVector(normal, 12.15)
    d.queueContact(tower.colliders[0], front, normal, 3)
    assert(!tower.damaged, 'Light contact damaged the tower')
    d.queueFlightPath(tower.colliders[0], front, front.clone().sub(normal), normal)
    advance(2)
    const state = d.collapses.get(tower)
    assert(state && !state.falling && tower.tower.footprint.height === 128, 'Single flight destroyed the tower')
    const wallAt = x =>
      world.castRay(
        new R.Ray(new T.Vector3(front.x + x, 52, front.z + 2), normal.clone().negate()),
        4,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        c => d.ownerOf(c) === tower,
      )
    assert(!wallAt(0) && wallAt(7), 'Opening or adjacent wall incorrect')
    for (let i = 0; i < 8; i++) d.queueContact(tower.colliders[0], front, normal, 50)
    assert(!state.falling, 'Identical hits progressively weakened intact structure')
    const neighbor = d.objects.find(o => o.tower?.floors === 55)
    const toward = neighbor.tower.center.clone().sub(point).setY(0).normalize()
    const nx = new T.Vector3(Math.sign(toward.x), 0, 0)
    const nz = new T.Vector3(0, 0, Math.sign(toward.z))
    for (const offset of [0, 4, 8, 11]) {
      for (const [axis, tangent] of [
        [nx, nz],
        [nz, nx],
      ]) {
        d.queueContact(
          tower.colliders[0],
          point.clone().addScaledVector(axis, 12.15).addScaledVector(tangent, offset),
          axis,
          60,
        )
      }
    }
    const falling = state.detached[0]
    assert(falling && falling.sections.length, 'Severed corner did not fail')
    // Settled slabs are recycled. Record their travel at the point of deposit.
    const landings = []
    const deposit = falling.deposit
    falling.deposit = (position, height) => {
      landings.push(toward.dot(new T.Vector3().copy(position).sub(point)))
      deposit(position, height)
    }
    const high = falling.sections.at(-1).body
    const low = falling.sections[0].body
    assert(
      toward.dot(high.linvel()) > toward.dot(low.linvel()) && toward.dot(low.linvel()) > 0,
      'Missing angular momentum',
    )
    assert(
      !falling.canFracture(tower.colliders[0], normal) &&
        falling.canFracture(neighbor.colliders[0]) &&
        falling.canFracture(d.ground),
      'Incorrect fracture surfaces',
    )
    assert(high.gravityScale() > 1.2 && high.gravityScale() < 1.3, 'Unexpected tower fall acceleration')
    const initialStanding = state.standing
    advance(10)
    assert(
      falling.sections.every(s => !s.broken),
      'Stack fractured before external impact',
    )
    const near = new T.Vector3().copy(high.translation())
    const level = d.collapseLevel(near)
    assert(level > 0.4 && d.collapseLevel(near.clone().setY(near.y + 400)) === 0, 'Rumble distance incorrect')
    const camera = lab.camera.clone(),
      saved = camera.position.clone()
    lab.impactShake.clear()
    lab.impactShake.apply(camera, 0.1, level)
    assert(
      camera.position.distanceTo(saved) > 0 && camera.position.distanceTo(saved) < 0.025,
      'Shake missing or excessive',
    )
    lab.impactShake.restore(camera)
    assert(camera.position.equals(saved), 'Shake drift')
    advance(35)
    assert(state.standing < initialStanding, 'Lower floor survived a direct stack impact')
    assert(
      falling.sections.some(s => s.body.rotation().w < 0.999),
      'No rotation toward weak supports',
    )
    assert(
      impactDust.particles.some(p => p.age >= 0 && p.smoke),
      'Missing smoke',
    )
    let waited = 0
    while (falling.sections.filter(s => s.broken).length < 2 && waited < 140) {
      advance(1)
      waited++
    }
    assert(falling.sections.filter(s => s.broken).length >= 2, 'No loose slabs after impact')
    // Drop one actual detached slab onto a parked car in the parking lot.
    // A car in the opposite row is close enough to catch a radius-only blast.
    const parked = d.objects.filter(o => o.kind === 'car' && !o.transform && !o.damaged)
    const exposed = parked[0],
      safe = parked[1]
    const parking = new T.Vector3().copy(exposed.colliders[0].translation())
    const slab = falling.sections.find(s => s.broken).body
    slab.setTranslation(parking.clone().setY(8), true)
    slab.setRotation(new T.Quaternion(), true)
    slab.setAngvel(new T.Vector3(), true)
    slab.setLinvel(new T.Vector3(0, -15, 0), true)
    // Inject a strong upward solver response and check both physics and visuals.
    const rebound = falling.sections.find(s => s.broken && s.body !== slab)
    const cursor = d.chips.cursor
    rebound.body.setLinvel(new T.Vector3(0, 10, 0), true)
    falling.contacts()
    assert(!rebound.body.isValid() && !falling.sections.includes(rebound), 'Launched slab survived')
    assert(d.chips.cursor > cursor, 'Missing stone chips')
    for (let i = cursor; i < d.chips.cursor; i++) {
      const chip = d.chips.chips[i % d.chips.chips.length]
      assert(chip.radius <= 0.13 && chip.velocity.y > 0, 'Expected small upward chips')
    }
    advance(20)
    assert(exposed.damaged && !safe.damaged, 'Wrong car damage ' + [exposed.damaged, safe.damaged])
    advance(140 - waited)
    assert(neighbor.damaged, 'Tilt did not damage neighbor')
    advance(270)
    assert(landings.length > 0 && d.piles.mesh.count > 0, 'No permanent piles after collapse')
    const travel = landings.reduce((sum, distance) => sum + distance, 0) / landings.length
    assert(travel > 12, 'Debris returned to the stump: ' + travel)
    const top = city.groundHeightAt(point.clone().setY(320))
    const crushedBelow = initialStanding - state.standing
    assert(
      state.flying.every(piece => piece.age <= 14),
      'Expired debris retained',
    )
    assert(top > 0 && crushedBelow > 3 && !state.settling, 'Lower storeys or rubble incorrect ' + top)
    // Neighbouring low-rise blocks can now fall back onto the stump and finish
    // the second failure before the player has a chance to strike again.
    if (state.standing) {
      const previous = state.detached.length
      for (const offset of [0, 4, 8, 11]) {
        for (const [axis, tangent] of [
          [nx, nz],
          [nz, nx],
        ]) {
          const lower = point.clone().setY(2).addScaledVector(axis, 12.15).addScaledVector(tangent, offset)
          d.queueContact(tower.colliders[0], lower, axis, 60)
        }
      }
      assert(state.detached.length > previous, 'Remaining support was indestructible')
    } else assert(state.detached.length > 1, 'Missing secondary collapse')
    advance(300)
    const finalHeight = city.groundHeightAt(point.clone().setY(320))
    assert(
      finalHeight < initialStanding * tower.tower.pitch && state.standing === 0,
      'Previous rubble was suspended after second collapse',
    )
    const other = d.objects.find(o => o.tower?.floors === 52)
    const origin = other.tower.center.clone().setY(52).addScaledVector(normal, 24)
    d.blow(origin, normal.clone().negate(), 45, 80)
    assert(other.damaged && !d.collapses.get(other).falling, 'Breath skipped local damage')
    assert(
      d.chunks.some(c => c.body && c.body.linvel().z < -5 && Math.abs(c.body.translation().x - origin.x) < 5),
      'Debris not blown forward',
    )
    const laser = d.objects.find(o => o.tower?.floors === 68)
    const aim = laser.tower.center.clone().setY(31).addScaledVector(normal, 12.15)
    d.ignite(laser.colliders[0], aim, normal.clone().negate(), normal)
    d.updateBurns(0.5)
    assert(!laser.damaged, 'Skipped laser fuse')
    d.updateBurns(1.1)
    assert(laser.damaged && !d.collapses.get(laser).falling, 'Laser did not produce local damage')
    impactDust.clear()
    for (let i = 0; i < 80; i++) impactDust.collapse(point, 24, 40)
    assert(
      impactDust.clouds.some(c => c.width === 96 && c.age === 0),
      'Cloud footprint not doubled',
    )
    impactDust.step(65)
    lab.camera.position.copy(point).addScaledVector(normal, 90)
    lab.camera.lookAt(point)
    lab.camera.updateMatrixWorld(true)
    const fringe = impactDust.render(lab.camera)
    const layers = impactDust.mesh.count
    assert(layers > 0 && layers <= 12, 'Expected one persistent cloud')
    lab.camera.position.copy(point)
    const inside = impactDust.render(lab.camera)
    assert(inside > fringe && fringe > 0 && inside <= 1, 'Dust exposure should fade toward the edge')
    lab.impactFlash.update(1, 1, lab.camera.aspect, inside, 65)
    assert(lab.impactFlash.mesh.visible, 'Missing camera dust')
    lab.renderer.render(lab.scene, lab.camera)
    lab.camera.position.x += 200
    assert(impactDust.render(lab.camera) === 0, 'Camera dust leaked outside plume')
    lab.camera.position.copy(point)
    impactDust.step(25)
    assert(impactDust.render(lab.camera) === 0 && !impactDust.mesh.visible, 'Dust persisted for over 90 seconds')
    lab.reset()
    assert(!d.collapses.size && !tower.damaged && tower.tower.footprint.height === 128, 'Reset retained damage')
    return {
      heights,
      top,
      finalHeight,
      travel,
      level,
      initialStanding,
      crushedBelow,
      car: true,
      layers,
      cascade: true,
      breath: true,
    }
  })
}
