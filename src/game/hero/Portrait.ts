import * as THREE from 'three'
import type { HeroTextures } from './HeroTextures'

// D100 landmarks in pixels. Keep the existing 2.45 m rig and its head pivot.
const unit = 0.328 / 388
const eyeRow = 201,
  eyeHeight = -0.029
export const eyeOrigin = { x: 58 * unit, y: eyeHeight, z: 0.103 }
const smooth = THREE.MathUtils.smoothstep
const bell = (v: number, w: number) => Math.exp(-((v / w) ** 2))
const height = (row: number) => eyeHeight + (eyeRow - row) * unit

// Horizontal loops measured in front and profile. The back edge travels up
// under the mandible, giving the chin an overhang and leaving room for the neck.
// [row, half width, anterior depth without nose, posterior depth]
const sections = [
  [7, 0, 4, 4],
  [12, 39, 47, -50],
  [29, 76, 82, -93],
  [55, 104, 104, -133],
  [89, 123, 122, -163],
  [125, 132, 134, -184],
  [156, 134, 139, -190],
  [180, 132, 141, -188],
  [200, 129, 135, -185],
  [216, 127, 137, -181],
  [238, 126, 140, -173],
  [253, 123, 140, -165],
  [270, 119, 139, -155],
  [288, 115, 140, -136],
  [304, 112, 146, -121],
  [320, 108, 148, -95],
  [334, 102, 144, -43],
  [344, 96, 141, -19],
  [356, 82, 146, 11],
  [373, 59, 151, 53],
  [386, 39, 143, 82],
  [392, 21, 131, 103],
  [395, 0, 118, 118],
]

