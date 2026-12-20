import * as THREE from 'three'
import type { HeroTextures } from './HeroTextures'

// Reuse the suit sheets for the grain, creases, and accumulated dust on
// the boots. Bind-space sampling keeps the grain fixed as the ankle flexes.
export function bootLeather(base: THREE.MeshPhysicalMaterial, textures: HeroTextures) {
  const material = base.clone()
  material.roughness = 0.56
  const dirt = { value: 0 }
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, {
      cleanBoot: { value: textures.tailoring },
      wornBoot: { value: textures.damage },
      dirt,
    })
    shader.vertexShader =
      'attribute vec3 leather; attribute vec2 creases; varying vec3 vBoot; varying vec2 vCreases;\n' +
      shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n vBoot = leather; vCreases = creases;')
    shader.fragmentShader =
      'uniform sampler2D cleanBoot, wornBoot; uniform float dirt; varying vec3 vBoot; varying vec2 vCreases;\n' +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `
        #include <map_fragment>
        vec3 clean = texture2D(cleanBoot, vBoot.xy).rgb;
        vec3 worn = texture2D(wornBoot, vCreases).rgb;
        vec3 grain = mix(clean, worn, dirt);
        float leatherWeight = smoothstep(.16, .37, (grain.r - grain.g) / max(grain.r, .01));
        diffuseColor.rgb = mix(diffuseColor.rgb, grain * 1.17, leatherWeight * vBoot.z);
      `,
      )
  }
  material.customProgramCacheKey = () => 'boot-leather'
  return {
    material,
    setWear(stage: number) {
      dirt.value = (stage / 5) ** 2
      material.color.set(stage < 4 ? '#9e382e' : '#65332e')
    },
    map(geometry: THREE.BufferGeometry, sign: number, foot: boolean) {
      const pos = geometry.getAttribute('position')
      const uv = new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3)
      const creases = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2)
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i),
          y = pos.getY(i),
          z = pos.getZ(i)
        const height = THREE.MathUtils.clamp((0.15 - y) / 0.425, 0, 1)
        const row = foot ? THREE.MathUtils.clamp(937 - y * 298 + z * 167, 910, 980) : 757 + height * 162
        const center = foot ? 282 : 310 - height * 21
        const sample = center - sign * x * (foot ? 208 : 226)
        const bootY = foot ? THREE.MathUtils.clamp(666 - y * 194 + z * 104, 648, 692) : 531 + height * 115
        const bootX = foot ? 447 : 455 - height * 6
        creases.setXY(i, (bootX - sign * x * 206) / 2172, 1 - bootY / 724)
        uv.setXYZ(
          i,
          sample / 1536,
          1 - row / 1024,
          foot ? 0.25 : 0.47 + 0.38 * THREE.MathUtils.smoothstep(z, -0.04, 0.1),
        )
      }
      geometry.setAttribute('leather', uv)
      geometry.setAttribute('creases', creases)
    },
  }
}
