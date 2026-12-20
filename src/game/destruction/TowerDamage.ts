import * as THREE from 'three'

// Towers are aligned to the grid, including quarter turns. Use the same cut
// for the rendered panels and their Rapier boxes. Keep the six disjoint strips.
export function subtractBox(box: THREE.Box3, cut: THREE.Box3) {
  const overlap = box.clone().intersect(cut)
  if (
    overlap.isEmpty() ||
    overlap
      .getSize(new THREE.Vector3())
      .toArray()
      .some(n => n < 0.001)
  )
    return
  const parts: THREE.Box3[] = []
  const rest = box.clone()
  for (const axis of ['y', 'x', 'z'] as const) {
    if (overlap.min[axis] - rest.min[axis] > 0.06) {
      const piece = rest.clone()
      piece.max[axis] = overlap.min[axis]
      parts.push(piece)
    }
    if (rest.max[axis] - overlap.max[axis] > 0.06) {
      const piece = rest.clone()
      piece.min[axis] = overlap.max[axis]
      parts.push(piece)
    }
    rest.min[axis] = overlap.min[axis]
    rest.max[axis] = overlap.max[axis]
  }
  return parts
}

// Sample vertical load paths across each wall, the eight main facade columns
// and the two interior shear walls. A path can only be severed once per storey.
export class TowerSupports {
  private paths: { x: number; z: number; weight: number; column: boolean }[] = []
  private total = 0
  private layers = new Map<number, Set<number>>()

  constructor(
    center: THREE.Vector3,
    width: number,
    coreAlongX: boolean,
    depth = width,
    rotation = new THREE.Quaternion(),
  ) {
    const halfX = width / 2 - 0.27,
      halfZ = depth / 2 - 0.27
    const add = (x: number, z: number, weight: number, column = false) => {
      const p = new THREE.Vector3(x, 0, z).applyQuaternion(rotation).add(center)
      this.paths.push({ x: p.x, z: p.z, weight, column })
      this.total += weight
    }
    this.minimumBias = Math.min(6, 0.52 * Math.min(halfX, halfZ))
    for (const side of [-1, 1]) {
      for (let i = -8; i <= 8; i++) {
        const x = (halfX * i) / 8.5,
          z = (halfZ * i) / 8.5
        add(side * halfX, z, 1)
        add(x, side * halfZ, 1)
        if (side > 0 && Math.abs(coreAlongX ? x : z) > 1.8) add(coreAlongX ? x : 0, coreAlongX ? 0 : z, 3)
      }
      for (const x of [-halfX, 0, halfX]) add(x, side * halfZ, 8, true)
      add(0, side * halfZ, 8, true)
    }
  }

  private minimumBias: number

  sever(index: number, cut: THREE.Box3, center: THREE.Vector3, load: number) {
    const lost = this.layers.get(index) ?? new Set<number>()
    this.layers.set(index, lost)
    let weight = 0,
      columns = 0
    const bias = new THREE.Vector3()
    this.paths.forEach(({ x, z, weight: w, column }, i) => {
      if (x >= cut.min.x && x <= cut.max.x && z >= cut.min.z && z <= cut.max.z) lost.add(i)
      if (!lost.has(i)) return
      weight += w
      if (column) columns++
      bias.x += w * (x - center.x)
      bias.z += w * (z - center.z)
    })
    // High loads reduce the reserve. Losing an entire edge also permits
    // overturning even if the opposite side can still carry vertical load.
    const loss = weight / this.total
    if (loss < 0.49 - 0.11 * load && !(columns >= 3 && loss >= 0.21 && bias.length() > weight * this.minimumBias))
      return
    return bias.divideScalar(weight)
  }
}
