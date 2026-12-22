import { valueNoise } from '../sim/noise';
import { hash2 } from '../sim/rng';
import { LAND_USE } from '../sim/settlements';
import { B, BIOMES, T } from '../sim/terrain';
import { HALF_W, HEX_H, HEX_W, ROW_H, hexX, hexY, pixelToHex } from './hexgeom';
import { rgb } from './sprites/pixel';
import type { WorldView } from './worldView';
import { RENDER_TUNABLES } from './tunables';

// The ground layer: every pixel of a chunk is computed from the hex data, once, when the
// chunk is baked. Hexes stay the rules grid; the picture is continuous.
//
//   1. warp   — each pixel looks up its hex through a noise-displaced position (+ 1-px jitter),
//               so borders between ground types are ragged and organic, not hex edges
//   2. material per pixel — biome grass/sand/snow, rock, fields, cobbles, water
//   3. edges  — beaches and foam where land meets water (from a per-chunk pixel buffer)
//   4. roads  — smoothed polylines rasterised as dirt (planks over water)
//   5. light  — hill shading from the smoothed altitude map, sun from the upper left

type RGB = [number, number, number];
const pal = (...hex: string[]): RGB[] => hex.map(rgb);

interface GroundPalette { tones: RGB[]; patch: RGB[] | null; patchFreq: number }

/** Per-biome ground colours: [dark, base, light] plus an optional patch material (dirt, snow, puddles). */
const BIOME_GROUND: Record<number, GroundPalette> = {
  [B.HOT_DESERT]: { tones: pal('#d3b26c', '#dfc07e', '#e9cf95'), patch: pal('#c49c58', '#cfa965'), patchFreq: 0.3 },
  [B.COLD_DESERT]: { tones: pal('#a49e7a', '#b2ab86', '#beb893'), patch: pal('#8c8672', '#99937e'), patchFreq: 0.25 },
  [B.SAVANNA]: { tones: pal('#ada550', '#bcb35d', '#c9c16a'), patch: pal('#957447', '#a3824f'), patchFreq: 0.2 },
  [B.GRASSLAND]: { tones: pal('#5a9632', '#66a43a', '#73b244'), patch: pal('#6e4f33', '#7c5b3a'), patchFreq: 0.12 },
  [B.TROPICAL_SEASONAL_FOREST]: { tones: pal('#729e30', '#80ab38', '#8db842'), patch: pal('#6e4f33', '#7c5b3a'), patchFreq: 0.12 },
  [B.TEMPERATE_FOREST]: { tones: pal('#4a872c', '#549533', '#5fa23b'), patch: pal('#584430', '#655038'), patchFreq: 0.15 },
  [B.TROPICAL_RAINFOREST]: { tones: pal('#3d872a', '#469530', '#50a238'), patch: pal('#46382a', '#524230'), patchFreq: 0.15 },
  [B.TEMPERATE_RAINFOREST]: { tones: pal('#387738', '#408440', '#499148'), patch: pal('#4a3c2c', '#564634'), patchFreq: 0.12 },
  [B.TAIGA]: { tones: pal('#546e48', '#5e7950', '#698559'), patch: pal('#d9e3ea', '#e6eef3'), patchFreq: 0.22 },
  [B.TUNDRA]: { tones: pal('#877d62', '#93896c', '#a09778'), patch: pal('#dbe5ec', '#e8f0f5'), patchFreq: 0.35 },
  [B.GLACIER]: { tones: pal('#d3e1e9', '#dfebf2', '#ebf4f8'), patch: pal('#c4d6e1', '#cbdde7'), patchFreq: 0.2 },
  [B.WETLAND]: { tones: pal('#3d784a', '#478553', '#53925e'), patch: pal('#3f7f92', '#4a8a9c'), patchFreq: 0.3 },
};
const ROCK = pal('#6b665e', '#79736a', '#878177');
const SNOW = pal('#d8e2ea', '#e5eef4', '#f2f7fa');
const BEACH = pal('#cfb87e', '#dac690', '#e4d3a2');
const DIRT = pal('#6a4c30', '#7a5a3a', '#8a6a44');
const COBBLE = pal('#7c7b76', '#8e8d88', '#a09f99');
const MORTAR: RGB = rgb('#5a5955');
const WHEAT = pal('#c8a03c', '#d9b44a', '#e6c560');
const GREENS = pal('#4d7f30', '#5a8f38', '#6aa042');
const SOIL = pal('#5a3f26', '#664a2e');
const PLANK = pal('#6e5032', '#7e5e3c');
const OCEAN_DEEP: RGB = rgb('#1d4a75');
const OCEAN_MID: RGB = rgb('#285f90');
const OCEAN_SHALLOW: RGB = rgb('#3a7fae');
const FOAM: RGB = rgb('#b4dbe9');
const FRESH: RGB = rgb('#4b9bc2');
const FRESH_SHALLOW: RGB = rgb('#68b2d4');

