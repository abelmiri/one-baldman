// Run on the Vite origin with playwright-cli run-code --filename tests/rubble-piles.js
async page => {
  await page.reload()
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const { default: R } = await import('/tests/helpers/rapier.js')
    const { RubblePiles } = await import('/src/game/destruction/RubblePiles.ts')
    const { GROUND_HEIGHT } = await import('/src/game/world/cityLayout.ts')
    const { SEA_FLOOR } = await import('/src/game/fluid/CityWater.ts')
    const assert = (ok, msg) => {
      if (!ok) throw Error(msg)
    }
    const root = new T.Group()
    const world = new R.World({ x: 0, y: -9.81, z: 0 })
    const piles = new RubblePiles(root)
    const matrix = new T.Matrix4()
    const close = (a, b) => Math.abs(a - b) < 0.0001
    const deposit = (floors, x = 1) => piles.deposit(world, { x, y: 0, z: 1 }, 24.3, 3.6, floors, { x: 1, y: 0, z: 0 })
    const top = (column, x = 1, z = 1) => {
      world.step()
      const collider = column.body.collider(0)
      const distance = collider.castRay(new R.Ray({ x, y: 300, z }, { x: 0, y: -1, z: 0 }), 500, false)
      return distance < 0 ? null : 300 - distance
    }
    try {
      deposit(2)
      const mesh = piles.mesh
      const column = piles.columns.get('0,0')
      assert(close(top(column), GROUND_HEIGHT + 1.152), 'Partial pile height')
      deposit(3)
      mesh.getMatrixAt(0, matrix)
      const height = matrix.elements[5]
      assert(
        mesh.count === 1 && close(height, 2.88) && close(top(column), GROUND_HEIGHT + height),
        'Five-storey compaction',
      )
      const axis = new T.Vector3().setFromMatrixColumn(matrix, 0).normalize()
      assert(axis.x > 0.94, 'Long axis must follow the fall')
      const toe = top(column, 1 + 9 * axis.x, 1 + 9 * axis.z)
      assert(
        toe !== null && toe < top(column) && top(column, 1 - 9 * axis.x, 1 - 9 * axis.z) === null,
        'Slope and direction of fall',
      )
      assert(top(column, -4.9, 6.9) === null, 'Square corner still collides')
      deposit(7)
      mesh.getMatrixAt(2, matrix)
      assert(mesh.count === 3 && column.body.numColliders() === 1, 'Expected one fixed collider and three layers')
      assert(
        close(top(column), matrix.elements[13] + matrix.elements[5] / 2),
        'Collider and last partial layer diverged',
      )
      deposit(5, 600)
      const offshore = [...piles.columns.values()].at(-1)
      assert(close(top(offshore, 600), SEA_FLOOR + height), 'Seabed offset')
      const triangles = mesh.geometry.attributes.position.count / 3
      assert(
        triangles < 4400 && mesh.geometry.attributes.normal.array.every(Number.isFinite),
        'Invalid rubble geometry or triangle budget',
      )
      deposit(301)
      assert(mesh.count === 64, 'Capacity boundary')
      deposit(1)
      assert(piles.mesh === mesh, 'Partial layer update reallocated the batch')
      deposit(5)
      assert(
        piles.mesh.count === 65 && root.children.length === 1 && piles.mesh.geometry === mesh.geometry,
        'Batch growth',
      )
      piles.dispose()
      assert(!root.children.length && !piles.columns.size, 'Reset left stale pile references')
      return { height, triangles, sharedCollider: true }
    } finally {
      piles.dispose()
      world.free()
    }
  })
}
