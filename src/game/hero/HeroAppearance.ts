import { WetClothing } from './WetClothing'
import { armScale, legScale } from './Proportions'
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { bootShape } from './BootShape'
import { bootLeather } from './BootLeather'
import { fitEyes } from './Eyes'
import { dressD100 } from './D100'
import { buildBody } from './HeroBody'
import { bindPortrait, sculptFace, sculptNeck, earGeometry } from './Portrait'
import { SuitWear } from './FabricWear'
import { acquireHeroTextures } from './HeroTextures'

type HeroPart = { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> }

// Costume pieces live under the physical limbs, so every detail follows both
// the animated joints and the dynamic ragdoll through the same rig.
export function addHeroAppearance(parts: ReadonlyMap<string, HeroPart>, invalidate = () => {}) {
  let refreshPortrait = () => {}
  const { textures, dispose } = acquireHeroTextures(() => {
    refreshPortrait()
    invalidate()
  })
  const material = (color: string, roughness = 0.6, metalness = 0.02) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness })
  const blue = new THREE.MeshPhysicalMaterial({
    color: '#355e9d',
    roughness: 0.91,
    metalness: 0,
    map: textures.suitColor,
    normalMap: textures.suitNormal,
    normalScale: new THREE.Vector2(0.69, 0.69),
    roughnessMap: textures.suitRoughness,
    sheen: 0.55,
    sheenColor: '#7798cb',
    sheenRoughness: 0.85,
  })
  const seam = material('#1b2c4a', 0.8)
  const red = new THREE.MeshPhysicalMaterial({
    color: '#9e382e',
    roughness: 0.65,
    map: textures.suitColor,
    normalMap: textures.suitNormal,
    normalScale: new THREE.Vector2(0.18, 0.18),
    roughnessMap: textures.suitRoughness,
    clearcoat: 0.13,
    clearcoatRoughness: 0.6,
  })
  const boots = bootLeather(red, textures)
  const redDark = material('#682621', 0.65)
  const capeRed = new THREE.MeshPhysicalMaterial({
    color: '#d52e3e',
    roughness: 0.88,
    sheen: 1,
    sheenColor: '#df5550',
    sheenRoughness: 0.78,
    side: THREE.DoubleSide,
  })
  const gold = material('#ffc452', 0.34, 0.39)
  const goldLight = material('#ffe19a', 0.28, 0.5)
  const skin = new THREE.MeshPhysicalMaterial({
    color: '#d1b3a5',
    roughness: 0.84,
    map: textures.skinColor,
    bumpMap: textures.skinDetail,
    bumpScale: 0.00085,
    roughnessMap: textures.skinDetail,
    clearcoat: 0.06,
    clearcoatRoughness: 0.7,
  })
  const skinShadow = skin.clone()
  skinShadow.color.set('#c99281')
  const eyebrow = material('#42251d', 0.64)
  const lip = material('#794234', 0.8)
  const sphere = new THREE.SphereGeometry(1, 20, 14)
  const add = (id: string, geometry: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, name = '') => {
    const mesh = new THREE.Mesh(geometry, mat)
    mesh.position.set(x, y, z)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    parts.get(id)!.mesh.add(mesh)
    return mesh
  }
  const ellipsoid = (
    id: string,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    name = '',
  ) => {
    const mesh = add(id, sphere, mat, x, y, z, name)
    mesh.scale.set(sx, sy, sz)
    return mesh
  }
  const line = (id: string, mat: THREE.Material, points: number[][], radius: number, name = '') => {
    const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)))
    return add(id, new THREE.TubeGeometry(curve, Math.max(12, points.length * 5), radius, 6, false), mat, 0, 0, 0, name)
  }
  const panel = (id: string, mat: THREE.Material, outline: number[][], z: number, name: string) => {
    const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)))
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: 0.009,
      bevelEnabled: true,
      bevelThickness: 0.002,
      bevelSize: 0.002,
      bevelSegments: 2,
    })
    if (id === 'chest') {
      // Wrap the insignia around the pectorals instead of leaving its tips
      // suspended in front of the shirt in a side view.
      const pos = geometry.getAttribute('position')
      for (let i = 0; i < pos.count; i++) {
        const ax = Math.abs(pos.getX(i)),
          y = pos.getY(i)
        const relief = 0.049 * Math.exp(-(((ax - 0.136) / 0.155) ** 2) - ((y + 0.004) / 0.1) ** 2)
        const face = 0.18 * Math.sqrt(Math.max(0, 1 - (ax / 0.338) ** 2))
        const backing = pos.getZ(i) < 0.003 ? 0.045 : 0
        pos.setZ(i, pos.getZ(i) + face + relief - 0.221 - backing)
      }
      geometry.computeVertexNormals()
    }
    return add(id, geometry, mat, 0, 0, z, name)
  }
  const replace = (id: string, geometry: THREE.BufferGeometry, mat: THREE.MeshStandardMaterial) => {
    const mesh = parts.get(id)!.mesh
    mesh.geometry.dispose()
    mesh.material.dispose()
    mesh.geometry = geometry
    mesh.material = mat
  }
  // These meshes also act as joint frames for clasps, hands and boots.
  // A single skinned garment spans all the frames in the torso and limbs.
  for (const [id, part] of parts) {
    if (/Shoulder|UpperArm|Forearm|Thigh|chest|abdomen|pelvis/.test(id)) {
      replace(id, new THREE.BufferGeometry(), blue)
    } else if (id.endsWith('Ankle')) {
      part.mesh.material.dispose()
      part.mesh.material = red
    }
  }
  const body = buildBody(parts, blue)
  let damaged: THREE.Group | undefined
  const wear = new SuitWear(blue, textures)
  replace('head', sculptFace(), skin)
  const head = parts.get('head')!.mesh
  head.updateMorphTargets()
  const expression = head.morphTargetInfluences!
  const updatePortrait = bindPortrait(skin, textures)
  const ear = skin.clone()
  ear.map = textures.portrait
  ear.color.set('#fff5ea')
  const turned = (profile: number[][], depth = 1, angle = 0) => {
    const curve = new THREE.SplineCurve(profile.map(([r, y]) => new THREE.Vector2(r, y)))
    const geometry = new THREE.LatheGeometry(curve.getPoints(48), 32, Math.PI)
    geometry.scale(1, 1, depth)
    geometry.rotateZ(angle)
    return geometry
  }
  replace('neck', new THREE.BufferGeometry(), skin)
  const sole = material('#49312c', 0.84)
  sole.vertexColors = true
  const welt = material('#af6944', 0.64)
  const nail = material('#d59675', 0.58)
  const cuffs: THREE.Object3D[] = []
  const capeTrim: THREE.Object3D[] = []
  const suitTrim: THREE.Object3D[] = []
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? 'right' : 'left'
    const piping = line(
      'abdomen',
      gold,
      [
        [sign * 0.207, 0.15, 0.06],
        [sign * 0.175, 0.08, 0.1],
        [sign * 0.172, -0.03, 0.1],
        [sign * 0.19, -0.16, 0.09],
      ],
      0.009,
      'gold-suit-piping',
    )
    piping.scale.y = 0.75
    add('head', earGeometry(sign), ear, 0, 0, 0, 'ear')
    const brow = new THREE.Shape(
      [
        [0.014, 0.042],
        [0.045, 0.04],
        [0.103, 0.054],
        [0.123, 0.052],
        [0.105, 0.065],
        [0.081, 0.065],
        [0.044, 0.053],
      ].map(([x, y]) => new THREE.Vector2(x * sign, y)),
    )
    const browGeometry = new THREE.ExtrudeGeometry(brow, { depth: 0.004, bevelEnabled: false })
    const browPos = browGeometry.getAttribute('position')
    for (let i = 0; i < browPos.count; i++) {
      const x = browPos.getX(i)
      browPos.setZ(i, browPos.getZ(i) + 0.174 - 1.19 * x * x)
    }
    browGeometry.computeVertexNormals()
    add('head', browGeometry, eyebrow, 0, 0, 0, 'eyebrow')

    // The local Y axis runs from the distal joint back toward the torso.
    const forearm = side + 'Forearm'
    const hand = side + 'Hand',
      shin = side + 'Shin',
      foot = side + 'Foot'
    const shaft = turned(
      [
        [0, -0.32],
        [0.079, -0.279],
        [0.076, -0.218],
        [0.084, -0.201],
        [0.078, -0.186],
        [0.083, -0.16],
        [0.086, -0.072],
        [0.115, 0.043],
        [0.122, 0.121],
        [0.117, 0.151],
        [0, 0.162],
      ],
      0.93,
      sign * 0.044,
    )
    boots.map(shaft, sign, false)
    replace(shin, shaft, boots.material)
    shaft.scale(1, legScale, 1)
    parts.get(hand)!.mesh.scale.setScalar(armScale)
    cuffs.push(
      line(
        forearm,
        gold,
        [
          [-sign * 0.076, 0.05, 0.077],
          [0, 0.015, 0.099],
          [sign * 0.085, 0.039, 0.056],
          [sign * 0.094, 0.049, -0.016],
        ],
        0.008,
        'gold-cuff-chevron',
      ),
    )
    const cuff = add(forearm, new THREE.TorusGeometry(0.065, 0.007, 6, 24), seam, sign * 0.072, -0.186, 0, 'wrist-hem')
    cuff.rotation.set(Math.PI / 2, sign * 0.37, 0)

    for (const trim of [cuff, cuffs[cuffs.length - 1]]) {
      trim.position.multiplyScalar(armScale)
      trim.scale.setScalar(armScale)
    }

    // The curled fingertips wrap under the palm, with the thumb across the index.
    replace(
      hand,
      turned(
        [
          [0, -0.082],
          [0.067, -0.055],
          [0.077, 0.006],
          [0.062, 0.066],
          [0.058, 0.128],
          [0, 0.146],
        ],
        0.83,
        sign * 0.25,
      ),
      skin,
    )
    for (let finger = 0; finger < 4; finger++) {
      const x = sign * (finger - 1.5) * 0.035
      const y = [0, -0.004, 0.001, 0.012][finger]
      const digit = add(hand, curledFinger(), skin, x, y, 0, 'finger-knuckle')
      digit.scale.setScalar([1, 1.035, 0.975, 0.86][finger])
      digit.rotation.z = -sign * (finger - 1.5) * 0.055
    }
    ellipsoid(hand, skin, -sign * 0.061, 0.003, 0.024, 0.031, 0.048, 0.036, 'thumb').rotation.z = -sign * 0.34
    ellipsoid(hand, skin, -sign * 0.047, -0.034, 0.057, 0.024, 0.038, 0.023, 'thumb-tip').rotation.z = sign * 0.7
    ellipsoid(hand, nail, -sign * 0.039, -0.042, 0.078, 0.013, 0.016, 0.003, 'thumbnail').rotation.z = sign * 0.7
    // Rolled boot opening, split leather shaft, raised instep and stacked heel.
    const top = add(shin, new THREE.TorusGeometry(0.114, 0.007, 8, 36), redDark, 0, 0.14, 0, 'boot-piping')
    top.rotation.x = Math.PI / 2
    line(
      shin,
      gold,
      [
        [sign * 0.085, 0.115, 0.076],
        [sign * 0.09, 0.158, 0.067],
        [sign * 0.115, 0.134, 0.03],
        [sign * 0.12, 0.111, 0.008],
      ],
      0.006,
      'boot-gold-edge',
    )
    line(
      shin,
      redDark,
      [
        [0, 0.14, 0.109],
        [0, 0.046, 0.108],
        [0, -0.09, 0.078],
        [0, -0.21, 0.077],
      ],
      0.003,
      'boot-seam',
    )
    const shoe = bootShape(sign)
    boots.map(shoe.upper, sign, true)
    replace(foot, shoe.upper, boots.material)
    add(foot, shoe.sole, sole, 0, 0, 0, 'boot-sole')
    add(foot, shoe.welt, welt, 0, 0, 0, 'boot-welt')
    line(
      foot,
      redDark,
      [
        [-0.1, -0.052, 0.085],
        [-0.098, -0.01, 0.087],
        [-0.077, 0.033, 0.096],
        [0, 0.054, 0.107],
        [0.077, 0.033, 0.096],
        [0.098, -0.01, 0.087],
        [0.1, -0.052, 0.085],
      ],
      0.0025,
      'toe-cap',
    )
    line(
      foot,
      redDark,
      [
        [0, 0.176, -0.09],
        [0, 0.131, -0.043],
        [0, 0.096, -0.004],
        [0, 0.071, 0.038],
        [0, 0.057, 0.085],
        [0, 0.054, 0.107],
      ],
      0.002,
      'vamp-stitch',
    )
    line(
      shin,
      redDark,
      [
        [0, -0.245, -0.067],
        [0, -0.085, -0.075],
        [0, 0.046, -0.108],
        [0, 0.14, -0.109],
      ],
      0.003,
      'heel-stitch',
    )
    for (const trim of parts.get(shin)!.mesh.children) {
      if (trim instanceof THREE.Mesh) {
        trim.position.y *= legScale
        trim.geometry.scale(1, legScale, 1)
      }
    }
    ellipsoid('chest', capeRed, sign * 0.267, 0.174, -0.024, 0.072, 0.049, 0.185, 'cape-shoulder-fold')
    for (let fold = 0; fold < 3; fold++) {
      // Gather the fabric into the clasp, then fan it over each shoulder.
      line(
        'chest',
        capeRed,
        [
          [sign * 0.258, 0.18 - fold * 0.009, 0.129],
          [sign * (0.3 + fold * 0.027), 0.225 - fold * 0.012, 0.052],
          [sign * (0.32 + fold * 0.041), 0.233 - fold * 0.019, -0.065],
          [sign * (0.275 + fold * 0.018), 0.174 - fold * 0.007, -0.16],
        ],
        0.014 - fold * 0.002,
        'cape-gathered-fold',
      )
    }
    const clasp = add(
      'chest',
      new THREE.CylinderGeometry(0.055, 0.052, 0.052, 32),
      gold,
      sign * 0.255,
      0.179,
      0.14,
      'cape-clasp',
    )
    clasp.rotation.x = Math.PI / 2
    ellipsoid('chest', gold, sign * 0.255, 0.179, 0.166, 0.042, 0.042, 0.021, 'clasp-inset')
    add(
      'chest',
      new THREE.TorusGeometry(0.048, 0.0035, 8, 32),
      goldLight,
      sign * 0.255,
      0.179,
      0.167,
      'clasp-raised-rim',
    )
    ellipsoid('chest', gold, sign * 0.273, 0.213, -0.199, 0.049, 0.043, 0.042, 'back-clasp')
    add('chest', new THREE.TorusGeometry(0.045, 0.004, 8, 32), goldLight, sign * 0.273, 0.213, -0.223, 'back-clasp-rim')
  }
  line(
    'chest',
    capeRed,
    [
      [-0.255, 0.18, 0.14],
      [-0.16, 0.175, 0.149],
      [0, 0.166, 0.171],
      [0.16, 0.175, 0.149],
      [0.255, 0.18, 0.14],
    ],
    0.018,
    'cape-draped-neckline',
  )
  // A fabric band joins the raised neck edge to the sewn back of the cape.
  const collarPositions: number[] = [],
    collarIndices: number[] = []
  for (let column = 0; column <= 24; column++) {
    const across = column / 12 - 1
    const x = across * 0.3
    const lowerZ = -0.065 - 0.16 * (1 - THREE.MathUtils.smoothstep(Math.abs(x) / 0.462, 0.58, 0.83))
    for (let row = 0; row <= 4; row++) {
      const t = row / 4
      collarPositions.push(
        x,
        THREE.MathUtils.lerp(0.18, 0.225 + 0.02 * (1 - across ** 2), t),
        THREE.MathUtils.lerp(lowerZ, -0.22 + 0.025 * across ** 2, t) - 0.008 * Math.sin(t * Math.PI),
      )
      if (column < 24 && row < 4) {
        const index = column * 5 + row
        collarIndices.push(index, index + 1, index + 5, index + 1, index + 6, index + 5)
      }
    }
  }
  const collar = new THREE.BufferGeometry()
  collar.setAttribute('position', new THREE.Float32BufferAttribute(collarPositions, 3))
  collar.setIndex(collarIndices)
  collar.computeVertexNormals()
  add('chest', collar, capeRed, 0, 0, 0, 'cape-back-collar')
  line(
    'chest',
    capeRed,
    [
      [-0.3, 0.225, -0.195],
      [-0.16, 0.239, -0.213],
      [0, 0.245, -0.22],
      [0.16, 0.239, -0.213],
      [0.3, 0.225, -0.195],
    ],
    0.008,
    'cape-collar-rolled-edge',
  )
  // Two short, pleated and frayed ends stay trapped beneath the clasp rims.
  const remnants: THREE.Mesh[] = []
  remnants.push(
    line(
      'chest',
      capeRed,
      [
        [-0.273, 0.21, -0.202],
        [-0.16, 0.196, -0.19],
        [0, 0.18, -0.187],
        [0.16, 0.196, -0.19],
        [0.273, 0.21, -0.202],
      ],
      0.012,
      'cape-back-cord',
    ),
  )
  for (const sign of [-1, 1]) {
    const patch = new THREE.PlaneGeometry(0.099, 0.15, 36, 8)
    const p = patch.attributes.position
    for (let i = 0; i < p.count; i++) {
      const t = (0.075 - p.getY(i)) / 0.15,
        x = p.getX(i)
      const hem = 0.108 + 0.027 * Math.sin(185 * x + sign) + 0.024 * Math.sin(1250 * x)
      p.setXYZ(i, x * (0.6 + t * 0.67) + sign * t * 0.014, -t * hem, 0.013 * Math.cos(240 * x) * t + t * 0.014)
    }
    patch.computeVertexNormals()
    remnants.push(add('chest', patch, capeRed, sign * 0.273, 0.204, -0.211, 'CapeScraps_D100'))
    const strap = new THREE.PlaneGeometry(0.069, 0.34, 4, 22)
    const points = strap.attributes.position
    for (let i = 0; i < points.count; i++) {
      const t = 0.5 - points.getY(i) / 0.34
      const x = points.getX(i)
      points.setXYZ(
        i,
        sign * (0.255 + 0.018 * t) + x,
        0.175 + 0.032 * t + 0.066 * Math.sin(t * Math.PI) - 0.2 * Math.abs(x),
        0.14 - 0.34 * t,
      )
    }
    strap.computeVertexNormals()
    remnants.push(add('chest', strap, capeRed, 0, 0, 0, 'clasp-strap'))
  }
  for (const piece of remnants) piece.visible = false
  // Winged star, split into stepped relief faces.
  const goldShade = material('#bc7325', 0.39, 0.48)
  // Repeat the chest insignia on the smaller fasteners.
  const star = [
    [0, 1],
    [0.24, 0.25],
    [0.84, 0],
    [0.24, -0.22],
    [0, -1],
    [-0.24, -0.22],
    [-0.84, 0],
    [-0.24, 0.25],
  ]
  const wings: THREE.Mesh[] = []
  for (const sign of [-1, 1]) {
    const stamp = new THREE.Shape(star.map(([x, y]) => new THREE.Vector2(x * 0.033, y * 0.033)))
    add(
      'chest',
      new THREE.ExtrudeGeometry(stamp, { depth: 0.002, bevelSize: 0.001, bevelThickness: 0.001, bevelSegments: 1 }),
      goldLight,
      sign * 0.255,
      0.179,
      0.186,
      'clasp-star',
    )
    const wing = (outline: number[][], z: number) =>
      panel(
        'chest',
        gold,
        outline.map(([x, y]) => [sign * x, y]),
        z,
        'emblem-wing',
      )
    wings.push(
      wing(
        [
          [0.037, 0.049],
          [0.19, 0.084],
          [0.247, 0.086],
          [0.26, 0.077],
          [0.055, 0.03],
        ],
        0.234,
      ),
    )
    wings.push(
      wing(
        [
          [0.025, 0.008],
          [0.096, 0.036],
          [0.244, 0.049],
          [0.206, 0.022],
          [0.084, 0.005],
          [0.015, -0.029],
        ],
        0.235,
      ),
    )
  }
  panel(
    'chest',
    gold,
    [
      [0, 0.143],
      [0.034, 0.049],
      [0.091, 0.028],
      [0.044, 0.004],
      [0, -0.116],
      [-0.044, 0.004],
      [-0.091, 0.028],
      [-0.034, 0.049],
    ],
    0.239,
    'skyward-emblem',
  )
  panel(
    'chest',
    goldLight,
    [
      [0, 0.133],
      [0, 0.028],
      [-0.075, 0.028],
      [-0.029, 0.045],
    ],
    0.25,
    'emblem-highlight',
  )
  panel(
    'chest',
    goldShade,
    [
      [0, 0.028],
      [0.074, 0.028],
      [0.035, 0.006],
      [0, -0.096],
    ],
    0.25,
    'emblem-bevel',
  )
  const beltBand = (radius: number, height: number, mat: THREE.Material, name: string) => {
    const band = new THREE.CylinderGeometry(radius, radius + 0.006, height, 48)
    band.scale(1, 1, 0.696)
    add('pelvis', band, mat, 0, 0.111, 0, name)
  }
  beltBand(0.263, 0.078, gold, 'belt-gold-trim')
  beltBand(0.267, 0.058, red, 'red-belt')
  add('pelvis', new RoundedBoxGeometry(0.092, 0.082, 0.036, 2, 0.005), redDark, 0, 0.108, 0.177, 'buckle-base')
  panel(
    'pelvis',
    gold,
    [
      [-0.066, 0.163],
      [0.066, 0.163],
      [0.047, 0.053],
      [-0.047, 0.053],
    ],
    0.191,
    'belt-buckle',
  )
  for (const sign of [-1, 1]) {
    const keeper = add(
      'pelvis',
      new RoundedBoxGeometry(0.019, 0.084, 0.013, 2, 0.005),
      redDark,
      sign * 0.179,
      0.111,
      0.14,
      'belt-keeper',
    )
    keeper.rotation.y = sign * 0.6
  }
  panel(
    'pelvis',
    red,
    [
      [-0.04, 0.143],
      [0.04, 0.143],
      [0.029, 0.076],
      [-0.029, 0.076],
    ],
    0.201,
    'buckle-inset',
  )
  panel(
    'pelvis',
    goldLight,
    star.map(([x, y]) => [x * 0.026, 0.109 + y * 0.028]),
    0.212,
    'buckle-star',
  )
  ellipsoid('head', skin, 0, -0.009, 0.17, 0.011, 0.023, 0.007, 'nose-bridge')
  for (const sign of [-1, 1]) {
    ellipsoid('head', skin, sign * 0.016, -0.031, 0.172, 0.011, 0.008, 0.01, 'nose-wing')
    ellipsoid('head', skinShadow, sign * 0.014, -0.036, 0.181, 0.005, 0.002, 0.003, 'nostril')
  }
  line(
    'head',
    lip,
    [
      [-0.049, -0.09, 0.155],
      [-0.016, -0.086, 0.161],
      [0, -0.087, 0.163],
      [0.016, -0.086, 0.161],
      [0.049, -0.09, 0.155],
    ],
    0.0022,
    'lip-line',
  )
  const lowerLip = skin.clone()
  lowerLip.color.set('#e5b3a5')
  ellipsoid('head', lowerLip, 0, -0.095, 0.157, 0.034, 0.006, 0.006, 'lower-lip')
  for (const part of parts.values()) {
    for (const item of part.mesh.children) {
      if (item.name === 'gold-suit-piping') suitTrim.push(item)
      if (
        item.name === 'cape-gathered-fold' ||
        item.name === 'cape-back-collar' ||
        item.name === 'cape-collar-rolled-edge' ||
        item.name === 'cape-shoulder-fold'
      )
        capeTrim.push(item)
    }
  }
  const fallback = parts.get('head')!.mesh.children.filter(item => !item.name.includes('ear'))
  for (const item of fallback) {
    item.scale.multiplyScalar(0.72)
    item.position.multiplyScalar(0.72)
    item.position.y -= 0.034
  }
  refreshPortrait = () => {
    if (!updatePortrait()) return
    // Once the sheet has decoded, the low-detail fallback is no longer needed.
    for (const item of fallback.splice(0)) {
      item.visible = false
      if (item instanceof THREE.Mesh && item.geometry !== sphere) item.geometry.dispose()
    }
  }
  refreshPortrait()
  const neck = sculptNeck(parts.get('chest')!.mesh, parts.get('neck')!.mesh, head, skin)
  const blink = fitEyes(head)
  function animateFace(dt: number, effort: number) {
    blink(dt)
    expression[0] = expression[1] = 0.32 + 0.66 * effort
    expression[2] = expression[3] = 0.12 + 0.77 * effort
    expression[4] = expression[5] = 0.4 * (1 - effort)
  }
  // Use the animated surface normals so the rim follows skinning and cloth.
  const protection = new THREE.Uniform(0)
  function addRim(material: THREE.MeshStandardMaterial) {
    const compile = material.onBeforeCompile
    const key = material.customProgramCacheKey()
    material.customProgramCacheKey = () => key + '-protection'
    material.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer)
      shader.uniforms.uProtection = protection
      shader.fragmentShader =
        'uniform float uProtection;\n' +
        shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `
          float rim = 1.0 - clamp(abs(dot(nonPerturbedNormal, normalize(vViewPosition))), 0.0, 1.0);
          outgoingLight += uProtection * vec3(0.18, 1.7, 3.0) * (0.035 + 2.0 * rim * rim * rim);
          #include <opaque_fragment>`,
        )
    }
  }
  for (const material of [blue, skin, boots.material, red, capeRed]) addRim(material)
  const clothing = new WetClothing()
  const fabrics = [blue, boots.material, red, capeRed]
  for (const fabric of fabrics) clothing.shade(fabric)
  for (const part of parts.values())
    part.mesh.traverse(item => {
      if (item instanceof THREE.Mesh && fabrics.includes(item.material)) clothing.add(item)
    })
  animateFace(0, 0)
  return {
    clothing,
    protection,
    addRim,
    animateFace,
    finishCape() {
      for (const piece of remnants) piece.visible = true
      for (const trim of capeTrim) trim.visible = false
    },
    setWear(stage: number) {
      body.visible = stage < 5
      if (!body.visible && !damaged) {
        damaged = dressD100(body, textures)
        const materials = new Set<THREE.MeshStandardMaterial>()
        damaged.traverse(item => {
          if (item instanceof THREE.Mesh && item.material instanceof THREE.MeshStandardMaterial)
            materials.add(item.material)
        })
        materials.forEach(addRim)
        damaged.traverse(item => {
          if (item instanceof THREE.Mesh && item.name === 'Suit_D100') {
            clothing.shade(item.material)
            clothing.add(item)
          }
        })
      }
      if (damaged) damaged.visible = !body.visible
      if (body.visible) wear.setWear(stage)
      boots.setWear(stage)
      wings[0].visible = stage < 5
      wings[1].visible = stage < 5
      cuffs[0].visible = stage < 4
      cuffs[1].visible = stage < 5
      for (const trim of suitTrim) trim.visible = stage < 4
      red.color.set(stage < 4 ? '#9e382e' : '#754438')
    },
    dispose() {
      neck.skeleton.dispose()
      body.skeleton.dispose()
      wear.dispose()
      dispose()
    },
  }
}

