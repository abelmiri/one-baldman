import * as THREE from 'three'
import type { HeroTextures } from './HeroTextures'

// D100 front/back sheet. Each cut is a tapered slit in the local coordinates
// of one panel [centre x, row, half length, half width, slope in radians].
type Slit = [number, number, number, number, number]
const ribs: Slit[] = [
  [-37, 229, 49, 12, 0.62],
  [36, 211, 41, 15, -0.56],
  [18, 258, 47, 10, -0.64],
  [-48, 280, 25, 11, 0.98],
  [15, 237, 17, 4, -0.54],
]
const back: Slit[] = [
  [16, 179, 38, 10, -0.89],
  [-35, 201, 43, 9, -0.74],
  [26, 210, 35, 5, -0.83],
  [-28, 240, 41, 13, -0.65],
  [40, 272, 36, 16, -1.02],
]
const rightLeg: Slit[] = [
  [-18, 379, 34, 10, -0.89],
  [-6, 417, 40, 9, -0.83],
  [1, 488, 21, 20, 0],
]
const leftLeg: Slit[] = [
  [17, 392, 35, 12, 1.22],
  [0, 488, 21, 20, 0],
]
const rearRight: Slit[] = [
  [-22, 414, 26, 6, -0.87],
  [-11, 466, 21, 6, -0.45],
]
const rearLeft: Slit[] = [
  [15, 417, 37, 11, 1.04],
  [0, 475, 14, 4, -0.62],
]

function edge(cuts: Slit[], x: number, y: number) {
  let nearest = 50
  for (const [cx, cy, w, h, angle] of cuts) {
    const dx = x - cx,
      dy = y - cy
    if (Math.abs(dy) > w + 10) continue
    const c = Math.cos(angle),
      s = Math.sin(angle)
    const u = (dx * c + dy * s) / w,
      v = (dy * c - dx * s) / h
    nearest = Math.min(nearest, (Math.hypot(u, v) - 1) * h)
  }
  return nearest
}

const smooth = THREE.MathUtils.smoothstep

/** Construct once when the last sleeve is lost. Both layers use exactly the
 * same bind weights. Only the garment has open boundaries and lifted edges. */
