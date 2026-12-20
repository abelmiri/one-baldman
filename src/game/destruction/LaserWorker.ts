import * as THREE from 'three'
import { carve, reviveSolid, type CarveInput, type CarveReply, type CarveRequest } from './LaserCarving'
import { laserSolid, type LaserSolid, type SolidConnections } from './LaserGeometry'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<CarveRequest>) => void
  postMessage: (value: CarveReply, transfer?: ArrayBuffer[]) => void
}

type SnapshotSource = { solids: LaserSolid[]; edges: Uint32Array }
let latest: { id: number; sources: SnapshotSource[][] } | undefined

function restoreSnapshot({ solids, edges }: SnapshotSource) {
  const connections: SolidConnections = new Map(solids.map(cell => [cell, new Set<LaserSolid>()]))
  for (let i = 0; i < edges.length; i += 2) {
    const a = solids[edges[i]],
      b = solids[edges[i + 1]]
    connections.get(a)!.add(b)
    connections.get(b)!.add(a)
  }
  return { solids, connections }
}

scope.onmessage = ({ data }) => {
  if ('release' in data) {
    if (latest?.id === data.release) latest = undefined
    return
  }
  const { id, sources } = data
  try {
    const snapshots: SnapshotSource[][] = []
    const results = sources.map(source => {
      let input: CarveInput
      if ('snapshot' in source) {
        const { job, source: index, group } = source.snapshot
        const cached = latest?.id === job ? latest.sources[index]?.[group] : undefined
        if (!cached) throw new Error('Missing carve snapshot')
        input = { ...source, ...restoreSnapshot(cached) }
      } else {
        input = source
        input.solids.forEach(reviveSolid)
      }
      if (input.parts) {
        const templates = new Map<Float32Array, THREE.BufferGeometry>()
        input.solids = input.parts.map(part => {
          let geometry = templates.get(part.positions)
          if (!geometry) {
            geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(part.positions, 3))
            templates.set(part.positions, geometry)
          }
          return laserSolid(
            geometry,
            new THREE.Matrix4().fromArray(part.matrix),
            new THREE.Color().fromArray(part.color),
            part.structural,
          )
        })
        templates.forEach(geometry => geometry.dispose())
      }
      if (input.shatterAt) Object.setPrototypeOf(input.shatterAt, THREE.Vector3.prototype)
      for (const shot of input.shots) {
        Object.setPrototypeOf(shot.point, THREE.Vector3.prototype)
        Object.setPrototypeOf(shot.direction, THREE.Vector3.prototype)
        if (shot.surfaceNormal) Object.setPrototypeOf(shot.surfaceNormal, THREE.Vector3.prototype)
      }
      const result = carve(input)
      snapshots.push(
        result.groups.map((group, i) => {
          const local = result.localSolids[i]
          // Match the connection order of the main-thread chunk. Its edge buffers are transferred.
          let edges: Uint32Array
          if (result.groups.length === 1 && !local) {
            const localIndices = new Uint32Array(group.length)
            group.forEach((index, localIndex) => {
              localIndices[index] = localIndex
            })
            edges = result.edges.map(index => localIndices[index])
          } else edges = result.groupInfo[i].edges.slice()
          const solids =
            local ??
            group.map(index => {
              const cell = result.solids[index]
              return typeof cell === 'number' ? input.solids[cell] : cell
            })
          return { solids, edges }
        }),
      )
      return result
    })
    const buffers = results.flatMap(result => [
      result.edges.buffer as ArrayBuffer,
      ...result.groupInfo.map(group => group.edges.buffer as ArrayBuffer),
      ...result.geometry.flatMap(
        geometry =>
          [
            geometry.position.buffer,
            geometry.color.buffer,
            geometry.normal.buffer,
            geometry.index.buffer,
          ] as ArrayBuffer[],
      ),
      ...result.physics.flatMap(group =>
        group.flatMap(mesh => (mesh ? ([mesh.vertices.buffer, mesh.indices.buffer] as ArrayBuffer[]) : [])),
      ),
    ])
    latest = { id, sources: snapshots }
    scope.postMessage({ id, results }, buffers)
  } catch (error) {
    scope.postMessage({ id, error: String(error) })
  }
}
