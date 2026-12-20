import { armScale, armX, armY, legY, torsoY } from './Proportions'
import * as THREE from 'three'

type Rig = ReadonlyMap<string, { mesh: THREE.Mesh }>
// Cross sections from crown of shoulder to cuff, waist to calf, collar to
// crotch. Sheet coordinates are pixels. Bind pose dimensions are metres.
// [row, centre on sheet, half-width on sheet, height, lateral offset, radius, depth]
type Ring = [number, number, number, number, number, number, number]
const torso: Ring[] = [
  [165, 410, 58, 2.025, 0, 0.115, 0.111],
  [183, 410, 87, 1.985, 0, 0.275, 0.151],
  [206, 410, 102, 1.906, 0, 0.318, 0.177],
  [243, 410, 113, 1.8, 0, 0.328, 0.179],
  [272, 410, 108, 1.72, 0, 0.312, 0.172],
  [289, 410, 103, 1.672, 0, 0.301, 0.157],
  [324, 410, 99, 1.572, 0, 0.272, 0.155],
  [364, 410, 82, 1.459, 0, 0.228, 0.146],
  [397, 410, 78, 1.365, 0, 0.216, 0.142],
  [432, 410, 86, 1.264, 0, 0.239, 0.149],
  [462, 410, 88, 1.181, 0, 0.253, 0.159],
  [499, 410, 94, 1.077, 0, 0.261, 0.161],
  [533, 410, 57, 0.992, 0, 0.16, 0.135],
  [550, 410, 12, 0.94, 0, 0.044, 0.075],
  [553, 410, 1, 0.933, 0, 0.002, 0.003],
]
const arm: Ring[] = [
  [174, 278, 2, 2.044, 0.368, 0.004, 0.004],
  [180, 275, 23, 2.029, 0.373, 0.067, 0.068],
  [199, 270, 39, 1.976, 0.385, 0.116, 0.112],
  [231, 264, 43, 1.899, 0.406, 0.135, 0.145],
  [247, 260, 39, 1.843, 0.426, 0.129, 0.135],
  [267, 250, 41, 1.784, 0.451, 0.132, 0.134],
  [304, 238, 41, 1.665, 0.495, 0.133, 0.137],
  [331, 229, 37, 1.566, 0.533, 0.115, 0.115],
  [356, 218, 32, 1.472, 0.567, 0.092, 0.094],
  [368, 214, 34, 1.432, 0.576, 0.096, 0.095],
  [399, 201, 37, 1.345, 0.591, 0.11, 0.109],
  [432, 194, 32, 1.263, 0.604, 0.102, 0.093],
  [478, 181, 24, 1.136, 0.619, 0.073, 0.071],
  [500, 178, 20, 1.078, 0.625, 0.061, 0.061],
  [510, 178, 20, 1.05, 0.626, 0.063, 0.065],
  [515, 178, 17, 1.037, 0.626, 0.054, 0.054],
]
const leg: Ring[] = [
  [465, 340, 29, 1.187, 0.141, 0.078, 0.1],
  [505, 337, 43, 1.075, 0.154, 0.13, 0.143],
  [548, 338, 50, 0.967, 0.165, 0.155, 0.16],
  [586, 333, 48, 0.869, 0.179, 0.154, 0.156],
  [637, 328, 40, 0.728, 0.196, 0.12, 0.128],
  [666, 326, 33, 0.649, 0.202, 0.101, 0.109],
  [685, 322, 35, 0.6, 0.205, 0.107, 0.116],
  [709, 318, 32, 0.549, 0.208, 0.098, 0.096],
  [744, 314, 35, 0.473, 0.211, 0.105, 0.099],
  [771, 312, 34, 0.415, 0.213, 0.096, 0.095],
]
const smooth = THREE.MathUtils.smoothstep
const hump = (distance: number, width: number) => Math.exp(-((distance / width) ** 2))

/** One shared skin, bound directly to the Rapier pose. Flexion never opens
 * a seam at the elbow, ribs, waist or knee, even in a dynamic fall. */