export function dressD100(body: THREE.SkinnedMesh, textures: HeroTextures) {
  const geo = body.geometry,
    source = geo.attributes.position,
    normal = geo.attributes.normal
  const panel = geo.attributes.panelUv,
    veins = geo.attributes.anatomy
  const layers = new THREE.Group()
  const lookup = new THREE.BufferAttribute(new Float32Array(source.count * 4), 4)
  const sideArm = new THREE.BufferAttribute(new Float32Array(source.count * 3), 3)
  const raised = source.clone(),
    colors = new THREE.BufferAttribute(new Float32Array(source.count * 4), 4)
  const fray: number[] = [],
    bones: number[] = [],
    weights: number[] = []
  const point = new THREE.Vector3(),
    axis = new THREE.Vector3()
  for (let i = 0; i < source.count; i++) {
    const tile = Math.floor(panel.getX(i) * 3) + 3 * Math.floor(panel.getY(i) * 2)
    const arm = tile === 1 || tile === 2,
      torso = tile === 0
    const sign = tile === 1 || tile === 3 ? -1 : 1
    const u = (((panel.getX(i) * 3) % 1) - 0.01) / 0.98
    const a = (2 * u - 1) * Math.PI
    const facing = Math.cos(a),
      rear = facing < 0
    const y = source.getY(i)
    const row = arm ? 124 + (2.044 - y) * 228 : torso ? 121 + (2.025 - y) * 234 : 320 + (1.187 - y) * 285
    const span = torso
      ? 52 + 26 * smooth(y, 1.34, 1.78) - 31 * smooth(y, 1.88, 2.025)
      : arm
        ? 15 + 10 * smooth(y, 1.06, 1.34) + 4 * smooth(y, 1.56, 1.79)
        : 27 + 14 * smooth(y, 0.64, 0.94)
    const center = torso ? 0 : sign * (arm ? 97 + 49 * smooth(row, 126, 299) : 33 + 25 * smooth(row, 320, 480))
    const localX = Math.sin(a) * span
    const x = center + localX
    const sx = rear ? 1655 - x * 0.94 : 525 + x * 0.94
    const sy = THREE.MathUtils.clamp(row, arm ? 137 : 126, arm ? 346 : 514)
    // Fade out before cylindrical seams to avoid mixing unrelated views.
    lookup.setXYZW(
      i,
      sx / 2172,
      1 - sy / 724,
      smooth(Math.abs(facing), 0.15, 0.59) * (torso ? smooth(row, 139, 155) : 1),
      veins.getW(i),
    )
    if (arm) {
      // The profile fills the lateral deltoid and forearm where neither
      // orthographic front nor rear projection carries usable detail.
      const profileX = 1095 + 14 * smooth(row, 177, 280) - 10 * smooth(row, 281, 342)
      sideArm.setXYZ(
        i,
        (profileX - source.getZ(i) * 173) / 2172,
        1 - sy / 724,
        1 - smooth(Math.abs(facing), 0.15, 0.62),
      )
    }
    const cuts = torso ? (rear ? back : ribs) : rear ? (sign < 0 ? rearRight : rearLeft) : sign < 0 ? rightLeg : leftLeg
    const noise = Math.sin(43 * x + row * 2.7) + Math.cos(row * 29 - x * 7)
    const distance = arm
      ? row - 329 + 5 * Math.sin(13 * a) + 6 * Math.sin(23 * a + sign)
      : edge(cuts, rear && torso ? -localX : localX, row) + 1.38 * noise + (1 - smooth(Math.abs(facing), 0, 0.28)) * 14
    const rim = 1 - smooth(Math.abs(distance), 0, 6)
    const lift = 0.003 + rim * (0.006 + 0.002 * noise)
    point.fromBufferAttribute(source, i).addScaledVector(axis.fromBufferAttribute(normal, i), lift)
    raised.setXYZ(i, point.x, point.y, point.z)
    // Bind each loose thread at its root so it cannot detach when a knee bends.
    if (distance > 0 && distance < 2.8 && i % 3 === 0) {
      const length = 0.012 + 0.018 * (1 + Math.sin(i * 3.17))
      const dx = 0.007 * Math.sin(i * 33)
      for (const [offset, drop] of [
        [-0.002, 0],
        [0.002, 0],
        [dx, length],
      ]) {
        fray.push(point.x + offset + axis.x * drop * 0.35, point.y - drop, point.z + axis.z * drop * 0.38)
        for (let k = 0; k < 4; k++) {
          bones.push(geo.attributes.skinIndex.getComponent(i, k))
          weights.push(geo.attributes.skinWeight.getComponent(i, k))
        }
      }
    }
    // Interpolate signed clearance across triangles at the cut.
    colors.setXYZW(
      i,
      1 + rim * 0.36,
      1 + rim * 0.21,
      1 + rim * 0.13,
      THREE.MathUtils.clamp(0.5 + distance * 0.09, 0, 1),
    )
  }
  const cloth = new THREE.BufferGeometry()
  const shell = new THREE.BufferGeometry()
  for (const g of [cloth, shell]) {
    for (const key of ['uv', 'skinIndex', 'skinWeight']) g.setAttribute(key, geo.attributes[key])
    g.setAttribute('reference', lookup)
  }
  shell.setAttribute('armProfile', sideArm)
  shell.setAttribute('position', source)
  shell.setAttribute('normal', normal)
  shell.setIndex(geo.index)
  cloth.setAttribute('position', raised)
  cloth.setAttribute('color', colors)
  const remaining: number[] = [],
    index = geo.index!.array
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i],
      b = index[i + 1],
      c = index[i + 2]
    if (Math.max(colors.getW(a), colors.getW(b), colors.getW(c)) >= 0.5) remaining.push(a, b, c)
  }
  cloth.setIndex(remaining)
  cloth.computeVertexNormals()
  function layer(g: THREE.BufferGeometry, suit: boolean) {
    const m = new THREE.MeshPhysicalMaterial(
      suit
        ? {
            color: '#303c51',
            map: textures.suitColor,
            roughness: 0.8,
            normalMap: textures.suitNormal,
            normalScale: new THREE.Vector2(0.56, 0.56),
            vertexColors: true,
            alphaTest: 0.5,
            side: THREE.DoubleSide,
          }
        : {
            color: '#e4c4ae',
            map: textures.skinColor,
            roughness: 0.66,
            bumpMap: textures.skinDetail,
            bumpScale: 0.0012,
          },
    )
    m.onBeforeCompile = shader => {
      shader.uniforms.damageSheet = { value: textures.damage }
      shader.vertexShader =
        'attribute vec4 reference; varying vec4 vSource; attribute vec3 armProfile; varying vec3 vArm;\n' +
        shader.vertexShader.replace(
          '#include <uv_vertex>',
          '#include <uv_vertex>\n vSource = reference; vArm = armProfile;',
        )
      shader.fragmentShader =
        'uniform sampler2D damageSheet; varying vec4 vSource; varying vec3 vArm;\n' +
        shader.fragmentShader.replace(
          '#include <map_fragment>',
          `
          #include <map_fragment>
          vec3 sampleColor = texture2D(damageSheet,vSource.xy).rgb;
          float warmth = (sampleColor.r-sampleColor.b)/max(.005,sampleColor.r);
          #ifdef USE_COLOR_ALPHA
            float fabric = 1.-smoothstep(-.12,.22,warmth);
            diffuseColor.rgb = mix(diffuseColor.rgb, sampleColor * 1.35, fabric*vSource.z*.84);
          #else
            float skin = smoothstep(.36,.58,warmth)*smoothstep(.19,.42,sampleColor.g/max(.01,sampleColor.r));
            skin *= smoothstep(.085,.245,sampleColor.r);
            diffuseColor.rgb = mix(diffuseColor.rgb, sampleColor, skin*vSource.z*.84);
            if (vArm.z > .001) {
              vec3 side = texture2D(damageSheet,vArm.xy).rgb;
              float muscle = smoothstep(.08,.22,side.r-side.b)*smoothstep(.21,.41,side.g/max(.01,side.r));
              diffuseColor.rgb = mix(diffuseColor.rgb,side,vArm.z*muscle*.83);
            }
            diffuseColor.rgb *= mix(vec3(1.),vec3(.69,.86,.9),vSource.w);
          #endif
        `,
        )
    }
    const mesh = new THREE.SkinnedMesh(g, m)
    mesh.bind(body.skeleton, body.bindMatrix)
    mesh.name = suit ? 'Suit_D100' : 'Body'
    mesh.frustumCulled = false
    mesh.castShadow = mesh.receiveShadow = true
    layers.add(mesh)
  }
  layer(shell, false)
  layer(cloth, true)
  const ends = new THREE.BufferGeometry()
  ends.setAttribute('position', new THREE.Float32BufferAttribute(fray, 3))
  ends.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(bones, 4))
  ends.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4))
  const threads = new THREE.SkinnedMesh(ends, new THREE.MeshBasicMaterial({ color: '#514653', side: THREE.DoubleSide }))
  threads.name = 'LooseThreads'
  threads.bind(body.skeleton, body.bindMatrix)
  threads.frustumCulled = false
  layers.add(threads)
  body.parent!.add(layers)
  return layers
}
