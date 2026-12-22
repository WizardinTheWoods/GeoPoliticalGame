import { hash2 } from '../../sim/rng';
import { BIOMES, type BiomeDef, type TreeKind } from '../../sim/terrain';
import { HEX_H, HEX_MASK, HEX_W } from '../hexgeom';
import { BARGE, ICONS, SHIP, TRADER, TREES } from './defs';
import { ctx2d, flipX, makeSprite, newCanvas, rgb, type Canvas } from './pixel';

// All tile art is generated once at startup as small pixel-art canvases (about 300 of them,
// well under 1 MB). Layers are composed when a map chunk is built:
//   biome base (or water / mountain tile) → hills overlay → canal channel → trees → deposit icon.

export const VARIANTS = 4;

class HexPainter {
  readonly img: ImageData;
  constructor() { this.img = new ImageData(HEX_W, HEX_H); }
  put(x: number, y: number, hex: string, alpha = 255) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= HEX_W || y >= HEX_H || !HEX_MASK[y * HEX_W + x]) return;
    const [r, g, b] = rgb(hex);
    const o = (y * HEX_W + x) * 4, d = this.img.data;
    d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = alpha;
  }
  /** Dithered fill. Edge pixels are slightly darker to hint at the hex grid. */
  base(shades: readonly string[], seed: number) {
    for (let y = 0; y < HEX_H; y++) {
      for (let x = 0; x < HEX_W; x++) {
        if (!HEX_MASK[y * HEX_W + x]) continue;
        const r = hash2(x, y, seed);
        this.put(x, y, shades[r < 0.7 ? 0 : r < 0.85 ? 1 : 2]);
        if (isEdge(x, y)) this.darken(x, y, 0.9);
      }
    }
  }
  darken(x: number, y: number, f: number) {
    const o = (y * HEX_W + x) * 4, d = this.img.data;
    d[o] *= f; d[o + 1] *= f; d[o + 2] *= f;
  }
  toCanvas(): Canvas {
    const c = newCanvas(HEX_W, HEX_H);
    ctx2d(c).putImageData(this.img, 0, 0);
    return c;
  }
}

function isEdge(x: number, y: number): boolean {
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
    const nx = x + dx, ny = y + dy;
    return nx < 0 || ny < 0 || nx >= HEX_W || ny >= HEX_H || !HEX_MASK[ny * HEX_W + nx];
  });
}

const rndFrom = (seed: number) => { let k = 0; return () => hash2(k++, 99, seed); };

// ---- Painters ---------------------------------------------------------------------
function paintWater(p: HexPainter, salt: boolean, seed: number) {
  const rnd = rndFrom(seed);
  if (salt) {
    p.base(['#2b5d8a', '#285885', '#2f6391'], seed);
    for (let k = 0; k < 4; k++) {
      const x = 3 + rnd() * 19, y = 7 + rnd() * 18;
      [[0, 0], [1, -1], [2, -1], [3, 0]].forEach(([dx, dy]) => p.put(x + dx, y + dy, '#5d8fc0'));
    }
  } else {
    p.base(['#4f9fc4', '#4b9ac0', '#56a7cb'], seed);
    for (let k = 0; k < 3; k++) p.put(4 + rnd() * 20, 7 + rnd() * 18, '#b9e4f4');
    for (let k = 0; k < 2; k++) {
      const x = 5 + rnd() * 16, y = 9 + rnd() * 14;
      p.put(x, y, '#78bedb'); p.put(x + 1, y, '#78bedb');
    }
  }
}

function paintBiome(p: HexPainter, b: BiomeDef, seed: number) {
  const rnd = rndFrom(seed);
  const [c0, c1, c2, detail] = b.colors;
  p.base([c0, c1, c2], seed);
  switch (b.detail) {
    case 'grass':
      for (let k = 0; k < 8; k++) {
        const x = 3 + rnd() * 22, y = 6 + rnd() * 21;
        p.put(x, y, detail); p.put(x, y - 1, detail);
      }
      if (rnd() < 0.5) p.put(5 + rnd() * 18, 8 + rnd() * 16, '#e8e070');
      break;
    case 'dunes':
      for (let k = 0; k < 3; k++) {
        const x0 = 2 + rnd() * 16, y0 = 9 + rnd() * 16;
        for (let t = 0; t <= 8; t++) {
          const y = y0 - Math.round(2 * Math.sin((Math.PI * t) / 8));
          p.put(x0 + t, y, detail);
          p.put(x0 + t, y - 1, '#f0dda6');
        }
      }
      break;
    case 'cracks':
      for (let k = 0; k < 3; k++) {
        let x = 4 + rnd() * 18, y = 8 + rnd() * 16;
        for (let s = 0; s < 6; s++) { p.put(x, y, detail); x += rnd() < 0.5 ? 1 : 0; y += rnd() < 0.5 ? 1 : -1 * (rnd() < 0.3 ? 1 : 0); x++; }
      }
      break;
    case 'snow':
      for (let k = 0; k < 14; k++) p.put(3 + rnd() * 22, 5 + rnd() * 22, detail);
      break;
    case 'reeds':
      for (let k = 0; k < 4; k++) {
        const x = 4 + rnd() * 18, y = 8 + rnd() * 16;
        for (let dx = 0; dx < 4; dx++) p.put(x + dx, y, '#3f7fa0');
      }
      for (let k = 0; k < 6; k++) {
        const x = 3 + rnd() * 22, y = 7 + rnd() * 20;
        p.put(x, y, detail); p.put(x, y - 1, detail); p.put(x, y - 2, '#6b5a3a');
      }
      break;
    case 'none':
      break;
  }
}

