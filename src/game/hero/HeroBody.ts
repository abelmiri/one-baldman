import { armScale, armX, armY, legY, torsoY } from './Proportions'
import * as THREE from 'three'

type Rig = ReadonlyMap<string, { mesh: THREE.Mesh }>
// Cross sections from crown of shoulder to cuff, waist to calf, collar to
// crotch. Sheet coordinates are pixels. Bind pose dimensions are metres.
// [row, centre on sheet, half-width on sheet, height, lateral offset, radius, depth]
type Ring = [number, number, number, number, number, number, number]
const torso: Ring[] = [
  [165,410,58,2.025,0,.115,.111], [183,410,87,1.97,0,.255,.151],
  [206,410,102,1.906,0,.304,.177], [243,410,113,1.80,0,.328,.179],
  [272,410,108,1.72,0,.312,.172], [289,410,103,1.672,0,.301,.157],
  [324,410,99,1.572,0,.272,.155], [364,410,82,1.459,0,.228,.146],
  [397,410,78,1.365,0,.216,.142], [432,410,86,1.264,0,.239,.149],
  [462,410,88,1.181,0,.253,.159], [499,410,94,1.077,0,.261,.161],
  [533,410,57,.992,0,.16,.135], [550,410,12,.94,0,.044,.075], [553,410,1,.933,0,.002,.003],
]
const arm: Ring[] = [
  [174,278,2,2.044,.368,.004,.004], [180,275,23,2.029,.373,.067,.068],
  [199,270,39,1.976,.385,.116,.112], [231,264,43,1.899,.406,.135,.145],
  [247,260,39,1.843,.426,.129,.135], [267,250,41,1.784,.451,.132,.134],
  [304,238,41,1.665,.495,.133,.137], [331,229,37,1.566,.533,.115,.115],
  [356,218,32,1.472,.567,.092,.094], [368,214,34,1.432,.576,.096,.095],
  [399,201,37,1.345,.591,.11,.109], [432,194,32,1.263,.604,.102,.093],
  [478,181,24,1.136,.619,.073,.071], [500,178,20,1.078,.625,.061,.061],
  [510,178,20,1.05,.626,.063,.065], [515,178,17,1.037,.626,.054,.054],
]
const leg: Ring[] = [
  [465,340,29,1.187,.141,.078,.10], [505,337,43,1.075,.154,.13,.143],
  [548,338,50,.967,.165,.155,.16], [586,333,48,.869,.179,.154,.156],
  [637,328,40,.728,.196,.12,.128], [666,326,33,.649,.202,.101,.109],
  [685,322,35,.6,.205,.107,.116], [709,318,32,.549,.208,.098,.096],
  [744,314,35,.473,.211,.105,.099], [771,312,34,.415,.213,.096,.095],
]
const smooth = THREE.MathUtils.smoothstep
const hump = (distance: number, width: number) => Math.exp(-((distance / width) ** 2))

/** One shared skin, bound directly to the Rapier pose. Flexion never opens
 * a seam at the elbow, ribs, waist or knee, even in a dynamic fall. */
