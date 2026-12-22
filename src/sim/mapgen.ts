import { fbm } from './noise';
import { hash2, stream } from './rng';
import { generateSettlements } from './settlements';
import { B, BIOMES, DEPOSIT, T, biomeFor } from './terrain';
import { World } from './world';

const SQRT3_2 = 0.8660254037844386; // literal, avoids relying on engine Math functions

/** Value at quantile q (0..1) of a list of numbers. */
function quantile(values: ArrayLike<number>, q: number): number {
  if (values.length === 0) return 0;
  const s = Float64Array.from(values).sort();
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

export interface MapGenOptions {
  /** Fraction of hexes that are ocean. */
  oceanFraction?: number;
  /** Latitude of the top and bottom map edges, in degrees (north positive). */
  latitudeTop?: number;
  latitudeBottom?: number;
}

/**
 * One-time world generation. Everything here runs once (about 100 ms for 24k hexes) and
 * produces static per-hex fields, so the world's richness costs nothing per tick.
 *
 *   elevation → ocean / landform (flat, hills, mountain) → lakes → rivers
 *   → temperature (latitude + altitude) → moisture (+ rivers) → biome (Azgaar-style matrix)
 *   → forest cover → mineral deposits → fertility
 *
 * Thresholds are percentiles, so every seed gets similar proportions.
 */
export function generateWorld(seed: number, w: number, h: number, opts: MapGenOptions = {}): World {
  const world = new World(w, h);
  const { terrain, ground, biome, temperature, elevation, moisture, forest, deposit, nbr, n } = world;
  const oceanFraction = opts.oceanFraction ?? 0.42;
  const latTop = opts.latitudeTop ?? 62, latBottom = opts.latitudeBottom ?? 8;
  const H = h * SQRT3_2;
  const xy = (i: number): [number, number] => {
    const row = (i / w) | 0, col = i % w;
    return [col + 0.5 * (row & 1), row * SQRT3_2];
  };

  // 1. Elevation: large continents plus detail, falling off toward the map edge. Raw moisture noise.
  for (let i = 0; i < n; i++) {
    const [x, y] = xy(i);
    const big = fbm(x / 64, y / 64, seed, 3);
    const detail = fbm(x / 16, y / 16, seed + 31, 4);
    const edge = Math.min(x / w, 1 - x / w, y / H, 1 - y / H);
    const fall = Math.min(1, Math.max(0, edge) / 0.14);
    elevation[i] = big * 0.6 + detail * 0.4 - (1 - fall) * 0.45;
    moisture[i] = fbm(x / 22, y / 22, seed + 77, 4);
  }

  // 2. Ocean and landform by percentile.
  const seaLevel = quantile(elevation, oceanFraction);
  const landElev: number[] = [];
  for (let i = 0; i < n; i++) if (elevation[i] > seaLevel) landElev.push(elevation[i]);
  const mountainLevel = quantile(landElev, 0.92);
  const hillLevel = quantile(landElev, 0.8);
  // Altitude 0..1 from a hex's percentile rank among land elevations, curved so that most land
  // stays low (rank 0.5 → 0.06, hills ≈ 0.4, peaks → 1).
  const sortedLand = Float64Array.from(landElev).sort();
  const altitude = (i: number) => {
    const e = elevation[i];
    if (e <= seaLevel) return 0;
    let lo = 0, hi = sortedLand.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sortedLand[mid] < e) lo = mid + 1; else hi = mid; }
    return (lo / sortedLand.length) ** 4;
  };

  for (let i = 0; i < n; i++) {
    const e = elevation[i];
    const t = e <= seaLevel ? T.OCEAN : e > mountainLevel ? T.MOUNTAIN : e > hillLevel ? T.HILLS : T.FLAT;
    terrain[i] = t;
    ground[i] = t;
  }

  const touches = (i: number, t: number) => {
    for (let d = 0; d < 6; d++) {
      const j = nbr[i * 6 + d];
      if (j >= 0 && terrain[j] === t) return true;
    }
    return false;
  };

  // Moisture normalised over land to 0..1, so the biome bands get used evenly across seeds.
  const landMoist: number[] = [];
  for (let i = 0; i < n; i++) if (terrain[i] !== T.OCEAN) landMoist.push(moisture[i]);
  const m05 = quantile(landMoist, 0.05), m95 = quantile(landMoist, 0.95);
  for (let i = 0; i < n; i++) moisture[i] = Math.max(0, Math.min(1, (moisture[i] - m05) / (m95 - m05)));

  // 3. Lakes: small low-lying blobs in wet flat land, away from the coast.
  const lakeRng = stream(seed, 'lakes');
  const lakeCount = Math.max(2, Math.round(n / 2500));
  for (let k = 0, tries = 0; k < lakeCount && tries < lakeCount * 40; tries++) {
    const s = Math.floor(lakeRng() * n);
    if (terrain[s] !== T.FLAT || moisture[s] < 0.6 || touches(s, T.OCEAN)) continue;
    const size = 3 + Math.floor(lakeRng() * 8);
    const lake = [s];
    terrain[s] = T.LAKE;
    while (lake.length < size) {
      let best = -1, bestE = Infinity;
      for (const c of lake) {
        for (let d = 0; d < 6; d++) {
          const j = nbr[c * 6 + d];
          if (j < 0 || terrain[j] !== T.FLAT || touches(j, T.OCEAN)) continue;
          if (elevation[j] < bestE) { bestE = elevation[j]; best = j; }
        }
      }
      if (best < 0) break;
      terrain[best] = T.LAKE;
      lake.push(best);
    }
    k++;
  }

  // 4. Rivers: walk downhill from highlands until reaching ocean, a lake, or another river.
  //    A walk that gets stuck in a pit ends in a new lake.
  const riverRng = stream(seed, 'rivers');
  const riverAttempts = Math.round(n / 300);
  for (let a = 0; a < riverAttempts; a++) {
    const src = Math.floor(riverRng() * n);
    const ts = terrain[src];
    if ((ts !== T.MOUNTAIN && ts !== T.HILLS) || touches(src, T.RIVER)) continue;
    const path = [src];
    const inPath = new Set(path);
    let cur = src, ok = false, pit = -1, mouth = -1;
    for (let step = 0; step < 600; step++) {
      let best = -1, bestE = Infinity, reachedWater = false;
      for (let d = 0; d < 6; d++) {
        const j = nbr[cur * 6 + d];
        if (j < 0 || inPath.has(j)) continue;
        const tj = terrain[j];
        if (tj === T.OCEAN || tj === T.LAKE || tj === T.RIVER) { reachedWater = true; mouth = j; break; }
        const ej = elevation[j] + riverRng() * 0.004;
        if (ej < bestE) { bestE = ej; best = j; }
      }
      if (reachedWater) { ok = true; break; }
      if (best < 0) break;
      if (bestE > elevation[cur] + 0.035) { ok = true; pit = cur; break; }
      path.push(best);
      inPath.add(best);
      cur = best;
    }
    if (!ok || path.length < 3) continue;
    for (const p of path) terrain[p] = p === pit ? T.LAKE : T.RIVER;
    // Remember which way the water goes: each river hex points at the next one downstream, and
    // the last at the water it joins (rivers that join a river continue along that river).
    for (let k = 0; k < path.length; k++) {
      const p = path[k];
      if (p === pit) continue;
      world.flow[p] = k + 1 < path.length ? path[k + 1] : mouth;
    }
  }

  // 5. Climate. Sea-level temperature ≈ 28 - 0.0078 x latitude² °C (a fit to Earth's annual means:
  //    28 °C at the equator, ~20 °C at 30°, ~0 °C at 60°), minus up to 26 °C at the highest
  //    peaks, plus a little noise. Moisture on Azgaar's scale (~0..30), wetter by
  //    rivers, lakes and coasts.
  for (let i = 0; i < n; i++) {
    const [x, y] = xy(i);
    const lat = latTop + (latBottom - latTop) * (y / H);
    const noise = (fbm(x / 18, y / 18, seed + 555, 3) - 0.5) * 6;
    temperature[i] = 28 - 0.0078 * lat * lat - altitude(i) * 26 + noise;
  }
  for (let i = 0; i < n; i++) {
    const t = terrain[i];
    if (t === T.OCEAN || t === T.LAKE) { biome[i] = B.MARINE; continue; }
    let freshNearby = t === T.RIVER, coast = false;
    for (let d = 0; d < 6; d++) {
      const j = nbr[i * 6 + d];
      if (j < 0) continue;
      if (terrain[j] === T.RIVER || terrain[j] === T.LAKE) freshNearby = true;
      if (terrain[j] === T.OCEAN) coast = true;
    }
    const m = moisture[i] * 24 + (freshNearby ? 4 : 0) + (coast ? 2 : 0);
    const lowland = ground[i] === T.FLAT && altitude(i) < 0.12;
    biome[i] = biomeFor(temperature[i], m, lowland, freshNearby);
  }

  // 6. Forest cover from the biome, patchy, denser where wetter. None on water or mountains.
  for (let i = 0; i < n; i++) {
    const t = terrain[i];
    if (t !== T.FLAT && t !== T.HILLS) continue;
    const [avg, high] = BIOMES[biome[i]].forest;
    if (high === 0) continue;
    const [x, y] = xy(i);
    const patch = fbm(x / 7, y / 7, seed + 909, 3);
    let f = moisture[i] > 0.6 ? high : avg;
    if (patch < 0.42) f = Math.max(0, f - 1);
    if (patch < 0.32) f = 0;
    forest[i] = t === T.HILLS ? Math.min(f, 2) : f;
  }

  // 7. Mineral deposits (hash per hex, so the result doesn't depend on rng call order).
  for (let i = 0; i < n; i++) {
    const t = terrain[i];
    const r = hash2(i, 7, seed);
    const arid = BIOMES[biome[i]].arid;
    if (t === T.MOUNTAIN) deposit[i] = r < 0.04 ? DEPOSIT.IRON : r < 0.06 ? DEPOSIT.COPPER : r < 0.075 ? DEPOSIT.GOLD : 0;
    else if (t === T.HILLS) deposit[i] = r < 0.03 ? DEPOSIT.COPPER : r < 0.05 ? DEPOSIT.IRON : r < 0.055 ? DEPOSIT.GOLD : 0;
    else if (t === T.FLAT && arid) deposit[i] = r < 0.015 ? DEPOSIT.COPPER : r < 0.023 ? DEPOSIT.GOLD : 0;
    else if (t === T.FLAT) deposit[i] = r < 0.005 ? DEPOSIT.IRON : 0;
  }

  // 8. Derived fields. Altitude is kept: it is the persistent elevation map (hill shading now;
  //    mountain rendering, passes and drainage later).
  for (let i = 0; i < n; i++) {
    world.altitude[i] = terrain[i] === T.OCEAN ? 0 : altitude(i);
    world.computeFertility(i);
  }

  // 9. Settlements, fields and roads (placed from the finished landscape).
  generateSettlements(world, seed);
  return world;
}
