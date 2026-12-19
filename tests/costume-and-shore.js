// Run on the Vite app with playwright-cli run-code --filename tests/costume-and-shore.js
async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/node_modules/.vite/deps/three.js')
    const assert = (ok, message) => { if (!ok) throw Error(message) }
    const root = document.getElementById('root')
    const fiber = root[Object.keys(root).find(k => k.startsWith('__reactContainer'))].stateNode.current
    const find = f => !f ? null : f.type?.name === 'App' ? f : find(f.child) || find(f.sibling)
    let hook = find(fiber).memoizedState
    while (hook && !hook.memoizedState?.current?.ragdoll) hook = hook.next
    const lab = hook.memoizedState.current
    cancelAnimationFrame(lab.raf)
    const d = lab.city.destruction
    const coverageRatio = () => {
      const pattern = lab.capePattern
      const geometry = lab.capeSurface.geometry
      const size = Math.min(geometry.drawRange.count, geometry.index.count)
      const ratio = pattern.panels.length / (pattern.count - 1) ** 2
      if (!ratio) {
        assert(pattern.stage === 100 && !size && !lab.cloth && !lab.clothMesh.visible, 'detached cape still active')
        return ratio
      }
      assert(lab.cloth.numParticles() === pattern.ids.length, 'invisible physics particles survived')
      assert(lab.cloth.boundary().length === pattern.indices.length, 'surface and solver topology differ')
      assert(Math.abs(size / geometry.index.count - ratio) < 1e-6, 'rendered hole does not match collider')
      assert(lab.cloth.numAttachments() === pattern.count, 'collar tore loose')
      return ratio
    }
    try {
      lab.reset()
      const coverage = [coverageRatio()]
      const point = new T.Vector3(0, 1, 0), normal = new T.Vector3(0, 0, -1)
      const cuff = side => lab.ragdoll.parts.get(side + 'Forearm').mesh.getObjectByName('gold-cuff-chevron')
      lab.onImpact(point, normal, 3)
      assert(!lab.suitWear && lab.impactTime.phase === 1, 'light contact wore out suit')
      for (let stage = 1; stage <= 5; stage++) {
        lab.elapsed += .5
        for (let i = 0; i < 4; i++) lab.onImpact(point, normal, 50)
        assert(lab.suitWear === stage * 20, 'duplicate contact damage')
        assert(cuff('right').visible === (stage < 4) && cuff('left').visible === (stage < 5), 'wrong sleeve')
        lab.step()
        lab.updateMesh()
        coverage.push(coverageRatio())
        assert(coverage[stage] < coverage[stage - 1], 'cape tear did not grow')
      }
      assert(coverage[5] > .9 && lab.capePattern.stage === 5, 'cape exhausted with suit')
      lab.reset()
      assert(coverage[0] === coverageRatio() && cuff('right').visible && !lab.suitWear, 'wear retained on reset')
      const rocks = d.objects.filter(o => o.kind === 'rock')
      const props = d.objects.filter(o => o.kind === 'prop')
      const pebbles = d.objects.filter(o => o.kind === 'pebble')
      assert(rocks.length >= 310 && props.length > 130 && pebbles.length === 280, 'missing city items')
      assert([...rocks, ...props, ...pebbles].every(o => o.parts.length && o.colliders.length), 'empty owner')
      const rock = rocks.find(o => o.colliders[0].translation().y < 0 && o.parts[0].matrix.elements[5] > 4)
      const collider = rock.colliders[0]
      const center = new T.Vector3().copy(collider.translation())
      const contact = center.clone().setY(.4)
      assert(collider.containsPoint(contact), 'visible rock does not block movement')
      d.queueContact(collider, contact, normal, 3)
      assert(!rock.damaged, 'rock broke on a walk')
      lab.recordDestructiveContact(collider, contact, normal, 40)
      const hit = lab.destructionContacts.at(-1)
      d.queueContact(hit.collider, hit.point, hit.normal, hit.speed)
      const shards = d.chunks.filter(c => c.owner === rock)
      assert(rock.damaged && shards.length === 6 && shards.every(c => c.body && c.colliders.length), 'rock did not break')
      assert(shards.every(c => c.solids.every(s => s.bounds.min.y + c.body.translation().y > .08)), 'underground rubble')
      const pebble = pebbles[0]
      // Walk a second character into the real shoreline collider.
      const { Ragdoll } = await import('/src/game/hero/Ragdoll.ts')
      const hero = new Ragdoll(lab.world, new T.Scene(), 0, true)
      try {
        const p = pebble.colliders[0].translation()
        const offset = new T.Vector3(p.x, 0, p.z - 2.5)
        hero.supportTarget.add(offset)
        for (const { body } of hero.parts.values()) {
          body.setTranslation(new T.Vector3().copy(body.translation()).add(offset), true)
        }
        hero.configureImpactPassThrough(lab.canBreakPropWithoutFalling)
        for (let i = 0; i < 200 && !pebble.damaged; i++) {
          hero.setMovement(0, 1, false, false)
          hero.setFlight(false, 0, 0, .09)
          lab.destructionContacts.length = 0
          hero.step(1 / 120, lab.recordDestructiveContact, lab.isDestructibleCollider)
          lab.world.step()
          hero.checkForImpact(lab.recordDestructiveContact)
          for (const hit of lab.destructionContacts) d.queueContact(hit.collider, hit.point, hit.normal, hit.speed)
        }
        assert(!hero.isReleased, 'pebble tripped the hero')
      } finally { hero.dispose() }
      assert(d.chunks.some(c => c.owner === pebble && c.body.linvel().y > 0), 'pebble did not move')
      const prop = props[0], target = prop.colliders[0]
      d.ignite(target, new T.Vector3().copy(target.translation()), normal.clone().negate(), normal)
      assert(prop.damaged && !prop.colliders.length, 'laser did not remove furniture')
      lab.reset()
      assert(!rock.damaged && rock.colliders[0].containsPoint(contact), 'reset did not restore rock')
      return { coverage, rocks: rocks.length, props: props.length, pebbles: pebbles.length }
    } finally {
      lab.reset()
      lab.raf = requestAnimationFrame(lab.frame)
    }
  })
}
