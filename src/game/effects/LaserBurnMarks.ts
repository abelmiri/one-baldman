import * as THREE from 'three'

/** One shared clock heats static marks without re-uploading their transforms. */
export class LaserBurnMarks extends THREE.InstancedMesh<THREE.CircleGeometry, THREE.ShaderMaterial> {
  private heat: THREE.InstancedBufferAttribute
  private pose = new THREE.Object3D()
  private surfaceAxis = new THREE.Vector3(0, 0, 1)

  constructor(capacity: number, radius: number, meltTime: number) {
    const heat = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1)
    const geometry = new THREE.CircleGeometry(radius + 0.05, 24)
    geometry.setAttribute('burnHeat', heat)
    const material = new THREE.ShaderMaterial({
      uniforms: { burnTime: { value: 0 }, meltTime: { value: meltTime } },
      vertexShader: `attribute float burnHeat;
        uniform float burnTime, meltTime;
        varying vec2 spotUv; varying float heat;
        void main() {
          spotUv = uv; heat = clamp((burnTime - burnHeat) / meltTime, 0.0, 1.0);
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `varying vec2 spotUv; varying float heat;
        void main() {
          float glow = 1.0 - smoothstep(0.2, 1.0, length(spotUv * 2.0 - 1.0));
          vec3 color = mix(vec3(0.8, 0.005, 0.0), vec3(1.0, 0.25, 0.015), heat * heat * glow);
          gl_FragColor = vec4(color, glow * (0.32 + 0.16 * heat));
        }`,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    super(geometry, material, capacity)
    this.heat = heat
    this.name = 'laser-burning-surfaces'
    this.userData.worldSpaceEffect = true
    this.count = 0
    this.frustumCulled = false
    this.renderOrder = 2
    this.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.heat.setUsage(THREE.DynamicDrawUsage)
  }

  updateMark(index: number, point: THREE.Vector3, normal: THREE.Vector3, startedAt: number) {
    this.pose.position.copy(point).addScaledVector(normal, 0.006)
    this.pose.quaternion.setFromUnitVectors(this.surfaceAxis, normal)
    this.pose.updateMatrix()
    this.setMatrixAt(index, this.pose.matrix)
    this.heat.setX(index, startedAt)
    this.instanceMatrix.addUpdateRange(index * 16, 16)
    this.heat.addUpdateRange(index, 1)
    this.instanceMatrix.needsUpdate = this.heat.needsUpdate = true
  }

  override dispose() {
    this.removeFromParent()
    this.geometry.dispose()
    this.material.dispose()
    return super.dispose()
  }
}
