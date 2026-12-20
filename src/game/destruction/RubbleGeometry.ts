import * as THREE from 'three'

// Local +X follows the fall. The long, low toe spills past the impact core.
const outline = [1.12, 0.92, 1.04, 0.86, 1.06, 1, 0.83, 1.08, 0.94, 1.03, 0.84, 1.07, 0.95, 1.12, 0.89, 1.06]
function surface(angle: number, radius: number) {
  const t = (angle * outline.length) / (2 * Math.PI)
  const i = Math.floor(t) % outline.length
  const r = radius * THREE.MathUtils.lerp(outline[i], outline[(i + 1) % outline.length], t % 1)
  const forward = Math.cos(angle)
  const x = r * (7.7 * forward + 1.5 * radius)
  const z = r * (6.1 * Math.sin(angle) + 0.65 * Math.sin(3 * angle + 1))
  const slope = 0.82 + 0.12 * forward + 0.06 * Math.sin(5 * angle)
  const y = 0.5 - slope * radius ** 3
  return new THREE.Vector3(x, y, z)
}

// Share the coarse surface with Rapier. Loose fragments are visual only.
export function rubbleSurface() {
  const vertices = [0, 0.5, 0]
  const indices: number[] = []
  const n = outline.length
  for (const radius of [0.42, 0.72, 1, 1.28]) {
    const start = vertices.length / 3
    for (let i = 0; i < n; i++) {
      const p = surface((i * Math.PI * 2) / n, Math.min(radius, 1))
      if (radius > 1) p.multiplyScalar(radius)
      vertices.push(p.x, radius > 1 ? -1.5 : p.y, p.z)
      const a = start + i,
        b = start + ((i + 1) % n)
      if (start === 1) indices.push(0, b, a)
      else indices.push(a - n, b, a, a - n, b - n, b)
    }
  }
  return { vertices, indices, ringSize: n }
}

export function rubbleLayer() {
  const positions: number[] = [],
    colors: number[] = []
  const box = new THREE.BoxGeometry().toNonIndexed()
  const chip = new THREE.OctahedronGeometry(0.5)
  const stone = new THREE.IcosahedronGeometry(0.5)
  const rotation = new THREE.Euler(),
    scale = new THREE.Vector3()
  const matrix = new THREE.Matrix4(),
    point = new THREE.Vector3(),
    tint = new THREE.Color()
  let seed = 2718
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  function part(
    shape: THREE.BufferGeometry,
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    yaw = 0,
    tilt = 0,
    roll = 0,
  ) {
    matrix
      .makeRotationFromEuler(rotation.set(tilt, yaw, roll, 'YXZ'))
      .scale(scale.set(w, h, d))
      .setPosition(x, y, z)
    tint.setHex(color).multiplyScalar(0.8 + random() * 0.35)
    const vertices = shape.getAttribute('position')
    for (let i = 0; i < vertices.count; i++) {
      point.fromBufferAttribute(vertices, i).applyMatrix4(matrix)
      positions.push(point.x, point.y, point.z)
      colors.push(tint.r, tint.g, tint.b)
    }
  }
  const { vertices, indices } = rubbleSurface()
  for (let i = 0; i < indices.length; i++) {
    const j = indices[i] * 3
    positions.push(vertices[j], vertices[j + 1], vertices[j + 2])
    if (i % 3 === 0) tint.setHex(0x70665c).multiplyScalar(0.72 + random() * 0.48)
    colors.push(tint.r, tint.g, tint.b)
  }

  // Broken panels sink into the aggregate, with smaller fragments at the toe.
  const tau = Math.PI * 2
  for (let i = 0; i < 32; i++) {
    const r = 0.84 * Math.sqrt(random())
    const p = surface((i * 2.4) % tau, r)
    const size = 3.3 - r * 1.8
    part(
      box,
      i % 3 ? 0xaaa398 : 0x827b72,
      p.x,
      p.y - 0.14,
      p.z,
      size,
      0.32,
      size * (0.42 + random() * 0.48),
      random() - 0.5,
      random() * 0.24 - 0.12,
      -r * 0.22,
    )
  }
  for (let i = 0; i < 82; i++) {
    const r = 0.49 + random() * 0.55
    const p = surface(random() * tau, r)
    const size = 0.65 + random() * 1.38
    part(
      stone,
      i % 3 ? 0x91887b : 0x645f59,
      p.x,
      p.y - 0.17,
      p.z,
      size * 1.24,
      0.45 + random() * 0.55,
      size,
      random() * 3,
      random() * 0.4,
    )
  }
  for (let i = 0; i < 155; i++) {
    const r = Math.sqrt(random()) * 1.09
    const p = surface(random() * tau, r)
    const size = 0.16 + random() ** 2 * 1.12
    part(
      chip,
      i % 11 === 0 ? 0xb66948 : i % 2 ? 0xb8afa0 : 0x77736e,
      p.x,
      Math.max(-0.45, p.y + 0.04),
      p.z,
      size * 1.45,
      size * 0.42,
      size,
      random() * 3,
      random() * 0.32,
    )
  }
  // Twisted steel, broken window frames and brickwork on opposite flanks.
  for (const side of [-1, 1]) {
    const frameX = -side * 1.8
    for (const post of [-1, 0, 1]) {
      part(box, 0x374349, frameX + post * 1.26, 0.18, side * 3.46, 0.095, 0.87, 0.12, 0, side * 0.22, -0.26)
    }
    part(box, 0x647477, frameX + 0.1, 0.58, side * 3.55, 2.92, 0.075, 0.14, 0, 0, 0.025)
    for (let i = 0; i < 12; i++) {
      part(
        chip,
        i % 3 ? 0x527383 : 0x92b2b5,
        frameX + random() * 3 - 1.5,
        0.44,
        side * (2.3 + random()),
        0.24 + random() * 0.55,
        0.085,
        0.42,
        random() * 3,
        random() * 0.6,
      )
    }
    for (let i = 0; i < 10; i++) {
      part(
        box,
        i % 3 ? 0xac5739 : 0xcb8055,
        side * (0.7 + random() * 2),
        0.39 + random() * 0.11,
        side * (2.1 + random() * 1.2),
        0.52,
        0.17,
        0.25,
        random(),
        random() * 0.32,
      )
    }
    // Rusted I-section with a recessed web and two exposed flanges.
    const axis = new THREE.Euler(0.072, side * 0.88, 0, 'YXZ')
    for (const flange of [-1, 0, 1]) {
      const p = new THREE.Vector3(0, flange * 0.083, 0).applyEuler(axis)
      part(
        box,
        flange ? 0x754735 : 0x453a35,
        side * 2 + p.x,
        0.5 + p.y,
        -side * 2 + p.z,
        flange ? 0.32 : 0.07,
        flange ? 0.032 : 0.16,
        5.8,
        axis.y,
        axis.x,
      )
    }
    for (let i = 0; i < 6; i++) {
      const x = side * (2 + i * 0.25),
        z = side * 2.7,
        angle = 0.13 + random() * 0.36
      part(box, 0x493932, x, 0.42, z, 0.055, 0.055, 1.6)
      part(
        box,
        0x824932,
        x,
        0.42 + 0.6 * Math.sin(angle),
        z + side * (0.8 + 0.6 * Math.cos(angle)),
        0.055,
        0.055,
        1.2,
        0,
        -side * angle,
      )
    }
  }
  box.dispose()
  stone.dispose()
  chip.dispose()
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  return geometry
}
