import type { HeroTextures } from './HeroTextures'
import type { CapePattern } from './CapePattern'
import * as THREE from 'three'

function fabricMap(size: number) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const map = new THREE.CanvasTexture(canvas)
  map.flipY = false
  map.anisotropy = 4
  return map
}

// Alpha only frays the selvage of physical cuts. Missing panels have no triangles.
export class CapeFabric {
  readonly map = fabricMap(512)

  private static weave: ImageData

  constructor() {
    if (CapeFabric.weave) return
    const weave = (CapeFabric.weave = new ImageData(512, 512))
    for (let y = 0; y < 512; y++) {
      for (let x = 0; x < 512; x++) {
        // Leave fold shadows to the moving surface and its lighting.
        const index = (y * 512 + x) * 4
        const twill = (x + 2 * y) % 4
        const thread = 148 + (twill < 2 ? 5 : -5) + ((x * 7 + y * 13 + x * y) % 13)
        weave.data[index] = thread
        weave.data[index + 1] = thread * 0.81
        weave.data[index + 2] = thread * 0.78
        weave.data[index + 3] = 255
      }
    }
  }

  setWear(pattern?: CapePattern) {
    const ctx = this.map.image.getContext('2d')!
    ctx.putImageData(CapeFabric.weave, 0, 0)
    // The folded hem is darker than the single layer, with twin stitch lines.
    ctx.strokeStyle = 'rgba(64,24,28,.62)'
    ctx.lineWidth = 12
    ctx.strokeRect(5, -12, 502, 519)
    ctx.lineWidth = 1.5
    ctx.strokeStyle = '#df9871'
    ctx.setLineDash([3, 2])
    ctx.strokeRect(9, 0, 494, 503)
    ctx.strokeRect(4, 0, 504, 508)
    ctx.setLineDash([])
    // Gathered shadows fan out from the two clasps.
    for (let i = 0; i < 4; i++) {
      const y = 50 + i * 64
      ctx.beginPath()
      ctx.moveTo(40, 0)
      ctx.quadraticCurveTo(256, y, 472, 0)
      ctx.strokeStyle = 'rgba(80,30,30,.07)'
      ctx.lineWidth = 4 + i * 2
      ctx.stroke()
    }
    if (pattern) {
      const n = pattern.count - 1
      const size = 512 / n
      const fray = (x: number, y: number, angle: number, seed: number) => {
        ctx.save()
        ctx.translate(x * size, y * size)
        ctx.rotate(angle)
        ctx.beginPath()
        ctx.moveTo(0, 0)
        // Longer splits run up the warp from the broken hem. Side cuts
        // shed shorter threads. Seed in fabric space so fibers stay put.
        const depth = size * (angle === Math.PI ? 0.44 : 0.19)
        const split = 0.5 + 0.32 * Math.sin(seed * 4.37)
        for (let i = 1; i < 48; i++) {
          const t = i / 48
          const fibers = 0.24 + 0.13 * Math.sin(seed + i * 1.77) + 0.11 * Math.sin(i * 0.49 + seed)
          const gap = Math.max(0, 1 - Math.abs(t - split) * 7)
          ctx.lineTo(t * size, depth * Math.sin(Math.PI * t) * (fibers + gap))
        }
        ctx.lineTo(size, 0)
        ctx.closePath()
        ctx.globalCompositeOperation = 'source-atop'
        ctx.strokeStyle = '#532421'
        ctx.lineWidth = 5
        ctx.stroke()
        ctx.strokeStyle = '#cb796b'
        ctx.lineWidth = 1.2
        ctx.stroke()
        ctx.globalCompositeOperation = 'destination-out'
        ctx.fill()
        ctx.restore()
      }
      for (const id of pattern.panels) {
        const x = Math.floor(id / pattern.count),
          y = id % pattern.count
        if (y < n - 1 && !pattern.has(x, y + 1)) fray(x + 1, y + 1, Math.PI, id)
        if (x > 0 && !pattern.has(x - 1, y)) fray(x, y + 1, -Math.PI / 2, id)
        if (x < n - 1 && !pattern.has(x + 1, y)) fray(x + 1, y, Math.PI / 2, id)
        if (y > 0 && !pattern.has(x, y - 1)) fray(x, y, 0, id)
      }
    }
    this.map.needsUpdate = true
  }
}