export function sculptFace() {
  const pos: number[] = [],
    uv: number[] = [],
    indices: number[] = []
  const atlas: number[] = [],
    profile: number[] = []
  const curves = [0, 1, 2, 3].map(k => new THREE.SplineCurve(sections.map((p, i) => new THREE.Vector2(i, p[k]))))
  const rows = 120,
    cols = 128
  const expressions = ['browDown', 'eyeSquint', 'mouthPress'].flatMap(action =>
    ['Left', 'Right'].map(side => {
      const attr = new THREE.BufferAttribute(new Float32Array((rows + 1) * (cols + 1) * 3), 3)
      attr.name = action + side
      return attr
    }),
  )
  for (let j = 0; j <= rows; j++) {
    const [row, width, nosePlane, rear] = curves.map(curve => curve.getPoint(j / rows).y)
    for (let i = 0; i <= cols; i++) {
      const t = ((i / cols) * 2 - 1) * Math.PI
      const x = width * Math.sin(t),
        a = Math.abs(x),
        front = Math.cos(t)
      const upper = 1 - smooth(row, 323, 394)
      const mask = smooth(row, 62, 165) * upper
      const zBase = (nosePlane + rear + (nosePlane - rear) * front) / 2
      const plane = nosePlane - 0.0027 * x * x
      const lump = (cx: number, cy: number, w: number, h: number) => bell(a - cx, w) * bell(row - cy, h)
      const brow = 193 - 0.235 * a
      const eyes =
        -13 * lump(57, 202, 35, 19) +
        10 * lump(52, brow, 51, 13) -
        4 * lump(11, 177, 3.8, 20) +
        4 * lump(0, 177, 7, 23) +
        4 * lump(59, 216, 32, 5)
      const nose =
        24 * lump(0, 237, 14, 46) +
        25 * lump(0, 264, 16, 14) +
        15 * lump(20, 269, 10, 10) -
        8 * lump(17, 275, 6, 4) +
        2.3 * lump(7, 294, 4, 13) -
        1.8 * lump(0, 295, 4, 12)
      const cheek =
        8 * lump(82, 240, 34, 25) - 6 * lump(83, 282, 32, 36) - 3 * lump(32 + 0.55 * (row - 275), 298, 5, 21)
      const lips =
        7 * lump(12, 314, 26, 6) +
        6 * lump(0, 326, 31, 6) -
        4 * lump(0, 320, 41, 2.4) -
        4 * lump(45, 323, 7, 6) +
        5 * lump(0, 369, 32, 17) -
        3 * lump(0, 339, 26, 7) -
        1.6 * lump(0, 370, 6, 9)
      const z =
        THREE.MathUtils.lerp(zBase, plane, smooth(front, 0.25, 0.91) * mask) +
        smooth(front, 0.17, 0.76) * (eyes + nose + cheek + lips)
      const vertex = j * (cols + 1) + i
      const side = x < 0 ? 1 : 0
      if (front > 0.2 && row > 117 && row < 355) {
        const frown = lump(33, brow, 42, 18) * unit
        const tighten = lump(59, 216, 32, 12) * unit
        const press = lump(17, 320, 36, 13) * unit
        expressions[side].setXYZ(vertex, -Math.sign(x) * 2 * frown, -6 * frown, 3 * frown)
        expressions[side + 2].setXYZ(vertex, 0, 4 * tighten, 2 * tighten)
        expressions[side + 4].setXYZ(vertex, -Math.sign(x) * press, (row - 320) * press * 0.35, -4 * press)
      }
      // Zero is relaxed. At the reference weights the landmarks coincide
      // with the measured frown, narrowed sockets and compressed lips.
      const relaxed = (axis: number) =>
        0.7 * expressions[side].getComponent(vertex, axis) +
        0.25 * expressions[side + 2].getComponent(vertex, axis) +
        0.4 * expressions[side + 4].getComponent(vertex, axis)
      pos.push(x * unit - relaxed(0), height(row) - relaxed(1), z * unit - relaxed(2))
      uv.push(i / cols, 1 - row / 395)
      // Blend before reaching either silhouette. The side projection avoids
      // stretching the temple, and the ears are separate contoured surfaces.
      atlas.push((268 + x) / 1536, 1 - row / 1024, smooth(front, 0.28, 0.66))
      profile.push(
        (1250 - z) / 1536,
        1 - row / 1024,
        smooth(row, 10, 52) *
          (1 - smooth(row, 384, 395)) *
          smooth(front, -0.88, -0.36) *
          (1 - smooth(row, 238, 319) * (1 - smooth(front, -0.7, 0.1))),
      )
      if (j < rows && i < cols) {
        const k = j * (cols + 1) + i,
          l = k + cols + 1
        indices.push(k, l, k + 1, k + 1, l, l + 1)
      }
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geo.setAttribute('portrait', new THREE.Float32BufferAttribute(atlas, 3))
  geo.setAttribute('profile', new THREE.Float32BufferAttribute(profile, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  geo.morphTargetsRelative = true
  geo.morphAttributes.position = expressions
  // At the nape, match the normals of the neck even while the two joints
  // turn independently. Retain the hard plane along the jaw in front.
  const n = geo.attributes.normal,
    p = geo.attributes.position
  const blend = new THREE.Vector3(),
    radial = new THREE.Vector3()
  for (let i = 0; i < p.count; i++) {
    const weight = (1 - smooth(p.getY(i), -0.11, -0.055)) * (1 - smooth(p.getZ(i), -0.081, -0.022))
    if (weight === 0) continue
    radial.set(p.getX(i), 0, p.getZ(i) + 0.026).normalize()
    blend.fromBufferAttribute(n, i).lerp(radial, weight).normalize()
    n.setXYZ(i, blend.x, blend.y, blend.z)
  }
  return geo
}

export function sculptNeck(chest: THREE.Mesh, joint: THREE.Mesh, head: THREE.Mesh, skin: THREE.Material) {
  const curve = new THREE.SplineCurve(
    [
      [0, -0.101],
      [0.152, -0.081],
      [0.143, -0.056],
      [0.123, -0.01],
      [0.092, 0.042],
      [0.082, 0.082],
      [0.078, 0.119],
      [0.055, 0.155],
      [0, 0.185],
    ].map(([r, y]) => new THREE.Vector2(r, y)),
  )
  const neck = new THREE.LatheGeometry(curve.getPoints(56), 64, Math.PI)
  const weights: number[] = [],
    indices: number[] = []
  const p = neck.getAttribute('position')
  const atlas = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3)
  const profile = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3)
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i),
      x = p.getX(i),
      z = p.getZ(i)
    // Anchor the collar to the chest and tuck the upper rings under the jaw.
    const collar = 1 - smooth(y, -0.065, 0.024)
    const skull = smooth(y, 0.004, 0.119)
    weights.push(collar, 1 - collar - skull, skull, 0)
    indices.push(0, 1, 2, 0)
    const facing = z / Math.max(0.001, Math.hypot(x, z))
    const row = THREE.MathUtils.clamp(481 - y * 1240, 316, 546)
    const visibility = 0.58 * smooth(facing, -0.85, -0.37) * (1 - smooth(y, 0.063, 0.151))
    atlas.setXYZ(i, (268 + 910 * x) / 1536, 1 - Math.max(401, row) / 1024, smooth(facing, 0.23, 0.74))
    profile.setXYZ(i, (1274 - z * 820) / 1536, 1 - row / 1024, visibility)
    const tendon = bell(Math.abs(x) - (0.027 + y * 0.49), 0.015) * bell(y - 0.045, 0.122)
    p.setZ(
      i,
      z * (0.66 + 0.29 * smooth(y, -0.036, 0.078)) -
        0.008 -
        0.021 * smooth(y, 0, 0.14) +
        smooth(z, 0, 0.05) *
          (0.013 * tendon +
            0.012 * bell(x, 0.021) * bell(y - 0.063, 0.026) -
            0.006 * bell(x, 0.028) * bell(y + 0.012, 0.02)),
    )
  }
  neck.setAttribute('portrait', atlas)
  neck.setAttribute('profile', profile)
  neck.computeVertexNormals()
  neck.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4))
  neck.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4))
  const bones = [chest, joint, head].map(parent => {
    const bone = new THREE.Bone()
    parent.add(bone)
    return bone
  })
  // Inverse bind translations measured from the neck centre in the standing rig.
  const inverses = [0.285, 0, -0.24].map(y => new THREE.Matrix4().makeTranslation(0, y, 0))
  const mesh = new THREE.SkinnedMesh(neck, skin)
  mesh.bind(new THREE.Skeleton(bones, inverses), new THREE.Matrix4())
  mesh.frustumCulled = false
  mesh.castShadow = mesh.receiveShadow = true
  joint.add(mesh)
  return mesh
}