const MARGIN = 3; // extra pixels computed around a chunk for edge tests

/** Material codes stored per pixel during a bake. */
const M_OCEAN = 1, M_FRESH = 2, M_LAND = 3;

/** Precomputed per-world data the ground baker needs. Rebuilt cheaply when hexes change. */
export class GroundContext {
  /** For ocean hexes: hex steps to the nearest land (1 = coastal). 0 on land. */
  readonly oceanDist: Uint8Array;
  /** Road segments in world pixels: x1, y1, x2, y2 (smoothed polylines). */
  roadSegs: Float32Array;
  /** Each hex's neighbourhood out to two rings (19 hexes, -1 off-map), for smooth altitude. */
  readonly ring2: Int32Array;
  readonly salt: number;

  constructor(readonly view: WorldView) {
    this.salt = (view.seed ^ 0x5eed) >>> 0;
    this.oceanDist = computeOceanDist(view);
    this.roadSegs = buildRoadSegments(view, this.salt);
    this.ring2 = buildRing2(view);
  }

  /** Rebuild road polylines after roads or settlements change. */
  refreshRoads() { this.roadSegs = buildRoadSegments(this.view, this.salt); }

  /** Hex under a warped world position (the one the ground shows there), or -1 off the map. */
  warpedHex(wx: number, wy: number): number {
    const s = this.salt;
    const WARP = RENDER_TUNABLES.borderWarp;
    const dx = (valueNoise(wx * 0.06, wy * 0.06, s) - 0.5) * 2 * WARP + (hash2(wx | 0, wy | 0, s + 1) - 0.5) * 2;
    const dy = (valueNoise(wx * 0.06 + 71.3, wy * 0.06 + 19.7, s + 2) - 0.5) * 2 * WARP + (hash2(wx | 0, wy | 0, s + 3) - 0.5) * 2;
    return pixelToHex(wx + dx, wy + dy, this.view.w, this.view.h);
  }

  /** Is the ground at this world position land (used to keep props off warped water)? */
  isLandAt(wx: number, wy: number): boolean {
    const h = this.warpedHex(wx, wy);
    if (h < 0) return false;
    const t = this.view.terrain[h];
    return t !== T.OCEAN && t !== T.LAKE && t !== T.RIVER;
  }
}

function buildRing2(view: WorldView): Int32Array {
  const out = new Int32Array(view.n * 19).fill(-1);
  for (let i = 0; i < view.n; i++) {
    const set = new Set<number>([i]);
    for (let d = 0; d < 6; d++) {
      const j = view.nbr[i * 6 + d];
      if (j < 0) continue;
      set.add(j);
      for (let e = 0; e < 6; e++) { const k = view.nbr[j * 6 + e]; if (k >= 0) set.add(k); }
    }
    let k = 0;
    for (const j of set) out[i * 19 + k++] = j;
  }
  return out;
}