// The atlas is in cylindrical bind coordinates. A skin opening replaces both
// colour and fabric relief. Frayed edges and loose stitches remain cloth.
export class SuitWear {
  private mask = fabricMap(1024)
  private wear = { value: 0 }

  constructor(material: THREE.MeshPhysicalMaterial, textures: HeroTextures) {
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, {
        wearMask: { value: this.mask },
        abrasion: this.wear,
        clothSheet: { value: textures.tailoring },
        skinSheet: { value: textures.anatomy },
        pores: { value: textures.skinColor },
      })
      const varying = 'varying vec2 vPanel; varying vec3 vCloth; varying vec4 vSkin;\n'
      shader.vertexShader =
        varying +
        'attribute vec2 panelUv; attribute vec3 tailoring; attribute vec4 anatomy;\n' +
        shader.vertexShader.replace(
          '#include <uv_vertex>',
          `
          #include <uv_vertex>
          vPanel = panelUv;
          vCloth = tailoring;
          vSkin = anatomy;
        `,
        )
      shader.fragmentShader =
        varying +
        'uniform sampler2D wearMask, clothSheet, skinSheet, pores; uniform float abrasion;\n' +
        shader.fragmentShader
          .replace(
            '#include <map_fragment>',
            `
          #include <map_fragment>
          vec3 wear = texture2D(wearMask, vPanel).rgb;
          vec3 suit = texture2D(clothSheet, vCloth.xy).rgb;
          float blue = smoothstep(.008,.045,suit.b - suit.r);
          vec3 cloth = mix(diffuseColor.rgb, suit * 1.28, .74 * blue * vCloth.z);
          cloth = mix(cloth, vec3(.105,.099,.085), abrasion * .22);
          cloth *= 1. - wear.b * .8;
          cloth = mix(cloth, vec3(.58,.47,.35), wear.g);
          vec3 flesh = texture2D(pores, vMapUv).rgb * vec3(1.,.82,.74);
          vec3 muscle = texture2D(skinSheet, vSkin.xy).rgb;
          float warm = smoothstep(.08,.26,muscle.r-muscle.b) * smoothstep(.27,.46,muscle.g / max(.01,muscle.r));
          flesh = mix(flesh, muscle, vSkin.z * warm * .76);
          flesh *= mix(vec3(1.), vec3(.63,.82,.89), vSkin.w);
          diffuseColor.rgb = mix(cloth, flesh, wear.r);
        `,
          )
          .replace(
            '#include <normal_fragment_maps>',
            `
          vec3 underlyingNormal = normal;
          #include <normal_fragment_maps>
          normal = normalize(mix(normal, underlyingNormal, .93 * wear.r));
          roughnessFactor = mix(roughnessFactor, .65, wear.r);
        `,
          )
    }
    material.customProgramCacheKey = () => 'tailored-skin'
    this.setWear(0)
  }

  setWear(stage: number) {
    this.wear.value = stage / 5
    const ctx = this.mask.image.getContext('2d')!
    ctx.fillStyle = 'black'
    ctx.fillRect(0, 0, 1024, 1024)
    for (let tile = 0; tile < 5; tile++) {
      ctx.save()
      ctx.translate(((tile % 3) * 1024) / 3, Math.floor(tile / 3) * 512)
      ctx.scale(4 / 3, 2)
      ctx.beginPath()
      ctx.rect(0, 0, 256, 256)
      ctx.clip()
      // The centre of each tile faces forward. The back seam wraps at 0/256.
      ctx.fillStyle = '#000080'
      for (const x of [3, 64, 192, 253]) ctx.fillRect(x, 0, 1, 256)
      // Recessed panel joins with a fine row of topstitching on each side.
      for (const side of [-1, 1]) {
        ctx.save()
        ctx.translate(128, 0)
        ctx.scale(side, 1)
        ctx.beginPath()
        if (tile === 0) {
          ctx.moveTo(49, 0)
          ctx.bezierCurveTo(65, 88, 28, 94, 38, 157)
          ctx.lineTo(56, 218)
        } else {
          ctx.moveTo(18, 0)
          ctx.bezierCurveTo(65, 48, 34, 91, 46, 133)
          ctx.quadraticCurveTo(55, 178, 36, 256)
        }
        ctx.strokeStyle = '#000063'
        ctx.lineWidth = 2.5
        ctx.stroke()
        ctx.strokeStyle = '#000029'
        ctx.lineWidth = 1.2
        ctx.stroke()
        ctx.strokeStyle = '#001300'
        ctx.setLineDash([1.2, 1])
        ctx.lineWidth = 0.55
        ctx.stroke()
        ctx.restore()
      }
      for (let j = 0; j < stage * 18; j++) {
        const x = (tile * 49 + j * 93) % 256,
          y = (j * j * 27 + tile * 73) % 256
        ctx.strokeStyle = '#007000'
        ctx.lineWidth = 0.55
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(x + 2 + (j % 4), y - 3)
        ctx.lineTo(x + 4 + (j % 6), y - 7)
        ctx.stroke()
      }
      const slash = (start: number, x: number, y: number, width: number, height: number, angle: number) => {
        if (stage < start) return
        const scale = 1 + 0.19 * (stage - start)
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(angle)
        ctx.beginPath()
        for (const side of [-1, 1]) {
          for (let j = -26; j <= 26; j++) {
            const t = (side * j) / 26
            const fray = Math.sin(j * 51 + x) * 1.2 + Math.sin(j * 35 + y) * 1.3
            ctx.lineTo(width * t * scale, fray + side * height * scale * (1 - t * t))
          }
        }
        ctx.closePath()
        ctx.lineJoin = 'round'
        ctx.strokeStyle = '#0000f4'
        ctx.lineWidth = 5
        ctx.stroke()
        ctx.strokeStyle = '#00a100'
        ctx.lineWidth = 1.7
        ctx.setLineDash([0.8, 1.2])
        ctx.stroke()
        ctx.setLineDash([])
        ctx.fillStyle = 'red'
        ctx.fill()
        for (let i = 0; i < 9; i++) {
          const t = Math.sin(i * 83.2 + x)
          ctx.lineWidth = 0.52
          ctx.beginPath()
          const edge = height * scale * (1 - t * t)
          ctx.moveTo(t * width * scale, edge)
          ctx.lineTo(t * width * scale - 2, edge + 4 + ((i * 3) % 8))
          ctx.stroke()
        }
        ctx.restore()
      }
      if (tile === 0) {
        slash(1, 148, 112, 22, 3.2, -0.94)
        slash(4, 105, 107, 28, 8, 0.83)
        slash(4, 138, 139, 23, 6, -0.72)
        slash(5, 159, 85, 27, 14, -0.63)
        slash(5, 92, 161, 21, 12, 1.1)
        for (const x of [18, 238]) {
          slash(3, x, 101, 19, 5, x > 128 ? -0.72 : 0.72)
          slash(4, x, 143, 23, 8, x > 128 ? -0.84 : 0.84)
        }
      } else if (tile <= 2) {
        if (tile === 1) {
          slash(1, 101, 91, 23, 6, -0.65)
          slash(3, 92, 92, 30, 12, -0.46)
        } else slash(2, 151, 212, 19, 11, -0.83)
        if (stage >= (tile === 1 ? 4 : 5)) {
          ctx.beginPath()
          ctx.moveTo(0, 0)
          for (let x = 0; x <= 256; x += 2) {
            ctx.lineTo(x, 228 + 4 * Math.sin(x * 0.23) + 6 * Math.sin(x * 13))
          }
          ctx.lineTo(256, 0)
          ctx.fillStyle = 'red'
          ctx.fill()
          ctx.strokeStyle = '#007500'
          ctx.stroke()
        }
      } else {
        if (tile === 3) {
          slash(1, 108, 78, 20, 4, -0.8)
          slash(3, 119, 111, 21, 5, -0.8)
        }
        slash(tile === 4 ? 3 : 4, 128, 181, 24, 16, -0.25)
        slash(4, tile === 3 ? 81 : 175, 83, 21, 30, 0.34)
        slash(5, 229, 104, 35, 18, -0.56)
        slash(5, 22, 165, 31, 7, 0.39)
      }
      ctx.restore()
    }
    this.mask.needsUpdate = true
  }

  dispose() {
    this.mask.dispose()
  }
}
