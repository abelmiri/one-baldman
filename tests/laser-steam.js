async page =>
  page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const { CityWater, SEA_LEVEL, SEA_FLOOR } = await import('/src/game/fluid/CityWater.ts')
    const { LaserSteam } = await import('/src/game/effects/LaserSteam.ts')
    const water = new CityWater(new T.Group(), new T.Mesh(undefined, new T.ShaderMaterial()), () => {})
    const scene = new T.Scene()
    const steam = new LaserSteam(scene, water.beamContact.bind(water))
    const camera = new T.PerspectiveCamera()
    camera.position.set(500, 1, 8)
    camera.lookAt(500, SEA_LEVEL, 0)
    camera.updateMatrixWorld()
    const eye = new T.Mesh(),
      end = new T.Mesh()
    const tick = (active = true) => steam.update(1 / 60, camera, [eye], [end], active)
    const mesh = scene.getObjectByName('laser-steam')
    eye.position.set(500, 1, 0)
    end.position.set(500, 0, 0)
    tick()
    if (mesh.visible) throw Error('steam appeared before the water')
    end.position.y = SEA_LEVEL - 2
    for (let i = 0; i < 120; i++) tick()
    if (!mesh.visible || mesh.count > 64) throw Error('missing or unbounded plume')
    const count = mesh.count
    tick(false)
    if (!mesh.visible) throw Error('steam vanished on release')
    for (let i = 0; i < 75; i++) tick(false)
    if (mesh.visible) throw Error('steam persisted after release')
    eye.position.x = end.position.x = 0
    tick()
    if (mesh.visible) throw Error('steam over dry land')
    const contact = new T.Vector3()
    for (const [kind, x] of [
      ['pool', 10],
      ['fountain', 25],
    ]) {
      water.add(kind, { matrix: new T.Matrix4().makeScale(4, 1, 4).setPosition(x, 2, 0) })
      eye.position.set(x, 7, 0)
      end.position.set(x, 2.5, 0)
      if (!water.beamContact(eye.position, end.position, contact) || contact.y <= 2.5) throw Error('missed ' + kind)
    }
    const { ParkPond } = await import('/src/game/fluid/ParkPond.ts')
    const outline = [
      [-2, -2],
      [2, -2],
      [2, 2],
      [-2, 2],
    ].map(([x, z]) => new T.Vector2(x, z))
    const pond = new ParkPond(new T.Group(), outline, 0, new T.Mesh(), () => {})
    eye.position.set(-5, 1, 0)
    end.position.set(5, -1, 0)
    if (!water.beamContact(eye.position, end.position, contact, pond) || contact.length() > 0.001)
      throw Error('missed diagonal crossing of pond')
    pond.dispose()
    steam.dispose()
    const { default: R } = await import('/tests/helpers/rapier.js')
    const { HeatVision } = await import('/src/game/effects/HeatVision.ts')
    const world = new R.World({ x: 0, y: 0, z: 0 })
    const heat = new HeatVision(scene, water.beamContact.bind(water))
    const head = new T.Object3D()
    let ignitions = 0
    const damage = {
      updateBurns() {},
      endStroke() {},
      ignite() {
        ignitions++
      },
    }
    const fireAtFloor = (x, y) => {
      world.createCollider(R.ColliderDesc.cuboid(3, 0.1, 3).setTranslation(x, y - 0.1, 0))
      world.step()
      head.position.set(x, y + 4, 0)
      camera.position.set(x, y + 6, 2)
      camera.lookAt(x, y, 0)
      camera.updateMatrixWorld()
      heat.update(1 / 60, false, head, camera, world, damage)
      heat.update(1 / 60, true, head, camera, world, damage)
    }
    fireAtFloor(500, SEA_FLOOR)
    if (ignitions || heat.isHittingSurface || !scene.getObjectByName('laser-steam').visible)
      throw Error('sea floor should produce only steam')
    fireAtFloor(10, 2.5)
    fireAtFloor(25, 2.5)
    if (ignitions || heat.isHittingSurface) throw Error('submerged basin floor ignited')
    fireAtFloor(40, 0)
    if (ignitions !== 2 || !heat.isHittingSurface) throw Error('dry surface lost laser impact')
    heat.dispose()
    world.free()
    water.dispose()
    return { count }
  })
