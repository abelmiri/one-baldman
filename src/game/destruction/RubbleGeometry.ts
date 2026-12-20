import * as THREE from 'three'

// Bake one fractured concrete layer. Coordinates are metres on a 12 m slab.
// The chips, brickwork and steel never enter the physics world.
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
  // The slab spans y = -.5 to .5 before scaling. Keep the centre walkable
  // and concentrate the taller fragments along the broken perimeter.
  // Dark aggregate shows through gaps between fractured floor panels.
  part(box, 0x615951, 0, -0.12, 0, 10.9, 0.76, 10.9)
  for (let i = -1; i <= 1; i++)
    for (let j = -1; j <= 1; j++) {
      part(
        box,
        0xaaa398,
        i * 3.85,
        0.12,
        j * 3.85,
        3.9,
        0.7,
        3.9,
        random() * 0.34 - 0.17,
        random() * 0.1 - 0.05,
        random() * 0.1 - 0.05,
      )
    }
  for (let i = 0; i < 56; i++) {
    const side = i % 4,
      edge = random() * 11 - 5.5,
      out = (5 + random()) * (side < 2 ? 1 : -1)
    const size = 0.45 + random() * 1.35
    part(
      stone,
      i % 3 ? 0x91887b : 0x645f59,
      side % 2 ? edge : out,
      random() * 0.27,
      side % 2 ? out : edge,
      size * 1.35,
      0.5 + random() * 0.55,
      size,
      random() * 3,
      random() * 0.34,
    )
  }
  for (let i = 0; i < 85; i++) {
    const r = 0.12 + random() ** 2 * 0.95
    part(
      chip,
      i % 2 ? 0xb8afa0 : 0x77736e,
      random() * 11 - 5.5,
      0.45,
      random() * 11 - 5.5,
      r * 1.4,
      r * 0.38,
      r,
      random() * 3,
      random() * 0.24,
    )
  }
  // Split wall panels, exposed horizontal seams and torn window frames.
  // Vary the length and lean on each side so rotated layers interlock.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const z = i * 2.26 - 4.52
      const x = side * (5.66 + random() * 0.38)
      const lean = side * (0.1 + random() * 0.32)
      const height = 0.28 + random() * 0.48
      part(
        box,
        i % 2 ? 0x797470 : 0xb9b2a1,
        x,
        -0.28 + height / 2,
        z,
        0.54,
        height,
        1.65,
        0,
        random() * 0.32 - 0.16,
        lean,
      )
      part(box, 0x49443e, x + side * 0.17, -0.29, z, 0.47, 0.08, 1.8, 0, -0.04, lean)
    }
    const frameX = -side * 2.8
    for (const post of [-1, 0, 1]) {
      part(box, 0x374349, frameX + post * 1.26, 0.28, side * 5.94, 0.095, 0.87, 0.12, 0, side * 0.22, -0.26)
    }
    part(box, 0x647477, frameX + 0.1, 0.68, side * 6.03, 2.92, 0.075, 0.14, 0, 0, 0.025)
    for (let i = 0; i < 12; i++) {
      part(
        chip,
        i % 3 ? 0x527383 : 0x92b2b5,
        frameX + random() * 3 - 1.5,
        0.47 + random() * 0.07,
        side * (4.8 + random()),
        0.24 + random() * 0.55,
        0.085,
        0.42,
        random() * 3,
        random() * 0.6,
      )
    }
  }

  // Staggered broken courses with loose fired bricks spilling down the edges.
  for (const side of [-1, 1]) {
    for (let row = 0; row < 3; row++)
      for (let i = 0; i < 7 - row * 2; i++) {
        part(
          box,
          i % 3 ? 0xac5739 : 0xcb8055,
          side * (1 + i * 0.45 + row * 0.21),
          0.49 + row * 0.105,
          side * 4.55,
          0.43,
          0.1,
          0.24,
          random() * 0.12,
          0,
          random() * 0.08,
        )
      }
    for (let i = 0; i < 23; i++)
      part(
        box,
        i % 2 ? 0x92442d : 0xc77850,
        side * (random() * 4 + 0.5),
        0.49 + random() * 0.09,
        side * (3 + random() * 3),
        0.42,
        0.11,
        0.23,
        random() * 3,
        random() * 0.55,
        random() * 0.38,
      )
    // Rusted I-section with a recessed web and two exposed flanges.
    const axis = new THREE.Euler(0.072, side * 0.88, 0, 'YXZ')
    for (const flange of [-1, 0, 1]) {
      const p = new THREE.Vector3(0, flange * 0.083, 0).applyEuler(axis)
      part(
        box,
        flange ? 0x754735 : 0x453a35,
        side * 3 + p.x,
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
        z = side * 5.5,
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
  // Skirt of fallen masonry covers the flat base and breaks up the silhouette.
  for (let i = 0; i < 80; i++) {
    const edge = ((i % 20) - 9.5) * 0.63 + random() * 0.38
    const outer = (i < 40 ? -1 : 1) * (5.66 + random() * 0.76)
    const alongX = Math.floor(i / 20) % 2 === 0
    const height = 0.22 + random() * 0.58
    part(
      chip,
      i % 7 === 0 ? 0xb66948 : i % 3 ? 0x91887c : 0x59544e,
      alongX ? edge : outer,
      -0.48 + height * 0.38,
      alongX ? outer : edge,
      0.76 + random() * 1.2,
      height,
      0.96 + random(),
      random() * 3,
      0,
      0,
    )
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
