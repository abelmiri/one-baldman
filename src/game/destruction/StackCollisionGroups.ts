import type RAPIER from '@dimforge/rapier3d'

// Group 8 keeps the existing character and cape interactions. Bits 6..14
// distinguish neighbouring falling stacks. Their own storeys are linked by
// the same hinge and never need contact manifolds against one another.
const allocated = new WeakMap<RAPIER.World, number>()
const AVAILABLE = 0x7fc0
const OVERFLOW = 0x8000
const STOREY = 8

export function acquireStackGroup(world: RAPIER.World) {
  const used = allocated.get(world) ?? 0
  const free = AVAILABLE & ~used
  const bit = free & -free
  // Keep cross-stack collisions even when every dedicated bit is busy.
  if (!bit) return (((OVERFLOW | STOREY) << 16) | 0xffff) >>> 0
  allocated.set(world, used | bit)
  return ((STOREY | bit) << 16) | (0xffff ^ (STOREY | bit))
}

export function releaseStackGroup(world: RAPIER.World, groups: number) {
  const bit = (groups >>> 16) & AVAILABLE
  if (bit) allocated.set(world, (allocated.get(world) ?? 0) & ~bit)
}
