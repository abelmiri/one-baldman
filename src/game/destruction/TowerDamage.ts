import * as THREE from 'three'

// Towers are aligned to the grid, including quarter turns. Use the same cut
// for the rendered panels and their Rapier boxes. Keep the six disjoint strips.
export function subtractBox(box: THREE.Box3, cut: THREE.Box3) {
  const overlap = box.clone().intersect(cut)
  if (overlap.isEmpty() || overlap.getSize(new THREE.Vector3()).toArray().some(n => n < .001)) return
  const parts: THREE.Box3[] = []
  const rest = box.clone()
  for (const axis of ['y', 'x', 'z'] as const) {
    if (overlap.min[axis] - rest.min[axis] > .06) {
      const piece = rest.clone()
      piece.max[axis] = overlap.min[axis]
      parts.push(piece)
    }
    if (rest.max[axis] - overlap.max[axis] > .06) {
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

  constructor(center: THREE.Vector3, width: number, coreAlongX: boolean) {
    const half = width / 2 - .27
    const add = (x: number, z: number, weight: number, column = false) => {
      this.paths.push({ x: center.x + x, z: center.z + z, weight, column })
      this.total += weight
    }
    for (const side of [-half, half]) {
      for (let i = -8; i <= 8; i++) {
        const u = half * i / 8.5
        add(side, u, 1)
        add(u, side, 1)
        if (side > 0 && Math.abs(u) > 1.8) add(coreAlongX ? u : 0, coreAlongX ? 0 : u, 3)
      }
      for (const u of [-half, 0, half]) add(side, u, 8, true)
      add(0, side, 8, true)
    }
  }

  sever(index: number, cut: THREE.Box3, center: THREE.Vector3, load: number) {
    const lost = this.layers.get(index) ?? new Set<number>()
    this.layers.set(index, lost)
    let weight = 0, columns = 0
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
    if (loss < .49 - .11 * load && !(columns >= 3 && loss >= .21 && bias.length() > weight * 6)) return
    return bias.divideScalar(weight)
  }
}
