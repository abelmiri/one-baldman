# Park pond water

The west park pond uses a local MLS-MPM liquid volume with the faster setting from Water Lab. The rest of the city (including the ocean) still uses its existing WebGL material. Run the game normally, head west from the default spawn toward the small wooden bridge, and walk through or descend into the pond. The existing ground and bridge colliders still support the character.

- `public/water-shared/mls-mpm.mjs` and `fluid-field.mjs` are shared by Water Lab and the game. The lab still provides SPH for comparison. The game adds a signed-distance shoreline and one swept character capsule; it does not simulate every Rapier collider.
- The game loop drives fixed 120 Hz steps, with capped catch-up, no additional animation loop, one GPU batch in flight, and no work outside the near-pond region. Water slows with gameplay and stops when paused. Device loss or missing WebGPU leaves the original water visible.
- WebGL cannot directly sample a WebGPU resource. The pond packs only the scalar density field into 57,970 bytes (plus alignment) per asynchronous transfer, up to 24 updates per game second or 15 on reduced quality. It does not read back particles or per-frame geometry. The active transfer ceiling is about 1.39 MB/s before the separate WebGL upload; this is not a frame-time benchmark.
- The WebGL shader traces the surface from the normal game camera and writes its hit depth so opaque park geometry and the character occlude it. Short, decaying ripples add a visible cue at the character’s water contacts. It uses transparency and approximate sky reflection; it does not copy scene color for screen-space refraction. Rain, global ocean simulation, and forces on the player (swimming/buoyancy/drag) are outside this change.

Run `tests/park-pond.js` against the Vite dev server for the in-game interaction and fallback checks. A WebGPU-capable browser is required for the volumetric part of the test.
