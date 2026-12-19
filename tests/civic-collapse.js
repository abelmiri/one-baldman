// Run with the app open: playwright-cli run-code --filename tests/civic-collapse.js
async page => {
  await page.reload();
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click();
  await page.locator('.game-loading').waitFor({ state: 'detached' });
  return page.evaluate(async () => {
    const T = await import('/node_modules/.vite/deps/three.js');
    const { CITY_SCALE } = await import('/src/game/world/cityLayout.ts');
    const cityPoint = (x, y, z) => new T.Vector3(x, y, z).multiplyScalar(CITY_SCALE);
    const root = document.getElementById('root');
    const fiber = root[Object.keys(root).find(k => k.startsWith('__reactContainer'))].stateNode.current;
    const find = f => !f ? null : f.type?.name === 'App' ? f : find(f.child) || find(f.sibling);
    let hook = find(fiber).memoizedState;
    while (hook && !hook.memoizedState?.current?.ragdoll) hook = hook.next;
    const lab = hook.memoizedState.current;
    cancelAnimationFrame(lab.raf);
    const assert = (value, message) => { if (!value) throw Error(message) };
    try {
      lab.reset(); lab.world.step();
      const system = lab.city.destruction
      const owner = system.objects.find(o => o.parts.some(p => p.fractureParts))
      const shots = [-4, -2, 0, 2, 4].map(x => ({
        point: cityPoint(6 + x, 13.5, -57), direction: new T.Vector3(0, 0, -1),
        depth: 30,
      }))
      const front = cityPoint(6, 16, -57.45)
      system.queueFlightPath(owner.colliders[0], front, cityPoint(6, 16, -60), new T.Vector3(0, 0, 1))
      const deadline = performance.now() + 15000
      while (!owner.damaged && performance.now() < deadline) {
        system.updateBurns(1 / 60)
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      assert(owner.damaged, 'worker failed to commit the hole')
      const chunks = system.chunks.filter(chunk => chunk.owner === owner)
      assert(chunks.length === 1 && !chunks[0].body, 'a single hit collapsed the hall')
      const contains = point => chunks[0].colliders.some(c => c.containsPoint(point))
      assert(!contains(cityPoint(6, 16, -57.7)), 'hole still has a collider')
      assert(!contains(cityPoint(6, 17, -63)), 'solid dome interior')
      assert(contains(cityPoint(6, 16, -68.3)), 'opposite wall disappeared')
      for (const shot of shots) {
        const to = shot.point.clone().addScaledVector(shot.direction, shot.depth)
        system.queueFlightPath(chunks[0].colliders[0], shot.point, to, new T.Vector3(0, 0, 1))
      }
      const end = performance.now() + 15000
      while (!system.chunks.some(c => c.owner === owner && c.body) && performance.now() < end) {
        system.updateBurns(1 / 60)
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      const debris = system.chunks.filter(c => c.owner === owner && c.body)
      assert(debris.length > 8 && debris.length < 80, 'severed dome did not break into bounded debris')
      assert(debris.every(c => c.colliders.length <= 8), 'too many shapes per fragment')
      const hall = system.chunks.find(c => c.owner === owner && !c.body)
      assert(hall && hall.solids.every(cell => cell.bounds.max.y < 16 * CITY_SCALE), 'unsupported dome stayed suspended')
      const heights = debris.map(c => c.body.translation().y)
      for (let i = 0; i < 45; i++) lab.world.step()
      const fallen = debris.filter((c, i) => c.body.translation().y < heights[i] - .3).length
      assert(fallen > debris.length / 2, 'most of the dome stayed suspended')
      return { collapsePieces: debris.length, fallen, localHitPieces: chunks.length }
    } finally { lab.reset(); lab.previousTime = 0; lab.raf = requestAnimationFrame(lab.frame) }
  })
}
