// Run against a minified build served by vite preview.
async page => {
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click();
  await page.locator('.game-loading').waitFor({ state: 'detached' });
  return page.evaluate(() => {
    const root = document.getElementById('root');
    const fiber = root[Object.keys(root).find(key => key.startsWith('__reactContainer'))].stateNode.current;
    function findGame(node) {
      if (!node) return;
      for (let hook = node.memoizedState; hook; hook = hook.next) {
        const value = hook.memoizedState?.current;
        if (value?.city?.destruction) return value;
      }
      return findGame(node.child) || findGame(node.sibling);
    }

    const lab = findGame(fiber);
    const system = new lab.city.destruction.constructor(new lab.city.root.constructor());
    const world = new lab.world.constructor({ x: 0, y: -9.81, z: 0 });
    system.reset(world);
    const point = (x, y, z) => ({ x, y, z });
    const tetrahedron = { vertices: [point(0, 0, 0), point(1, 0, 0), point(0, 1, 0), point(0, 0, 1)] };
    const collapsed = { vertices: Array.from({ length: 4 }, () => point(0, 0, 0)) };
    // Two coplanar faces are not a valid indexed convex mesh. The source cell
    // still has a valid hull that should be used for the staged collider.
    system.physicsMeshes.set(tetrahedron, {
      vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 1, 2, 3]),
    });
    try {
      const collider = system.createCellCollider(tetrahedron, 'building', undefined, false);
      if (!collider || collider.isEnabled() || world.colliders.len() !== 1) {
        throw Error('Valid hull fallback did not stage a disabled collider');
      }
      if (system.createCellCollider(collapsed, 'building') || world.colliders.len() !== 1) {
        throw Error('An unusable convex hull entered the physics world');
      }
      return { passed: true, fallback: true, skippedDegenerate: true };
    } finally {
      system.dispose();
      world.free();
    }
  });
}
