// Retarget the original tailoring coordinates and joint frames together.
// Keep the sole, chest and cape anchors fixed in the standing pose.
export const legExtension = .10
export const legScale = 1 + legExtension / (1.055 - .15)
export const legY = (y: number) => Math.min(y + legExtension, .15 + (y - .15) * legScale)
export const torsoY = (y: number) => y + legExtension * Math.max(0, Math.min(1, (1.65 - y) / .4))
export const armScale = .89
export const armX = (x: number) => .445 + (x - .445) * armScale
export const armY = (y: number) => 1.86 + (y - 1.86) * armScale
export const standingHeight = 1.19 + legExtension