// Sweep a tapered cross section around the flexed joints. Narrow rings
// at the folds keep the knuckles continuous around the outside of the fist.
function curledFinger() {
  const path = new THREE.CatmullRomCurve3(
    [
      [0.024, 0.018],
      [-0.017, 0.043],
      [-0.055, 0.047],
      [-0.075, 0.031],
      [-0.076, -0.009],
      [-0.046, -0.03],
      [-0.022, -0.027],
    ].map(([y, z]) => new THREE.Vector3(0, y, z)),
  )
  const rings = 32
  const geo = new THREE.TubeGeometry(path, rings, 1, 16)
  const p = geo.attributes.position
  const center = new THREE.Vector3(),
    radial = new THREE.Vector3()
  for (let j = 0; j <= rings; j++) {
    const t = j / rings
    path.getPointAt(t, center)
    const crease = (at: number) => Math.exp(-(((t - at) / 0.026) ** 2))
    const radius =
      (0.0215 - 0.004 * t - 0.002 * (crease(0.38) + crease(0.68))) *
      Math.sqrt(1 - THREE.MathUtils.smoothstep(t, 0.87, 1))
    for (let k = 0; k <= 16; k++) {
      const i = j * 17 + k
      radial.fromBufferAttribute(p, i).sub(center).multiplyScalar(radius).add(center)
      p.setXYZ(i, radial.x, radial.y, radial.z)
    }
  }
  return geo
}
