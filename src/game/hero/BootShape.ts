import * as THREE from 'three'

// Cross sections in mm, from heel to toe. The medial edge pulls in at the arch.
// [length, half width, lateral offset, sole lift, upper height]
const sections = [
  [-201, 0, 0, 9, 38],
  [-197, 36, 0, 5, 85],
  [-188, 63, 0, 2, 130],
  [-170, 81, 0, 0, 159],
  [-145, 89, 0, 0, 174],
  [-115, 90, 0, 0, 180],
  [-90, 88, 2, 0, 176],
  [-72, 85, 4, 0, 162],
  [-60, 82, 6, 3, 149],
  [-43, 79, 8, 12, 131],
  [-23, 79, 9, 16, 112],
  [-4, 83, 8, 12, 96],
  [17, 90, 6, 5, 82],
  [38, 98, 3, 1, 71],
  [60, 103, 1, 0, 63],
  [85, 106, 0, 0, 57],
  [110, 105, -2, 0, 53],
  [134, 101, -4, 1, 49],
  [155, 94, -6, 4, 44],
  [173, 82, -8, 8, 36],
  [188, 63, -10, 14, 24],
  [198, 38, -11, 19, 6],
  [202, 0, -11, 22, -16],
]

export function bootShape(sign: number) {
  function surface(profile: number[][], upper = false) {
    const positions: number[] = [],
      indices: number[] = [],
      uv: number[] = []
    const count = profile.length
    sections.forEach(([z, width, offset, lift, top], row) => {
      const base = lift - 61
      profile.forEach(([u, v], col) => {
        const x = sign * offset + width * u
        const y = upper ? base + (top - base) * v : lift + v
        positions.push(x, y, z)
        if (upper) uv.push(col / count, (z + 201) / 403)
        if (!row) return
        const a = row * count + col,
          b = row * count + ((col + 1) % count)
        indices.push(a - count, b - count, a, b - count, b, a)
      })
    })
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    if (upper) geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    geometry.setIndex(indices)
    geometry.computeVertexNormals()
    return geometry.scale(0.001, 0.001, 0.001)
  }
  // Start at the centre of the bottom and wrap up the outside and back down.
  const symmetric = (half: number[][]) =>
    half.concat(
      half
        .slice(1, -1)
        .reverse()
        .map(([x, y]) => [-x, y]),
    )
  const upper = surface(
    symmetric([
      [0, -0.01],
      [0.85, -0.01],
      [0.94, 0.04],
      [0.96, 0.21],
      [0.93, 0.44],
      [0.86, 0.64],
      [0.73, 0.8],
      [0.54, 0.91],
      [0.28, 0.98],
      [0, 1],
    ]),
    true,
  )
  const welt = surface(
    symmetric([
      [0, -68],
      [0.98, -68],
      [1.015, -66],
      [1.015, -61],
      [0.97, -59],
      [0, -59],
    ]),
  )
  const sole = surface(
    symmetric([
      [0, -84],
      [0.91, -84],
      [0.97, -82],
      [1, -77],
      [1, -68],
      [0.96, -66],
      [0, -66],
    ]),
  )

  // Include the tread in the same mesh that LegIK samples for ground contact.
  const vertices = Array.from(sole.attributes.position.array)
  const indices = Array.from(sole.index!.array)
  const colors = new Array<number>(vertices.length).fill(1)
  function lug(z: number, width: number, offset: number, lift: number, direction: number) {
    const start = vertices.length / 3,
      first = indices.length
    const outline = [
      [-1, -8],
      [0, 8],
      [1, -8],
      [1, 8],
      [0, 24],
      [-1, 8],
    ]
    for (const [y, scale] of [
      [-81, 1],
      [-91, 0.96],
    ]) {
      for (const [x, d] of outline) {
        const shade = y === -91 ? 2.6 : 0.45
        colors.push(shade, shade, shade)
        vertices.push(
          (sign * offset + x * width * scale) * 0.001,
          (lift + y) * 0.001,
          (z + direction * d * scale) * 0.001,
        )
      }
    }
    for (let i = 0; i < 6; i++) {
      const a = start + i,
        b = start + ((i + 1) % 6)
      indices.push(a, b, a + 6, b, b + 6, a + 6)
    }
    const [a, b, c, d, e, f] = outline.map((_, i) => start + 6 + i)
    indices.push(a, b, f, b, e, f, b, c, e, c, d, e)
    if (direction < 0) indices.push(...indices.splice(first).reverse())
  }
  lug(-155, 59, 0, 0, -1)
  lug(-126, 74, 0, 0, -1)
  lug(-97, 70, 2, 0, -1)
  lug(36, 80, 3, 2, 1)
  lug(65, 90, 1, 0, 1)
  lug(94, 90, -1, 0, 1)
  lug(123, 83, -4, 2, 1)
  lug(152, 64, -7, 7, 1)
  sole.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  sole.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  sole.setIndex(indices)
  sole.deleteAttribute('normal')
  sole.computeVertexNormals()
  return { upper, welt, sole }
}