// A rolled helix surrounds a recessed concha. The ear flares slightly forward
// and is textured from the profile instead of the narrow frontal silhouette.
export function earGeometry(sign: number) {
  const pos: number[] = [],
    uv: number[] = [],
    indices: number[] = []
  const loops = [
    [0, 0],
    [0.22, -5],
    [0.4, 1],
    [0.55, 9],
    [0.67, 4],
    [0.81, 10],
    [0.93, 11],
    [1, 4],
    [0.95, -5],
    [0.7, -17],
    [0, -25],
  ]
  for (const [j, [r, d]] of loops.entries()) {
    for (let i = 0; i <= 36; i++) {
      const t = (Math.PI * i) / 18,
        h = r * Math.sin(t)
      const z = 34 * r * Math.cos(t) * (1 + 0.19 * h) - 11 * h
      const row = 226 - 51 * h
      pos.push(sign * (132 + d - 0.32 * z) * unit, height(row), (-57 + z) * unit)
      uv.push((1319 - z) / 1536, 1 - row / 1024)
      if (j && i) {
        const k = j * 37 + i
        indices.push(k - 38, k - 37, k, k - 38, k, k - 1)
      }
    }
  }
  if (sign < 0) indices.reverse()
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

export function bindPortrait(skin: THREE.MeshPhysicalMaterial, textures: HeroTextures) {
  const ready = { value: 0 }
  skin.onBeforeCompile = shader => {
    shader.uniforms.portraitSheet = { value: textures.portrait }
    shader.uniforms.portraitReady = ready
    const varying = 'varying vec3 vPortrait, vProfile;\n'
    shader.vertexShader =
      varying +
      'attribute vec3 portrait, profile;\n' +
      shader.vertexShader.replace(
        '#include <uv_vertex>',
        '#include <uv_vertex>\n vPortrait = portrait; vProfile = profile;',
      )
    shader.fragmentShader =
      varying +
      'uniform sampler2D portraitSheet; uniform float portraitReady;\n' +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `
        #include <map_fragment>
        if (vProfile.z * portraitReady > .0) {
          vec3 front = texture2D(portraitSheet, vPortrait.xy).rgb;
          vec3 side = texture2D(portraitSheet, vProfile.xy).rgb;
          vec3 pigment = mix(side, front, vPortrait.z);
          diffuseColor.rgb = mix(diffuseColor.rgb, pow(pigment,vec3(.84)), vProfile.z);
        }
      `,
      )
  }
  skin.customProgramCacheKey = () => 'portrait-d100'
  return () => {
    ready.value = textures.portrait.image instanceof HTMLImageElement ? 1 : 0
    return ready.value > 0
  }
}
