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
    const weave = CapeFabric.weave = new ImageData(512, 512)
    for (let y = 0; y < 512; y++) {
      const t = y / 511
      for (let x = 0; x < 512; x++) {
        const u = x / 511
        const fold = .5 + .5 * Math.cos(9 * Math.PI * u + .56 * Math.sin(u * 15 + t * 4))
        const cowl = .5 + .5 * Math.cos(t * 51 + 7 * (2 * u - 1) ** 2)
        const shade = 1 - .38 * fold ** 3 - .52 * cowl ** 3 * Math.exp(-t * 5)
        const index = (y * 512 + x) * 4
        const ridge = (Math.abs(x % 12 - 6) + y) % 6
        const damask = Math.cos((Math.abs(x % 40 - 20) - y) * Math.PI / 10)
        const thread = shade * (136 + 22 * damask + (ridge < 2 ? 42 : ridge === 2 ? -30 : 0) + ((x * 7 + y * 13) % 19))
        weave.data[index] = thread
        weave.data[index + 1] = thread * .81
        weave.data[index + 2] = thread * .78
        weave.data[index + 3] = 255
      }
    }
  }

  setWear(pattern?: CapePattern) {
    const ctx = this.map.image.getContext('2d')!
    ctx.putImageData(CapeFabric.weave, 0, 0)
    ctx.lineWidth = 1.5
    ctx.strokeStyle = '#ae8171'
    ctx.setLineDash([3, 2])
    ctx.strokeRect(10, 0, 492, 502)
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
        for (let i = 1; i < 32; i++) {
          const t = i / 32
          const length = Math.sin(Math.PI * t) * (6 + 3 * Math.sin(seed + i * 1.77) + 3 * Math.sin(i * .49))
          ctx.lineTo(t * size, Math.max(0, length))
        }
        ctx.lineTo(size, 0)
        ctx.closePath()
        ctx.globalCompositeOperation = 'source-atop'
        ctx.strokeStyle = '#532421'
        ctx.lineWidth = 5
        ctx.stroke()
        ctx.strokeStyle = '#ffae69'
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.globalCompositeOperation = 'destination-out'
        ctx.fill()
        ctx.restore()
      }
      for (const id of pattern.panels) {
        const x = Math.floor(id / pattern.count), y = id % pattern.count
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
        wearMask: { value: this.mask }, abrasion: this.wear,
        clothSheet: { value: textures.tailoring }, skinSheet: { value: textures.anatomy },
        pores: { value: textures.skinColor },
      })
      const varying = 'varying vec2 vPanel; varying vec3 vCloth; varying vec4 vSkin;\n'
      shader.vertexShader = varying + 'attribute vec2 panelUv; attribute vec3 tailoring; attribute vec4 anatomy;\n' +
        shader.vertexShader.replace('#include <uv_vertex>', `
          #include <uv_vertex>
          vPanel = panelUv;
          vCloth = tailoring;
          vSkin = anatomy;
        `)
      shader.fragmentShader = varying +
        'uniform sampler2D wearMask, clothSheet, skinSheet, pores; uniform float abrasion;\n' +
        shader.fragmentShader.replace('#include <map_fragment>', `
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
        `).replace('#include <normal_fragment_maps>', `
          vec3 underlyingNormal = normal;
          #include <normal_fragment_maps>
          normal = normalize(mix(normal, underlyingNormal, .93 * wear.r));
          roughnessFactor = mix(roughnessFactor, .65, wear.r);
        `)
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
      ctx.translate(tile % 3 * 1024 / 3, Math.floor(tile / 3) * 512)
      ctx.scale(4 / 3, 2)
      ctx.beginPath()
      ctx.rect(0, 0, 256, 256)
      ctx.clip()
      // The centre of each tile faces forward. The back seam wraps at 0/256.
      ctx.fillStyle = '#000080'
      for (const x of [3, 64, 192, 253]) ctx.fillRect(x, 0, 1, 256)
      for (let j = 0; j < stage * 18; j++) {
        const x = (tile * 49 + j * 93) % 256, y = (j * j * 27 + tile * 73) % 256
        ctx.strokeStyle = '#007000'
        ctx.lineWidth = .55
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(x + 2 + j % 4, y - 3)
        ctx.lineTo(x + 4 + j % 6, y - 7)
        ctx.stroke()
      }
      const slash = (start: number, x: number, y: number, width: number, height: number, angle: number) => {
        if (stage < start) return
        const scale = 1 + .19 * (stage - start)
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(angle)
        ctx.beginPath()
        for (const side of [-1, 1]) {
          for (let j = -26; j <= 26; j++) {
            const t = side * j / 26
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
        ctx.setLineDash([.8, 1.2])
        ctx.stroke()
        ctx.setLineDash([])
        ctx.fillStyle = 'red'
        ctx.fill()
        for (let i = 0; i < 9; i++) {
          const t = Math.sin(i * 83.2 + x)
          ctx.lineWidth = .52
          ctx.beginPath()
          const edge = height * scale * (1 - t*t)
          ctx.moveTo(t * width * scale, edge)
          ctx.lineTo(t * width * scale - 2, edge + 4 + (i*3)%8)
          ctx.stroke()
        }
        ctx.restore()
      }
      if (tile === 0) {
        slash(1, 148, 112, 22, 3.2, -.94)
        slash(4, 105, 107, 28, 8, .83)
        slash(4, 138, 139, 23, 6, -.72)
        slash(5, 159, 85, 27, 14, -.63)
        slash(5, 92, 161, 21, 12, 1.1)
        for (const x of [18, 238]) {
          slash(3, x, 101, 19, 5, x > 128 ? -.72 : .72)
          slash(4, x, 143, 23, 8, x > 128 ? -.84 : .84)
        }
      } else if (tile <= 2) {
        if (tile === 1) {
          slash(1, 101, 91, 23, 6, -.65)
          slash(3, 92, 92, 30, 12, -.46)
        } else slash(2, 151, 212, 19, 11, -.83)
        if (stage >= (tile === 1 ? 4 : 5)) {
          ctx.beginPath()
          ctx.moveTo(0, 0)
          for (let x = 0; x <= 256; x += 2) {
            ctx.lineTo(x, 228 + 4 * Math.sin(x * .23) + 6 * Math.sin(x * 13))
          }
          ctx.lineTo(256, 0)
          ctx.fillStyle = 'red'
          ctx.fill()
          ctx.strokeStyle = '#007500'
          ctx.stroke()
        }
      } else {
        if (tile === 3) {
          slash(1, 108, 78, 20, 4, -.8)
          slash(3, 119, 111, 21, 5, -.8)
        }
        slash(tile === 4 ? 3 : 4, 128, 181, 24, 16, -.25)
        slash(4, tile === 3 ? 81 : 175, 83, 21, 30, .34)
        slash(5, 229, 104, 35, 18, -.56)
        slash(5, 22, 165, 31, 7, .39)
      }
      ctx.restore()
    }
    this.mask.needsUpdate = true
  }

  dispose() { this.mask.dispose() }
}
