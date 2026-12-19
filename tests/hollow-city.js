// Run with the app open: playwright-cli run-code --filename tests/hollow-city.js
async page => {
  await page.reload();
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click();
  await page.locator('.game-loading').waitFor({ state: 'detached' });
  return page.evaluate(async () => {
    const T = await import('/node_modules/.vite/deps/three.js');
    const { CITY_SCALE, GROUND_HEIGHT } = await import('/src/game/world/cityLayout.ts');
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
      const owner = lab.city.destruction.objects.find(owner => owner.kind === 'building');
      const physical = point => owner.colliders.some(collider => collider.containsPoint(point));
      const visible = point => owner.parts.some(part => {
        if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
        return part.geometry.boundingBox.containsPoint(point.clone().applyMatrix4(part.matrix.clone().invert()));
      });
      for (const x of [-69, -63]) {
        const room = cityPoint(x, 1.7, -63);
        assert(!physical(room) && !visible(room), 'actual city room is filled with material');
      }
      const ground = cityPoint(-69, .08, -63);
      assert(!physical(ground) && !visible(ground), 'building still has a separate ground slab or solid foundation');
      const { default: R } = await import('/node_modules/@dimforge/rapier3d/rapier.js');
      const hit = lab.world.castRay(new R.Ray({ x: ground.x, y: .8, z: ground.z }, { x: 0, y: -1, z: 0 }), 1, true);
      assert(hit && !lab.city.destruction.ownerOf(hit.collider), 'room is not supported by the shared game ground');
      assert(Math.abs(.8 - hit.timeOfImpact - GROUND_HEIGHT) < .01, 'room floor is raised above the game ground');
      const divider = cityPoint(-66, 1.7, -63), doorway = cityPoint(-66, 1.7, -65);
      assert(physical(divider) && visible(divider), 'room partition missing from rendering or physics');
      assert(!physical(doorway) && !visible(doorway), 'internal doorway is blocked');
      assert(physical(cityPoint(-73.4, 1.7, -65)), 'outside wall is missing');
      const layout = await import('/src/game/world/cityLayout.ts');
      const buildings = lab.city.buildingBounds.size;
      assert(buildings >= 120, 'expected at least three times the original 40 building interiors');
      assert(layout.ISLAND_HALF === 202 && layout.ISLAND_RADIUS === 66, 'island area changed');
      function clearRoad(x, z, endX, endZ) {
        const direction = cityPoint(endX - x, 0, endZ - z);
        const length = direction.length();
        direction.normalize();
        for (const offset of [-3, 0, 3]) {
          const origin = cityPoint(x + offset * direction.z, .5, z - offset * direction.x);
          const ray = new R.Ray(origin, direction);
          assert(!lab.world.castRay(ray, length, true, undefined, undefined, undefined, undefined,
            c => lab.city.destruction.ownerOf(c)?.kind !== 'car'), `blocked road from ${x},${z} at offset ${offset}`);
        }
      }
      for (const road of layout.OUTER_CONNECTORS) clearRoad(...road);
      const { BRIDGE_JUNCTION: start, BRIDGE_CENTER: end } = layout;
      clearRoad(start, start, end, end);
      const system = lab.city.destruction;
      const houses = [...lab.city.buildingBounds].filter(([owner, bounds]) => bounds.bounds.max.x < 4 * CITY_SCALE &&
        owner.parts.filter(part => part.geometry === lab.city.geometries.roof).length === 2);
      assert(houses.length === 198, `expected 198 small houses, found ${houses.length}`);
      for (const [x, point, outward] of [
        [-29, cityPoint(-27, 2, 30.2), new T.Vector3(0, 0, -1)],
        [1, cityPoint(1, 6.25, 34), new T.Vector3(0, 1, 0)],
        [-14, cityPoint(-16.35, 5, 34), new T.Vector3(-2.5, 4.7, 0).normalize()],
      ]) {
        const [house] = houses.find(([, bounds]) => bounds.origin.distanceTo(cityPoint(x, 2, 34)) < .1);
        const direction = outward.clone().negate();
        const ray = new R.Ray(point.clone().add(outward), direction);
        const hit = lab.world.castRayAndGetNormal(ray, 2, true);
        assert(hit && system.ownerOf(hit.collider) === house, `missed house at ${x}`);
        const normal = new T.Vector3().copy(hit.normal);
        system.ignite(hit.collider, point, direction, normal);
        const deadline = performance.now() + 10000;
        while (!house.damaged && performance.now() < deadline) {
          system.updateBurns(1 / 60);
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        const base = system.collapses.has(house) && house;
        assert(base && base.colliders.some(c => c.containsPoint(cityPoint(x + 3.9, 2, 34))),
          `single hit detached house at ${x}`);
        assert(base.colliders.some(c => c.containsPoint(cityPoint(x - 2, 5, 34))),
          `single hit detached roof at ${x}`);
        assert(!base.colliders.some(c => c.containsPoint(point.clone().addScaledVector(normal, -.1))),
          `laser left material at the hit on house ${x}`);
      }
      return { houses: houses.length, buildings, passed: true, actualCityRoomsEmpty: true, sharedGameGround: true, partitions: true, doorway: true, physicsMatchesVisibleShell: true };
    } finally { lab.reset(); lab.previousTime = 0; lab.raf = requestAnimationFrame(lab.frame) }
  });
}
