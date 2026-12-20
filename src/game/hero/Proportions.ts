// Retarget the original tailoring coordinates and joint frames together.
// Keep the sole, chest and cape anchors fixed in the standing pose.
export const legExtension = 0.1
export const legScale = 1 + legExtension / (1.055 - 0.15)
export const legY = (y: number) => Math.min(y + legExtension, 0.15 + (y - 0.15) * legScale)
export const torsoY = (y: number) => y + legExtension * Math.max(0, Math.min(1, (1.65 - y) / 0.4))
export const armScale = 0.89
export const armX = (x: number) => 0.445 + (x - 0.445) * armScale
export const armY = (y: number) => 1.86 + (y - 1.86) * armScale
export const standingHeight = 1.19 + legExtension
