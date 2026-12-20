import * as THREE from 'three'
import { type BreathField, breathShader } from './BlowEffect'
import { uploadInstances } from './InstanceUpdates'

const STRIDE = 7 // centre.xyz, diameter, opacity, smoke fraction, recoil

function dustTexture() {
  const size = 64
  const pixels = new Uint8Array(size * size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / (size - 1)) * 2 - 1,
        v = (y / (size - 1)) * 2 - 1
      const cloud = 0.84 + 0.1 * Math.sin(u * 13 + Math.sin(v * 9)) + 0.06 * Math.cos(v * 17 - u * 5)
      pixels[y * size + x] = Math.round(255 * Math.max(0, 1 - Math.hypot(u, v) / cloud) ** 1.4)
    }
  }
  const texture = new THREE.DataTexture(pixels, size, size, THREE.RedFormat)
  texture.magFilter = texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

function dustMaterial(breath: BreathField) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...breath.uniforms,
      dustMap: { value: dustTexture() },
      tint: { value: new THREE.Color('#c3aa87') },
    },
    vertexShader: /* glsl */ `
      attribute vec4 bounds;
      attribute vec3 appearance;
      uniform vec3 tint;
      varying vec3 vWorld;
      varying vec2 vUv;
      varying vec4 vColor;
      varying float vRecoil;

      void main() {
        vUv = position.xy + .5;
        vRecoil = appearance.z;
        vec2 offset = position.xy * bounds.w;
        vWorld = bounds.xyz + vec3(offset, 0.) * mat3(viewMatrix);
        vec4 center = viewMatrix * vec4(bounds.xyz, 1.);
        center.xy += offset;
        gl_Position = projectionMatrix * center;
        vec3 color = mix(tint, vec3(.085, .09, .095), appearance.y);
        vColor = vec4(color * mix(.85, 1.12, vUv.y), appearance.x);
      }`,
    fragmentShader: /* glsl */ `${breathShader}
      uniform sampler2D dustMap;
      varying vec3 vWorld;
      varying vec2 vUv;
      varying vec4 vColor;
      varying float vRecoil;

      void main() {
        float alpha = texture2D(dustMap, vUv).r * vColor.a;
        if (alpha < .002) discard;
        if (breathStrength > 0.) {
          vec3 radial;
          alpha *= 1. - breathAt(vWorld, radial) * (1. - vRecoil);
        }
        gl_FragColor = vec4(vColor.rgb, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
  })
}

/** Camera-facing puffs share one draw and one contiguous instance upload. */
export class DustSprites extends THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
  private instances: THREE.InstancedInterleavedBuffer
  private center = new THREE.Vector3()
  private view = new THREE.Matrix4()
  private projection = new THREE.Matrix4()

  constructor(capacity: number, breath: BreathField) {
    const geometry = new THREE.InstancedBufferGeometry()
    // Trim the transparent corners without cutting into the circular texture.
    const r = 0.22
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        [-r, -0.5, 0, r, -0.5, 0, 0.5, -r, 0, 0.5, r, 0, r, 0.5, 0, -r, 0.5, 0, -0.5, r, 0, -0.5, -r, 0],
        3,
      ),
    )
    geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7])
    super(geometry, dustMaterial(breath))
    this.instances = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * STRIDE), STRIDE)
    this.instances.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('bounds', new THREE.InterleavedBufferAttribute(this.instances, 4, 0))
    geometry.setAttribute('appearance', new THREE.InterleavedBufferAttribute(this.instances, 3, 4))
    this.name = 'impact-dust'
    this.frustumCulled = false
    this.reset()
  }

  begin(camera: THREE.Camera) {
    this.view.copy(camera.matrixWorldInverse)
    this.projection.copy(camera.projectionMatrix)
    this.count = 0
  }

  addPuff(position: THREE.Vector3, size: number, opacity: number, smoke: number, recoil = 0) {
    if (opacity < 0.003) return
    // A billboard has no depth. A bounding sphere would retain huge, fully
    // invisible sprites behind the camera when flying through a plume.
    const { x, y, z } = this.center.copy(position).applyMatrix4(this.view)
    const p = this.projection.elements
    const w = p[11] * z + p[15]
    if (
      Math.abs(p[10] * z + p[14]) > w ||
      Math.abs(p[0] * x + p[8] * z + p[12]) > w + (p[0] * size) / 2 ||
      Math.abs(p[5] * y + p[9] * z + p[13]) > w + (p[5] * size) / 2
    )
      return

    const data = this.instances.array
    const offset = this.count++ * STRIDE
    position.toArray(data, offset)
    data[offset + 3] = size
    data[offset + 4] = opacity
    data[offset + 5] = smoke
    data[offset + 6] = recoil
  }

  finish() {
    this.geometry.instanceCount = this.count
    this.visible = this.count > 0
    if (this.visible) uploadInstances(this.instances, this.count)
  }

  reset() {
    this.visible = false
    this.geometry.instanceCount = this.count = 0
  }

  dispose() {
    this.removeFromParent()
    this.geometry.dispose()
    this.material.uniforms.dustMap.value.dispose()
    this.material.dispose()
  }
}