function paintIrrigated(p: HexPainter, b: BiomeDef, seed: number) {
  paintBiome(p, b, seed);
  const rnd = rndFrom(seed + 7);
  for (let y = 8; y <= 25; y += 3) {
    const x0 = 3 + rnd() * 6, len = 8 + rnd() * 12;
    for (let x = x0; x < x0 + len; x++) p.put(x, y, (x | 0) % 3 === 0 ? '#7c9a3f' : '#8daa4a');
  }
}

/** Transparent overlay: two hill bumps shaded with black/white alpha, so it fits any biome. */
function paintHills(p: HexPainter, seed: number) {
  const rnd = rndFrom(seed);
  const bumps = [[8 + rnd() * 3, 15 + rnd() * 3, 6], [17 + rnd() * 3, 21 + rnd() * 3, 7]];
  for (const [cx, cy, rx] of bumps) {
    const ry = 4.5;
    for (let y = Math.floor(cy - ry); y <= cy; y++) {
      for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
        const v = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
        if (v > 1) continue;
        if (v > 0.72) p.put(x, y, '#1c1a14', 120);
        else if (y < cy - ry * 0.35 && x < cx) p.put(x, y, '#ffffff', 55);
        else p.put(x, y, '#000000', 40);
      }
    }
  }
}

function peak(p: HexPainter, ax: number, ay: number, baseY: number, slope: number, snowRows: number) {
  for (let y = ay; y <= baseY; y++) {
    const hw = (y - ay) * slope;
    const xl = Math.round(ax - hw), xr = Math.round(ax + hw);
    for (let x = xl; x <= xr; x++) {
      const snow = y < ay + snowRows;
      let c = x < ax ? (snow ? '#f4f6f8' : '#a39b8f') : snow ? '#c9d1da' : '#6b6359';
      if (x === xl || x === xr) c = '#3d362e';
      p.put(x, y, c);
    }
  }
}

function paintMountain(p: HexPainter, cold: boolean, seed: number) {
  const rnd = rndFrom(seed);
  p.base(cold ? ['#9a958c', '#948f86', '#a19c93'] : ['#857b6c', '#7f7566', '#8b8172'], seed);
  const snow = cold ? 9 : 4;
  if (rnd() < 0.7) peak(p, 7 + Math.round(rnd() * 2), 11, 24, 0.55, snow - 2);
  peak(p, 15 + Math.round(rnd() * 2), 5, 26, 0.62, snow);
}

// ---- Canals: smooth channels built from distance to each connection's centreline ----------
/** Edge midpoints of a hex tile relative to its centre (14, 16), indexed by direction 0..5. */
const EDGE_MID: readonly [number, number][] = [[14, 0], [7, -12], [-7, -12], [-14, 0], [-7, 12], [7, 12]];

