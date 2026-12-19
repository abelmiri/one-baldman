async page => {
  await page.reload();
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click();
  await page.locator('.game-loading').waitFor({ state: 'detached' });
  return page.evaluate(async () => {
    const T = await import('/node_modules/.vite/deps/three.js');
    const { default: R } = await import('/node_modules/@dimforge/rapier3d/rapier.js');
    const assert = (value, message) => { if (!value) throw Error(message) };
    const root = document.getElementById('root');
    const fiber = root[Object.keys(root).find(k => k.startsWith('__reactContainer'))].stateNode.current;
    const find = f => !f ? null : f.type?.name === 'App' ? f : find(f.child) || find(f.sibling);
    let hook = find(fiber).memoizedState;
    while (hook && !hook.memoizedState?.current?.ragdoll) hook = hook.next;
    const lab = hook.memoizedState.current;
    cancelAnimationFrame(lab.raf);
    const { city } = lab;
    const cars = city.traffic;
    assert(cars.length === 114 && new Set(cars.map(c => c.driver.path)).size === 38, 'missing traffic routes');
    const world = new R.World({ x: 0, y: 0, z: 0 });
    const first = cars[0], driver = first.driver;
    driver.reset();
    const p = driver.pose, scale = 2.25;
    const player = new T.Vector3((p.x + 10) * scale, 1, p.z * scale);
    const drive = seconds => {
      for (let i = 0; i < seconds * 120; i++) driver.step(1 / 120, world, [first], player);
    };
    drive(3);
    const stopped = driver.pose.x;
    assert(stopped > p.x + 5 && stopped < p.x + 7, 'failed to stop before player');
    player.y = 25;
    drive(2);
    assert(driver.pose.x > p.x + 12, 'failed to resume');
    driver.reset();
    world.createCollider(R.ColliderDesc.cuboid(scale, scale, scale).setTranslation(player.x, scale, player.z));
    world.step();
    drive(6);
    assert(driver.pose.x > p.x + 24 && Math.abs(driver.pose.z - p.z) < .1, 'failed to pass obstacle and return to lane');
    driver.reset();
    const oncoming = { owner: first.owner, driver: { pose: { x: p.x + 20, z: p.z - 3.7, dx: -1, dz: 0 } } };
    for (let i = 0; i < 480; i++) driver.step(1 / 120, world, [first, oncoming], player);
    assert(driver.pose.x < p.x + 7 && Math.abs(driver.pose.z - p.z) < .1, 'unsafe pass into oncoming traffic');
    world.free();
    const clear = new R.World({ x: 0, y: 0, z: 0 });
    driver.reset();
    const queued = { owner: first.owner, driver: { pose: { ...p, x: p.x + 12 }, wait: 2 } };
    for (let i = 0; i < 720; i++) driver.step(1 / 120, clear, [first, queued], player);
    assert(driver.pose.x > p.x + 24, 'failed to pass stopped vehicle');
    clear.free();
    city.resetTraffic();
    const away = new T.Vector3(0, 100, 0);
    for (let i = 0; i < 3600; i++) {
      for (const c of cars) c.driver.step(1 / 30, lab.world, cars, away);
      for (let j = 0; j < cars.length; j++) {
        const a = cars[j].driver.pose;
        for (let k = j + 1; k < cars.length; k++) {
          const b = cars[k].driver.pose;
          const x = b.x - a.x, z = b.z - a.z;
          if (x*x + z*z > 21) continue;
          const separated = [a,b].some(v => {
            const cos = Math.abs(a.dx*b.dx + a.dz*b.dz), sin = Math.abs(a.dx*b.dz - a.dz*b.dx);
            return Math.abs(x*v.dx + z*v.dz) >= 2*(1+cos)+.95*sin
              || Math.abs(x*v.dz - z*v.dx) >= .95*(1+cos)+2*sin;
          });
          assert(separated, 'traffic collision ' + [i,j,k]);
        }
      }
    }
    const blocked = cars.flatMap((c,i) => c.driver.wait > 4 ? [[i, c.driver.pose.x, c.driver.pose.z, c.driver.gap]] : []);
    assert(!blocked.length, 'stalled cars ' + JSON.stringify(blocked));
    lab.reset();
    lab.previousTime = 0;
    lab.raf = requestAnimationFrame(lab.frame);
    return { count: cars.length, passed: true };
  });
}
