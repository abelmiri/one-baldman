import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { SuitWear } from './FabricWear'
import { acquireHeroTextures } from './HeroTextures'

type HeroPart = { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> }

// Costume pieces live under the physical limbs, so every detail follows both
// the animated joints and the dynamic ragdoll without a second skeleton.
export function addHeroAppearance(parts: ReadonlyMap<string, HeroPart>, invalidate = () => {}) {
  const { textures, dispose } = acquireHeroTextures(invalidate)
  const material = (color: string, roughness = .6, metalness = .02) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness })
  const blue = new THREE.MeshPhysicalMaterial({ color: '#355e9d', roughness: .91, metalness: 0,
    map: textures.suitColor, normalMap: textures.suitNormal, normalScale: new THREE.Vector2(.69, .69),
    roughnessMap: textures.suitRoughness, sheen: .55, sheenColor: '#7798cb', sheenRoughness: .85 })
  const seam = material('#183d91', .8)
  const red = new THREE.MeshPhysicalMaterial({ color: '#9e382e', roughness: .65,
    map: textures.suitColor, normalMap: textures.suitNormal, normalScale: new THREE.Vector2(.18, .18),
    roughnessMap: textures.suitRoughness, clearcoat: .13, clearcoatRoughness: .6 })
  const redDark = material('#682621', .65)
  const capeRed = new THREE.MeshPhysicalMaterial({ color: '#d52e3e', roughness: .88,
    sheen: 1, sheenColor: '#df5550', sheenRoughness: .78, side: THREE.DoubleSide })
  const gold = material('#f5bd43', .3, .65)
  const goldLight = material('#ffe19a', .28, .5)
  const skin = new THREE.MeshPhysicalMaterial({ color: '#fff2df', roughness: .84,
    map: textures.skinColor, bumpMap: textures.skinDetail, bumpScale: .00085,
    roughnessMap: textures.skinDetail, clearcoat: .06, clearcoatRoughness: .7 })
  const skinShadow = skin.clone()
  skinShadow.color.set('#c99281')
  const eyebrow = material('#42251d', .64)
  const white = new THREE.MeshPhysicalMaterial({ color: '#e6dfd4', roughness: .24, clearcoat: 1, clearcoatRoughness: .12 })
  const iris = material('#326079', .32)
  const pupil = material('#111b28', .3)
  const lip = material('#794234', .8)
  const sphere = new THREE.SphereGeometry(1, 24, 18)
  const add = (id: string, geometry: THREE.BufferGeometry, mat: THREE.Material,
    x = 0, y = 0, z = 0, name = '') => {
    const mesh = new THREE.Mesh(geometry, mat)
    mesh.position.set(x, y, z)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    parts.get(id)!.mesh.add(mesh)
    return mesh
  }
  const ellipsoid = (id: string, mat: THREE.Material, x: number, y: number, z: number,
    sx: number, sy: number, sz: number, name = '') => {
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
    return add(id, new THREE.ExtrudeGeometry(shape, {
      depth: .005, bevelEnabled: true, bevelThickness: .002, bevelSize: .002, bevelSegments: 2,
    }), mat, 0, 0, z, name)
  }
  const replace = (id: string, geometry: THREE.BufferGeometry, mat: THREE.MeshStandardMaterial) => {
    const mesh = parts.get(id)!.mesh
    mesh.geometry.dispose()
    mesh.material.dispose()
    mesh.geometry = geometry
    mesh.material = mat
  }
  // Match the visible sockets and hands to the same PBR materials as the limbs.
  for (const [id, part] of parts) {
    if (id.endsWith('Shoulder') || id.endsWith('Hand') || id.endsWith('Ankle')) {
      part.mesh.material.dispose()
      part.mesh.material = id.endsWith('Hand') ? skin : id.endsWith('Ankle') ? red : blue
    }
  }
  // Smooth, tapered superhero anatomy rather than rectangular armor plates.
  const torso = (id: string, profile: number[][], depth: number) => {
    const curve = new THREE.SplineCurve(profile.map(([r, y]) => new THREE.Vector2(r, y)))
    const geometry = new THREE.LatheGeometry(curve.getPoints(48).map(p => new THREE.Vector2(Math.max(0, p.x), p.y)), 48, Math.PI)
    geometry.scale(1, 1, depth)
    const positions = geometry.getAttribute('position')
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i)
      if (z <= 0) continue
      const bulge = id === 'chest' ? .031 * Math.exp(-(((Math.abs(x) - .14) / .13) ** 2) - ((y - .04) / .12) ** 2)
        : id === 'abdomen' ? .011 * Math.exp(-(((Math.abs(x) - .065) / .055) ** 2)) * (1 + Math.cos(y * 58)) : 0
      const pleat = id === 'pelvis' ? .008 * Math.cos(119 * (y - Math.abs(x) * .52)) * Math.min(1, Math.abs(x) * 7) : 0
      positions.setZ(i, z + (bulge + pleat) * Math.min(1, z / .06))
    }
    geometry.computeVertexNormals()
    replace(id, geometry, blue)
  }
  torso('chest', [[0, -.23], [.229, -.215], [.266, -.148], [.34, -.01], [.355, .10], [.313, .18], [.156, .235], [0, .246]], .565)
  torso('abdomen', [[0, -.18], [.222, -.162], [.217, -.1], [.222, .04], [.24, .132], [.217,.18], [0, .185]], .65)
  torso('pelvis', [[0, -.20], [.125, -.167], [.24, -.10], [.263, .028], [.241, .135], [0, .17]], .64)
  // A continuous crown and rounded jaw, with a flatter plane for the face.
  const contour = new THREE.SplineCurve([[0,-.205], [.064,-.194], [.124,-.151],
    [.15,-.102], [.168,-.017], [.167,.083], [.14,.15], [.086,.193], [.037,.207], [0,.21]]
    .map(([r, y]) => new THREE.Vector2(r, y)))
  const head = new THREE.LatheGeometry(contour.getPoints(80), 96, Math.PI)
  const face = head.getAttribute('position')
  const gaussian = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) =>
    Math.exp(-(((x - cx) / rx) ** 2) - ((y - cy) / ry) ** 2)
  for (let i = 0; i < face.count; i++) {
    const x = face.getX(i), y = face.getY(i), z = face.getZ(i)
    // Taper the jaw, recess the sockets and shape cheekbones/brow/chin.
    const front = THREE.MathUtils.smoothstep(z, .015, .125)
    const plane = .16 - .95 * x * x - .012 * Math.max(0, -y * 6)
    const flat = 1 - THREE.MathUtils.smoothstep(Math.abs(y + .026), .128, .18)
    let depth = .021 * gaussian(x, y, 0, -.006, .018, .046)
      + .026 * gaussian(x, y, 0, -.026, .021, .016)
      + .014 * gaussian(x, y, 0, -.145, .062, .041)
      + .007 * gaussian(x, y, 0, -.078, .058, .026)
    for (const sign of [-1, 1]) {
      depth -= .012 * gaussian(x, y, sign * .073, .025, .038, .023)
      depth += .010 * gaussian(x, y, sign * .095, -.025, .048, .032)
      depth += .012 * gaussian(x, y, sign * .063, .040 + .17 * Math.abs(x), .051, .022)
      depth -= .005 * gaussian(x, y, sign * .011, .065, .004, .022)
    }
    face.setZ(i, THREE.MathUtils.lerp(z * 1.05, plane, front * flat) + front * depth)
  }
  head.computeVertexNormals()
  replace('head', head, skin)
  const turned = (profile: number[][], depth = 1, angle = 0) => {
    const curve = new THREE.SplineCurve(profile.map(([r,y]) => new THREE.Vector2(r, y)))
    const geometry = new THREE.LatheGeometry(curve.getPoints(48), 32, Math.PI)
    geometry.scale(1, 1, depth)
    geometry.rotateZ(angle)
    return geometry
  }
  replace('neck', turned([[0,-.116],[.149,-.098],[.111,-.054],[.096,.013],[.111,.101],[0,.12]], .92), skin)
  const sole = material('#4f3027', .84)
  const welt = material('#af6944', .64)
  const nail = material('#d59675', .58)
  const cuffs: THREE.Object3D[] = []
  const damagedTrim: THREE.Object3D[] = []
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? 'right' : 'left'
    line('abdomen', gold, [[sign * .207, .15, .06], [sign * .175, .08, .10],
      [sign * .172, -.03, .10], [sign * .19, -.16, .09]], .009, 'gold-suit-piping')
    ellipsoid('head', skin, sign * .172, -.012, -.008, .027, .058, .031, 'ear')
    ellipsoid('head', skinShadow, sign * .189, -.012, .010, .008, .034, .018, 'inner-ear')
    line('head', skin, [[sign*.174,-.038,.017],[sign*.189,-.011,.023],
      [sign*.19,.019,.016],[sign*.175,.025,.014]], .005, 'ear-helix')
    const eye = ellipsoid('head', white, sign*.071,.023,.146, .034,.012,.014, side+'-eye')
    eye.rotation.z = sign * .13
    ellipsoid('head', iris, sign*.070,.023,.160,.01,.009,.003,'iris')
    ellipsoid('head', pupil, sign*.070,.023,.163,.005,.006,.002,'pupil')
    ellipsoid('head', white, sign*.070-.003,.026,.165,.002,.002,.001,'eye-catchlight')
    line('head', skinShadow, [[sign*.038,.021,.154],[sign*.070,.032,.159],
      [sign*.101,.029,.15]], .003, 'upper-eyelid')
    line('head', skin, [[sign*.04,.018,.154],[sign*.068,.012,.156],
      [sign*.1,.024,.15]], .003, 'lower-eyelid')
    const brow = new THREE.Shape([[.014,.042],[.045,.04],[.103,.054],[.123,.052],
      [.105,.065],[.081,.065],[.044,.053]].map(([x,y])=>new THREE.Vector2(x*sign,y)))
    const browGeometry = new THREE.ExtrudeGeometry(brow, {depth:.004, bevelEnabled:false})
    const browPos = browGeometry.getAttribute('position')
    for (let i=0; i<browPos.count; i++) {
      const x = browPos.getX(i)
      browPos.setZ(i, browPos.getZ(i) + .174 - 1.19 * x*x)
    }
    browGeometry.computeVertexNormals()
    add('head', browGeometry, eyebrow, 0,0,0,'eyebrow')

    // The local Y axis runs from the distal joint back toward the torso.
    const upper = side+'UpperArm', forearm = side+'Forearm', thigh = side+'Thigh'
    const hand = side+'Hand', shin = side+'Shin', foot = side+'Foot'
    replace(upper, turned([[0,-.31],[.091,-.26],[.092,-.215],[.11,-.16],
      [.133,-.035],[.125,.094],[.10,.213],[0,.293]], .92, sign*.55), blue)
    replace(forearm, turned([[0,-.254],[.067,-.207],[.065,-.183],[.068,-.16],
      [.094,-.032],[.107,.046],[.098,.14],[.086,.164],[.091,.179],[.087,.208],[0,.251]], .94, sign*.37), blue)
    replace(thigh, turned([[0,-.302],[.098,-.256],[.11,-.22],[.105,-.196],
      [.112,-.181],[.11,-.16],[.146,-.015],[.153,.125],[.13,.221],[0,.302]], .98, sign*.077), blue)
    replace(shin, turned([[0,-.32],[.079,-.279],[.076,-.218],[.084,-.201],
      [.078,-.186],[.083,-.16],[.086,-.072],[.115,.043],[.122,.121],[.117,.151],[0,.162]], .93, sign*.044), red)
    ellipsoid(upper, blue, sign*.117,-.19,0,.091,.092,.09,'elbow')
    ellipsoid(thigh, blue, sign*.0175,-.2275,.008,.102,.127,.104,'knee')
    cuffs.push(line(forearm, gold, [[-sign*.076,.05,.077],[0,.015,.099],
      [sign*.085,.039,.056],[sign*.094,.049,-.016]], .008, 'gold-cuff-chevron'))
    const cuff = add(forearm, new THREE.TorusGeometry(.065,.007,6,24), seam, sign*.072,-.186,0,'wrist-hem')
    cuff.rotation.set(Math.PI/2, sign*.37, 0)

    // The curled fingertips wrap under the palm, with the thumb across the index.
    replace(hand, turned([[0,-.082],[.067,-.055],[.077,.006],[.059,.066],[.057,.128],[0,.146]], .79, sign*.25), skin)
    for (let finger = 0; finger < 4; finger++) {
      const x = sign * (finger - 1.5) * .036, y = -.038 + Math.max(0, finger-1)*.008
      ellipsoid(hand, skin, x,y,.039,.021,.046,.026,'finger-knuckle')
      ellipsoid(hand, skin, x,y-.035,.013,.020,.023,.042,'curled-finger')
      ellipsoid(hand, skin, x,y-.018,-.022,.018,.03,.021,'fingertip')
    }
    ellipsoid(hand, skin, -sign*.061,.003,.024,.031,.048,.036,'thumb').rotation.z = -sign*.34
    ellipsoid(hand, skin, -sign*.047,-.034,.057,.024,.038,.023,'thumb-tip').rotation.z = sign*.7
    ellipsoid(hand, nail, -sign*.039,-.042,.078,.013,.016,.003,'thumbnail').rotation.z = sign*.7
    line(thigh, seam, [[sign*.097,.17,.092],[sign*.119,-.01,.087],[sign*.076,-.17,.082]], .003,'leg-seam')

    // Rolled boot opening, split leather shaft, raised instep and stacked heel.
    const top = add(shin, new THREE.TorusGeometry(.114,.007,8,36), redDark,0,.14,0,'boot-piping')
    top.rotation.x = Math.PI/2
    line(shin, gold, [[sign*.085,.115,.076],[sign*.09,.158,.067],
      [sign*.115,.134,.03],[sign*.12,.111,.008]], .006,'boot-gold-edge')
    line(shin, redDark, [[0,.14,.109],[0,.046,.108],[0,-.09,.078],[0,-.21,.077]], .003,'boot-seam')
    const shoe = new RoundedBoxGeometry(.205,.143,.393,6,.067)
    const points = shoe.getAttribute('position')
    for (let i = 0; i < points.count; i++) {
      const x = points.getX(i), y = points.getY(i), z = points.getZ(i)
      const rise = THREE.MathUtils.smoothstep(y,-.045,.07) * Math.exp(-(((z+.1)/.124)**2))
      points.setXYZ(i, x*(.92+.08*Math.sin(z*12)), y+.113*rise-.006, z)
    }
    shoe.computeVertexNormals()
    replace(foot, shoe, red)
    add(foot, new RoundedBoxGeometry(.21,.026,.399,4,.013), sole,0,-.078,0,'boot-sole')
    add(foot, new RoundedBoxGeometry(.212,.01,.399,3,.005), welt,0,-.064,0,'boot-welt')
    add(foot, new RoundedBoxGeometry(.188,.047,.132,3,.017), sole,0,-.066,-.128,'heel')
    line(foot, redDark, [[-.098,-.042,.078],[-.086,.04,.078],[0,.08,.078],
      [.086,.04,.078],[.098,-.042,.078]],.004,'toe-cap')
    ellipsoid('chest', capeRed, sign * .287, .173, -.039, .107, .042, .16, 'cape-shoulder-fold')
    for (let fold = 0; fold < 3; fold++) {
      // Gather the fabric into the clasp, then fan it over each shoulder.
      line('chest', capeRed, [[sign * .258, .180 - fold * .009, .129],
        [sign * (.30 + fold * .027), .225 - fold * .012, .052],
        [sign * (.32 + fold * .041), .233 - fold * .019, -.065],
        [sign * (.285 + fold * .045), .181 - fold * .007, -.175]],
      .014 - fold * .002, 'cape-gathered-fold')
    }
    const clasp = add('chest', new THREE.CylinderGeometry(.057, .057, .021, 32), gold,
      sign * .255, .179, .169, 'cape-clasp')
    clasp.rotation.x = Math.PI / 2
    ellipsoid('chest', gold, sign * .255, .179, .181, .042, .042, .021, 'clasp-inset')
    add('chest', new THREE.TorusGeometry(.048, .0035, 8, 32), goldLight,
      sign * .255, .179, .182, 'clasp-raised-rim')
    ellipsoid('chest', gold, sign*.273,.213,-.242,.049,.043,.022,'back-clasp')
    add('chest', new THREE.TorusGeometry(.045,.004,8,32), goldLight, sign*.273,.213,-.248,'back-clasp-rim')
  }
  line('chest', capeRed, [[-.255, .180, .145], [-.16, .175, .174], [0, .166, .192],
    [.16, .175, .174], [.255, .180, .145]], .018, 'cape-draped-neckline')
  // A fabric band joins the raised neck edge to the sewn back of the cape.
  const collarPositions: number[] = [], collarIndices: number[] = []
  for (let column = 0; column <= 24; column++) {
    const across = column / 12 - 1
    const x = across * .30
    const lowerZ = -.065 - .16 * (1 - THREE.MathUtils.smoothstep(Math.abs(x) / .462, .58, .83))
    for (let row = 0; row <= 4; row++) {
      const t = row / 4
      collarPositions.push(x, THREE.MathUtils.lerp(.18, .225 + .02 * (1 - across ** 2), t),
        THREE.MathUtils.lerp(lowerZ, -.22 + .025 * across ** 2, t) - .008 * Math.sin(t * Math.PI))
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
  line('chest', capeRed, [[-.30, .225, -.195], [-.16, .239, -.213], [0, .245, -.22],
    [.16, .239, -.213], [.30, .225, -.195]], .008, 'cape-collar-rolled-edge')
  // Winged star, split into stepped relief faces.
  const goldShade = material('#bc7325', .39, .48)
  const wings: THREE.Mesh[] = []
  for (const sign of [-1, 1]) {
    const wing = (outline: number[][], z: number) => panel('chest', gold,
      outline.map(([x,y]) => [sign*x, y]), z, 'emblem-wing')
    wings.push(wing([[.037,.049],[.19,.084],[.247,.086],[.26,.077],[.055,.03]], .223))
    wings.push(wing([[.025,.008],[.096,.036],[.244,.049],[.206,.022],[.084,.005],[.015,-.029]], .225))
  }
  panel('chest', gold, [[0,.143],[.034,.049],[.091,.028],[.044,.004],[0,-.116],
    [-.044,.004],[-.091,.028],[-.034,.049]], .23, 'skyward-emblem')
  panel('chest', goldLight, [[0,.133],[0,.028],[-.075,.028],[-.029,.045]], .239, 'emblem-highlight')
  panel('chest', goldShade, [[0,.028],[.074,.028],[.035,.006],[0,-.096]], .239, 'emblem-bevel')
  const beltBand = (radius: number, height: number, mat: THREE.Material, name: string) => {
    const band = new THREE.CylinderGeometry(radius, radius+.006, height, 48)
    band.scale(1,1,.696)
    add('pelvis', band, mat, 0, .111, 0, name)
  }
  beltBand(.263, .078, gold, 'belt-gold-trim')
  beltBand(.267, .058, red, 'red-belt')
  panel('pelvis', gold, [[-.066, .163], [.066, .163], [.047, .053], [-.047, .053]], .191, 'belt-buckle')
  panel('pelvis', red, [[-.040, .143], [.040, .143], [.029, .076], [-.029, .076]], .201, 'buckle-inset')
  ellipsoid('head', skin, 0, -.009,.17,.011,.023,.007,'nose-bridge')
  for (const sign of [-1, 1]) {
    ellipsoid('head', skin, sign*.016,-.031,.172,.011,.008,.01,'nose-wing')
    ellipsoid('head', skinShadow, sign*.014,-.036,.181,.005,.002,.003,'nostril')
  }
  line('head', lip, [[-.049,-.09,.155],[-.016,-.086,.161],[0,-.087,.163],
    [.016,-.086,.161],[.049,-.09,.155]],.0022,'lip-line')
  const lowerLip = skin.clone()
  lowerLip.color.set('#e5b3a5')
  ellipsoid('head',lowerLip,0,-.095,.157,.034,.006,.006,'lower-lip')
  for (const part of parts.values()) {
    for (const item of part.mesh.children) {
      if (item.name === 'gold-suit-piping' || item.name === 'leg-seam') damagedTrim.push(item)
    }
  }
  const wear = new SuitWear(blue)
  for (const [id, part] of parts) {
    if (part.mesh.material !== blue) continue
    wear.bind(id, part.mesh.geometry)
    for (const child of part.mesh.children) {
      if (!(child instanceof THREE.Mesh) || child.material !== blue) continue
      // Joint caps originally share their sphere with the face.
      child.geometry = child.geometry.clone()
      wear.bind(id + child.name, child.geometry)
    }
  }
  wear.setWear(0)
  return {
    setWear(stage: number) {
      wear.setWear(stage)
      wings[0].visible = stage < 5
      wings[1].visible = stage < 5
      cuffs[0].visible = stage < 4
      cuffs[1].visible = stage < 5
      for (const trim of damagedTrim) trim.visible = stage < 4
      red.color.set(stage < 4 ? '#9e382e' : '#754438')
    },
    dispose() { wear.dispose(); dispose() },
  }
}
