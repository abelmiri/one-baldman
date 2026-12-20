import * as THREE from 'three'
import { CITY_SCALE } from '../world/cityLayout.ts'

export const fountain = { x: 6, z: -39.65, lip: 0.66, top: 1.38 }
const streams = 8
const drops = 64
const spray = 12
const period = 0.32
const plume = 112

// Each stream has one contact regardless of particle density or frame rate.
export class FountainSpray extends THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> {
  readonly hits = Array.from({ length: streams }, () => new THREE.Vector4())
  private positions = new THREE.BufferAttribute(new Float32Array((streams * (drops + spray) + plume) * 3), 3).setUsage(
    THREE.DynamicDrawUsage,
  )

  constructor() {
    super(
      new THREE.BufferGeometry(),
      new THREE.PointsMaterial({
        color: '#baf6ff',
        size: 0.23,
        transparent: true,
        opacity: 0.76,
        depthWrite: false,
      }),
    )
    this.geometry.setAttribute('position', this.positions)
    this.material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <alphatest_fragment>',
        `
        diffuseColor.a *= 1. - smoothstep(.28, .5, length(gl_PointCoord - .5));
        #include <alphatest_fragment>`,
      )
    }
    this.frustumCulled = false
    this.renderOrder = 2
  }

  update(time: number, height: (point: THREE.Vector4) => number) {
    let index = 0
    for (let i = 0; i < streams; i++) {
      const angle = ((i + 0.5) * Math.PI * 2) / streams
      const dx = Math.cos(angle),
        dz = Math.sin(angle)
      const phase = time / period + i * 0.618
      const hit = this.hits[i]
      hit.set(
        (fountain.x + dx * 1.12) * CITY_SCALE,
        fountain.top * CITY_SCALE,
        (fountain.z + dz * 1.12) * CITY_SCALE,
        phase % 1,
      )
      hit.y = height(hit)
      if (!this.visible) {
        hit.w = -1
        continue
      }
      const start = fountain.top * CITY_SCALE
      const fall = start - hit.y
      const flight = (1 + Math.sqrt(1 + 19.62 * Math.max(0, fall))) / 9.81
      for (let j = 0; j < drops; j++) {
        const t = (time / 0.77 + j / drops + i * 0.37) % 1
        const back = (1 - t) * (1.12 - fountain.lip) * CITY_SCALE
        const spread = Math.sin(j * 17 + i) * (0.018 + t * 0.05)
        this.positions.setXYZ(
          index++,
          hit.x - dx * back - dz * spread,
          start - fall * t * t + flight * t * (1 - t),
          hit.z - dz * back + dx * spread,
        )
      }
      for (let j = 0; j < spray; j++) {
        const t = (phase + j / spray) % 1
        const a = j * 2.4 + i
        const radius = t * (0.24 + 0.15 * Math.cos(j * 3))
        this.positions.setXYZ(
          index++,
          hit.x + Math.cos(a) * radius,
          hit.y + t * (1 - t) * (0.42 + 0.32 * Math.sin(j)),
          hit.z + Math.sin(a) * radius,
        )
      }
    }
    for (let i = 0; i < plume; i++) {
      const t = (time / 0.86 + i / plume) % 1
      const angle = i * 2.4
      const radius = t * (0.62 + 0.36 * Math.sin(i))
      this.positions.setXYZ(
        index++,
        fountain.x * CITY_SCALE + radius * Math.cos(angle),
        fountain.top * CITY_SCALE + t * (1 - t) * (3.6 + Math.sin(i)),
        fountain.z * CITY_SCALE + radius * Math.sin(angle),
      )
    }
    this.positions.needsUpdate = true
  }
}

export const fountainShader = /* glsl */ `
#ifdef FOUNTAIN
uniform vec4 hits[${streams}];
vec3 cascade(vec2 point, inout vec3 normal) {
  vec2 slope = vec2(0.);
  float foam = 0.;
  for(int i=0;i<${streams};i++){
    if(hits[i].w < 0.) continue;
    vec2 d = point - hits[i].xz;
    float r = length(d);
    float wave = cos(6.283185 * (r / .57 - hits[i].w));
    float fade = 1. - smoothstep(.12, 1.14, r);
    slope += .26 * wave * fade * d / max(.07, r);
    foam += fade * (.13 * pow(max(wave,0.),4.) + .68 * (1. - smoothstep(.04,.34,r)));
  }
  normal = normalize(normal + vec3(slope.x, 0., slope.y));
  return foam * vec3(.64,.86,.89);
}
#endif
`
