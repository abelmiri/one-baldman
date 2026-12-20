// Start at a known hinge, then let the live Rapier manifolds drive the failure.
async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    const assert = (ok, message) => {
      if (!ok) throw Error(message)
    }
    const results = []
    for (const short of [true, false]) {
      for (const side of [-1, 1]) {
        lab.reset()
        const { world, city } = lab
        const d = city.destruction
        const owner = d.objects.find(({ tower: t }) =>
          short ? t?.depth && t.floors === 5 && Math.abs(t.rotation.y * t.rotation.w) > 0.1 : t?.floors === 40,
        )
        const state = d.prepareTower(owner, world)
        const { pitch, center, rotation = new T.Quaternion(), width } = owner.tower
        const first = short ? 1 : 7
        const direction = new T.Vector3(side, 0, 0).applyQuaternion(rotation)
        state.first = first
        state.toward.copy(direction)
        state.lean = 1
        state.fail(first)
        state.detach(first)
        state.upload()
        const level = state.levels[first - 1]
        const walls = level.supports.map(s => s.collider)
        const step = () => {
          world.step()
          state.contacts()
          state.step(world.timestep)
        }
        step()
        assert(walls.every(c => c.isValid()) && state.standing === first, 'Damage before contact')
        let ticks = 1
        while (!state.yieldTime && ticks++ < 220) step()
        assert(state.yieldTime > 0, 'No inclined impact on ' + owner.tower.floors)
        const edgeHeights = entries => {
          const edges = [-Infinity, -Infinity]
          for (const [p, h] of entries) {
            const x = direction.dot(new T.Vector3().subVectors(p, center))
            if (Math.abs(x) < width * 0.42) continue
            const i = x > 0 ? 1 : 0
            edges[i] = Math.max(edges[i], p.y + h)
          }
          assert(edges.every(Number.isFinite) && edges[0] - edges[1] > 0.3, 'Wrong slope ' + edges)
          return edges
        }
        const physics = edgeHeights(level.supports.map(({ collider: c }) => [c.translation(), c.shape.halfExtents.y]))
        const drawing = edgeHeights(
          level.pieces.map(({ mesh, index }) => {
            const m = new T.Matrix4()
            mesh.getMatrixAt(index, m)
            return [new T.Vector3().setFromMatrixPosition(m), Math.abs(m.elements[5]) / 2]
          }),
        )
        const slab = state.levels[first].supports[0].collider
        const downhill = new T.Vector3(0, 1, 0).applyQuaternion(slab.rotation())
        assert(direction.dot(downhill) > 0.01, 'Rubble tilts the wrong way')
        assert(
          physics.every((h, i) => Math.abs(h - drawing[i]) < 0.45),
          'Wall and collision disagree ' + JSON.stringify({ physics, drawing }),
        )
        for (let i = 0; i < 45; i++) step()
        assert(state.standing === first - 1 && state.settling > 0, 'Missing or duplicate failure')
        results.push({ short, side, ticks, physics, drawing })
      }
    }
    lab.reset()
    return results
  })
}
