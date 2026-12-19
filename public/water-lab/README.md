# Water Lab (experimental)

Run `npm run dev` from the repository and open `/water-lab/index.html` on the local Vite origin. Production builds copy this standalone lab from `public/` without loading it in the main game. Use a WebGPU-capable browser on localhost or HTTPS.

Drag the orange sphere in the scene (or focus the canvas and use arrow keys), pause, reset, or toggle automatic motion. Choose SPH or MLS-MPM to reset to the same starting state; both use the same camera, particle count, tank and stirrer. The frame and step counters are intended for initial profiling.

The lab uses 1,680 particles and a fixed 120 Hz timestep. SPH builds a bounded GPU neighbor grid and computes density, pressure and viscosity. MLS-MPM uses quadratic particle/grid transfers, affine velocity and isotropic compression stress; its grid scatter uses fixed-point integer atomics. Both ping-pong position and velocity on the GPU. The compute and renderer use the same WebGPU device: rendering does not read particle positions back to the CPU. A simple opaque sphere with depth participates in one-way collision with the fluid. The default view reconstructs an approximate screen-space water surface from smoothed particle depth and accumulated optical thickness. It uses scene depth for occlusion and adds thickness-based tint, refraction and reflections. The view selector shows the original shaded particles for comparison without resetting the solver. This is a rendering effect, not a new mesh or a change to the simulation.

No Rapier, city, renderer migration, or package changes. The game service worker deliberately leaves this online-only lab alone. Use the on-screen FPS as a smoke indicator, not a benchmark; measure equivalent scenes and workloads on target devices before choosing an in-game path.
