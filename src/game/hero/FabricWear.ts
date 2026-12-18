import * as THREE from 'three'

function fabricMap(size: number) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const map = new THREE.CanvasTexture(canvas)
  map.flipY = false
  map.anisotropy = 4
  return map
}

// Paint only on a stage transition. Alpha testing trims the same outline in the
// colour and shadow passes, leaving all sewn particles in the solver intact.
export class CapeFabric {
  readonly map = fabricMap(512)

  private weave = new ImageData(512, 512)

  constructor() {
    const weave = this.weave
    for (let y = 0; y < 512; y++) {
      for (let x = 0; x < 512; x++) {
        const index = (y * 512 + x) * 4
        const ridge = (Math.abs(x % 12 - 6) + y) % 6
        const thread = 144 + (ridge < 2 ? 39 : ridge === 2 ? -32 : 0) + ((x * 7 + y * 13) % 19)
        weave.data[index] = thread
        weave.data[index + 1] = thread * .81
        weave.data[index + 2] = thread * .78
        weave.data[index + 3] = 255
      }
    }
  }

  setWear(stage: number) {
    const ctx = this.map.image.getContext('2d')!
    ctx.putImageData(this.weave, 0, 0)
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
    const cut = () => {
      ctx.closePath()
      ctx.globalCompositeOperation = 'source-atop'
      ctx.strokeStyle = '#492927'
      ctx.lineWidth = 5
      ctx.stroke()
      ctx.strokeStyle = '#efa67d'
      ctx.lineWidth = 2
      ctx.setLineDash([2, 4])
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalCompositeOperation = 'destination-out'
      ctx.fill()
      ctx.globalCompositeOperation = 'source-over'
    }
    if (stage) {
      ctx.beginPath()
      ctx.moveTo(-2, 516)
      for (let x = -2; x <= 514; x += 2) {
        const ragged = 5 * Math.sin(.56 * x) + 4 * Math.sin(2.14 * x) + 2 * Math.cos(5.1 * x)
        let y = [512, 516, 498, 450, 289, 106][stage] + stage * (8 * Math.sin(x * .046) + ragged * .64)
        for (const [center, start, depth] of [[85, 1, 50], [332, 1, 36], [220, 2, 54], [459, 3, 49], [157, 4, 33]]) {
          const size = Math.max(0, stage + 1 - start)
          y -= depth * size * Math.max(0, 1 - Math.abs(x - center) / (1 + 9 * size))
        }
        ctx.lineTo(x, Math.max(18 + Math.abs(ragged), y))
      }
      ctx.lineTo(514, 516)
      cut()
      for (const [x, y, start] of [[119, 257, 3], [380, 181, 3], [262, 100, 4]]) {
        if (stage < start) continue
        ctx.beginPath()
        for (let i = 0; i < 48; i++) {
          const angle = i * Math.PI / 24
          const radius = (stage - start + 1) * (12 + 3 * Math.sin(i * 42))
          const dy = radius * 2 * Math.sin(angle)
          ctx.lineTo(x + radius * Math.cos(angle) + .36 * dy, y + dy)
        }
        cut()
      }
    }
    this.map.needsUpdate = true
  }
}

// Each sleeve, joint and torso panel has its own UV tile in one shared mask.
// Red exposes skin, green marks the frayed edge and blue darkens scuffed cloth.
export class SuitWear {
  private mask = fabricMap(1024)
  private panels: string[] = []

  constructor(material: THREE.MeshPhysicalMaterial) {
    material.onBeforeCompile = shader => {
      shader.uniforms.wearMask = { value: this.mask }
      shader.vertexShader = 'attribute vec2 panelUv; varying vec2 vPanel;\n' +
        shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n vPanel = panelUv;')
      shader.fragmentShader = 'uniform sampler2D wearMask; varying vec2 vPanel;\n' +
        shader.fragmentShader.replace('#include <map_fragment>', `
          #include <map_fragment>
          vec3 wear = texture2D(wearMask, vPanel).rgb;
          diffuseColor.rgb *= 1. - wear.b * .74;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.38, .44, .53), wear.g);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.72, .39, .235), wear.r);
        `)
    }
    material.customProgramCacheKey = () => 'tailored-suit'
  }