function segDist(px: number, py: number, bx: number, by: number): number {
  // Distance from (px, py) to the segment (0,0)-(bx,by).
  const t = Math.max(0, Math.min(1, (px * bx + py * by) / (bx * bx + by * by)));
  const dx = px - bx * t, dy = py - by * t;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Canal sprite for a 6-bit mask of connected directions. Mask 0 draws a small pond. */
function paintCanal(mask: number): Canvas {
  const p = new HexPainter();
  for (let y = 0; y < HEX_H; y++) {
    for (let x = 0; x < HEX_W; x++) {
      if (!HEX_MASK[y * HEX_W + x]) continue;
      const px = x + 0.5 - 14, py = y + 0.5 - 16;
      let d = mask === 0 ? Math.sqrt(px * px + py * py) - 1.5 : Infinity;
      for (let k = 0; k < 6; k++) if (mask & (1 << k)) d = Math.min(d, segDist(px, py, EDGE_MID[k][0], EDGE_MID[k][1]));
      if (d <= 0.8) p.put(x, y, '#6fb6d6');
      else if (d <= 2.2) p.put(x, y, '#4f9fc4');
      else if (d <= 2.9) p.put(x, y, '#8b7d6b');
      else if (d <= 3.5) p.put(x, y, '#6a5f4f');
    }
  }
  return p.toCanvas();
}

// ---- Atlas ------------------------------------------------------------------------
/** Fertility colour ramp: 0 = red-brown, 0.5 = yellow, 1 = green. */
export function fertilityColor(f: number): string {
  const stops: [number, number, number][] = [[122, 46, 46], [201, 178, 58], [63, 174, 63]];
  const t = Math.max(0, Math.min(1, f)) * 2;
  const k = Math.min(1, Math.floor(t)), u = t - k;
  const c = stops[k].map((v, j) => Math.round(v + (stops[k + 1][j] - v) * u));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export interface Atlas {
  ocean: Canvas[];
  fresh: Canvas[];
  /** [biome][variant] */
  biome: Canvas[][];
  /** [biome][variant], arid biomes only (desert next to fresh water). */
  irrigated: Canvas[][];
  hills: Canvas[];
  /** [cold ? 1 : 0][variant] */
  mountain: Canvas[][];
  /** Indexed by 6-bit connection mask. */
  canal: Canvas[];
  trees: Record<Exclude<TreeKind, 'none'>, Canvas>;
  icons: Record<string, Canvas>;
  /** Hex-shaped translucent tints for the fertility overlay, buckets 0..10. */
  fertility: Canvas[];
  hover: Canvas;
  /** Faint hex outline for the optional grid overlay. */
  grid: Canvas;
  movers: Record<string, [Canvas, Canvas]>; // [facing right, facing left]
}

const range = (n: number) => Array.from({ length: n }, (_, k) => k);
function painted(fn: (p: HexPainter) => void): Canvas {
  const p = new HexPainter();
  fn(p);
  return p.toCanvas();
}

export function buildAtlas(): Atlas {
  const icons: Record<string, Canvas> = {};
  for (const [k, def] of Object.entries(ICONS)) icons[k] = makeSprite(def);
  const treeDef = (key: string) => makeSprite(TREES.find((t) => t.key === key)!);
  const both = (c: Canvas): [Canvas, Canvas] => [c, flipX(c)];
  return {
    ocean: range(VARIANTS).map((v) => painted((p) => paintWater(p, true, 10 + v))),
    fresh: range(VARIANTS).map((v) => painted((p) => paintWater(p, false, 20 + v))),
    biome: BIOMES.map((b) => range(VARIANTS).map((v) => painted((p) => paintBiome(p, b, 100 + b.id * 10 + v)))),
    irrigated: BIOMES.map((b) => (b.arid ? range(VARIANTS).map((v) => painted((p) => paintIrrigated(p, b, 300 + b.id * 10 + v))) : [])),
    hills: range(VARIANTS).map((v) => painted((p) => paintHills(p, 500 + v))),
    mountain: [0, 1].map((cold) => range(VARIANTS).map((v) => painted((p) => paintMountain(p, cold === 1, 600 + cold * 10 + v)))),
    canal: range(64).map(paintCanal),
    trees: { broadleaf: treeDef('broadleaf'), conifer: treeDef('conifer'), snowConifer: treeDef('snowConifer'), acacia: treeDef('acacia') },
    icons,
    fertility: range(11).map((k) => painted((p) => {
      for (let y = 0; y < HEX_H; y++) for (let x = 0; x < HEX_W; x++) p.put(x, y, fertilityColor(k / 10), 140);
    })),
    hover: painted((p) => {
      for (let y = 0; y < HEX_H; y++) for (let x = 0; x < HEX_W; x++) if (HEX_MASK[y * HEX_W + x] && isEdge(x, y)) p.put(x, y, '#ffffff', 230);
    }),
    grid: painted((p) => {
      // Only the top/left edges of each hex, so neighbouring outlines don't double up.
      for (let y = 0; y < HEX_H; y++) for (let x = 0; x < HEX_W; x++) {
        if (!HEX_MASK[y * HEX_W + x]) continue;
        const outsideUp = y === 0 || !HEX_MASK[(y - 1) * HEX_W + x];
        const outsideLeft = x === 0 || !HEX_MASK[y * HEX_W + x - 1];
        if (outsideUp || outsideLeft) p.put(x, y, '#101418', 255);
      }
    }),
    movers: { ship: both(makeSprite(SHIP)), riverBoat: both(makeSprite(BARGE)), trader: both(makeSprite(TRADER)) },
  };
}
