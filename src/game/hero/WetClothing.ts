import * as THREE from 'three'

// Store contact time on the garment so the wet edge follows bending joints and cape folds.
export class WetClothing {
  private clock = { value: 0 }
  private pieces = new Map<THREE.Mesh, THREE.BufferAttribute>()
  private point = new THREE.Vector3()
  private heights = new Map<number, number | undefined>()
  private sampled = -Infinity

  add(mesh: THREE.Mesh) {
    const position = mesh.geometry.getAttribute('position')
    if (!position || this.pieces.has(mesh)) return
    const contact = new THREE.BufferAttribute(new Float32Array(position.count).fill(-11), 1)
    contact.setUsage(THREE.DynamicDrawUsage)
    mesh.geometry.setAttribute('wetAt', contact)
    this.pieces.set(mesh, contact)
  }

  shade(material: THREE.MeshStandardMaterial) {
    const compile = material.onBeforeCompile
    const clock = this.clock
    const key = material.customProgramCacheKey()
    material.customProgramCacheKey = () => key + '-wet'
    material.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer)
      shader.uniforms.wetTime = clock
      shader.vertexShader =
        'attribute float wetAt; uniform float wetTime; varying float wetAmount;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `
          #include <begin_vertex>
          wetAmount = 1.0 - smoothstep(7.0, 10.0, wetTime - wetAt);`,
        )
      shader.fragmentShader =
        'varying float wetAmount;\n' +
        shader.fragmentShader.replace(
          '#include <roughnessmap_fragment>',
          `
          #include <roughnessmap_fragment>
          diffuseColor.rgb *= 1.0 - 0.46 * wetAmount;
          roughnessFactor = mix(roughnessFactor, 0.24, wetAmount);`,
        )
    }
  }

  update(time: number, near: boolean, surface: (p: THREE.Vector3) => number | undefined) {
    this.clock.value = time
    if (!near || time - this.sampled < 1 / 20) return
    this.sampled = time
    this.heights.clear()
    const p = this.point
    for (const [mesh, contact] of this.pieces) {
      if (!mesh.visible) continue
      mesh.updateWorldMatrix(true, false)
      if (mesh instanceof THREE.SkinnedMesh) {
        for (const bone of mesh.skeleton.bones) bone.updateWorldMatrix(true, false)
        mesh.updateMatrixWorld(true)
      }
      let changed = false
      for (let i = 0; i < contact.count; i++) {
        mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld)
        // Share density-column queries between nearby vertices in the same 5 cm cell.
        const cell = Math.floor(p.x * 20) * 100000 + Math.floor(p.z * 20)
        if (!this.heights.has(cell)) this.heights.set(cell, surface(p))
        const height = this.heights.get(cell)
        if (height !== undefined && p.y <= height) {
          contact.setX(i, time)
          changed = true
        }
      }
      if (changed) contact.needsUpdate = true
    }
  }
}
