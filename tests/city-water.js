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
    const city = lab.city, water = city.cityWater, camera = lab.camera
    const parts = lab.ragdoll.parts, pelvis = parts.get('pelvis').body
    const results = {}
    const place = target => {
      const delta = target.clone().sub(pelvis.translation())
      for (const {body} of parts.values()) body.setTranslation(new T.Vector3().copy(body.translation()).add(delta), true)
      lab.ragdoll.sync(1)
      camera.position.copy(target).add(new T.Vector3(3,7,6))
      camera.lookAt(target)
      camera.updateMatrixWorld()
    }
    lab.invalidate = () => {}
    lab.settings.playing = false
    const frame = async () => {
      await new Promise(r => requestAnimationFrame(r))
      city.updatePond(1/60,camera.position,parts,false)
    }
    assert(!water.volume, 'Distant water initialized')
    const pool = water.basins.find(b => b.kind === 'pool')
    const fountain = water.basins.find(b => b.kind === 'fountain')
    assert(water.basins.length === 8, 'Missing pool or fountain')
    for (const [kind, target] of [['fountain', fountain.center.clone().add(new T.Vector3(3,1,0))],
      ['pool',pool.center.clone().add(new T.Vector3(0,1,0))], ['ocean',new T.Vector3(500,-4.6,0)]]) {
      place(target)
      await frame()
      const pond = water.volume
      assert(pond?.kind === kind, 'Failed to select ' + kind)
      for (let i=0;i<180&&pond.state!=='volumetric';i++) await frame()
      assert(pond.surface?.visible && pond.bodyCount >= 15, 'Missing '+kind+' volume or limbs '+pond.state)
      const before = pond.texture.image.data.slice()
      for(let i=0;i<18;i++){
        place(target.clone().add(new T.Vector3(i*.06,.55*Math.cos(i*.28),0)))
        await frame()
      }
      const delta = before.reduce((n,v,i)=>n+Number(Math.abs(v-pond.texture.image.data[i])>12),0)
      assert(delta>20, kind+' field stayed static')
      const render = () => {lab.renderer.render(lab.scene,camera);return lab.renderer.domElement.toDataURL()}
      const image = render()
      pond.surface.visible=false
      assert(render()!==image,kind+' volume made no visible difference')
      pond.surface.visible=true
      results[kind] = {delta,particles:pond.seedCount,contacts:pond.bodyCount}
      if(kind==='pool'){
        const {mesh,index,matrix} = pool.anchor
        mesh.setMatrixAt(index,new T.Matrix4().makeScale(0,0,0))
        await frame()
        assert(!water.volume&&!pool.fallback.visible,'Floating water after destruction')
        mesh.setMatrixAt(index,matrix)
      }
      if(kind==='ocean'){
        const solver=pond.solver
        const ticks = solver.ticks
        place(target.clone().setX(507))
        for(let i=0;i<12;i++) await frame()
        assert(pond.center.x===507&&solver.ticks>ticks&&pond.surface.visible,'Ocean scroll lost simulation')
        place(target.clone().setX(550))
        await frame()
        assert(water.volume.solver===solver&&pond.center.x===550&&pond.seedCount<12500,'Ocean grid was rebuilt')
      }
    }
    place(new T.Vector3(0,2,0))
    await frame()
    assert(!water.volume&&water.ocean.visible,'Ocean remained active inland')
    return results
  })
}
