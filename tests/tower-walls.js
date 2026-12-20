// Exercise a cut-out wall island and a single failed course on a live high-rise.
async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    const d = lab.city.destruction
    const owner = d.objects.find(o => o.tower?.floors === 40)
    const state = d.prepareTower(owner, lab.world)
    const { pitch, center, width } = owner.tower
    const floor = 10
    const level = state.levels[floor]
    const sample = center.clone().add(new T.Vector3(4, (floor + 0.5) * pitch, width / 2 - 0.25))
    const unit = new T.Box3(new T.Vector3(-0.5, -0.5, -0.5), new T.Vector3(0.5, 0.5, 0.5))
    const visible = p => level.pieces.some(piece => unit.clone().applyMatrix4(piece.matrix).containsPoint(p))
    const solid = p => level.supports.some(s => s.collider.containsPoint(p))
    if (!visible(sample) || !solid(sample)) throw Error('Missing wall before cut')
    const inward = new T.Vector3(0, 0, -1)
    for (const sign of [-1, 1]) {
      for (let i = -2; i <= 2; i++) {
        for (const [x, y] of [
          [i * 0.6, sign * 1.1],
          [sign * 1.2, i * 0.55],
        ]) {
          state.damage(sample.clone().add(new T.Vector3(x, y, 0.6)), inward, 0.43, 1.3)
        }
      }
    }
    if (visible(sample) || solid(sample)) throw Error('Unsupported wall island survived')
    const adjacent = sample.clone().add(new T.Vector3(5, 0, 0))
    if (!visible(adjacent) || !solid(adjacent)) throw Error('Connected wall was lost')
    state.step(1.3)
    state.first = floor
    state.fail(floor)
    const mesh = state.fragments.mesh
    const count = mesh.count
    if (count < 30) throw Error('Facade disappeared instead of fracturing')
    const m = new T.Matrix4()
    mesh.getMatrixAt(0, m)
    const y = m.elements[13],
      size = m.determinant()
    state.step(0.2)
    mesh.getMatrixAt(0, m)
    if (mesh.count !== count || m.elements[13] >= y) throw Error('Fragments failed to fall')
    state.step(0.42)
    mesh.getMatrixAt(0, m)
    if (!(m.determinant() < size && m.determinant() > 0)) throw Error('Missing gradual breakup')
    state.fragments.step(1.3)
    if (mesh.count) throw Error('Suspended facade debris')
    // Force several courses through the same frame, exceeding the fragment budget.
    state.step(10)
    const last = (owner.tower.floors - floor - 1) * state.packed + floor * pitch
    const heights = state.fragments.pieces.map(p => p.position.y)
    if (!heights.some(y => y >= last) || Math.max(...heights) > last + pitch)
      throw Error('Later walls did not fracture at the descending stack')
    state.step(1.3)
    if (mesh.count) throw Error('Cascade left floating fragments')
    lab.reset()
    if (mesh.parent) throw Error('Fragment batch survived reset')
    return { count, islandRemoved: true }
  })
}
