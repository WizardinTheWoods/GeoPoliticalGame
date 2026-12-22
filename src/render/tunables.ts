import type { TunableDef } from '../sim/tunables';

// Rendering constants that dev tools can change live. `rebake` marks the ones baked into map
// chunks: changing them clears the chunk cache. The rest apply on the next frame.

export const RENDER_TUNABLES = {
  /** Frame-rate cap for drawing. Independent of the sim tick (the sim keeps its own clock). */
  targetFps: 32,
  /** Zoom factor per mouse-wheel notch. */
  wheelStep: 1.3,
  /** Shadow opacity for props and movers. */
  shadowAlpha: 0.28,
  /** Hill shading strength (0 = flat). */
  hillShade: 0.35,
  /** How far ground borders wander from hex edges, in pixels. */
  borderWarp: 11,
  /** Draw movers larger when zoomed out so they stay visible (1/0). */
  moverBoost: 1,
};
export type RenderTunableKey = keyof typeof RENDER_TUNABLES;

export const RENDER_TUNABLE_DEFS: (TunableDef<RenderTunableKey> & { rebake?: boolean })[] = [
  { key: 'targetFps', label: 'Frame-rate cap (fps)', min: 5, max: 144, step: 1 },
  { key: 'wheelStep', label: 'Wheel zoom per notch ×', min: 1.05, max: 2, step: 0.05 },
  { key: 'shadowAlpha', label: 'Shadow opacity', min: 0, max: 0.8, step: 0.02, rebake: true },
  { key: 'hillShade', label: 'Hill shading', min: 0, max: 1.2, step: 0.05, rebake: true },
  { key: 'borderWarp', label: 'Border wobble (px)', min: 0, max: 20, step: 1, rebake: true },
  { key: 'moverBoost', label: 'Enlarge movers when zoomed out (1/0)', min: 0, max: 1, step: 1 },
];
