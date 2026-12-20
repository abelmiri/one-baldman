import * as THREE from 'three'

const CAPACITY = 4096

/** Soft, irregular charcoal patches on the lawn, retained after the flames die. */
export class GrassScorch extends THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  private cursor = 0
  private pose = new THREE.Object3D()

  constructor(root: THREE.Group) {
    super(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        vertexShader: `
        varying vec2 p;
        void main() {
          p = uv * 2. - 1.;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.);
        }`,
        fragmentShader: `
        varying vec2 p;
        void main() {
          float d = length(p) + .065 * sin(p.x*13. + sin(p.y*8.)) + .05 * sin(p.y*21. - p.x*5.);
          float edge = smoothstep(.34, .94, d);
          gl_FragColor = vec4(mix(vec3(.016,.012,.009), vec3(.14,.059,.013), edge), .94*(1.-edge));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      }),
      CAPACITY,
    )
    this.name = 'scorched-grass'
    this.userData.worldSpaceEffect = true
    this.frustumCulled = false
    this.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.reset()
    root.add(this)
  }

  mark(point: THREE.Vector3, height: number) {
    this.pose.position.set(point.x, height + 0.008, point.z)
    this.pose.rotation.set(-Math.PI / 2, 0, this.cursor * 2.4)
    this.pose.scale.set(4.5, 3.9, 1)
    this.pose.updateMatrix()
    const index = this.cursor++ % CAPACITY
    this.setMatrixAt(index, this.pose.matrix)
    this.instanceMatrix.addUpdateRange(index * 16, 16)
    this.instanceMatrix.needsUpdate = true
    this.count = Math.min(CAPACITY, this.cursor)
    this.visible = true
  }

  reset() {
    this.visible = false
    this.count = this.cursor = 0
    this.instanceMatrix.clearUpdateRanges()
  }

  override dispose() {
    this.removeFromParent()
    this.geometry.dispose()
    this.material.dispose()
    return super.dispose()
  }
}
