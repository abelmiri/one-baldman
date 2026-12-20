import * as THREE from 'three'
import { eyeOrigin } from './Portrait'

// Lid loops wrap the visible cap of the eyeball. The innermost loops roll
// inwards so there is a thickness at the rim even when seen in profile.
function lids(sign: number) {
  const pos: number[] = [],
    closed: number[] = [],
    colors: number[] = [],
    index: number[] = []
  const loops = [
    [20, 7, 6, -1.2, 0x552f26],
    [21, 7.6, 6.6, 1, 0x673e32],
    [22, 9, 8, 2, 0x69402f],
    [24, 11, 10, 2.4, 0x85513c],
    [26, 13, 12, 0.5, 0x804d37],
    [31, 16, 16, -2, 0x925c45],
    [36, 21, 21, -12, 0xb67855],
  ]
  for (const [j, [width, upper, lower, lip, color]] of loops.entries()) {
    const tint = new THREE.Color(color)
    for (let i = 0; i <= 48; i++) {
      const t = (i * Math.PI) / 24,
        c = Math.cos(t),
        s = Math.sin(t)
      for (const blink of [false, true]) {
        const x = width * c
        const rise = s * (s > 0 ? upper : lower)
        const y = 2.3 * c + (blink ? THREE.MathUtils.lerp(-4 * s * s, rise, THREE.MathUtils.smoothstep(j, 1, 5)) : rise)
        const z = Math.sqrt(Math.max(0, 30 * 30 - x * x - y * y)) + lip + 6 * THREE.MathUtils.smoothstep(j, 3, 6)
        const k = 0.025 / 30
        const points = blink ? closed : pos
        points.push(sign * x * k, y * k, z * k)
      }
      colors.push(tint.r, tint.g, tint.b)
      if (j && i) {
        const k = j * 49 + i
        index.push(k - 50, k - 1, k, k - 50, k, k - 49)
      }
    }
  }
  if (sign < 0) index.reverse()
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geo.setIndex(index)
  const target = new THREE.Float32BufferAttribute(closed, 3)
  target.name = sign > 0 ? 'eyeBlinkLeft' : 'eyeBlinkRight'
  geo.morphAttributes.position = [target]
  geo.computeVertexNormals()
  return geo
}

export function fitEyes(head: THREE.Mesh) {
  const globe = new THREE.SphereGeometry(0.025, 40, 28)
  const cornea = new THREE.MeshPhysicalMaterial({ roughness: 0.36, clearcoat: 0.12, clearcoatRoughness: 0.18 })
  cornea.onBeforeCompile = shader => {
    shader.vertexShader =
      'varying vec3 vEye;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vEye = position / .025;')
    shader.fragmentShader =
      'varying vec3 vEye;\n' +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `
      float r = length(vEye.xy);
      float angle = atan(vEye.y,vEye.x);
      float striation = sin(angle*52.+r*13.)*.6 + .4*sin(angle*79.-r*21.);
      vec3 iris = mix(vec3(.026,.054,.072),vec3(.065,.11,.14),.5+.22*striation-vEye.y);
      iris *= 1.-.8*smoothstep(.22,.31,r);
      vec3 sclera = vec3(.41,.34,.30)*(1.-.87*smoothstep(.32,.68,r));
      diffuseColor.rgb = mix(iris*smoothstep(.12,.16,r),sclera,smoothstep(.3,.34,r));
      diffuseColor.rgb +=  .58*(1.-smoothstep(.025,.074,length(vEye.xy-vec2(-.105,.09))));
    `,
      )
  }
  const tissue = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.76, side: THREE.DoubleSide })
  const eyelids: THREE.Mesh[] = []
  for (const sign of [-1, 1]) {
    const eye = new THREE.Mesh(globe, cornea)
    const lid = new THREE.Mesh(lids(sign), tissue)
    eye.name = sign > 0 ? 'left-eye' : 'right-eye'
    lid.name = eye.name + '-lids'
    eye.position.set(sign * eyeOrigin.x, eyeOrigin.y, 0.075)
    lid.position.copy(eye.position)
    head.add(eye, lid)
    eyelids.push(lid)
  }
  let elapsed = 0,
    nextBlink = 2.85,
    cycle = 0
  const intervals = [3.78, 2.48, 4.61, 3.13]
  return (dt: number) => {
    elapsed += dt
    if (elapsed > nextBlink + 0.18) {
      elapsed -= nextBlink
      nextBlink = intervals[cycle++ % intervals.length]
    }
    // The upper lid drops more quickly than it reopens.
    const t = elapsed - nextBlink
    const blink = THREE.MathUtils.smoothstep(t, -0.076, 0) - THREE.MathUtils.smoothstep(t, 0.016, 0.164)
    for (const lid of eyelids) lid.morphTargetInfluences![0] = blink
  }
}