export function buildBody(parts: Rig, material: THREE.MeshPhysicalMaterial) {
  const bones: THREE.Bone[] = [],
    inverses: THREE.Matrix4[] = []
  function joint(id: string, x: number, y: number, roll = 0) {
    const bone = new THREE.Bone()
    bone.name = id + '-skin'
    parts.get(id)!.mesh.add(bone)
    inverses.push(new THREE.Matrix4().makeRotationZ(roll).setPosition(x, y, 0).invert())
    return bones.push(bone) - 1
  }
  const chest = joint('chest', 0, 1.77),
    abs = joint('abdomen', 0, torsoY(1.43)),
    hips = joint('pelvis', 0, torsoY(1.13))
  const positions: number[] = [],
    indices: number[] = [],
    uv: number[] = [],
    panels: number[] = []
  const joints: number[] = [],
    weights: number[] = [],
    tailoring: number[] = [],
    anatomy: number[] = []
  const segments = 48
  function section(rings: Ring[], sign: number, panel: number, upper: number, middle: number, lower: number) {
    const body = rings === torso,
      sleeve = rings === arm
    const base = positions.length / 3,
      rows = body ? 90 : 72
    const curves = Array.from(
      { length: 7 },
      (_, i) => new THREE.SplineCurve(rings.map((r, j) => new THREE.Vector2(j, r[i]))),
    )
    for (let j = 0; j <= rows; j++) {
      const t = j / rows
      const [row, center, width, y, offset, radius, depth] = curves.map(curve => curve.getPoint(t).y)
      const w1 = body ? smooth(y, 1.48, 1.68) : sleeve ? smooth(y, 1.76, 1.94) : smooth(y, 1, 1.175)
      const w3 = body ? 1 - smooth(y, 1.2, 1.4) : sleeve ? 1 - smooth(y, 1.36, 1.55) : 1 - smooth(y, 0.516, 0.69)
      const height = (row - rings[0][0]) / (rings[rings.length - 1][0] - rings[0][0])
      for (let i = 0; i <= segments; i++) {
        const u = i / segments,
          theta = Math.PI * (u * 2 - 1)
        const side = Math.sin(theta),
          front = Math.cos(theta),
          lateral = side * sign
        const reach = Math.max(0.001, radius),
          x = side * reach
        let z = front * Math.max(0.001, depth),
          bulge = 0,
          vein = 0
        if (body) {
          const ax = Math.abs(x),
            pectoral = hump(ax - 0.136, 0.131) * hump(y - 1.774, 0.09)
          const ridge = hump(ax - 0.071, 0.06) * hump(y - 1.48, 0.191)
          z +=
            Math.max(0, front) *
            (0.041 * pectoral +
              0.012 * hump(y - 1.927 - ax * 0.14, 0.018) * hump(ax - 0.128, 0.1) -
              0.012 * hump(y - 1.663, 0.018) +
              0.019 * ridge * (0.7 + 0.3 * Math.cos(61 * (y - 1.48))) -
              0.012 * hump(x, 0.014) * hump(y - 1.55, 0.28) +
              0.013 * hump(ax - 0.174, 0.042) * hump(y - 1.467, 0.142))
          z -= Math.max(0, -front) * (0.019 * hump(ax - 0.112, 0.078) - 0.018 * hump(x, 0.018))
          // Trapezius, scapular ridge and the split of the gluteal muscles.
          z -=
            Math.max(0, -front) *
            (0.023 * hump(ax - 0.14, 0.088) * hump(y - 1.752, 0.155) +
              0.037 * hump(ax - 0.114, 0.082) * hump(y - 1.074, 0.095))
          bulge = 0.006 * Math.cos(125 * (y - ax * 0.5)) * hump(y - 1.095, 0.081)
        } else if (sleeve) {
          // Biceps, brachioradialis and triceps have different insertion points.
          z += 0.023 * Math.max(0, front) * hump(y - 1.65, 0.103) - 0.017 * Math.max(0, -front) * hump(y - 1.72, 0.127)
          bulge =
            0.008 * hump(lateral - 0.39, 0.38) * hump(y - 1.327, 0.116) +
            0.004 * Math.cos(row * 0.56 + lateral * 3) * hump(row - 358, 17) +
            0.0025 * Math.cos(row * 0.59 - lateral * 4) * hump(row - 481, 20)
          bulge +=
            0.009 * hump(lateral + 0.5, 0.39) * hump(y - 1.627, 0.112) +
            0.008 * hump(lateral - 0.72, 0.27) * hump(y - 1.893, 0.08) -
            0.005 * hump(lateral - 0.08, 0.21) * hump(y - 1.265, 0.135)
          const branch = lateral - (0.24 + 0.18 * Math.sin(row * 0.051) + 0.065 * Math.sin(row * 0.113))
          vein = Math.max(
            hump(branch, 0.064) * hump(row - 331, 84),
            hump(lateral + 0.31 - 0.008 * (row - 404), 0.045) * hump(row - 418, 62),
            hump(branch - 0.016 * (row - 389), 0.042) * hump(row - 406, 31),
          )
          vein *= smooth(front, -0.35, 0.63)
          vein +=
            0.68 *
            hump(lateral - 0.46 - 0.14 * Math.sin(row * 0.064), 0.058) *
            smooth(-front, 0.05, 0.6) *
            hump(row - 371, 84)
          bulge += 0.0028 * vein
        } else {
          bulge =
            0.015 * hump(lateral + 0.57, 0.32) * hump(y - 0.73, 0.084) +
            0.0045 * Math.cos(row * 0.54 + 2 * front) * (hump(row - 662, 14) + hump(row - 718, 15))
          bulge +=
            0.009 * hump(lateral - 0.72, 0.21) * hump(y - 0.885, 0.126) +
            0.004 * Math.cos(row * 0.77) * hump(y - 0.535, 0.024)
          z += Math.max(0, front) * (0.019 * hump(y - 0.883, 0.15) + 0.022 * hump(y - 0.604, 0.042))
        }
        const neckline = body ? 0.03 * Math.max(0, front) ** 2 * smooth(y, 1.94, 2.025) : 0
        const sleeveBlend = sleeve ? 1 - smooth(y, 1.79, 1.99) : 0
        const girth = sleeve ? 0.92 + (armScale - 0.92) * sleeveBlend - 0.065 * hump(y - 1.658, 0.123) : body ? 1 : 0.96
        const centerX = THREE.MathUtils.lerp(offset, armX(offset), sleeveBlend)
        const heightY = body ? torsoY(y) : sleeve ? THREE.MathUtils.lerp(y, armY(y), sleeveBlend) : legY(y)
        positions.push(sign * centerX + (x + side * bulge) * girth, heightY - neckline, (z + front * bulge) * girth)
        uv.push(u * (body ? 2 : 1), height * 1.35)
        panels.push(((panel % 3) + 0.01 + 0.98 * u) / 3, (Math.floor(panel / 3) + 0.01 + 0.98 * height) / 2)
        // The reference is sampled in bind space. Suppress edge spill, badges
        // and hardware, which are separate solid meshes with their own lighting.
        const px = center + (body ? side : -lateral) * width * 0.91
        const exposed = sleeve ? smooth(row, 186, 212) : body ? smooth(row, 187, 211) : 1
        tailoring.push(px / 1536, 1 - row / 1024, smooth(front, 0.09, 0.66) * exposed)
        const back = front < 0
        const skinX = back ? 1125 - (410 - center) - lateral * width * 0.77 : center - lateral * width * 0.79
        anatomy.push(
          skinX / 1536,
          1 - Math.max(222, Math.min(484, row)) / 1024,
          sleeve ? smooth(Math.abs(front), 0.2, 0.65) * smooth(row, 207, 240) : 0,
          vein,
        )
        joints.push(upper, middle, lower, 0)
        weights.push(w1, 1 - w1 - w3, w3, 0)
        if (i < segments && j < rows) {
          const a = base + j * (segments + 1) + i,
            b = a + segments + 1
          indices.push(a, b, a + 1, b, b + 1, a + 1)
        }
      }
    }
  }
  section(torso, 0, 0, chest, abs, hips)
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? 'right' : 'left'
    section(
      arm,
      sign,
      sign < 0 ? 1 : 2,
      joint(side + 'Shoulder', sign * 0.385, 1.91),
      joint(side + 'UpperArm', sign * armX(0.512), armY(1.647), -sign * 0.25),
      joint(side + 'Forearm', sign * armX(0.603), armY(1.244), -sign * 0.247),
    )
    section(
      leg,
      sign,
      sign < 0 ? 3 : 4,
      hips,
      joint(side + 'Thigh', sign * 0.184, legY(0.828)),
      joint(side + 'Shin', sign * 0.212, legY(0.375)),
    )
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geometry.setAttribute('panelUv', new THREE.Float32BufferAttribute(panels, 2))
  geometry.setAttribute('tailoring', new THREE.Float32BufferAttribute(tailoring, 3))
  geometry.setAttribute('anatomy', new THREE.Float32BufferAttribute(anatomy, 4))
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4))
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const skeleton = new THREE.Skeleton(bones, inverses)
  const skin = new THREE.SkinnedMesh(geometry, material)
  skin.bind(skeleton, new THREE.Matrix4())
  skin.castShadow = skin.receiveShadow = true
  skin.frustumCulled = false
  skin.name = 'hero-body'
  parts.get('chest')!.mesh.add(skin)
  return skin
}
