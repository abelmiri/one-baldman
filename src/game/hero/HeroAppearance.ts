import { armScale, legScale } from './Proportions'
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { bootLeather } from './BootLeather'
import { fitEyes } from './Eyes'
import { dressD100 } from './D100'
import { buildBody } from './HeroBody'
import { bindPortrait, sculptFace, sculptNeck, earGeometry } from './Portrait'
import { SuitWear } from './FabricWear'
import { acquireHeroTextures } from './HeroTextures'

type HeroPart = { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> }

// Costume pieces live under the physical limbs, so every detail follows both
// the animated joints and the dynamic ragdoll without a second skeleton.
export function addHeroAppearance(parts: ReadonlyMap<string, HeroPart>, invalidate = () => {}) {
  let refreshPortrait = () => {}
  const { textures, dispose } = acquireHeroTextures(() => {
    refreshPortrait()
    invalidate()
  })
  const material = (color: string, roughness = .6, metalness = .02) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness })
  const blue = new THREE.MeshPhysicalMaterial({ color: '#355e9d', roughness: .91, metalness: 0,
    map: textures.suitColor, normalMap: textures.suitNormal, normalScale: new THREE.Vector2(.69, .69),
    roughnessMap: textures.suitRoughness, sheen: .55, sheenColor: '#7798cb', sheenRoughness: .85 })
  const seam = material('#1b2c4a', .8)
  const red = new THREE.MeshPhysicalMaterial({ color: '#9e382e', roughness: .65,
    map: textures.suitColor, normalMap: textures.suitNormal, normalScale: new THREE.Vector2(.18, .18),
    roughnessMap: textures.suitRoughness, clearcoat: .13, clearcoatRoughness: .6 })
  const boots = bootLeather(red, textures)
  const redDark = material('#682621', .65)
  const capeRed = new THREE.MeshPhysicalMaterial({ color: '#d52e3e', roughness: .88,
    sheen: 1, sheenColor: '#df5550', sheenRoughness: .78, side: THREE.DoubleSide })
  const gold = material('#ffc452', .34, .39)
  const goldLight = material('#ffe19a', .28, .5)
  const skin = new THREE.MeshPhysicalMaterial({ color: '#d1b3a5', roughness: .84,
    map: textures.skinColor, bumpMap: textures.skinDetail, bumpScale: .00085,
    roughnessMap: textures.skinDetail, clearcoat: .06, clearcoatRoughness: .7 })
  const skinShadow = skin.clone()
  skinShadow.color.set('#c99281')
  const eyebrow = material('#42251d', .64)
  const lip = material('#794234', .8)
  const sphere = new THREE.SphereGeometry(1, 20, 14)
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
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: .009, bevelEnabled: true, bevelThickness: .002, bevelSize: .002, bevelSegments: 2,
    })
    if (id === 'chest') {
      // Wrap the insignia around the pectorals instead of leaving its tips
      // suspended in front of the shirt in a side view.
      const pos = geometry.getAttribute('position')
      for (let i = 0; i < pos.count; i++) {
        const ax = Math.abs(pos.getX(i)), y = pos.getY(i)
        const relief = .049 * Math.exp(-(((ax - .136) / .155) ** 2) - ((y + .004) / .10) ** 2)
        const face = .18 * Math.sqrt(Math.max(0, 1 - (ax / .338) ** 2))
        const backing = pos.getZ(i) < .003 ? .045 : 0
        pos.setZ(i, pos.getZ(i) + face + relief - .221 - backing)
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
    const curve = new THREE.SplineCurve(profile.map(([r,y]) => new THREE.Vector2(r, y)))
    const geometry = new THREE.LatheGeometry(curve.getPoints(48), 32, Math.PI)
    geometry.scale(1, 1, depth)
    geometry.rotateZ(angle)
    return geometry
  }
  replace('neck', sculptNeck(), skin)
  const sole = material('#4f3027', .84)
  const welt = material('#af6944', .64)
  const nail = material('#d59675', .58)
  const cuffs: THREE.Object3D[] = []
  const damagedTrim: THREE.Object3D[] = []
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? 'right' : 'left'
    const piping = line('abdomen', gold, [[sign * .207, .15, .06], [sign * .175, .08, .10],
      [sign * .172, -.03, .10], [sign * .19, -.16, .09]], .009, 'gold-suit-piping')
    piping.scale.y = .75
    add('head', earGeometry(sign), ear, 0,0,0,'ear')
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
    const forearm = side+'Forearm'
    const hand = side+'Hand', shin = side+'Shin', foot = side+'Foot'
    const shaft = turned([[0,-.32],[.079,-.279],[.076,-.218],[.084,-.201],
      [.078,-.186],[.083,-.16],[.086,-.072],[.115,.043],[.122,.121],[.117,.151],[0,.162]], .93, sign*.044)
    boots.map(shaft, sign, false)
    replace(shin, shaft, boots.material)
    shaft.scale(1, legScale, 1)
    parts.get(hand)!.mesh.scale.setScalar(armScale)
    cuffs.push(line(forearm, gold, [[-sign*.076,.05,.077],[0,.015,.099],
      [sign*.085,.039,.056],[sign*.094,.049,-.016]], .008, 'gold-cuff-chevron'))
    const cuff = add(forearm, new THREE.TorusGeometry(.065,.007,6,24), seam, sign*.072,-.186,0,'wrist-hem')
    cuff.rotation.set(Math.PI/2, sign*.37, 0)

    for (const trim of [cuff, cuffs[cuffs.length - 1]]) {
      trim.position.multiplyScalar(armScale)
      trim.scale.setScalar(armScale)
    }

    // The curled fingertips wrap under the palm, with the thumb across the index.
    replace(hand, turned([[0,-.082],[.067,-.055],[.077,.006],[.062,.066],[.058,.128],[0,.146]], .83, sign*.25), skin)
    for (let finger = 0; finger < 4; finger++) {
      const x = sign * (finger - 1.5) * .036, y = -.038 + Math.max(0, finger-1)*.008
      ellipsoid(hand, skin, x,y,.039,.021,.046,.026,'finger-knuckle')
      ellipsoid(hand, skin, x,y-.035,.013,.020,.023,.042,'curled-finger')
      ellipsoid(hand, skin, x,y-.018,-.022,.018,.03,.021,'fingertip')
    }
    ellipsoid(hand, skin, -sign*.061,.003,.024,.031,.048,.036,'thumb').rotation.z = -sign*.34
    ellipsoid(hand, skin, -sign*.047,-.034,.057,.024,.038,.023,'thumb-tip').rotation.z = sign*.7
    ellipsoid(hand, nail, -sign*.039,-.042,.078,.013,.016,.003,'thumbnail').rotation.z = sign*.7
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
    boots.map(shoe, sign, true)
    replace(foot, shoe, boots.material)
    add(foot, new RoundedBoxGeometry(.21,.026,.399,4,.013), sole,0,-.078,0,'boot-sole')
    add(foot, new RoundedBoxGeometry(.212,.01,.399,3,.005), welt,0,-.064,0,'boot-welt')
    add(foot, new RoundedBoxGeometry(.188,.047,.132,3,.017), sole,0,-.066,-.128,'heel')
    line(foot, redDark, [[-.098,-.042,.078],[-.086,.04,.078],[0,.08,.078],
      [.086,.04,.078],[.098,-.042,.078]],.004,'toe-cap')
    line(foot, redDark, [[0,.175,-.095],[0,.153,-.04],[0,.082,.07],[0,.065,.132]],.0028,'vamp-stitch')
    line(shin, redDark, [[0,-.245,-.067],[0,-.085,-.075],[0,.046,-.108],[0,.14,-.109]],.003,'heel-stitch')
    for (const trim of parts.get(shin)!.mesh.children) {
      if (trim instanceof THREE.Mesh) {
        trim.position.y *= legScale
        trim.geometry.scale(1, legScale, 1)
      }
    }
    ellipsoid('chest', capeRed, sign * .267, .174, -.024, .072, .049, .185, 'cape-shoulder-fold')
    for (let fold = 0; fold < 3; fold++) {
      // Gather the fabric into the clasp, then fan it over each shoulder.
      line('chest', capeRed, [[sign * .258, .180 - fold * .009, .129],
        [sign * (.30 + fold * .027), .225 - fold * .012, .052],
        [sign * (.32 + fold * .041), .233 - fold * .019, -.065],
        [sign * (.275 + fold * .018), .174 - fold * .007, -.16]],
      .014 - fold * .002, 'cape-gathered-fold')
    }
    const clasp = add('chest', new THREE.CylinderGeometry(.055, .052, .052, 32), gold,
      sign * .255, .179, .14, 'cape-clasp')
    clasp.rotation.x = Math.PI / 2
    ellipsoid('chest', gold, sign * .255, .179, .166, .042, .042, .021, 'clasp-inset')
    add('chest', new THREE.TorusGeometry(.048, .0035, 8, 32), goldLight,
      sign * .255, .179, .167, 'clasp-raised-rim')
    ellipsoid('chest', gold, sign*.273,.213,-.199,.049,.043,.042,'back-clasp')
    add('chest', new THREE.TorusGeometry(.045,.004,8,32), goldLight, sign*.273,.213,-.223,'back-clasp-rim')
  }
  line('chest', capeRed, [[-.255, .180, .14], [-.16, .175, .149], [0, .166, .171],
    [.16, .175, .149], [.255, .180, .14]], .018, 'cape-draped-neckline')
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
  // Two short, pleated and frayed ends stay trapped beneath the clasp rims.
  const remnants: THREE.Mesh[] = []
  remnants.push(line('chest', capeRed, [[-.273,.21,-.202],[-.16,.196,-.19],[0,.18,-.187],
    [.16,.196,-.19],[.273,.21,-.202]], .012, 'cape-back-cord'))
  for (const sign of [-1,1]) {
    const patch = new THREE.PlaneGeometry(.099,.15,36,8)
    const p = patch.attributes.position
    for (let i=0; i<p.count; i++) {
      const t = (.075-p.getY(i))/.15, x = p.getX(i)
      const hem = .108 + .027*Math.sin(185*x+sign) + .024*Math.sin(1250*x)
      p.setXYZ(i, x*(.6+t*.67) + sign*t*.014, -t*hem, .013*Math.cos(240*x)*t + t*.014)
    }
    patch.computeVertexNormals()
    remnants.push(add('chest',patch,capeRed,sign*.273,.204,-.211,'CapeScraps_D100'))
    const strap = new THREE.PlaneGeometry(.069,.34,4,22)
    const points = strap.attributes.position
    for (let i=0; i<points.count; i++) {
      const t = .5-points.getY(i)/.34
      const x = points.getX(i)
      points.setXYZ(i, sign*(.255+.018*t)+x, .175+.032*t+.066*Math.sin(t*Math.PI)-.2*Math.abs(x), .14-.34*t)
    }
    strap.computeVertexNormals()
    remnants.push(add('chest',strap,capeRed,0,0,0,'clasp-strap'))
  }
  for (const piece of remnants) piece.visible = false
  // Winged star, split into stepped relief faces.
  const goldShade = material('#bc7325', .39, .48)
  const wings: THREE.Mesh[] = []
  for (const sign of [-1, 1]) {
    const wing = (outline: number[][], z: number) => panel('chest', gold,
      outline.map(([x,y]) => [sign*x, y]), z, 'emblem-wing')
    wings.push(wing([[.037,.049],[.19,.084],[.247,.086],[.26,.077],[.055,.03]], .234))
    wings.push(wing([[.025,.008],[.096,.036],[.244,.049],[.206,.022],[.084,.005],[.015,-.029]], .235))
  }
  panel('chest', gold, [[0,.143],[.034,.049],[.091,.028],[.044,.004],[0,-.116],
    [-.044,.004],[-.091,.028],[-.034,.049]], .239, 'skyward-emblem')
  panel('chest', goldLight, [[0,.133],[0,.028],[-.075,.028],[-.029,.045]], .25, 'emblem-highlight')
  panel('chest', goldShade, [[0,.028],[.074,.028],[.035,.006],[0,-.096]], .25, 'emblem-bevel')
  const beltBand = (radius: number, height: number, mat: THREE.Material, name: string) => {
    const band = new THREE.CylinderGeometry(radius, radius+.006, height, 48)
    band.scale(1,1,.696)
    add('pelvis', band, mat, 0, .111, 0, name)
  }
  beltBand(.263, .078, gold, 'belt-gold-trim')
  beltBand(.267, .058, red, 'red-belt')
  add('pelvis', new RoundedBoxGeometry(.092,.082,.036,2,.005),redDark,0,.108,.177,'buckle-base')
  panel('pelvis', gold, [[-.066, .163], [.066, .163], [.047, .053], [-.047, .053]], .191, 'belt-buckle')
  for (const sign of [-1, 1]) {
    const keeper = add('pelvis', new RoundedBoxGeometry(.019,.084,.013,2,.005), redDark,
      sign*.179,.111,.14,'belt-keeper')
    keeper.rotation.y = sign * .6
  }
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
      if (item.name === 'gold-suit-piping' || item.name === 'cape-gathered-fold' || item.name === 'cape-back-collar' || item.name === 'cape-collar-rolled-edge' || item.name === 'cape-shoulder-fold') damagedTrim.push(item)
    }
  }
  const fallback = parts.get('head')!.mesh.children.filter(item => !item.name.includes('ear'))
  for (const item of fallback) {
    item.scale.multiplyScalar(.72)
    item.position.multiplyScalar(.72)
    item.position.y -= .034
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
  const blink = fitEyes(head)
  function animateFace(dt: number, effort: number) {
    blink(dt)
    expression[0] = expression[1] = .7 + .28*effort
    expression[2] = expression[3] = .25 + .64*effort
    expression[4] = expression[5] = .4*(1-effort)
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
      shader.fragmentShader = 'uniform float uProtection;\n' + shader.fragmentShader.replace(
        '#include <opaque_fragment>', `
          float rim = 1.0 - clamp(abs(dot(nonPerturbedNormal, normalize(vViewPosition))), 0.0, 1.0);
          outgoingLight += uProtection * vec3(0.18, 1.7, 3.0) * (0.035 + 2.0 * rim * rim * rim);
          #include <opaque_fragment>`)
    }
  }
  for (const material of [blue, skin, boots.material, red, capeRed]) addRim(material)
  animateFace(0,0)
  return {
    protection, addRim,
    animateFace,
    setWear(stage: number) {
      for (const piece of remnants) piece.visible = stage === 5
      body.visible = stage < 5
      if (!body.visible && !damaged) {
        damaged = dressD100(body, textures)
        const materials = new Set<THREE.MeshStandardMaterial>()
        damaged.traverse(item => {
          if (item instanceof THREE.Mesh && item.material instanceof THREE.MeshStandardMaterial) materials.add(item.material)
        })
        materials.forEach(addRim)
      }
      if (damaged) damaged.visible = !body.visible
      if (body.visible) wear.setWear(stage)
      boots.setWear(stage)
      wings[0].visible = stage < 5
      wings[1].visible = stage < 5
      cuffs[0].visible = stage < 4
      cuffs[1].visible = stage < 5
      for (const trim of damagedTrim) trim.visible = stage < (trim.name === 'gold-suit-piping' ? 4 : 5)
      red.color.set(stage < 4 ? '#9e382e' : '#754438')
    },
    dispose() { body.skeleton.dispose(); wear.dispose(); dispose() },
  }
}