export function buildBody(parts: Rig, material: THREE.MeshPhysicalMaterial) {
  const bones: THREE.Bone[] = [], inverses: THREE.Matrix4[] = []
  function joint(id: string, x: number, y: number, roll = 0) {
    const bone = new THREE.Bone()
    bone.name = id + '-skin'
    parts.get(id)!.mesh.add(bone)
    inverses.push(new THREE.Matrix4().makeRotationZ(roll).setPosition(x, y, 0).invert())
    return bones.push(bone) - 1
  }
  const chest = joint('chest', 0, 1.77), abs = joint('abdomen', 0, torsoY(1.43)), hips = joint('pelvis', 0, torsoY(1.13))
  const positions: number[] = [], indices: number[] = [], uv: number[] = [], panels: number[] = []
  const joints: number[] = [], weights: number[] = [], tailoring: number[] = [], anatomy: number[] = []
  const segments = 48
  function section(rings: Ring[], sign: number, panel: number, upper: number, middle: number, lower: number) {
    const body = rings === torso, sleeve = rings === arm
    const base = positions.length / 3, rows = body ? 90 : 72
    const curves = Array.from({ length: 7 }, (_, i) =>
      new THREE.SplineCurve(rings.map((r, j) => new THREE.Vector2(j, r[i]))))
    for (let j = 0; j <= rows; j++) {
      const t = j / rows
      const [row, center, width, y, offset, radius, depth] = curves.map(curve => curve.getPoint(t).y)
      const w1 = body ? smooth(y, 1.48, 1.68) : sleeve ? smooth(y, 1.76, 1.94) : smooth(y, 1, 1.175)
      const w3 = body ? 1 - smooth(y, 1.20, 1.4) : sleeve ? 1 - smooth(y, 1.36, 1.55) : 1 - smooth(y, .516, .69)
      const height = (row - rings[0][0]) / (rings[rings.length - 1][0] - rings[0][0])
      for (let i = 0; i <= segments; i++) {
        const u = i / segments, theta = Math.PI * (u * 2 - 1)
        const side = Math.sin(theta), front = Math.cos(theta), lateral = side * sign
        const reach = Math.max(.001, radius), x = side * reach
        let z = front * Math.max(.001, depth), bulge = 0, vein = 0
        if (body) {
          const ax = Math.abs(x), pectoral = hump(ax - .136, .131) * hump(y - 1.774, .09)
          const ridge = hump(ax - .071, .06) * hump(y - 1.48, .191)
          z += Math.max(0, front) * (.048 * pectoral - .012 * hump(y - 1.663, .018)
            + .024 * ridge * (.7 + .30 * Math.cos(61 * (y - 1.48)))
            - .012 * hump(x, .014) * hump(y - 1.55, .28)
            + .013 * hump(ax - .174, .042) * hump(y - 1.467, .142))
          z -= Math.max(0, -front) * (.019 * hump(ax - .112, .078) - .018 * hump(x, .018))
          // Trapezius, scapular ridge and the split of the gluteal muscles.
          z -= Math.max(0, -front) * (.023 * hump(ax-.14,.088) * hump(y-1.752,.155)
            + .037 * hump(ax-.114,.082) * hump(y-1.074,.095))
          bulge = .006 * Math.cos(125 * (y - ax * .5)) * hump(y - 1.095, .081)
        } else if (sleeve) {
          // Biceps, brachioradialis and triceps have different insertion points.
          z += .023 * Math.max(0, front) * hump(y - 1.65, .103)
            - .017 * Math.max(0, -front) * hump(y - 1.72, .127)
          bulge = .012 * hump(lateral - .39, .38) * hump(y - 1.327, .116)
            + .003 * Math.cos(row * .65 + side * 2) * hump(row - 358, 17)
          bulge += .009 * hump(lateral + .5,.39) * hump(y-1.627,.112)
            + .008 * hump(lateral-.72,.27) * hump(y-1.893,.08)
            - .005 * hump(lateral-.08,.21) * hump(y-1.265,.135)
          const branch = lateral - (.24 + .18 * Math.sin(row * .051) + .065 * Math.sin(row * .113))
          vein = Math.max(hump(branch, .064) * hump(row - 331, 84),
            hump(lateral + .31 - .008 * (row - 404), .045) * hump(row - 418, 62),
            hump(branch - .016 * (row - 389), .042) * hump(row - 406, 31))
          vein *= smooth(front, -.35, .63)
          vein += .68 * hump(lateral-.46-.14*Math.sin(row*.064),.058)
            * smooth(-front,.05,.6) * hump(row-371,84)
          bulge += .0028 * vein
        } else {
          bulge = .015 * hump(lateral + .57, .32) * hump(y - .73, .084)
            + .0045 * Math.cos(row * .54 + 2 * front) * (hump(row - 662, 14) + hump(row - 718, 15))
          bulge += .009 * hump(lateral-.72,.21) * hump(y-.885,.126)
            + .004*Math.cos(row*.77)*hump(y-.535,.024)
          z += Math.max(0, front) * (.019 * hump(y - .883, .15) + .022 * hump(y - .604, .042))
        }
        const neckline = body ? .03 * Math.max(0,front)**2 * smooth(y,1.94,2.025) : 0
        const sleeveBlend = sleeve ? 1 - smooth(y, 1.79, 1.99) : 0
        const girth = sleeve ? .92 + (armScale - .92) * sleeveBlend : body ? 1 : .96
        const centerX = THREE.MathUtils.lerp(offset, armX(offset), sleeveBlend)
        const heightY = body ? torsoY(y) : sleeve ? THREE.MathUtils.lerp(y, armY(y), sleeveBlend) : legY(y)
        positions.push(sign * centerX + (x + side * bulge) * girth, heightY - neckline, (z + front * bulge) * girth)
        uv.push(u * (body ? 2 : 1), height * 1.35)
        panels.push((panel % 3 + .01 + .98 * u) / 3, (Math.floor(panel / 3) + .01 + .98 * height) / 2)
        // The reference is sampled in bind space. Suppress edge spill, badges
        // and hardware, which are separate solid meshes with their own lighting.
        const px = center + (body ? side : -lateral) * width * .91
        const exposed = sleeve ? smooth(row, 186, 212) : body ? smooth(row, 187, 211) : 1
        tailoring.push(px / 1536, 1 - row / 1024, smooth(front, .09, .66) * exposed)
        const back = front < 0
        const skinX = back ? 1125 - (410 - center) - lateral * width * .77 : center - lateral * width * .79
        anatomy.push(skinX / 1536, 1 - Math.max(222, Math.min(484, row)) / 1024,
          sleeve ? smooth(Math.abs(front), .2, .65) * smooth(row, 207, 240) : 0, vein)
        joints.push(upper, middle, lower, 0)
        weights.push(w1, 1 - w1 - w3, w3, 0)
        if (i < segments && j < rows) {
          const a = base + j * (segments + 1) + i, b = a + segments + 1
          indices.push(a, b, a + 1, b, b + 1, a + 1)
        }
      }
    }
  }
  section(torso, 0, 0, chest, abs, hips)
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? 'right' : 'left'
    section(arm, sign, sign < 0 ? 1 : 2,
      joint(side + 'Shoulder', sign * .385, 1.91),
      joint(side + 'UpperArm', sign * armX(.512), armY(1.647), -sign * .25),
      joint(side + 'Forearm', sign * armX(.603), armY(1.244), -sign * .247))
    section(leg, sign, sign < 0 ? 3 : 4, hips,
      joint(side + 'Thigh', sign * .184, legY(.828)), joint(side + 'Shin', sign * .212, legY(.375)))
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