  bind(name: string, geometry: THREE.BufferGeometry) {
    const tile = this.panels.push(name) - 1
    const uv = geometry.getAttribute('uv')
    const panel = new THREE.BufferAttribute(new Float32Array(2 * uv.count), 2)
    for (let i = 0; i < uv.count; i++) {
      panel.setXY(i, (tile % 4 + .02 + uv.getX(i) * .96) / 4,
        (Math.floor(tile / 4) + .02 + (1 - uv.getY(i)) * .96) / 4)
    }
    geometry.setAttribute('panelUv', panel)
  }

  setWear(stage: number) {
    const ctx = this.mask.image.getContext('2d')!
    ctx.fillStyle = 'black'
    ctx.fillRect(0, 0, 1024, 1024)
    this.panels.forEach((name, tile) => {
      ctx.save()
      ctx.translate(tile % 4 * 256, Math.floor(tile / 4) * 256)
      ctx.beginPath()
      ctx.rect(0, 0, 256, 256)
      ctx.clip()
      if (stage >= (name.startsWith('right') ? 4 : 5) && /UpperArm|Forearm|Shoulder/.test(name)) {
        ctx.fillStyle = '#ff0000'
        ctx.fillRect(0, 0, 256, 256)
      } else {
        // Scattered pale thread ends grow denser as the suit is abraded.
        ctx.strokeStyle = '#004000'
        for (let j = 0; j < stage * 9; j++) {
          const x = (tile * 49 + j * 93) % 256, y = (j * j * 27 + tile * 73) % 256
          ctx.beginPath()
          ctx.moveTo(x, y)
          ctx.lineTo(x + 2 + j % 4, y - 3)
          ctx.lineTo(x + 4 + j % 6, y - 7)
          ctx.stroke()
        }
        // Two seams run down the sides of each limb.
        ctx.fillStyle = '#000072'
        ctx.fillRect(64, 0, 1.5, 256)
        ctx.fillRect(192, 0, 1.5, 256)
        const first = name === 'chest' || name === 'rightUpperArm' || name === 'rightThigh' ? 1
          : /Thigh|abdomen/.test(name) ? 2 : 2 + tile % 3
        for (let i = 0; i <= stage - first; i++) {
          const severity = stage - first - i + 1
          const x = (i === 0 && /Thigh|abdomen|UpperArm/.test(name)) ? 127 : (tile * 73 + i * 137 + 22) % 256, y = 60 + (tile * 61 + i * 43) % 136
          const width = 17 + severity * 8, height = severity ** 1.7 * 2.8
          for (const shift of [-246, 0, 246]) {
            ctx.beginPath()
            for (const side of [-1, 1]) {
              for (let j = -18; j <= 18; j++) {
                const t = side * j / 18
                const fray = Math.sin(j * 51 + tile) * 2 + Math.sin(j * 35 + i) * severity * 1.28
                ctx.lineTo(x + shift + width * t, y + t * width * (i % 2 ? .72 : -.56)
                  + fray + side * height * (1 - Math.abs(t)))
              }
            }
            ctx.closePath()
            ctx.lineJoin = 'round'
            ctx.strokeStyle = '#0000f0'
            ctx.lineWidth = 5
            ctx.stroke()
            ctx.strokeStyle = '#009100'
            ctx.lineWidth = 2.5
            ctx.stroke()
            ctx.fillStyle = '#ff0000'
            ctx.fill()
          }
        }
      }
      ctx.restore()
    })
    this.mask.needsUpdate = true
  }

  dispose() { this.mask.dispose() }
}
