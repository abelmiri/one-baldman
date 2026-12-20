import * as THREE from 'three'

/** Share one screen-space draw for impact flashes and airborne dust. Keep the centre clear for aiming. */
export class ImpactFlash {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>

  constructor(scene: THREE.Scene) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
    const noise = new THREE.DataTexture(
      Uint8Array.from({ length: 128 * 128 }, () => Math.random() * 256),
      128,
      128,
      THREE.RedFormat,
    )
    noise.wrapS = noise.wrapT = THREE.RepeatWrapping
    noise.minFilter = noise.magFilter = THREE.LinearFilter
    noise.needsUpdate = true
    const material = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      transparent: true,
      toneMapped: false,
      uniforms: {
        intensity: { value: 0 },
        glow: { value: 0 },
        phase: { value: 0 },
        aspect: { value: 1 },
        dust: { value: 0 },
        time: { value: 0 },
        noiseMap: { value: noise },
      },
      vertexShader: `varying vec2 p;
        void main() {
          p = position.xy;
          gl_Position = vec4(p, 0., 1.);
        }`,
      fragmentShader: `varying vec2 p;
        uniform float intensity, glow, phase, aspect, dust, time;
        uniform sampler2D noiseMap;
        vec4 flash() {
          float r = length(p);
          float angle = atan(p.y, p.x + 0.00001) * 32.;
          float bands = sin(angle + sin(angle * 2.1)) + sin(angle * 3.7);
          float streak = smoothstep(1.05, 2., bands) * smoothstep(.35, 1.18, r + .09 * bands - phase * .19);
          float edge = smoothstep(.29, 1.3, r);
          float distanceToRing = length(p * vec2(aspect, 1.)) - .08 - phase * 3.2;
          float wave = (1. - smoothstep(.0, .065, abs(distanceToRing))) * (1. - phase);
          float light = clamp(.75 * streak + wave + glow, 0., 1.);
          vec3 tint = mix(vec3(.016, .072, .21), vec3(.68, .96, 1.), light);
          return vec4(tint, intensity * (.05 + .59 * edge + .38 * light));
        }
        void main() {
          vec4 color = vec4(0.);
          if (intensity > 0.) color = flash();
          if (dust > 0.) {
            vec2 uv = p * vec2(aspect, 1.);
            float haze = texture2D(noiseMap, uv * .023 + time * vec2(.004, -.002)).r;
            float grit = texture2D(noiseMap, uv * 1.35 + time * vec2(-.05, .12)).r;
            float edge = smoothstep(.08, 1.2, length(p));
            float alpha = dust * (.14 + .26 * edge + .22 * haze + .32 * smoothstep(.84, .99, grit));
            vec3 soil = mix(vec3(.12, .085, .055), vec3(.52, .38, .24), haze);
            if (intensity > 0.) {
              float behind = alpha * (1. - color.a);
              color = vec4((color.rgb * color.a + soil * behind) / (color.a + behind), color.a + behind);
            } else {
              color = vec4(soil, alpha);
            }
          }
          gl_FragColor = color;
          #include <colorspace_fragment>
        }`,
    })
    this.mesh = new THREE.Mesh(geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 10000
    this.mesh.visible = false
    scene.add(this.mesh)
  }

  update(scale: number, phase: number, aspect: number, dust = 0, time = 0) {
    this.mesh.visible = scale < 1 || dust > 0.002
    if (!this.mesh.visible) return
    const u = this.mesh.material.uniforms
    u.intensity.value = 1 - scale
    u.glow.value = scale < 1 ? 0.35 * Math.exp(-phase * 14) : 0
    u.phase.value = phase
    u.aspect.value = aspect
    u.dust.value = dust
    u.time.value = time
  }

  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.uniforms.noiseMap.value.dispose()
    this.mesh.material.dispose()
  }
}