function computeOceanDist(view: WorldView): Uint8Array {
  const dist = new Uint8Array(view.n);
  const queue: number[] = [];
  for (let i = 0; i < view.n; i++) {
    if (view.terrain[i] !== T.OCEAN) continue;
    for (let d = 0; d < 6; d++) {
      const j = view.nbr[i * 6 + d];
      if (j >= 0 && view.terrain[j] !== T.OCEAN) { dist[i] = 1; queue.push(i); break; }
    }
  }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q];
    for (let d = 0; d < 6; d++) {
      const j = view.nbr[i * 6 + d];
      if (j >= 0 && view.terrain[j] === T.OCEAN && dist[j] === 0) { dist[j] = Math.min(255, dist[i] + 1); queue.push(j); }
    }
  }
  return dist;
}

const centreX = (view: WorldView, i: number) => hexX(i % view.w, (i / view.w) | 0) + HEX_W / 2;
const centreY = (view: WorldView, i: number) => hexY((i / view.w) | 0) + HEX_H / 2;

/** Chaikin-smooth a polyline twice, after nudging interior points sideways a little. */
function smooth(points: [number, number][], salt: number): [number, number][] {
  let pts = points.map(([x, y], k) => k === 0 || k === points.length - 1 ? [x, y] as [number, number]
    : [x + (hash2(x | 0, y | 0, salt) - 0.5) * 6, y + (hash2(y | 0, x | 0, salt) - 0.5) * 6] as [number, number]);
  for (let it = 0; it < 2; it++) {
    const out: [number, number][] = [pts[0]];
    for (let k = 0; k < pts.length - 1; k++) {
      const [ax, ay] = pts[k], [bx, by] = pts[k + 1];
      out.push([ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25], [ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75]);
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

function buildRoadSegments(view: WorldView, salt: number): Float32Array {
  const segs: number[] = [];
  const addLine = (pts: [number, number][]) => {
    for (let k = 0; k < pts.length - 1; k++) segs.push(pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]);
  };
  // Roads curve gently over land; bridges run straight from hex centre to hex centre (the line
  // movers actually follow), from the bank before the water to the bank after it.
  const isWater = (i: number) => view.terrain[i] === T.RIVER || view.terrain[i] === T.CANAL;
  const at = (i: number): [number, number] => [centreX(view, i), centreY(view, i)];
  for (const r of view.roads) {
    let land: number[] = [];
    for (let k = 0; k < r.path.length; k++) {
      const i = r.path[k];
      if (!isWater(i)) { land.push(i); continue; }
      if (land.length >= 2) addLine(smooth(land.map(at), salt));
      let e = k;
      while (e + 1 < r.path.length && isWater(r.path[e + 1])) e++;
      addLine(r.path.slice(Math.max(0, k - 1), Math.min(r.path.length, e + 2)).map(at));
      land = e + 1 < r.path.length ? [r.path[e + 1]] : [];
      k = e;
    }
    if (land.length >= 2) addLine(smooth(land.map(at), salt));
  }
  // Streets: a small tree joining the settlement's hexes, each to its nearest already-joined hex
  // (so lanes branch off each other instead of all converging on the centre).
  for (const s of view.settlements) {
    const joined = [s.center];
    const rest = s.hexes.filter((i) => i !== s.center);
    while (rest.length) {
      let bi = 0, bj = joined[0], bd = Infinity;
      rest.forEach((i, k) => {
        for (const j of joined) {
          const d = (centreX(view, i) - centreX(view, j)) ** 2 + (centreY(view, i) - centreY(view, j)) ** 2;
          if (d < bd) { bd = d; bi = k; bj = j; }
        }
      });
      const i = rest.splice(bi, 1)[0];
      addLine(smooth([[centreX(view, i), centreY(view, i) + 7], [centreX(view, bj), centreY(view, bj) + 7]], salt + 5));
      joined.push(i);
    }
  }
  return Float32Array.from(segs);
}

/**
 * Smooth altitude at a world position: Gaussian blend (sigma 15 px) over two rings of hexes.
 * Two rings matter: with one ring the kernel is cut off at hex edges and the surface steps.
 */
function smoothAltitude(g: GroundContext, wx: number, wy: number): number {
  const view = g.view;
  const h = pixelToHex(wx, wy, view.w, view.h);
  if (h < 0) return 0;
  let sum = 0, wsum = 0;
  for (let k = 0; k < 19; k++) {
    const i = g.ring2[h * 19 + k];
    if (i < 0) break;
    const dx = centreX(view, i) - wx, dy = centreY(view, i) - wy;
    const wgt = Math.exp(-(dx * dx + dy * dy) / (2 * 15 * 15));
    const t = view.terrain[i];
    sum += (t === T.OCEAN || t === T.LAKE ? 0 : view.altitude[i]) * wgt;
    wsum += wgt;
  }
  return sum / wsum;
}

/** Height in pixels used for shading: altitude exaggerated, mountains get extra craggy detail. */
const HEIGHT_SCALE = 70;

/**
 * Bake the ground for the world-pixel rectangle (ox, oy, W, H) into `img`.
 */
export function bakeGround(g: GroundContext, img: ImageData, ox: number, oy: number, fertilityOverlay: boolean): void {
  const view = g.view, s = g.salt;
  const W = img.width, H = img.height;
  const BW = W + 2 * MARGIN, BH = H + 2 * MARGIN;
  const hexBuf = new Int32Array(BW * BH);
  const matBuf = new Uint8Array(BW * BH);

  // Pass 1: which hex each pixel shows, and its coarse material.
  for (let by = 0; by < BH; by++) {
    for (let bx = 0; bx < BW; bx++) {
      const wx = ox + bx - MARGIN + 0.5, wy = oy + by - MARGIN + 0.5;
      const h = g.warpedHex(wx, wy);
      const k = by * BW + bx;
      hexBuf[k] = h;
      if (h < 0) { matBuf[k] = M_OCEAN; continue; }
      const t = view.terrain[h];
      matBuf[k] = t === T.OCEAN ? M_OCEAN : t === T.LAKE || t === T.RIVER ? M_FRESH : M_LAND;
    }
  }

  // Altitude grid (every 4 px) for hill shading.
  const GS = 4;
  const GW = Math.ceil(W / GS) + 3, GH = Math.ceil(H / GS) + 3;
  const alt = new Float32Array(GW * GH);
  for (let gy = 0; gy < GH; gy++) {
    for (let gx = 0; gx < GW; gx++) {
      const wx = ox + (gx - 1) * GS, wy = oy + (gy - 1) * GS;
      let a = smoothAltitude(g, wx, wy);
      a += a > 0.6 ? (valueNoise(wx * 0.09, wy * 0.09, s + 9) - 0.5) * 0.06 * (a - 0.6) / 0.4 : 0;
      alt[gy * GW + gx] = a * HEIGHT_SCALE;
    }
  }
  const altAt = (x: number, y: number) => {
    const fx = x / GS + 1, fy = y / GS + 1;
    const x0 = Math.min(GW - 2, Math.max(0, Math.floor(fx))), y0 = Math.min(GH - 2, Math.max(0, Math.floor(fy)));
    const u = fx - x0, v = fy - y0;
    const a = alt[y0 * GW + x0], b = alt[y0 * GW + x0 + 1], c = alt[(y0 + 1) * GW + x0], d = alt[(y0 + 1) * GW + x0 + 1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };

  const out = img.data;
  const near = (bx: number, by: number, r: number, m: number) => {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r) continue;
      if (matBuf[(by + dy) * BW + bx + dx] === m) return true;
    }
    return false;
  };

  // Pass 2: colour each pixel.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const bx = x + MARGIN, by = y + MARGIN, k = by * BW + bx;
      const wx = ox + x, wy = oy + y;
      const h = hexBuf[k];
      const m = matBuf[k];
      const grain = hash2(wx, wy, s + 11);
      const blotch = valueNoise(wx * 0.025, wy * 0.025, s + 12); // large soft patches
      let col: RGB;
      let shade = 1;

      if (m === M_OCEAN) {
        const dist = h < 0 ? 9 : g.oceanDist[h];
        const depth = Math.min(1, (dist - 1 + blotch * 1.5) / 4);
        col = depth < 0.5 ? mix(OCEAN_SHALLOW, OCEAN_MID, depth * 2) : mix(OCEAN_MID, OCEAN_DEEP, depth * 2 - 1);
        if (near(bx, by, 1, M_LAND)) col = FOAM;
        else if (near(bx, by, 3, M_LAND)) col = mix(col, FOAM, 0.35);
      } else if (m === M_FRESH) {
        col = near(bx, by, 2, M_LAND) ? FRESH_SHALLOW : FRESH;
      } else {
        const t = view.terrain[h];
        const landform = t === T.CANAL ? view.ground[h] : t;
        const biome = view.biome[h];
        const use = view.landUse[h];
        const a = view.altitude[h];
        const tone = grain < 0.18 ? 0 : grain > 0.82 ? 2 : 1;
        if (near(bx, by, 2, M_OCEAN)) col = BEACH[tone];
        else if (use === LAND_USE.WHEAT || use === LAND_USE.GREENS) {
          // Crop rows, skewed slightly per field, with soil between.
          const skew = hash2(h, 1, s) * 0.6 - 0.3;
          const row = Math.floor((wy + wx * skew) / 2);
          const crop = use === LAND_USE.WHEAT ? WHEAT : GREENS;
          col = (row & 1) === 0 ? crop[tone] : SOIL[grain < 0.5 ? 0 : 1];
        } else if (use === LAND_USE.PLAZA || use === LAND_USE.URBAN) {
          const rowY = Math.floor(wy / 3);
          const offX = (rowY & 1) * 2;
          col = (wy % 3 === 0 || (wx + offX) % 4 === 0) ? MORTAR : COBBLE[tone];
          if (use === LAND_USE.URBAN && blotch > 0.62) col = mix(col, DIRT[1], 0.35); // worn, muddy patches
        } else if (landform === T.MOUNTAIN) {
          const snowLine = biome === B.GLACIER ? 0.72 : view.temperature[h] < -3 ? 0.82 : 0.93;
          const snowy = a + (blotch - 0.5) * 0.12 > snowLine;
          col = (snowy ? SNOW : ROCK)[tone];
        } else {
          const p = BIOME_GROUND[biome] ?? BIOME_GROUND[B.GRASSLAND];
          col = p.tones[blotch < 0.35 && tone === 2 ? 1 : blotch > 0.65 && tone === 0 ? 1 : tone];
          if (p.patch) {
            const patchN = valueNoise(wx * 0.045, wy * 0.045, s + 13 + biome);
            if (patchN + (grain - 0.5) * 0.06 > 1 - p.patchFreq * 0.55) col = p.patch[grain < 0.5 ? 0 : 1];
          }
          // Irrigated desert greens up; a canal's own banks count as irrigated (the canal hex has no farm fertility).
          if (BIOMES[biome].arid && (view.fertility[h] > 0.3 || t === T.CANAL)) col = mix(col, GREENS[1], 0.45);
          if (landform === T.HILLS) shade *= 0.97;
        }
        // Hill shading: brighter on slopes facing the sun (upper left).
        const gx = altAt(x + 1, y) - altAt(x - 1, y), gy = altAt(x, y + 1) - altAt(x, y - 1);
        shade *= Math.max(0.55, Math.min(1.4, 1 + (gx + gy) * RENDER_TUNABLES.hillShade));
        if (fertilityOverlay) col = mix(col, fertilityRGB(view.fertility[h]), 0.55);
      }
      const o = (y * W + x) * 4;
      out[o] = Math.min(255, col[0] * shade);
      out[o + 1] = Math.min(255, col[1] * shade);
      out[o + 2] = Math.min(255, col[2] * shade);
      out[o + 3] = 255;
    }
  }

  // Roads: dirt with a darker rim; wooden planks where they cross water.
  const segs = g.roadSegs;
  for (let q = 0; q < segs.length; q += 4) {
    const x1 = segs[q] - ox, y1 = segs[q + 1] - oy, x2 = segs[q + 2] - ox, y2 = segs[q + 3] - oy;
    const minX = Math.max(0, Math.floor(Math.min(x1, x2) - 3)), maxX = Math.min(W - 1, Math.ceil(Math.max(x1, x2) + 3));
    const minY = Math.max(0, Math.floor(Math.min(y1, y2) - 3)), maxY = Math.min(H - 1, Math.ceil(Math.max(y1, y2) + 3));
    if (minX > maxX || minY > maxY) continue;
    const vx = x2 - x1, vy = y2 - y1, len2 = vx * vx + vy * vy || 1;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5, py = y + 0.5;
        const t = Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / len2));
        const dx = px - (x1 + vx * t), dy = py - (y1 + vy * t);
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > 2.3) continue;
        const k = (y + MARGIN) * BW + x + MARGIN;
        const water = matBuf[k] !== M_LAND;
        const grain = hash2(ox + x, oy + y, s + 21);
        const o = (y * W + x) * 4;
        let col: RGB;
        if (water) col = PLANK[(x + y) % 3 === 0 ? 0 : 1];
        else if (d > 1.6) { if (grain < 0.5) continue; col = DIRT[0]; }
        else col = DIRT[grain < 0.3 ? 0 : grain > 0.85 ? 2 : 1];
        out[o] = col[0]; out[o + 1] = col[1]; out[o + 2] = col[2];
      }
    }
  }
}

