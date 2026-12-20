import * as THREE from 'three'

export const CIVIC_SUPPORT_LENGTH = 58.5

// Convex templates in the intact mesh's unit coordinates. Reuse each profile
// around the building so the worker only constructs its hull once.
function ring(points: THREE.Vector3[]) {
  const geometry = new THREE.BufferGeometry().setFromPoints(points)
  return Array.from({ length: 12 }, (_, i) => ({
    geometry,
    matrix: new THREE.Matrix4().makeRotationY((i * Math.PI) / 6),
  }))
}

function arc(radius: number, y: number, steps: number) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = (i * Math.PI) / (6 * steps)
    return new THREE.Vector3(radius * Math.sin(angle), y, radius * Math.cos(angle))
  })
}

// Each sector follows the intact twelve-sided cylinder, including its center.
export function fountainSectors(count: 4 | 12) {
  const angle = (2 * Math.PI) / count
  const geometry = new THREE.CylinderGeometry(1, 1, 1, 12 / count, 1, false, 0, angle)
  return Array.from({ length: count }, (_, i) => ({
    geometry,
    matrix: new THREE.Matrix4().makeRotationY(i * angle),
  }))
}

export function civicShell() {
  const drum = ring([-0.5, 0.5].flatMap(y => [...arc(1, y, 1), ...arc(0.71, y, 1)]))
  const rim = ring([-0.5, 0.5].flatMap(y => [...arc(1, y, 1), ...arc(0.64, y, 1)]))
  const dome = []
  // Follow the same 24 meridians and 12 latitude intervals as the visible
  // hemisphere. Shared radial edges transfer load between adjacent courses.
  for (let base = 0; base < 12; base += 3) {
    const points = []
    for (let j = base; j <= base + 3; j++) {
      const t = (j * Math.PI) / 24
      points.push(...arc(Math.cos(t), Math.sin(t), 2))
      if (j === base || j === base + 3) points.push(...arc(0.95 * Math.cos(t), 0.95 * Math.sin(t), 2))
    }
    dome.push(...ring(points))
  }
  return { drum, rim, dome }
}
