import * as THREE from 'three'

/** One screen-space draw while time is dilated. Keep the centre clear for aiming. */
export class ImpactFlash {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>

  constructor(scene: THREE.Scene) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1,-1,0, 3,-1,0, -1,3,0], 3))
    const material = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, transparent: true, toneMapped: false,
      uniforms: { intensity: { value: 0 }, phase: { value: 0 }, aspect: { value: 1 } },
      vertexShader: `varying vec2 p;
        void main() {
          p = position.xy;
          gl_Position = vec4(p, 0., 1.);
        }`,
      fragmentShader: `varying vec2 p;
        uniform float intensity, phase, aspect;
        void main() {
          float r = length(p);
          float angle = atan(p.y, p.x + 0.00001) * 32.;
          float bands = sin(angle + sin(angle * 2.1)) + sin(angle * 3.7);
          float streak = smoothstep(1.05, 2., bands) * smoothstep(.35, 1.18, r + .09 * bands - phase * .19);
          float edge = smoothstep(.29, 1.3, r);
          float distanceToRing = length(p * vec2(aspect, 1.)) - .08 - phase * 3.2;
          float wave = (1. - smoothstep(.0, .065, abs(distanceToRing))) * (1. - phase);
          float light = clamp(.75 * streak + wave + .35 * exp(-phase * 14.), 0., 1.);
          vec3 tint = mix(vec3(.016, .072, .21), vec3(.68, .96, 1.), light);
          gl_FragColor = vec4(tint, intensity * (.05 + .59 * edge + .38 * light));
          #include <colorspace_fragment>
        }`,
    })
    this.mesh = new THREE.Mesh(geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 10000
    this.mesh.visible = false
    scene.add(this.mesh)
  }

  update(scale: number, phase: number, aspect: number) {
    this.mesh.visible = scale < 1
    const u = this.mesh.material.uniforms
    u.intensity.value = 1 - scale
    u.phase.value = phase
    u.aspect.value = aspect
  }

  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