function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function fertilityRGB(f: number): RGB {
  const stops: RGB[] = [[122, 46, 46], [201, 178, 58], [63, 174, 63]];
  const t = Math.max(0, Math.min(1, f)) * 2;
  const k = Math.min(1, Math.floor(t));
  return mix(stops[k], stops[k + 1], t - k);
}

/** Flat colour for a hex in the zoomed-out overview, matching the ground palette. */
export function overviewRGB(view: WorldView, oceanDist: Uint8Array, i: number): RGB {
  const t = view.terrain[i];
  if (t === T.OCEAN) return mix(OCEAN_SHALLOW, OCEAN_DEEP, Math.min(1, (oceanDist[i] - 1) / 4));
  if (t === T.LAKE || t === T.RIVER) return FRESH;
  const use = view.landUse[i];
  if (use === LAND_USE.WHEAT) return WHEAT[1];
  if (use === LAND_USE.GREENS) return GREENS[1];
  if (use === LAND_USE.URBAN || use === LAND_USE.PLAZA) return COBBLE[1];
  if (use === LAND_USE.HOUSING || use === LAND_USE.WINDMILL || use === LAND_USE.INDUSTRY) return rgb('#8a5a40');
  const landform = t === T.CANAL ? view.ground[i] : t;
  if (landform === T.MOUNTAIN) return view.altitude[i] > 0.86 || view.temperature[i] < 0 ? SNOW[1] : ROCK[1];
  const p = BIOME_GROUND[view.biome[i]] ?? BIOME_GROUND[B.GRASSLAND];
  const c = p.tones[1];
  const f = view.forest[i] >= 2 ? 0.8 : 1;
  return [c[0] * f, c[1] * f, c[2] * f];
}

/** Rows/cols of hexes that can draw into a world rectangle (with a margin for tall props). */
export function hexRangeFor(ox: number, oy: number, W: number, H: number, view: WorldView, marginPx: number) {
  return {
    r0: Math.max(0, Math.floor((oy - marginPx) / ROW_H) - 1),
    r1: Math.min(view.h - 1, Math.ceil((oy + H + marginPx) / ROW_H) + 1),
    c0: Math.max(0, Math.floor((ox - marginPx - HALF_W) / HEX_W) - 1),
    c1: Math.min(view.w - 1, Math.ceil((ox + W + marginPx) / HEX_W) + 1),
  };
}
