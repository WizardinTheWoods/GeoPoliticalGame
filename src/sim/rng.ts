// Deterministic randomness. The sim never calls Math.random: same seed gives the same world and game.

export type Rng = () => number;

/** mulberry32: small, fast, good enough for gameplay. Returns floats in [0, 1). */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stateless integer hash of (x, y, seed) mapped to [0, 1). Used for noise and per-hex variation. */
export function hash2(x: number, y: number, seed: number): number {
  let h = (seed ^ Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Seed for a named random stream, e.g. streamSeed(worldSeed, 'rivers'). Each generation stage
 * draws from its own stream, so adding or changing one stage never reshuffles the others.
 * FNV-1a over the name, mixed with the world seed.
 */
export function streamSeed(seed: number, name: string): number {
  let h = 0x811c9dc5 ^ (seed | 0);
  for (let k = 0; k < name.length; k++) h = Math.imul(h ^ name.charCodeAt(k), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 0;
}

/** A seeded random stream for one named purpose. */
export const stream = (seed: number, name: string): Rng => mulberry32(streamSeed(seed, name));
