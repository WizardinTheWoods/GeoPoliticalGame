import { hash2 } from '../../sim/rng';
import { ctx2d, newCanvas, rgb, type Canvas } from './pixel';
import { RACES } from '../../sim/factions';

const RACE_COLORS = { human: RACES.human.color, elf: RACES.elf.color, orc: RACES.orc.color, dwarf: RACES.dwarf.color };

// Procedural pixel-art props in a 3/4 top-down view, lit from the upper left. Generated once at
// startup with fixed seeds, so they look the same every run. Every prop also gets a shadow made
// from its own silhouette, sheared down-right (away from the sun).

type RGB = [number, number, number];

class Pix {
  readonly img: ImageData;
  constructor(readonly w: number, readonly h: number) { this.img = new ImageData(w, h); }
  set(x: number, y: number, c: RGB | string, a = 255) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const [r, g, b] = typeof c === 'string' ? rgb(c) : c;
    const o = (y * this.w + x) * 4, d = this.img.data;
    d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = a;
  }
  rect(x: number, y: number, w: number, h: number, c: RGB | string) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.set(xx, yy, c);
  }
  opaque(x: number, y: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return false;
    return this.img.data[(y * this.w + x) * 4 + 3] > 0;
  }
  /** Dark outline around the silhouette (transparent pixels touching opaque ones). */
  outline(c: string, alpha = 220) {
    const mark: number[] = [];
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      if (this.opaque(x, y)) continue;
      if (this.opaque(x + 1, y) || this.opaque(x - 1, y) || this.opaque(x, y + 1) || this.opaque(x, y - 1)) mark.push(x, y);
    }
    for (let k = 0; k < mark.length; k += 2) this.set(mark[k], mark[k + 1], c, alpha);
  }
  line(x0: number, y0: number, x1: number, y1: number, c: RGB | string) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let k = 0; k <= n; k++) this.set(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n, c);
  }
  canvas(): Canvas {
    const c = newCanvas(this.w, this.h);
    ctx2d(c).putImageData(this.img, 0, 0);
    return c;
  }
}

/** A drawable prop: sprite, its shadow, and the anchor (ground contact point) in sprite pixels. */
export interface Prop {
  sprite: Canvas;
  shadow: Canvas;
  /** Anchor inside the sprite (bottom centre of the footprint). */
  ax: number;
  ay: number;
  /** Shadow canvas offset relative to the sprite's top-left. */
  sx: number;
  sy: number;
  /** Chimney top (sprite pixels): smoke is drawn rising from here, live. */
  smoke?: [number, number];
  /** Forge or hearth (sprite pixels): a flickering glow is drawn here, live. */
  glow?: [number, number];
}

/** Shadow: each opaque pixel at height z above the base row lands at (+0.6z, +0.3z) on the ground. */
function makeProp(sprite: Canvas, ax: number, ay: number): Prop {
  const w = sprite.width, h = sprite.height;
  const src = ctx2d(sprite).getImageData(0, 0, w, h).data;
  const sw = w + Math.ceil(h * 0.6) + 2, sh = Math.ceil(h * 0.35) + 3;
  const out = new Pix(sw, sh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (src[(y * w + x) * 4 + 3] === 0) continue;
    const z = ay - y;
    if (z < 0) continue;
    const gx = x + z * 0.6, gy = 1 + z * 0.3;
    out.set(gx, gy, '#000000'); out.set(gx + 1, gy, '#000000');
  }
  // Shadow canvas row 1 corresponds to the anchor row; its top edge sits at (ay - 1) in sprite space,
  // flipped so higher points fall lower on the ground.
  const flipped = new Pix(sw, sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (out.opaque(x, y)) flipped.set(x, y, '#000000');
  return { sprite, shadow: flipped.canvas(), ax, ay, sx: 0, sy: ay - 1 };
}

const shadeOf = (c: RGB, f: number): RGB => [c[0] * f, c[1] * f, c[2] * f];

// ---- Trees ------------------------------------------------------------------------
const LEAVES = {
  green: ['#2c5a20', '#3b752a', '#4e8e37', '#67a845'].map(rgb),
  deep: ['#244a1e', '#305f27', '#3e7631', '#538f40'].map(rgb),
  tropical: ['#336a1c', '#468a26', '#5ea832', '#7cc046'].map(rgb),
  autumn: ['#6e3418', '#9c4c1c', '#c87228', '#e49a3c'].map(rgb),
  birch: ['#46762a', '#5e9438', '#78ae4a', '#97c662'].map(rgb),
  acacia: ['#4f6a24', '#64822e', '#7c9a3a', '#98b24c'].map(rgb),
};
const TRUNK = ['#3e2a1a', '#5a3e26', '#74523a'].map(rgb);

function broadleaf(seed: number, leaves: RGB[], birch = false): Prop {
  const r = 4.2 + hash2(seed, 1, 7) * 1.6;
  const w = Math.ceil(r * 2 + 4), trunkH = 3 + Math.round(hash2(seed, 2, 7) * 2);
  const h = Math.ceil(r * 2 + trunkH + 2);
  const p = new Pix(w, h);
  const cx = w / 2, cy = r + 1;
  // Trunk.
  for (let y = Math.floor(cy + r * 0.5); y < h - 1; y++) {
    if (birch) { p.set(cx - 0.5, y, (y % 3 === 0) ? '#3a3632' : '#e6e2d6'); p.set(cx + 0.5, y, '#bdb8aa'); }
    else { p.set(cx - 0.5, y, TRUNK[1]); p.set(cx + 0.5, y, TRUNK[0]); }
  }
  // Canopy: three overlapping blobs, shaded by the normal toward the light (upper left).
  const blobs = [[cx - r * 0.45, cy + r * 0.2, r * 0.72], [cx + r * 0.45, cy + r * 0.25, r * 0.7], [cx, cy - r * 0.3, r * 0.78]];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = x + 0.5, py = y + 0.5;
    let best = -1;
    for (const [bx, by, br] of blobs) {
      const d = Math.hypot(px - bx, py - by) / br;
      if (d <= 1) best = Math.max(best, 1 - d);
    }
    if (best < 0) continue;
    const nx = (px - cx) / r, ny = (py - cy) / r;
    const light = -(nx * 0.7 + ny * 0.7) * 0.8 + best * 0.5 + (hash2(x, y, seed) - 0.5) * 0.5;
    const tone = light > 0.65 ? 3 : light > 0.25 ? 2 : light > -0.2 ? 1 : 0;
    p.set(x, y, leaves[tone]);
  }
  p.outline('#1c2a14', 150);
  return makeProp(p.canvas(), Math.floor(cx), h - 2);
}

function conifer(seed: number, snowy: boolean): Prop {
  const hgt = 12 + Math.round(hash2(seed, 3, 7) * 5);
  const w = 11, h = hgt + 3;
  const p = new Pix(w, h);
  const cx = 5;
  const leaves = snowy ? LEAVES.deep : LEAVES.deep;
  for (let y = 1; y <= hgt; y++) {
    const tier = (y - 1) % 4;
    const hw = Math.min(4.6, (y / hgt) * 4.6) - (tier === 0 && y > 3 ? 1 : 0);
    for (let x = Math.round(cx - hw); x <= Math.round(cx + hw); x++) {
      const side = (x - cx) / Math.max(1, hw);
      let tone = side < -0.3 ? 2 : side > 0.4 ? 0 : 1;
      if (hash2(x, y, seed) > 0.85) tone = Math.min(3, tone + 1);
      let c = leaves[tone];
      if (snowy && side < 0.1 && (tier === 1 || hash2(x, y, seed + 1) > 0.6)) c = rgb('#e8eef2');
      p.set(x, y, c);
    }
  }
  p.set(cx, hgt + 1, TRUNK[1]); p.set(cx, hgt + 2, TRUNK[0]);
  p.outline('#14241a', 150);
  return makeProp(p.canvas(), cx, h - 1);
}

function acacia(seed: number): Prop {
  const w = 17, h = 13;
  const p = new Pix(w, h);
  const cx = 8;
  p.line(cx, 12, cx, 6, TRUNK[1]); p.line(cx, 7, cx - 3, 4, TRUNK[1]); p.line(cx, 7, cx + 3, 4, TRUNK[0]);
  for (let y = 1; y <= 4; y++) for (let x = 1; x < w - 1; x++) {
    const d = ((x - cx) / 7.5) ** 2 + ((y - 2.5) / 1.9) ** 2;
    if (d > 1) continue;
    const light = (y < 2.5 ? 0.5 : -0.2) + (x < cx ? 0.2 : -0.1) + (hash2(x, y, seed) - 0.5) * 0.6;
    p.set(x, y, LEAVES.acacia[light > 0.5 ? 3 : light > 0.1 ? 2 : light > -0.3 ? 1 : 0]);
  }
  p.outline('#22301a', 140);
  return makeProp(p.canvas(), cx, h - 1);
}

function deadTree(_seed: number): Prop {
  const w = 11, h = 14;
  const p = new Pix(w, h);
  const c = rgb('#5a4a3c'), d = rgb('#3e342a');
  p.line(5, 13, 5, 4, c); p.line(5, 7, 2, 3, d); p.line(5, 6, 8, 2, c); p.line(5, 9, 8, 7, d); p.line(2, 3, 1, 1, d);
  return makeProp(p.canvas(), 5, 13);
}

function bush(seed: number, leaves: RGB[]): Prop {
  const w = 8, h = 6;
  const p = new Pix(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = ((x + 0.5 - 4) / 3.6) ** 2 + ((y + 0.5 - 3.4) / 2.6) ** 2;
    if (d > 1) continue;
    const light = (x < 4 ? 0.3 : -0.2) + (y < 3 ? 0.3 : -0.2) + (hash2(x, y, seed) - 0.5) * 0.6;
    p.set(x, y, leaves[light > 0.5 ? 3 : light > 0.1 ? 2 : light > -0.3 ? 1 : 0]);
  }
  p.outline('#1c2a14', 120);
  return makeProp(p.canvas(), 4, 5);
}

/** Boulder; with `ore` set, coloured specks mark a mineral deposit. */
function boulder(seed: number, ore: string | null = null): Prop {
  const w = 9 + Math.round(hash2(seed, 4, 7) * 2), h = 7;
  const p = new Pix(w, h);
  const base = ['#55524c', '#6e6a62', '#8a857b', '#a39d92'].map(rgb);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = ((x + 0.5 - w / 2) / (w / 2 - 0.4)) ** 2 + ((y + 0.5 - 4) / 3.3) ** 2;
    if (d > 1) continue;
    const light = -(x - w / 2) / w * 0.9 - (y - 3) / h * 0.9 + (hash2(x, y, seed) - 0.5) * 0.4;
    p.set(x, y, base[light > 0.45 ? 3 : light > 0.05 ? 2 : light > -0.3 ? 1 : 0]);
    if (ore && hash2(x, y, seed + 3) > 0.72 && d < 0.7) p.set(x, y, ore);
  }
  p.outline('#26241f', 170);
  return makeProp(p.canvas(), Math.floor(w / 2), h - 1);
}

// ---- Buildings ---------------------------------------------------------------------
// An older, weathered medieval look: dull straw thatch, worn tile, shingle and stone roofs with
// moss; wattle-and-daub walls with dark timber framing and braces, stone and plank walls; small
// shuttered windows; upper floors that jut out over the street on bigger houses.
const ROOFS = [
  ['#54402a', '#6e5634', '#867040', '#9c844e'], // old thatch
  ['#4e2a20', '#683626', '#804432', '#94553e'], // worn clay tile
  ['#3e3226', '#54442f', '#68563c', '#7c6849'], // wooden shingle
  ['#36383e', '#45484f', '#555960', '#686c73'], // stone slate
].map((r) => r.map(rgb));
const WALLS = [
  { wall: rgb('#bba67e'), shade: rgb('#988460'), timber: rgb('#3a2616'), kind: 'daub' as const },
  { wall: rgb('#857d70'), shade: rgb('#6a6358'), timber: rgb('#4e483f'), kind: 'stone' as const },
  { wall: rgb('#6a4e34'), shade: rgb('#523c28'), timber: rgb('#3a2a1a'), kind: 'plank' as const },
];
const WINDOW_DARK = rgb('#26262c'), WINDOW_LIT = rgb('#c8a050'), SHUTTER = rgb('#4e3a24'), DOOR = rgb('#3a2618'), STONE = rgb('#6e695f');
const MOSS = rgb('#5a6a34');

/** House sizes: front width, roof depth, ground-floor height, upper floor (jetty) height. */
const HOUSE_DIMS = [{ W: 9, D: 5, H: 4, U: 0 }, { W: 12, D: 6, H: 4, U: 3 }, { W: 17, D: 7, H: 5, U: 3 }];

function weather(p: Pix, x0: number, y0: number, w: number, h: number, seed: number) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
    if (!p.opaque(x, y) || hash2(x, y, seed) > 0.12) continue;
    const o = (y * p.w + x) * 4, d = p.img.data;
    d[o] *= 0.86; d[o + 1] *= 0.86; d[o + 2] *= 0.86;
  }
}

/** Front wall band with framing, windows and (optionally) a door. */
function wallBand(p: Pix, x0: number, y0: number, W: number, H: number, S: number, walls: typeof WALLS[number], seed: number, door: boolean) {
  for (let y = y0; y < y0 + H; y++) {
    for (let x = x0; x < x0 + W; x++) {
      let c = walls.wall;
      if (walls.kind === 'stone' && ((y - y0) % 2 === 0 ? x % 3 === 0 : (x + 1) % 3 === 0)) c = walls.shade;
      if (walls.kind === 'plank' && x % 2 === 0) c = walls.shade;
      p.set(x, y, c);
    }
    for (let x = x0 + W; x < x0 + W + S; x++) p.set(x, y, walls.shade);
  }
  if (walls.kind === 'daub') {
    // Timber frame: top beam, corner and middle posts, and diagonal braces.
    for (let x = x0; x < x0 + W; x++) p.set(x, y0, walls.timber);
    const mid = x0 + Math.floor(W / 2);
    for (const x of [x0, x0 + W - 1, mid]) for (let y = y0; y < y0 + H; y++) p.set(x, y, walls.timber);
    if (H >= 4) { p.line(x0 + 1, y0 + H - 1, x0 + 3, y0 + 1, walls.timber); p.line(x0 + W - 2, y0 + H - 1, x0 + W - 4, y0 + 1, walls.timber); }
  }
  // Small shuttered windows; some glow warmly.
  const wy = y0 + 1 + (H >= 5 ? 1 : 0);
  const slots = W >= 15 ? [x0 + 3, x0 + 7, x0 + W - 5] : W >= 11 ? [x0 + 2, x0 + W - 3] : [x0 + W - 3];
  slots.forEach((wx, k) => {
    if (door && Math.abs(wx - (x0 + Math.floor(W / 2))) < 2) return;
    p.set(wx, wy, hash2(seed, k, 3) < 0.25 ? WINDOW_LIT : WINDOW_DARK);
    p.set(wx, wy + 1, WINDOW_DARK);
    p.set(wx - 1, wy, SHUTTER); p.set(wx + 1, wy, SHUTTER);
  });
  if (door) {
    const dx = x0 + Math.floor(W / 2) - (W >= 11 ? 1 : 0);
    p.rect(dx, y0 + H - 3, 2, 3, DOOR);
    p.set(dx, y0 + H - 3, walls.wall === WALLS[0].wall ? walls.timber : walls.shade);
  }
}

/**
 * A house in 3/4 view. Ridge roofs face the viewer; gable houses show a steep triangular end.
 * Bigger houses get an upper floor that juts out one pixel over the ground floor.
 */
export function house(size: 0 | 1 | 2, variant: number): Prop {
  const { W, D, H, U } = HOUSE_DIMS[size];
  const roof = ROOFS[(variant >> 1) % ROOFS.length];
  const walls = WALLS[size === 0 ? (variant >> 3) % 3 === 2 ? 2 : 0 : (variant >> 3) % 3];
  const gable = size < 2 && (variant & 1) === 1;
  const chimney = (variant & 4) !== 0 || size === 2;
  let smoke: [number, number] | undefined;
  const S = size === 0 ? 2 : 3;
  const jut = U > 0 ? 1 : 0;
  const top = 3;
  const peak = gable ? Math.ceil(W / 2) + 1 : D;
  const w = W + S + 4 + jut * 2, h = top + peak + U + H + 2;
  const p = new Pix(w, h);
  const x0 = 1 + jut; // ground floor starts here; the upper floor starts at x0 - jut
  const ux0 = x0 - jut, uW = W + jut * 2;
  const roofTop = top, wallTop = top + peak;

  if (!gable) {
    const sag = (variant & 2) && size > 0 ? Math.floor(uW / 2) : -1;
    for (let r = 0; r < D; r++) {
      for (let x = ux0 - 1; x <= ux0 + uW + S; x++) {
        let tone = r === 0 ? 3 : r === D - 1 ? 0 : (r % 2 === 1 ? 2 : 1);
        if (x > ux0 + uW) tone = Math.max(0, tone - 2);
        if (x === ux0 - 1) tone = Math.min(3, tone + 1);
        const y = roofTop + r + (r === 0 && Math.abs(x - ux0 - sag) < 3 && sag >= 0 ? 1 : 0);
        p.set(x, y, roof[tone]);
        if (r > 0 && hash2(x, r, variant + 40) > 0.9) p.set(x, roofTop + r, MOSS);
      }
      // Ragged thatch eave.
      if (roof === ROOFS[0] && r === D - 1) for (let x = ux0 - 1; x <= ux0 + uW + S; x++) if (hash2(x, 9, variant) > 0.5) p.set(x, roofTop + r + 1, roof[0]);
    }
  } else {
    const cx = ux0 + uW / 2 - 0.5;
    for (let r = 0; r < peak; r++) {
      const hw = ((r + 1) / peak) * ((uW + 2) / 2);
      const xl = Math.round(cx - hw), xr = Math.round(cx + hw);
      for (let x = xl; x <= xr; x++) {
        const edge = x <= xl + 1 || x >= xr - 1;
        p.set(x, roofTop + r, edge ? roof[x < cx ? 3 : 1] : r === peak - 1 ? walls.timber : walls.wall);
      }
      for (let x = xr + 1; x <= ux0 + uW + S; x++) p.set(x, roofTop + r, roof[(r & 1) ? 1 : 0]);
      if (hash2(r, 3, variant) > 0.7) p.set(xr + 2, roofTop + r, MOSS);
    }
    p.set(Math.round(cx), roofTop + Math.floor(peak * 0.6), WINDOW_DARK);
  }
  if (chimney) {
    const cxm = ux0 + Math.round(uW * 0.72);
    p.rect(cxm, roofTop - 2, 2, 3, STONE);
    p.set(cxm, roofTop - 2, rgb('#4e4a44'));
    smoke = [cxm, roofTop - 3];
  }
  // Upper floor (jetty) over the ground floor, with a dark beam between them.
  if (U > 0) {
    wallBand(p, ux0, wallTop, uW, U, S, walls, variant + 7, false);
    for (let x = ux0; x < ux0 + uW + S; x++) p.set(x, wallTop + U - 1, walls.timber);
  }
  wallBand(p, x0, wallTop + U, W, H, S, walls, variant, true);
  // Stone footing.
  for (let x = x0; x < x0 + W + S; x++) p.set(x, wallTop + U + H - 1, x >= x0 + W ? shadeOf(STONE, 0.8) : STONE);
  weather(p, 0, 0, w, h, variant + 99);
  p.outline('#1a120c', 210);
  return { ...makeProp(p.canvas(), Math.floor(x0 + (W + S) / 2), h - 2), smoke };
}

/** A narrow terraced town house: tall, steep gable, jettied upper floor. Rows of them line streets. */
export function rowHouse(variant: number): Prop {
  const W = 6, H = 4, U = 3, S = 1;
  const roof = ROOFS[(variant >> 1) % ROOFS.length];
  const walls = WALLS[variant % 3];
  const peak = 5;
  const top = 2;
  const w = W + S + 4, h = top + peak + U + H + 2;
  const p = new Pix(w, h);
  const x0 = 2, ux0 = 1, uW = W + 2;
  const cx = ux0 + uW / 2 - 0.5;
  for (let r = 0; r < peak; r++) {
    const hw = ((r + 1) / peak) * ((uW + 1) / 2);
    const xl = Math.round(cx - hw), xr = Math.round(cx + hw);
    for (let x = xl; x <= xr; x++) {
      const edge = x <= xl || x >= xr;
      p.set(x, top + r, edge ? roof[x < cx ? 3 : 1] : walls.wall);
    }
  }
  p.set(Math.round(cx), top + 3, WINDOW_DARK);
  if (variant & 4) { p.rect(ux0 + uW - 2, top, 1, 3, STONE); }
  wallBand(p, ux0, top + peak, uW, U, S, walls, variant + 5, false);
  for (let x = ux0; x < ux0 + uW + S; x++) p.set(x, top + peak + U - 1, walls.timber);
  wallBand(p, x0, top + peak + U, W, H, S, walls, variant, true);
  for (let x = x0; x < x0 + W + S; x++) p.set(x, top + peak + U + H - 1, STONE);
  weather(p, 0, 0, w, h, variant + 77);
  p.outline('#1a120c', 210);
  return makeProp(p.canvas(), Math.floor(x0 + W / 2), h - 2);
}

/**
 * Water sawmill: a steep-gabled plank mill house with an open saw bay (frame saw and log), a
 * wooden flume on posts carrying water to the wheel. The wheel itself is drawn live
 * (waterWheelFrames) at WATER_WHEEL_OFFSET from the anchor.
 */
export const WATER_WHEEL_OFFSET: readonly [number, number] = [9, -7];
export function sawmill(variant: number): Prop {
  const w = 32, h = 24;
  const p = new Pix(w, h);
  const roof = ROOFS[2], walls = WALLS[2];
  // Gable roof facing the viewer, receding to the right.
  const cx = 8.5;
  for (let r = 0; r < 8; r++) {
    const hw = ((r + 1) / 8) * 9;
    const xl = Math.round(cx - hw), xr = Math.round(cx + hw);
    for (let x = xl; x <= xr; x++) p.set(x, 2 + r, x <= xl + 1 || x >= xr - 1 ? roof[x < cx ? 3 : 1] : walls.wall);
    for (let x = xr + 1; x <= 20; x++) p.set(x, 2 + r, roof[r % 2 ? 1 : 0]);
  }
  p.set(Math.round(cx), 6, WINDOW_DARK);
  // Plank walls, stone footing, open saw bay with a frame saw and a log on the carriage.
  for (let y = 10; y <= 19; y++) for (let x = 0; x <= 17; x++) p.set(x, y, x % 2 ? walls.wall : walls.shade);
  for (let y = 10; y <= 19; y++) for (let x = 18; x <= 20; x++) p.set(x, y, walls.shade);
  for (let x = 0; x <= 20; x++) p.set(x, 20, STONE);
  p.rect(4, 13, 9, 7, '#1c1610');
  p.rect(7, 13, 1, 7, '#7a5a36'); p.rect(10, 13, 1, 7, '#7a5a36'); p.rect(7, 13, 4, 1, '#7a5a36');
  p.line(8, 14, 9, 19, '#b8bcc0');
  p.rect(4, 18, 9, 1, '#c8a46a'); p.set(4, 18, '#e0c08a');
  // Flume: a plank trough on posts, sloping down to the wheel.
  p.line(31, 4, 22, 9, '#6e5032'); p.line(31, 5, 22, 10, '#4a3622');
  p.set(29, 4, '#6fb6d6'); p.set(26, 6, '#6fb6d6'); p.set(24, 7, '#6fb6d6');
  p.line(30, 6, 30, 20, '#4a3622'); p.line(26, 8, 26, 20, '#4a3622');
  // Tail race under the wheel.
  for (let x = 20; x <= 30; x++) { p.set(x, 21, '#4f9fc4'); if (x % 3 === 0) p.set(x, 21, '#a8d8ec'); }
  if (variant & 1) { p.set(1, 21, '#c8a46a'); p.set(2, 21, '#5a3e24'); p.set(1, 22, '#5a3e24'); }
  weather(p, 0, 0, 21, h, 501 + variant);
  p.outline('#1a120c', 210);
  return makeProp(p.canvas(), 10, 21);
}

/** Eight rotation frames of a paddle water wheel (radius 6), centred on the axle. */
export function waterWheelFrames(): Canvas[] {
  const frames: Canvas[] = [];
  const R = 6.5, size = 17, c = 8;
  for (let f = 0; f < 8; f++) {
    const p = new Pix(size, size);
    for (let a = 0; a < 48; a++) {
      const t = (a / 48) * Math.PI * 2;
      p.set(c + Math.cos(t) * R, c + Math.sin(t) * R, '#4a3622');
    }
    for (let k = 0; k < 8; k++) {
      const t = (f / 8) * (Math.PI / 4) + (k * Math.PI) / 4;
      p.line(c, c, c + Math.cos(t) * R, c + Math.sin(t) * R, '#7a5a36');
      // Paddle at the rim.
      p.set(c + Math.cos(t) * (R + 1), c + Math.sin(t) * (R + 1), '#6e5032');
    }
    p.set(c, c, '#2a1e14');
    frames.push(p.canvas());
  }
  return frames;
}

/**
 * Animal sawmill: an open-sided thatched shed over a frame saw, beside a horse gin (a central
 * post on a trodden ring). The ox and the sweep arm are drawn live, circling at GIN_OFFSET.
 */
export const GIN_OFFSET: readonly [number, number] = [11, -3];
export function animalSawmill(variant: number): Prop {
  const w = 30, h = 19;
  const p = new Pix(w, h);
  const roof = ROOFS[0];
  for (let r = 0; r < 4; r++) for (let x = 0; x <= 15; x++) p.set(x, 2 + r, roof[r === 0 ? 3 : r % 2 ? 2 : 1]);
  for (let r = 0; r < 4; r++) p.set(16, 2 + r, roof[0]);
  for (const x of [1, 8, 15]) for (let y = 6; y <= 14; y++) p.set(x, y, '#4a3622');
  p.rect(3, 11, 10, 1, '#c8a46a'); p.set(3, 11, '#e0c08a'); // log on the trestle
  p.rect(6, 7, 1, 5, '#7a5a36'); p.rect(9, 7, 1, 5, '#7a5a36'); p.rect(6, 7, 4, 1, '#7a5a36');
  p.line(7, 8, 8, 12, '#b8bcc0');
  for (const x of [3, 12]) { p.set(x, 13, '#5a3e24'); p.set(x, 14, '#5a3e24'); }
  // Horse gin: a trodden ring and the central post (ox and arm are live).
  const gx = 10 + GIN_OFFSET[0], gy = 16 + GIN_OFFSET[1];
  for (let a = 0; a < 40; a++) {
    const t = (a / 40) * Math.PI * 2;
    p.set(gx + Math.cos(t) * 6.5, gy + Math.sin(t) * 2.6, '#6e5236');
  }
  p.rect(gx, gy - 6, 1, 6, '#4a3622'); p.set(gx, gy - 7, '#2a1e14');
  // Sawdust heap.
  if (variant & 1) { p.set(2, 16, '#d8c090'); p.set(3, 16, '#c8b080'); }
  p.outline('#1a120c', 190);
  return makeProp(p.canvas(), 10, 16);
}

/** Butcher's shop: a timber shopfront with an awning, a hanging side of meat and a sign. */
export function butcherShop(variant: number): Prop {
  const w = 16, h = 17;
  const p = new Pix(w, h);
  const roof = ROOFS[1 + (variant % 2)], walls = WALLS[0];
  for (let r = 0; r < 5; r++) for (let x = 1; x <= 13; x++) p.set(x, 2 + r, roof[r === 0 ? 3 : r % 2 ? 2 : 1]);
  for (let y = 7; y <= 14; y++) for (let x = 2; x <= 12; x++) p.set(x, y, walls.wall);
  for (let y = 7; y <= 14; y++) p.set(13, y, walls.shade);
  for (let x = 2; x <= 12; x++) p.set(x, 7, walls.timber);
  for (const x of [2, 12]) for (let y = 7; y <= 14; y++) p.set(x, y, walls.timber);
  // Awning (red and white) over the open counter.
  for (let x = 2; x <= 12; x++) p.set(x, 9, x % 2 ? '#a83a2e' : '#e6dcc8');
  p.rect(3, 10, 8, 3, '#1e1610');
  p.rect(5, 10, 2, 3, '#b0453a'); p.set(5, 10, '#e8d8c8'); // hanging meat
  p.rect(3, 13, 8, 1, '#7a5a36'); // counter
  // Sign on a bracket.
  p.line(13, 8, 15, 8, '#3a2616'); p.rect(14, 9, 2, 2, '#c8a46a');
  p.outline('#1a120c', 200);
  return makeProp(p.canvas(), 7, 15);
}

/**
 * Corral: a fenced pen with a gate and a small hay shelter. Penned cattle are drawn live inside
 * the pen (CORRAL_PEN is the pen's interior box relative to the anchor).
 */
export const CORRAL_PEN: readonly [number, number, number, number] = [-10, -9, 20, 7];
export function corral(variant: number): Prop {
  const w = 28, h = 18;
  const p = new Pix(w, h);
  const post = rgb('#4a3622'), rail = rgb('#7a5a36');
  // Trodden earth inside.
  for (let y = 6; y <= 15; y++) for (let x = 3; x <= 24; x++) p.set(x, y, hash2(x, y, variant + 60) > 0.6 ? rgb('#6e5236') : rgb('#7c5e3e'));
  // Back fence.
  for (let x = 3; x <= 24; x++) p.set(x, 6, rail);
  for (let x = 3; x <= 24; x += 3) { p.set(x, 5, post); p.set(x, 6, post); }
  // Side fences.
  for (let y = 6; y <= 15; y++) { p.set(3, y, y % 3 === 0 ? post : rail); p.set(24, y, y % 3 === 0 ? post : rail); }
  // Front fence with a gate gap.
  for (let x = 3; x <= 24; x++) if (x < 12 || x > 15) { p.set(x, 15, rail); p.set(x, 13, rail); }
  for (let x = 3; x <= 24; x += 3) if (x < 12 || x > 15) { p.set(x, 12, post); p.set(x, 13, post); p.set(x, 14, post); p.set(x, 15, post); }
  // Hay shelter at the back left.
  const roof = ROOFS[0];
  for (let r = 0; r < 3; r++) for (let x = 2; x <= 10; x++) p.set(x, 1 + r, roof[r === 0 ? 3 : 2 - (r % 2)]);
  p.set(3, 4, post); p.set(9, 4, post); p.set(3, 5, post); p.set(9, 5, post);
  p.rect(5, 4, 3, 2, '#c8a85a'); // hay
  p.outline('#1a120c', 170);
  return makeProp(p.canvas(), 14, 16);
}

/** Woodcutter camp: a small log cabin, a chopping block with an axe, and stacked logs. */
export function woodcutterCamp(variant: number): Prop {
  const w = 20, h = 15;
  const p = new Pix(w, h);
  const roof = ROOFS[variant % 2 ? 2 : 0];
  for (let r = 0; r < 4; r++) for (let x = 1; x <= 11; x++) p.set(x, 2 + r, roof[r === 0 ? 3 : r % 2 ? 2 : 1]);
  // Log-cabin walls: alternating log courses.
  for (let y = 6; y <= 11; y++) for (let x = 2; x <= 10; x++) p.set(x, y, y % 2 ? rgb('#6e4e30') : rgb('#5a3e24'));
  p.rect(5, 9, 2, 3, DOOR);
  // Chopping block and axe.
  p.rect(14, 10, 2, 2, '#7a5a36'); p.set(14, 10, '#c8a46a');
  p.line(15, 9, 17, 7, '#5a3e24'); p.set(17, 7, '#a8acb0'); p.set(17, 8, '#a8acb0');
  // Stacked logs.
  for (const [lx, ly] of [[12, 12], [14, 12], [16, 12], [13, 11]]) { p.set(lx, ly, '#c8a46a'); p.set(lx + 1, ly, '#5a3e24'); }
  p.outline('#1a120c', 210);
  return makeProp(p.canvas(), 7, h - 2);
}

/** A cow, facing right: two coat patterns. */
export function cow(variant: number): Prop {
  const w = 9, h = 7;
  const p = new Pix(w, h);
  const coat = variant % 2 ? rgb('#7a4e2e') : rgb('#e8e2d6');
  const patch = variant % 2 ? rgb('#5a361e') : rgb('#2a2622');
  for (let y = 1; y <= 3; y++) for (let x = 1; x <= 6; x++) p.set(x, y, (hash2(x, y, variant + 5) > 0.6) ? patch : coat);
  p.rect(6, 0, 2, 3, coat); p.set(7, 1, '#1a1410'); p.set(8, 2, '#d8a8a0'); p.set(6, 0, '#e8e0cc');
  for (const lx of [1, 2, 5, 6]) { p.set(lx, 4, coat); p.set(lx, 5, '#2a2018'); }
  p.set(0, 1, patch);
  p.outline('#1a140e', 150);
  return makeProp(p.canvas(), 4, 5);
}

/** A raft of lashed logs floating downstream. */
export function logRaftSprite(): Canvas {
  const w = 13, h = 6;
  const p = new Pix(w, h);
  for (let r = 0; r < 4; r++) {
    for (let x = 1; x <= 10; x++) p.set(x + (r % 2), 1 + r, x === 1 ? rgb('#c8a46a') : (r % 2 ? rgb('#6e4e30') : rgb('#5a3e24')));
  }
  p.set(5, 1, '#3a2616'); p.set(5, 4, '#3a2616');
  p.outline('#1a140e', 160);
  return p.canvas();
}

/** Windmill tower (the sails are drawn live, see windmillSails). Hub position is returned. */
export function windmillTower(variant: number): Prop & { hubX: number; hubY: number } {
  const w = 14, h = 22;
  const p = new Pix(w, h);
  const cx = 6.5;
  const wall = variant & 1 ? WALLS[1] : WALLS[0];
  for (let y = 7; y < h - 1; y++) {
    const hw = 3 + ((y - 7) / (h - 8)) * 1.6;
    for (let x = Math.round(cx - hw); x <= Math.round(cx + hw); x++) {
      const side = (x - cx) / hw;
      p.set(x, y, side > 0.35 ? wall.shade : wall.wall);
    }
  }
  // Cap.
  const roof = ROOFS[(variant >> 1) % ROOFS.length];
  for (let y = 3; y <= 7; y++) {
    const hw = ((y - 2) / 5) * 4.2;
    for (let x = Math.round(cx - hw); x <= Math.round(cx + hw); x++) p.set(x, y, roof[x < cx ? 3 : x > cx + 1 ? 1 : 2]);
  }
  p.rect(Math.round(cx) - 1, h - 5, 2, 4, DOOR);
  p.rect(Math.round(cx) - 1, 11, 2, 2, WINDOW_DARK);
  p.outline('#211810', 200);
  const prop = makeProp(p.canvas(), Math.round(cx), h - 2);
  return { ...prop, hubX: Math.round(cx), hubY: 6 };
}

/** Eight rotation frames of the sails (they repeat every 90°). Each canvas is centred on the hub. */
export function windmillSails(): Canvas[] {
  const frames: Canvas[] = [];
  const R = 10, size = R * 2 + 3, c = R + 1;
  for (let f = 0; f < 8; f++) {
    const p = new Pix(size, size);
    for (let k = 0; k < 4; k++) {
      const a = (f / 8) * (Math.PI / 2) + (k * Math.PI) / 2;
      const dx = Math.cos(a), dy = Math.sin(a);
      // Sail cloth beside the spar, from 30% of the arm to the tip.
      for (let t = 0.3; t <= 1; t += 0.05) {
        for (let o = 1; o <= 2.5; o += 0.5) {
          p.set(c + dx * t * R - dy * o, c + dy * t * R + dx * o, (Math.round(t * 20) % 3 === 0) ? '#8a7a5a' : '#e6dcc4');
        }
      }
      p.line(c, c, c + dx * R, c + dy * R, '#4a3626');
    }
    p.set(c, c, '#2a1e14');
    frames.push(p.canvas());
  }
  return frames;
}

// ---- People and carts ------------------------------------------------------------
const SKINS = ['#e9c4a0', '#b98258', '#7a4c2e', '#e6c08e'].map(rgb);
const TUNICS = ['#3f6aa3', '#9c3f55', '#5a7a3a', '#c27a2c', '#7a3a8a'].map(rgb);

/** A tiny map-scale person (4x8) with an optional backpack. */
export function person(variant: number, pack = false): Prop {
  const w = pack ? 6 : 5, h = 9;
  const p = new Pix(w, h);
  const skin = SKINS[variant % SKINS.length], tunic = TUNICS[(variant >> 2) % TUNICS.length];
  const hair = variant & 1 ? rgb('#3a2616') : rgb('#1c1612');
  p.rect(1, 0, 2, 1, hair); p.rect(1, 1, 2, 1, skin);
  p.rect(0, 2, 4, 3, tunic); p.set(0, 4, skin); p.set(3, 4, skin);
  p.rect(1, 5, 2, 1, tunic);
  p.set(1, 6, '#3d3226'); p.set(2, 6, '#3d3226'); p.set(0, 7, '#2a2018'); p.set(3, 7, '#2a2018');
  if (pack) p.rect(4, 2, 2, 3, '#8a6a3a');
  p.outline('#1a140e', 160);
  return makeProp(p.canvas(), 2, h - 1);
}

/** Clothes and looks of ordinary folk, per race. */
const FOLK = {
  human: { skins: ['#e9c4a0', '#c8946a', '#8a5a3a', '#e6c08e'], hair: ['#3a2616', '#1c1612', '#8a5a2a', '#c8a050'], clothes: ['#3f6aa3', '#9c3f55', '#5a7a3a', '#c27a2c', '#7a3a8a', '#6a5a4a'], h: 10 },
  elf: { skins: ['#f2dfc8', '#e8d0b0', '#d8bc98'], hair: ['#e8d27a', '#f0e6c0', '#c89a4a', '#2a2a3a'], clothes: ['#3e7a4a', '#d8d0b4', '#5a8a3a', '#8a9a5a', '#2e5a5a'], h: 11 },
  orc: { skins: ['#6e8e3c', '#5a7a34', '#7a8a44'], hair: ['#1c1612', '#2a2018'], clothes: ['#6a4a30', '#5a4232', '#7c5e42', '#4e3a2a'], h: 10 },
  dwarf: { skins: ['#e2b494', '#d8a080', '#c88a68'], hair: ['#b0602c', '#5a3a22', '#d8c8a8', '#2a2018', '#c88a3a'], clothes: ['#7a4a2a', '#5a6a3a', '#8a6a3a', '#4a5a6a', '#8a3a2a'], h: 8 },
} as const;

/**
 * Ordinary folk of each race facing right, with two walking frames (`frame`), optionally with a
 * trader's pack. Elves are tall and slim with long hair; orcs broad and green in leathers;
 * dwarves short with big beards and hoods; humans in between.
 */
export function folkSprite(race: RaceLook, variant: number, pack: boolean, frame: number): Prop {
  const F = FOLK[race];
  const skin = rgb(F.skins[variant % F.skins.length]), hair = rgb(F.hair[(variant >> 1) % F.hair.length]);
  const cloth = rgb(F.clothes[(variant >> 2) % F.clothes.length]), clothD = shadeOf(cloth, 0.75);
  const H = F.h, W = 9, p = new Pix(W, H);
  const feet = H - 1, bob = frame;
  const boot = rgb('#2e241a'), legC = rgb(race === 'elf' ? '#4a5a3a' : '#4a3a2a');
  const wide = race === 'orc' || race === 'dwarf';
  const x0 = 3, bw = wide ? 4 : 3;
  // Legs and feet (striding in frame 1).
  const legTop = race === 'dwarf' ? feet - 2 : feet - 3;
  for (let y = legTop; y < feet; y++) { p.set(x0 - (frame ? 1 : 0) * (y === feet - 1 ? 1 : 0), y, shadeOf(legC, 0.8)); p.set(x0 + bw - 1 + (frame ? 1 : 0) * (y === feet - 1 ? 1 : 0), y, legC); }
  p.set(x0 - (frame ? 1 : 0), feet, boot); p.set(x0 + bw - 1 + (frame ? 1 : 0), feet, boot);
  // Body.
  const bodyTop = race === 'dwarf' ? 2 : race === 'elf' ? 3 : 3;
  for (let y = bodyTop + bob; y < legTop; y++) for (let x = x0; x < x0 + bw; x++) p.set(x, y, x === x0 + bw - 1 ? clothD : cloth);
  if (race === 'elf') p.set(x0 - 1, legTop - 1, cloth); // long robe hem
  p.set(x0 + bw, bodyTop + 1 + bob, skin); // hand
  // Head.
  const hy = bob + (race === 'dwarf' ? 0 : 0);
  p.rect(x0, hy, bw > 3 ? 3 : 2, 3, skin);
  p.set(x0 + (bw > 3 ? 2 : 1), hy + 1, '#1a1410');
  if (race === 'human') { p.rect(x0, hy, 2, 1, hair); p.set(x0 - 1, hy + 1, hair); }
  if (race === 'elf') { p.rect(x0 - 1, hy, 3, 1, hair); p.rect(x0 - 1, hy + 1, 1, 4, hair); p.set(x0 + 2, hy + 1, skin); }
  if (race === 'orc') { p.set(x0, hy, hair); p.set(x0 + 1, hy + 2, '#f0e8d0'); p.set(x0 + 2, hy + 2, '#f0e8d0'); }
  if (race === 'dwarf') { p.rect(x0, hy + 2, 3, 2, hair); p.set(x0 + 1, hy + 4, hair); p.rect(x0, hy, 3, 1, variant & 1 ? rgb('#8a3a2a') : rgb('#4a5a6a')); p.set(x0 - 1, hy + 1, variant & 1 ? rgb('#8a3a2a') : rgb('#4a5a6a')); }
  if (pack) {
    p.rect(x0 - 3, bodyTop - 1 + bob, 3, 4, '#8a6a3a'); p.set(x0 - 3, bodyTop - 1 + bob, '#a8844a'); p.line(x0 - 1, bodyTop + bob, x0 + 1, bodyTop + 2 + bob, '#5a3e24');
    if (race === 'elf') p.set(x0 - 2, bodyTop - 2 + bob, '#d8d0b4');
  }
  p.outline('#1a140e', 160);
  return makeProp(p.canvas(), x0 + 1, feet);
}

/** Ox cart facing right: a seated driver, cargo sacks, one big wheel, and the ox pulling. */
export function oxCart(variant: number, race: RaceLook = 'human'): Prop {
  const w = 27, h = 13;
  const p = new Pix(w, h);
  const CART_WOOD = { human: ['#7a5a36', '#5a3e24'], elf: ['#a8946a', '#7e6c4c'], orc: ['#4c3624', '#2e2016'], dwarf: ['#6a5a48', '#3c3d44'] }[race];
  const wood = rgb(CART_WOOD[0]), woodDark = rgb(CART_WOOD[1]);
  // Cart bed and side board.
  p.rect(1, 6, 11, 2, wood);
  for (let x = 1; x <= 11; x++) p.set(x, 5, woodDark);
  // Cargo: sacks and a crate.
  p.rect(2, 3, 3, 2, '#cdb98c'); p.rect(5, 2, 3, 3, '#bfa978'); p.set(5, 2, '#d8c79c');
  p.rect(8, 3, 3, 2, '#8a6a3a'); p.set(8, 3, '#a07c48');
  // Driver on the front bench, of the cart owner's race.
  const F = FOLK[race];
  const skin = race === 'human' ? SKINS[variant % SKINS.length] : rgb(F.skins[variant % F.skins.length]);
  const tunic = race === 'human' ? TUNICS[(variant >> 2) % TUNICS.length] : rgb(F.clothes[(variant >> 1) % F.clothes.length]);
  const hairC = rgb(F.hair[variant % F.hair.length]);
  p.rect(11, 0, 2, 1, race === 'human' ? rgb('#3a2616') : hairC); p.rect(11, 1, 2, 1, skin); p.rect(10, 2, 3, 3, tunic);
  if (race === 'elf') { p.set(10, 1, hairC); p.set(10, 2, hairC); p.set(13, 1, skin); }
  if (race === 'orc') { p.set(12, 2, '#f0e8d0'); }
  if (race === 'dwarf') { p.rect(11, 2, 2, 2, hairC); p.set(11, 0, '#8a3a2a'); p.set(12, 0, '#8a3a2a'); }
  // Wheel with spokes.
  for (let a = 0; a < 16; a++) p.set(6 + Math.cos((a / 16) * Math.PI * 2) * 2.6, 9 + Math.sin((a / 16) * Math.PI * 2) * 2.6, '#3e2a1a');
  p.line(4, 9, 8, 9, '#6a4c30'); p.line(6, 7, 6, 11, '#6a4c30'); p.set(6, 9, '#2a1e14');
  // Shafts to the yoke.
  p.line(12, 7, 16, 6, woodDark);
  // Ox.
  const hide = ['#5e3e24', '#7a5232', '#94683f'].map(rgb);
  for (let y = 4; y <= 8; y++) for (let x = 15; x <= 22; x++) p.set(x, y, hide[y === 4 ? 2 : y >= 7 ? 0 : 1]);
  for (let y = 3; y <= 6; y++) for (let x = 23; x <= 25; x++) p.set(x, y, hide[y === 3 ? 2 : 1]);
  p.set(26, 5, '#3a2616'); p.set(24, 2, '#e8e0cc'); p.set(26, 2, '#e8e0cc'); p.set(25, 4, '#1a1410');
  for (const lx of [15, 17, 20, 22]) { p.set(lx, 9, hide[0]); p.set(lx, 10, '#2a1e14'); }
  p.set(14, 5, hide[0]); p.set(14, 6, hide[0]);
  p.outline('#1a140e', 180);
  return makeProp(p.canvas(), 13, 11);
}

// ---- Race restyling ------------------------------------------------------------------
// Workplaces (mills, butchers, smithies, camps, corrals) are drawn once in the human style, then
// restyled per race: every pixel close to a known material colour (roof, wall, timber, wood,
// stone) is recoloured to the race's material, keeping its brightness so shading and weathering
// survive; then race trim is added along the roofline and the walls.

type Material = 'roof' | 'wall' | 'timber' | 'wood' | 'stone' | 'keep';
const MATERIAL_SOURCES: [RGB, Material][] = [
  ...ROOFS.flat().map((c) => [c, 'roof'] as [RGB, Material]),
  ...WALLS.flatMap((w) => [[w.wall, 'wall'], [w.shade, 'wall'], [w.timber, 'timber']] as [RGB, Material][]),
  [STONE, 'stone'], [rgb('#6e4e30'), 'wall'], [rgb('#5a3e24'), 'wood'], [rgb('#4a3622'), 'wood'], [rgb('#7a5a36'), 'wood'],
  [rgb('#6e5032'), 'wood'],
  // Left as they are: trodden earth, hay, cut log ends, metal, water.
  ...['#6e5236', '#7c5e3e', '#c8a85a', '#c8a46a', '#e0c08a', '#b8bcc0', '#4f9fc4', '#6fb6d6', '#d8c090'].map((c) => [rgb(c), 'keep'] as [RGB, Material]),
];
const lum = (c: RGB) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
/** Reference brightness per material: the average of its source colours. */
const MATERIAL_REF: Record<Material, number> = (() => {
  const sum: Record<string, [number, number]> = {};
  for (const [c, m] of MATERIAL_SOURCES) { if (m === 'keep') continue; const e = sum[m] ?? [0, 0]; e[0] += lum(c); e[1]++; sum[m] = e; }
  return Object.fromEntries(Object.entries(sum).map(([m, [t, n]]) => [m, t / n])) as Record<Material, number>;
})();

export type RaceStyle = 'elf' | 'orc' | 'dwarf';
const RACE_MATERIALS: Record<RaceStyle, { roof: string[]; wall: string; timber: string; wood: string; stone: string; outline: string }> = {
  // Elves: living leaf roofs (green or autumn gold), pale birch walls, silvered timber.
  elf: { roof: ['#4a8a3c', '#9a8a34', '#3e7a4a'], wall: '#bdb596', timber: '#8e8874', wood: '#a08a64', stone: '#7c8a6a', outline: '#16220f' },
  // Orcs: stitched hides and dark fur, mud walls, blackened wood.
  orc: { roof: ['#7c5a3c', '#5c4a3a', '#6e4a34'], wall: '#6c5640', timber: '#2c2018', wood: '#4c3624', stone: '#57524a', outline: '#140c08' },
  // Dwarves: slate and copper-green roofs, dressed stone walls, iron for timber.
  dwarf: { roof: ['#4c525c', '#5a7a6c', '#5a4e48'], wall: '#8e8678', timber: '#3c3d44', wood: '#5c4c3c', stone: '#7a7468', outline: '#121112' },
};

const TRIM_PAD = 4;

/** Recolour a human-style prop's materials for a race and add race trim. */
export function restyle(prop: Prop, race: RaceStyle, seed: number): Prop {
  const src = prop.sprite, w = src.width, h0 = src.height, h = h0 + TRIM_PAD;
  const data = ctx2d(src).getImageData(0, 0, w, h0).data;
  const M = RACE_MATERIALS[race];
  const roofCol = rgb(M.roof[Math.floor(hash2(seed, 7, 41) * M.roof.length)]);
  const target: Record<Material, RGB> = { roof: roofCol, wall: rgb(M.wall), timber: rgb(M.timber), wood: rgb(M.wood), stone: rgb(M.stone), keep: [0, 0, 0] };
  const p = new Pix(w, h);
  const mat = new Int8Array(w * h).fill(-1); // material index per pixel, -1 = untouched
  const KINDS: Material[] = ['roof', 'wall', 'timber', 'wood', 'stone'];
  for (let y = 0; y < h0; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    if (data[o + 3] < 255) continue; // drop the old outline; a new one is drawn at the end
    const c: RGB = [data[o], data[o + 1], data[o + 2]];
    let best = 1e9, m: Material | null = null;
    for (const [sc, sm] of MATERIAL_SOURCES) {
      // Compare chroma-normalised colours too, so weathered (darkened) pixels still match.
      const k = lum(c) / Math.max(1, lum(sc));
      const d = (c[0] - sc[0] * k) ** 2 + (c[1] - sc[1] * k) ** 2 + (c[2] - sc[2] * k) ** 2 + ((1 - k) * 40) ** 2;
      if (d < best) { best = d; m = sm; }
    }
    const y2 = y + TRIM_PAD;
    if (m && m !== 'keep' && best < 500) {
      const t = target[m], f = Math.max(0.5, Math.min(m === 'roof' ? 1.35 : 1.15, lum(c) / MATERIAL_REF[m]));
      let col: RGB = [Math.min(255, t[0] * f), Math.min(255, t[1] * f), Math.min(255, t[2] * f)];
      if (race === 'dwarf' && m === 'wall' && (y2 + (x >> 1)) % 3 === 0) col = shadeOf(col, 0.85); // dressed blocks
      p.set(x, y2, col);
      mat[y2 * w + x] = KINDS.indexOf(m);
    } else p.set(x, y2, c);
  }
  // Roofline: the topmost roof pixel in each column.
  const top: number[] = [];
  for (let x = 0; x < w; x++) { let t = -1; for (let y = 0; y < h; y++) if (mat[y * w + x] === 0) { t = y; break; } top.push(t); }
  const roofCols = top.map((t, x) => [x, t]).filter(([, t]) => t >= 0);
  const wallPx: [number, number][] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mat[y * w + x] === 1) wallPx.push([x, y]);
  const r = (k: number) => hash2(seed, k, 977);
  if (race === 'elf') {
    // Leafy crowns spilling over the roof and vines down the walls; a lantern under the eave.
    const leaves = LEAVES.green;
    roofCols.forEach(([x, t], k) => {
      if (r(k) < 0.45) { p.set(x, t - 1, leaves[2]); if (r(k + 50) < 0.5) p.set(x, t - 2, leaves[3]); }
      else if (r(k) < 0.6) p.set(x, t - 1, leaves[1]);
    });
    for (let k = 0; k < Math.min(3, wallPx.length / 12); k++) {
      const [vx, vy] = wallPx[Math.floor(r(k + 100) * wallPx.length)];
      for (let d = 0; d < 3; d++) if (mat[(vy + d) * w + vx] === 1) p.set(vx, vy + d, leaves[d % 2 ? 1 : 2]);
    }
    if (roofCols.length) { const [lx, lt] = roofCols[roofCols.length - 1]; let y = lt; while (y < h - 1 && mat[y * w + lx] === 0) y++; p.set(lx, y, '#f2d878'); p.set(lx, y - 1, '#6a5a3a'); }
  } else if (race === 'orc') {
    // Bone horns at the roof ends, sharpened stakes along the ridge, red paint and a skull.
    if (roofCols.length > 3) {
      const [lx, lt] = roofCols[0], [rx, rt] = roofCols[roofCols.length - 1];
      p.set(lx, lt - 1, '#e8dcc0'); p.set(lx - 1, lt - 2, '#e8dcc0'); p.set(lx - 1, lt - 3, '#f4ecd8');
      p.set(rx, rt - 1, '#e8dcc0'); p.set(rx + 1, rt - 2, '#e8dcc0'); p.set(rx + 1, rt - 3, '#f4ecd8');
    }
    roofCols.forEach(([x, t], k) => { if (k > 1 && k < roofCols.length - 2 && k % 4 === 2) { p.set(x, t - 1, '#3a2616'); p.set(x, t - 2, '#5a3e24'); p.set(x, t - 3, '#d8ccb0'); } });
    if (wallPx.length) {
      const ys = wallPx.map(([, y]) => y), wy = Math.round((Math.min(...ys) + Math.max(...ys)) / 2);
      for (const [x, y] of wallPx) if (y === wy && (x + seed) % 3 !== 0) p.set(x, y, '#9a2e22');
      const [sx, sy] = wallPx[Math.floor(r(9) * wallPx.length)];
      p.set(sx, sy, '#efe6d2'); p.set(sx + 1, sy, '#efe6d2'); p.set(sx, sy + 1, '#2a1e14');
    }
  } else {
    // Iron ridge caps, a copper finial, and glowing runes cut into the stone.
    roofCols.forEach(([x, t], k) => { if (k % 2 === 0) p.set(x, t - 1, '#55565e'); });
    if (roofCols.length) { const [fx, ft] = roofCols[Math.floor(roofCols.length / 2)]; p.set(fx, ft - 2, '#c07a3a'); p.set(fx, ft - 3, '#e09a4a'); }
    for (let k = 0; k < Math.min(3, wallPx.length / 15); k++) {
      const [rx, ry] = wallPx[Math.floor(r(k + 200) * wallPx.length)];
      p.set(rx, ry, '#f0a040'); if (mat[(ry + 1) * w + rx] === 1) p.set(rx, ry + 1, '#c06a20');
    }
  }
  p.outline(M.outline, 210);
  const shift = (q?: [number, number]): [number, number] | undefined => q && [q[0], q[1] + TRIM_PAD];
  return { ...makeProp(p.canvas(), prop.ax, prop.ay + TRIM_PAD), smoke: shift(prop.smoke), glow: shift(prop.glow) };
}

/** Race versions of the shared workplaces (houses have their own race art). */
export interface RaceWork { mine: Prop[]; sawmill: Prop[]; animalSawmill: Prop[]; butcher: Prop[]; corral: Prop[]; woodcutter: Prop[]; blacksmith: Prop[]; windmill: (Prop & { hubX: number; hubY: number })[] }

function raceWork(base: Omit<RaceWork, never>, race: RaceStyle): RaceWork {
  const re = (list: Prop[], salt: number) => list.map((q, v) => restyle(q, race, salt + v));
  return {
    mine: re(base.mine, 80), sawmill: re(base.sawmill, 10), animalSawmill: re(base.animalSawmill, 20), butcher: re(base.butcher, 30),
    corral: re(base.corral, 40), woodcutter: re(base.woodcutter, 50), blacksmith: re(base.blacksmith, 60),
    windmill: base.windmill.map((t, v) => ({ ...restyle(t, race, 70 + v), hubX: t.hubX, hubY: t.hubY + TRIM_PAD })),
  };
}

// ---- Race architecture ---------------------------------------------------------------
// Elves, orcs and dwarves use the same building types as humans (same residents and jobs) but
// build their homes differently: elves in the trees, orcs in hide huts, dwarves in squat stone.

/** An elven tree house: a great tree with a round wooden hut and platform in its canopy. */
export function treeHouse(size: 0 | 1 | 2, variant: number, narrow = false): Prop {
  if (narrow) return elfGroveHouse(variant);
  const W = narrow ? 9 : [14, 18, 24][size], H = narrow ? 20 : [22, 27, 33][size];
  const p = new Pix(W, H);
  const cx = Math.floor(W / 2);
  const leaves = (variant & 1 ? LEAVES.deep : LEAVES.green);
  const bark = ['#4a3420', '#63472c', '#7d5c3a'].map(rgb);
  // Trunk with flared roots.
  const tw = narrow ? 1 : 2 + size;
  for (let y = Math.floor(H * 0.45); y < H - 1; y++) for (let x = cx - tw; x <= cx + tw - 1; x++) p.set(x, y, bark[x < cx - 1 ? 2 : x >= cx + tw - 2 ? 0 : 1]);
  p.set(cx - tw - 1, H - 2, bark[1]); p.set(cx + tw, H - 2, bark[0]); p.set(cx - tw - 2, H - 2, bark[1]);
  // Canopy: a lumpy round crown.
  const cr = Math.floor(W / 2) - 1, cy = Math.floor(H * 0.3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (x - cx) / cr, dy = (y - cy) / (cr * 0.8);
    const d = dx * dx + dy * dy + (hash2(x, y, variant + 70) - 0.5) * 0.25;
    if (d > 1) continue;
    const lit = dx + dy < -0.3 ? 3 : dx + dy < 0.2 ? 2 : dx + dy < 0.7 ? 1 : 0;
    p.set(x, y, leaves[lit]);
  }
  // Round hut in the branches: plank walls, a leaf-thatch cone roof, a lit window.
  const hy = Math.floor(H * 0.42), hw = narrow ? 2 : 3 + size;
  for (let y = hy; y < hy + 3 + size; y++) for (let x = cx - hw; x <= cx + hw; x++) p.set(x, y, x % 2 ? '#8a6a44' : '#a07c50');
  for (let r = 0; r < 3 + size; r++) for (let x = cx - hw - 1 + r; x <= cx + hw + 1 - r; x++) p.set(x, hy - 1 - r, r === 0 ? '#5e7a32' : r % 2 ? '#78963c' : '#6a8a36');
  p.set(cx + 1, hy + 1, WINDOW_LIT); p.set(cx - 2, hy + 1, WINDOW_DARK);
  // Platform and a ladder down the trunk.
  for (let x = cx - hw - 2; x <= cx + hw + 2; x++) p.set(x, hy + 3 + size, '#5a3e24');
  for (let y = hy + 4 + size; y < H - 1; y += 2) { p.set(cx + tw, y, '#c8a46a'); }
  p.outline('#14200e', 200);
  return makeProp(p.canvas(), cx, H - 2);
}

/**
 * Town elf house: a slender trunk under a wide crown that overlaps its neighbours, so a row of
 * them reads as one canopy; a small round hut hides in the leaves with a lit window.
 */
function elfGroveHouse(variant: number): Prop {
  const W = 13, H = 21;
  const p = new Pix(W, H);
  const cx = 6;
  const leaves = [LEAVES.green, LEAVES.deep, LEAVES.birch][variant % 3];
  const bark = ['#5a4230', '#7a5c40', '#9a7a58'].map(rgb);
  for (let y = 10; y < H - 1; y++) { p.set(cx - 1, y, bark[2]); p.set(cx, y, bark[1]); }
  p.set(cx - 2, H - 2, bark[1]); p.set(cx + 1, H - 2, bark[0]);
  // Crown: lumpy ellipse, lit from the upper left.
  const cy = 6, rx = 6.2, ry = 5.4;
  for (let y = 0; y < 13; y++) for (let x = 0; x < W; x++) {
    const dx = (x - cx) / rx, dy = (y - cy) / ry;
    const d = dx * dx + dy * dy + (hash2(x, y, variant + 90) - 0.5) * 0.3;
    if (d > 1) continue;
    const lit = dx + dy < -0.5 ? 3 : dx + dy < 0.1 ? 2 : dx + dy < 0.7 ? 1 : 0;
    p.set(x, y, leaves[lit]);
  }
  // A round hut in the crown: plank wall band, leaf roof, lit window, a little balcony rail.
  for (let x = cx - 2; x <= cx + 2; x++) for (let y = 8; y <= 10; y++) p.set(x, y, x % 2 ? '#a08058' : '#8a6a44');
  for (let x = cx - 3; x <= cx + 3; x++) p.set(x, 7, '#6a8a36');
  p.set(cx + 1, 9, WINDOW_LIT); p.set(cx - 1, 9, '#3a2a1a');
  for (let x = cx - 3; x <= cx + 3; x += 2) p.set(x, 11, '#c8a46a');
  if (variant & 1) { p.set(cx + 4, 10, '#f2d878'); p.set(cx + 4, 9, '#6a5a3a'); } // hanging lantern
  p.outline('#14200e', 190);
  return makeProp(p.canvas(), cx, H - 2);
}

/** An orc hut: a hide tent over poles, tusks and a skull by the door, a smoky fire pit. */
export function orcHut(size: 0 | 1 | 2, variant: number, narrow = false): Prop {
  if (narrow) return orcCampTent(variant);
  const W = narrow ? 8 : [12, 15, 20][size], H = narrow ? 11 : [11, 13, 16][size];
  const p = new Pix(W, H);
  const hide = (variant & 1 ? ['#5a3a22', '#74502e', '#8e663c'] : ['#4e3626', '#6a4a32', '#86603e']).map(rgb);
  const cx = Math.floor(W / 2) - 1;
  const top = 1, base = H - 2;
  // Cone of hides with stitched patches.
  for (let y = top + 1; y <= base; y++) {
    const hw = ((y - top) / (base - top)) * (W / 2 - 1);
    for (let x = Math.round(cx - hw); x <= Math.round(cx + hw); x++) {
      const tone = x < cx - hw / 3 ? 2 : x > cx + hw / 3 ? 0 : 1;
      p.set(x, y, hash2(x, y, variant + 11) > 0.9 ? '#3a281a' : hide[tone]);
    }
  }
  // Poles poking out of the top.
  p.line(cx - 1, top + 2, cx - 3, top - 1, '#3a2616'); p.line(cx + 1, top + 2, cx + 3, top - 1, '#3a2616');
  // Dark door flap, tusks, a skull.
  p.rect(cx - 1, base - 3, 3, 4, '#1c140e');
  p.set(cx - 2, base - 4, '#efe6d2'); p.set(cx + 2, base - 4, '#efe6d2');
  p.set(cx + 3, base, '#e8e0cc'); p.set(cx + 4, base, '#e8e0cc'); p.set(cx + 3, base - 1, '#e8e0cc');
  // Red war paint stripe.
  for (let x = cx - 3; x <= cx + 3; x++) if (x !== cx) p.set(x, top + Math.floor((base - top) * 0.5), '#9a2e22');
  if (size > 0) { p.set(W - 2, base, '#c86a2a'); p.set(W - 2, base - 1, '#f0b040'); p.set(W - 3, base, '#5a4a3a'); }
  p.outline('#140c08', 200);
  const prop = makeProp(p.canvas(), cx, base);
  return size > 0 && !narrow ? { ...prop, smoke: [W - 2, base - 2], glow: [W - 2, base - 1] } : prop;
}

/**
 * Town orc dwelling: a tall, narrow hide tent. Hides, heights, pole tops and paint vary so a
 * packed war camp reads as many tents rather than one block; some carry a skull totem.
 */
function orcCampTent(variant: number): Prop {
  const W = 10, H = 15;
  const p = new Pix(W, H);
  const hides = [['#6a4a30', '#8a6440', '#a88052'], ['#5e4632', '#7c5e42', '#98785a'], ['#74543a', '#94704a', '#b08a5c'], ['#4e3a2a', '#6a4e36', '#86664a']][variant % 4].map(rgb);
  const top = 2 + (variant % 3), base = H - 2, cx = 4;
  for (let y = top + 1; y <= base; y++) {
    const hw = ((y - top) / (base - top)) * 4;
    for (let x = Math.round(cx - hw); x <= Math.round(cx + hw); x++) {
      const tone = x < cx - hw / 3 ? 2 : x > cx + hw / 3 ? 0 : 1;
      p.set(x, y, (y + (variant & 1)) % 4 === 0 && hash2(x, y, variant) > 0.4 ? shadeOf(hides[tone], 0.8) : hides[tone]);
    }
  }
  const pole = 2 + (variant % 2);
  p.line(cx - 1, top + 1, cx - 1 - pole, top - pole + 1, '#3a2616'); p.line(cx + 1, top + 1, cx + 1 + pole, top - pole + 1, '#3a2616');
  p.rect(cx - 1, base - 2, 2, 3, '#1c140e'); p.set(cx + 1, base - 2, hides[2]);
  if (variant % 3 === 1) { const py = top + 3 + (variant % 2); p.set(cx - 1, py, '#9a2e22'); p.set(cx, py, '#9a2e22'); p.set(cx + 1, py, '#9a2e22'); }
  if (variant % 3 === 2) { p.set(cx + 1, top + 4, '#9a2e22'); p.set(cx + 2, top + 5, '#9a2e22'); }
  if (variant % 4 === 3) { p.line(W - 1, base, W - 1, base - 5, '#4a3020'); p.set(W - 1, base - 6, '#efe6d2'); p.set(W - 2, base - 6, '#efe6d2'); p.set(W - 2, base - 5, '#2a1e14'); }
  p.outline('#140c08', 190);
  return makeProp(p.canvas(), cx, base);
}

/**
 * A dwarf house dug into a hillside: a turf-covered mound with a dressed-stone front, a round
 * iron-banded door, a lit window either side, and a stone chimney poking through the grass.
 * `narrow` is the town version: a tall stone front in a row of them, the hill behind shared.
 */
export function dwarfHouse(size: 0 | 1 | 2, variant: number, narrow = false): Prop {
  if (narrow) return dwarfRowFront(variant);
  const W = narrow ? 7 : [13, 17, 22][size], H = narrow ? 12 : [10, 12, 14][size];
  const p = new Pix(W + 2, H + 2);
  const grass = (variant & 1 ? ['#3e5a26', '#4e6e2e', '#5e8236', '#729840'] : ['#425e28', '#527230', '#628838', '#789e44']).map(rgb);
  const earth = rgb('#5a4630');
  const st = (variant & 2 ? ['#5c5952', '#77736a', '#8e897e', '#a49f92'] : ['#605a50', '#7a7468', '#928b7c', '#a8a090']).map(rgb);
  const cx = W / 2, base = H;
  // Turf mound: a half-ellipse of grass, lit from the upper left, with a dark earth rim at the foot.
  for (let y = 0; y <= base; y++) for (let x = 0; x <= W; x++) {
    const dx = (x - cx) / (W / 2 + 0.5), dy = (y - base) / (base * (narrow ? 1.05 : 0.95));
    const d = dx * dx + dy * dy;
    if (d > 1) continue;
    const lit = dx + dy * 0.8 < -0.75 ? 3 : dx + dy * 0.8 < -0.25 ? 2 : dx < 0.45 ? 1 : 0;
    p.set(x, y, hash2(x, y, variant + 31) > 0.86 ? grass[Math.max(0, lit - 1)] : grass[lit]);
    if (d > 0.82 && y >= base - 1) p.set(x, y, earth);
  }
  // Stone front: a flat face cut into the mound, with a lintel.
  const fw = narrow ? 5 : Math.round(W * 0.62), fh = narrow ? 8 : Math.round(H * 0.58);
  const fx = Math.round(cx - fw / 2), fy = base - fh + 1;
  for (let y = fy; y <= base; y++) for (let x = fx; x < fx + fw; x++) {
    const block = ((y - fy) % 2 === 0 ? (x - fx) % 3 === 0 : (x - fx + 1) % 3 === 0);
    p.set(x, y, x === fx ? st[3] : x === fx + fw - 1 ? st[0] : block ? st[1] : st[2]);
  }
  for (let x = fx - 1; x <= fx + fw; x++) p.set(x, fy - 1, x === fx - 1 ? st[3] : st[1]); // lintel
  // Round door with iron bands and a brass knob.
  const dw = narrow ? 3 : 3 + (size > 1 ? 1 : 0), dh = narrow ? 4 : 4 + size;
  const dx0 = Math.round(cx - dw / 2);
  for (let y = base - dh + 1; y <= base; y++) for (let x = dx0; x < dx0 + dw; x++) {
    const corner = y === base - dh + 1 && (x === dx0 || x === dx0 + dw - 1);
    if (!corner) p.set(x, y, (y - (base - dh)) % 2 === 0 ? '#3a3d44' : '#5a3a22');
  }
  p.set(dx0 + dw - 1, base - 1, '#e0b040');
  // Lit windows either side (round, warm), and the step.
  if (!narrow) {
    for (const wx of [fx + 1, fx + fw - 2]) { p.set(wx, base - dh + 2, WINDOW_LIT); p.set(wx, base - dh + 3, '#8a6a30'); }
  } else p.set(fx + fw - 2, fy + 1, WINDOW_LIT);
  for (let x = dx0 - 1; x <= dx0 + dw; x++) p.set(x, base + 1, st[1]);
  // Chimney through the turf, with a copper cap.
  const chx = Math.round(cx + W * (narrow ? 0.05 : 0.22)), chy = narrow ? 0 : Math.max(0, Math.round(base * 0.12));
  p.rect(chx, chy, 2, 3, st[1]); p.set(chx + 1, chy, st[0]); p.set(chx, chy - 1, '#b07a3a'); p.set(chx + 1, chy - 1, '#8a5a2a');
  // A lantern on a post for the bigger halls.
  if (size === 2 && !narrow) { p.line(fx - 2, base, fx - 2, base - 4, '#3a3d44'); p.set(fx - 2, base - 5, '#f2c860'); }
  p.outline('#121410', 210);
  return { ...makeProp(p.canvas(), Math.round(cx), base + 1), smoke: [chx, chy - 2] };
}

/** Town dwarf house: a narrow dressed-stone front under a turf cap; rows of them form a terrace. */
function dwarfRowFront(variant: number): Prop {
  const W = 8, H = 14;
  const p = new Pix(W + 1, H + 1);
  const st = (variant & 2 ? ['#5c5952', '#77736a', '#8e897e', '#a49f92'] : ['#605a50', '#7a7468', '#928b7c', '#a8a090']).map(rgb);
  const grass = ['#425e28', '#527230', '#628838', '#789e44'].map(rgb);
  const top = 4;
  for (let y = top; y < H; y++) for (let x = 0; x < W; x++) {
    const block = ((y - top) % 2 === 0 ? x % 3 === 0 : (x + 1) % 3 === 0);
    p.set(x, y, x === 0 ? st[3] : x === W - 1 ? st[0] : block ? st[1] : st[2]);
  }
  // Turf cap: a rounded green lip over the front.
  for (let x = 0; x < W; x++) {
    const bump = hash2(x, variant, 13) > 0.5 ? 1 : 0;
    for (let y = top - 2 - bump; y < top; y++) p.set(x, y, grass[y === top - 2 - bump ? 3 : x < W / 2 ? 2 : 1]);
    p.set(x, top, grass[0]);
  }
  // Round door, a lit slit window, a corbel band.
  p.rect(2, H - 4, 3, 4, '#5a3a22'); p.set(2, H - 4, st[2]); p.set(4, H - 4, st[2]); p.rect(2, H - 2, 3, 1, '#3a3d44'); p.set(4, H - 2, '#e0b040');
  p.set(5, top + 3, WINDOW_LIT); p.set(5, top + 4, '#8a6a30');
  for (let x = 0; x < W; x++) p.set(x, top + 6, st[0]);
  let smoke: [number, number] | undefined;
  if (variant % 3 === 0) { p.rect(6, 0, 1, 3, st[1]); p.set(6, 0, '#b07a3a'); smoke = [6, -1]; }
  p.outline('#121410', 200);
  return { ...makeProp(p.canvas(), 4, H - 1), smoke };
}

/** A castle carved into a mountain: a stone keep between two towers, crenellations, a banner. */
export function castle(variant: number, banner = '#b08a3a'): Prop {
  const w = 34, h = 34;
  const p = new Pix(w, h);
  const st = ['#55524c', '#6c6860', '#837e74', '#9a958a'].map(rgb);
  const block = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const t = x - x0 < 1 ? 3 : x1 - x < 2 ? 0 : ((y + (x >> 1)) % 3 === 0 ? 1 : 2);
      p.set(x, y, st[t]);
    }
    for (let x = x0; x <= x1; x += 2) p.set(x, y0 - 1, st[2]); // crenels
  };
  block(2, 12, 9, 31);     // left tower
  block(24, 12, 31, 31);   // right tower
  block(8, 16, 25, 31);    // curtain wall and gate
  block(12, 6, 21, 18);    // keep
  // Gate, arrow slits, lit windows.
  p.rect(15, 25, 4, 6, '#1c1814'); p.rect(16, 24, 2, 1, '#1c1814');
  for (let y = 26; y <= 30; y += 2) for (let x = 15; x <= 18; x++) p.set(x, y, '#3a3026');
  for (const [x, y] of [[5, 17], [5, 23], [27, 17], [27, 23], [15, 10], [18, 10]]) { p.set(x, y, '#1c1814'); p.set(x, y + 1, '#1c1814'); }
  p.set(16, 13, WINDOW_LIT); p.set(17, 13, WINDOW_LIT);
  // Banner on the keep.
  p.line(17, 0, 17, 5, '#3a2a1a');
  p.rect(18, 0, 5, 3, banner); p.set(22, 3, banner);
  // Mountain rock round the base.
  for (let x = 0; x < w; x++) for (let y = 31; y < h; y++) if (hash2(x, y, variant) > 0.25) p.set(x, y, y === 31 ? '#7a7468' : '#5e5a52');
  p.outline('#121010', 220);
  return makeProp(p.canvas(), 17, 32);
}

/** Blacksmith: a stone forge with a smoking chimney, glowing coals, an anvil and a rack of blades. */
export function blacksmithShop(variant: number): Prop {
  const w = 17, h = 17;
  const p = new Pix(w, h);
  const roof = ROOFS[3 - (variant % 2) * 1], walls = WALLS[1];
  for (let r = 0; r < 5; r++) for (let x = 1; x <= 13; x++) p.set(x, 3 + r, roof[r === 0 ? 3 : r % 2 ? 2 : 1]);
  for (let y = 8; y <= 14; y++) for (let x = 2; x <= 12; x++) p.set(x, y, ((y + (x >> 1)) % 2) ? walls.wall : walls.shade);
  for (let y = 8; y <= 14; y++) p.set(13, y, walls.shade);
  // Chimney with smoke.
  p.rect(10, 0, 3, 4, STONE); p.set(11, 0, '#2a2622');
  // Open forge front: glowing coals and bellows.
  p.rect(3, 10, 5, 4, '#1a1410'); p.rect(4, 12, 3, 1, '#f07a28'); p.set(5, 11, '#ffd060'); p.set(4, 11, '#c84a1a');
  // Anvil outside and a rack of swords.
  p.rect(10, 13, 3, 1, '#4a4e56'); p.set(11, 14, '#3a3e46'); p.set(9, 13, '#4a4e56');
  for (const x of [14, 15]) { p.line(x, 9, x, 13, '#c9ced6'); p.set(x, 14, '#7a5a36'); }
  p.outline('#14120e', 200);
  return { ...makeProp(p.canvas(), 7, 15), smoke: [11, -1], glow: [5, 12] };
}

/** Mine: a timber-framed adit into rock, a mine cart on rails and a heap of ore. */
export function mineEntrance(variant: number): Prop {
  const w = 20, h = 16;
  const p = new Pix(w, h);
  // Rock face.
  for (let y = 0; y < 13; y++) for (let x = 0; x < w; x++) {
    const dx = (x - 9.5) / 10, dy = (y - 12) / 12;
    if (dx * dx + dy * dy > 1) continue;
    p.set(x, y, hash2(x, y, variant + 5) > 0.7 ? '#5e5a52' : dx + dy < -0.4 ? '#8a8478' : '#726c62');
  }
  // Adit with timber frame.
  p.rect(7, 6, 6, 7, '#140f0c');
  p.line(6, 5, 6, 12, '#7a5a36'); p.line(13, 5, 13, 12, '#5a3e24'); p.line(6, 5, 13, 5, '#8a6a44');
  // Rails and a cart of ore.
  p.line(9, 13, 18, 13, '#4a4e56'); p.line(9, 14, 18, 14, '#3a3e46');
  p.rect(14, 10, 4, 3, '#5a5e66'); p.set(15, 9, variant & 1 ? '#d07a42' : '#9aa2ad'); p.set(16, 9, '#8a4a36');
  p.set(14, 13, '#1a1a1a'); p.set(17, 13, '#1a1a1a');
  // Ore heap.
  for (let x = 1; x <= 5; x++) for (let y = 13 - (x === 3 ? 2 : x === 2 || x === 4 ? 1 : 0); y <= 14; y++) p.set(x, y, hash2(x, y, 3) > 0.5 ? '#8a4a36' : '#6e665c');
  p.outline('#121010', 200);
  return makeProp(p.canvas(), 9, 14);
}

/** Map-scale soldiers and archers, coloured by race and faction, with two walking frames. */
const RACE_LOOK = {
  human: { skin: '#e9c4a0', hair: '#4a2e1a' },
  elf: { skin: '#f2dfc8', hair: '#e8d27a' },
  orc: { skin: '#6e8e3c', hair: '#1c1612' },
  dwarf: { skin: '#e2b494', hair: '#b0602c' },
} as const;
export type RaceLook = keyof typeof RACE_LOOK;

/**
 * A soldier or archer facing right. Each race has its own silhouette: humans in kettle helms and
 * tabards with spear and kite shield (archers: hood, quiver, longbow); elves tall and slim with
 * flowing hair, a leaf helm and a glaive (archers: a tall recurve bow); orcs hulking with spiked
 * pauldrons, tusks and a cleaver (archers: a crude short bow); dwarves squat with horned helms,
 * long beards, axe and round shield (archers: a crossbow). The tabard is the faction colour.
 * `frame` 0/1 are the two walking poses (feet together / striding, with a one-pixel bob).
 */
export function unitSprite(race: RaceLook, color: string, archer: boolean, frame = 0): Prop {
  const L = RACE_LOOK[race];
  const tab = rgb(color), tabD = shadeOf(tab, 0.68), tabL: RGB = [Math.min(255, tab[0] * 1.25 + 20), Math.min(255, tab[1] * 1.25 + 20), Math.min(255, tab[2] * 1.25 + 20)];
  const skin = rgb(L.skin), skinD = shadeOf(skin, 0.78), hair = rgb(L.hair);
  const steel = rgb('#a8b0ba'), steelD = rgb('#6c737e'), steelL = rgb('#dfe4ea'), iron = rgb('#4a4e58');
  const wood = rgb('#7a5430'), woodD = rgb('#4e341c'), boot = rgb('#2e241a');
  const H = race === 'dwarf' ? 11 : race === 'human' ? 13 : 14;
  const W = 15, p = new Pix(W, H);
  const bob = frame === 1 ? 1 : 0; // upper body drops a pixel mid-stride
  const feet = H - 1;
  // Legs: two columns each; frame 1 strides (back foot back, front foot forward).
  const legs = (x0: number, top: number, wide: boolean, trousers: RGB) => {
    const lw = wide ? 2 : 1;
    for (let y = top; y < feet; y++) {
      const t = (y - top) / Math.max(1, feet - top);
      const back = x0 - (frame === 1 ? Math.round(t * 1.5) : 0), front = x0 + lw + 1 + (frame === 1 ? Math.round(t * 1.5) : 0);
      p.rect(back, y, lw, 1, shadeOf(trousers, 0.8)); p.rect(front, y, lw, 1, trousers);
    }
    const bx = x0 - (frame === 1 ? 2 : 0), fx = x0 + lw + 1 + (frame === 1 ? 2 : 0);
    p.rect(bx - 1, feet, lw + 1, 1, boot); p.rect(fx, feet, lw + 1, 1, boot);
  };
  if (race === 'human') {
    legs(5, 9, false, rgb('#5a4630'));
    const y0 = bob;
    p.rect(4, 4 + y0, 5, 5, tab); p.rect(4, 4 + y0, 1, 5, tabL); p.rect(8, 4 + y0, 1, 5, tabD);  // tabard
    p.rect(5, 8 + y0, 3, 1, rgb('#3a2a1a')); p.set(6, 8 + y0, '#c8a040');                         // belt + buckle
    p.set(9, 5 + y0, steelD); p.set(9, 6 + y0, skin);                                             // mailed arm, hand
    p.rect(5, 1 + y0, 3, 3, skin); p.set(7, 2 + y0, '#1a1410'); p.set(5, 3 + y0, skinD);          // face
    if (archer) {
      p.rect(4, 0 + y0, 4, 2, rgb('#4e5a2e')); p.set(4, 2 + y0, rgb('#4e5a2e')); p.set(3, 3 + y0, rgb('#4e5a2e')); // hood
      p.rect(2, 3 + y0, 2, 5, wood); p.set(2, 2 + y0, '#f0ece0'); p.set(3, 2 + y0, '#c83a2a');    // quiver + fletching
      for (let y = 0; y <= 10; y++) p.set(11 + (y > 1 && y < 9 ? 1 : 0), y + y0, wood);         // longbow
      p.line(11, 1 + y0, 11, 9 + y0, '#9a8c70');
    } else {
      p.rect(4, 0 + y0, 5, 1, steel); p.rect(5, -1 + y0, 3, 1, steelL); p.set(3, 1 + y0, steelD); p.set(9, 1 + y0, steelD); // kettle helm
      p.line(10, -1 + y0 + 1, 10, 11, wood); p.set(10, 0 + y0, steelL); p.set(10, 1 + y0, steel); // spear
      p.rect(1, 4 + y0, 3, 4, tab); p.set(2, 8 + y0, tab); p.set(1, 4 + y0, steelL); p.rect(2, 5 + y0, 1, 2, '#f0ece0'); // kite shield
    }
  } else if (race === 'elf') {
    legs(6, 9, false, rgb('#3e4e2e'));
    const y0 = bob;
    p.rect(5, 4 + y0, 4, 6, tab); p.rect(5, 4 + y0, 1, 6, tabL); p.rect(8, 4 + y0, 1, 6, tabD);
    p.rect(3, 4 + y0, 2, 6, rgb('#3e6a34')); p.set(3, 9 + y0, rgb('#2e5028'));                  // cloak behind
    p.set(6, 9 + y0, '#d8b850');                                                                   // gold clasp
    p.rect(5, 1 + y0, 3, 3, skin); p.set(7, 2 + y0, '#2a3a5a'); p.set(8, 1 + y0, skin);            // face + pointed ear
    p.rect(4, 1 + y0, 1, 5, hair); p.set(5, 1 + y0, hair);                                          // long hair
    p.set(9, 6 + y0, skin);
    if (archer) {
      p.rect(5, 0 + y0, 3, 1, hair);
      for (let y = -1; y <= 11; y++) { const bx = y < 1 || y > 9 ? 10 : y < 3 || y > 7 ? 11 : 12; p.set(bx, y + y0, y === -1 || y === 11 ? '#e8d8a0' : wood); } // recurve, gilded tips
      p.line(10, 1 + y0, 10, 9 + y0, '#a89c80');
      p.rect(3, 3 + y0, 1, 4, woodD); p.set(3, 2 + y0, '#f0ece0');
    } else {
      p.rect(5, 0 + y0, 3, 1, rgb('#a8b86a')); p.set(6, -1 + y0, rgb('#d8d890')); p.set(4, 0 + y0, rgb('#7a8a4a')); // leaf helm
      p.line(10, 1 + y0, 10, 12, woodD); p.set(11, 0 + y0, steelL); p.set(11, 1 + y0, steel); p.set(10, 0 + y0, steelL); p.set(12, -1 + y0 + 1, steelL); // glaive
    }
  } else if (race === 'orc') {
    legs(5, 9, true, rgb('#3a2e22'));
    const y0 = bob;
    p.rect(3, 4 + y0, 8, 5, skin); p.rect(3, 4 + y0, 1, 5, skinD);                                 // bulky torso
    p.rect(4, 6 + y0, 6, 3, tab); p.rect(4, 8 + y0, 6, 1, tabD);                                   // war kilt / harness
    p.line(4, 4 + y0, 9, 7 + y0, rgb('#3a2616'));                                                  // strap
    p.rect(2, 3 + y0, 3, 2, iron); p.set(2, 2 + y0, '#d8ccb0'); p.rect(9, 3 + y0, 3, 2, iron); p.set(11, 2 + y0, '#d8ccb0'); // spiked pauldrons
    p.rect(5, 0 + y0, 4, 4, skin); p.set(5, 3 + y0, skinD); p.set(8, 1 + y0, '#e83a1a');            // head, red eye
    p.set(7, 3 + y0, '#f0e8d0'); p.set(8, 3 + y0, '#f0e8d0');                                       // tusks
    p.set(6, -1 + y0 + 1, hair); p.rect(5, 0 + y0, 2, 1, hair);                                     // topknot
    p.set(12, 6 + y0, skin);
    if (archer) {
      for (let y = 1; y <= 9; y++) p.set(13 - (y === 1 || y === 9 ? 1 : 0), y + y0, woodD);
      p.line(12, 2 + y0, 12, 8 + y0, '#8a7e64');
    } else {
      p.line(12, 2 + y0, 12, 8 + y0, woodD);                                                         // cleaver haft
      p.rect(13, 1 + y0, 2, 4, steel); p.set(14, 1 + y0, steelD); p.set(13, 5 + y0, steelD);        // blade
    }
  } else {
    legs(5, 8, true, rgb('#4a3a2a'));
    const y0 = bob;
    p.rect(3, 4 + y0, 8, 4, tab); p.rect(3, 4 + y0, 1, 4, tabL); p.rect(10, 4 + y0, 1, 4, tabD);    // broad body
    p.rect(3, 7 + y0, 8, 1, rgb('#3a2a1a')); p.set(7, 7 + y0, '#d8a840');                           // belt
    p.rect(5, 1 + y0, 4, 3, skin); p.set(8, 2 + y0, '#1a1410');                                     // face
    p.rect(5, 3 + y0, 4, 4, hair); p.rect(6, 7 + y0, 2, 1, hair); p.set(5, 3 + y0, shadeOf(hair, 1.2)); // long beard
    p.rect(4, 0 + y0, 6, 2, steel); p.rect(5, -1 + y0 + 1, 4, 1, steelL);                          // helm
    p.set(3, 0 + y0, '#efe6d2'); p.set(2, -1 + y0 + 1, '#efe6d2'); p.set(10, 0 + y0, '#efe6d2'); p.set(11, -1 + y0 + 1, '#efe6d2'); // horns
    p.set(11, 5 + y0, skin);
    if (archer) {
      p.line(10, 5 + y0, 14, 5 + y0, woodD); p.line(13, 3 + y0, 13, 7 + y0, steelD); p.set(14, 4 + y0, iron); p.set(14, 6 + y0, iron); // crossbow
    } else {
      p.line(12, 1 + y0, 12, 8 + y0, woodD);                                                         // axe haft
      p.rect(13, 1 + y0, 2, 3, steel); p.set(11, 2 + y0, steel); p.set(14, 1 + y0, steelL);          // double blade
      p.rect(0, 4 + y0, 3, 3, rgb('#9a6a2a')); p.set(1, 5 + y0, '#d8b850'); p.set(0, 4 + y0, rgb('#b88a3a')); // round shield + boss
    }
  }
  p.outline('#100c08', 190);
  return makeProp(p.canvas(), 6, feet);
}

// ---- Ruins --------------------------------------------------------------------------

/** What's left of a destroyed building: a heap of charred beams, stones and ash. */
export function ruinSprite(size: 0 | 1, variant: number): Prop {
  const W = size ? 20 : 13, H = size ? 10 : 8;
  const p = new Pix(W, H);
  const ash = ['#2a2420', '#3e3632', '#5a524a', '#7a7268'].map(rgb);
  // Ash and rubble mound.
  for (let y = 2; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (x - W / 2) / (W / 2), dy = (y - (H - 1)) / (H - 2);
    if (dx * dx + dy * dy > 1) continue;
    const v = hash2(x, y, variant + 400);
    p.set(x, y, v > 0.8 ? ash[3] : v > 0.5 ? ash[2] : v > 0.2 ? ash[1] : ash[0]);
  }
  // Charred beams sticking up at angles, a standing post, and a few glowing embers.
  p.line(2, H - 2, 6, 1, '#1c1612'); p.line(3, H - 2, 7, 1, '#3a2a1e');
  p.line(W - 3, H - 1, W - 7, 2, '#1c1612');
  p.line(Math.floor(W / 2), H - 1, Math.floor(W / 2), size ? 0 : 1, '#2a1e16');
  for (let k = 0; k < 4 + size * 3; k++) {
    const x = Math.floor(hash2(k, variant, 401) * (W - 4)) + 2, y = Math.floor(hash2(k, variant, 402) * (H - 4)) + 3;
    if (p.opaque(x, y)) p.set(x, y, k % 2 ? '#e8742a' : '#c84a1a');
  }
  // A few fallen stones.
  for (let k = 0; k < 3; k++) { const x = Math.floor(hash2(k, variant, 403) * W); p.set(x, H - 1, '#8a8478'); }
  p.outline('#100c0a', 170);
  return makeProp(p.canvas(), Math.floor(W / 2), H - 1);
}

// ---- Boats -------------------------------------------------------------------------

/** Foam at the bow and stern; two frames so the wake shimmers as the boat moves. */
function wake(p: Pix, x0: number, x1: number, y: number, frame: number) {
  for (let x = x0; x <= x1; x++) {
    const on = (x + frame) % 3 !== 0;
    if (x <= x0 + 2 || x >= x1 - 2 || on) p.set(x, y, x <= x0 + 1 || x >= x1 - 1 ? '#e8f4f8' : '#a8d4e4', 220);
  }
  p.set(x1 + 1, y - 1, '#e8f4f8', 200); p.set(x1 + 2, y, '#c8e4ee', 180);
}

/**
 * A cog facing right: a round, clinker-built hull with a raised sterncastle, one mast with a
 * striped square sail bellied by the wind, a pennant at the masthead, crew on deck.
 */
export function cogSprite(variant: number, frame: number): Prop {
  const w = 30, h = 30;
  const p = new Pix(w, h);
  const hull = (variant & 1 ? ['#4a2e1a', '#64402a', '#7e5636', '#9a6e46'] : ['#3e2a1c', '#5a3e28', '#745234', '#8e6a44']).map(rgb);
  const stripe = ['#a8342a', '#2a4a8a', '#3a6a3a', '#8a6a2a'][variant % 4];
  const deck = 20, keel = 25;
  // Hull: wider at the top, rounded bow (right) and a flat transom (left), clinker strakes.
  for (let y = deck; y <= keel; y++) {
    const t = (y - deck) / (keel - deck);
    const xl = 3 + Math.round(t * 2), xr = 26 - Math.round(t * t * 5);
    for (let x = xl; x <= xr; x++) p.set(x, y, hull[(y - deck) % 2 === 0 ? 3 - Math.min(3, Math.round(t * 2)) : 1]);
  }
  for (let x = 3; x <= 26; x++) p.set(x, deck, hull[3]); // gunwale
  p.set(27, deck - 1, hull[2]); p.set(28, deck - 2, hull[2]); // stem post
  // Sterncastle.
  for (let y = 15; y < deck; y++) for (let x = 2; x <= 8; x++) p.set(x, y, x === 2 ? hull[3] : (x + y) % 2 ? hull[2] : hull[1]);
  for (let x = 2; x <= 8; x += 2) p.set(x, 14, hull[3]);
  p.set(5, 17, WINDOW_LIT);
  // Mast, yard and sail (bellied: wider in the middle rows), stripes in the house colour.
  p.line(15, 2, 15, deck - 1, '#4a3420');
  p.line(8, 4, 22, 4, '#5a4028');
  for (let y = 5; y <= 15; y++) {
    const belly = Math.round(Math.sin(((y - 5) / 10) * Math.PI) * 2);
    for (let x = 9 - (belly >> 1); x <= 21 + belly; x++) {
      const band = Math.floor((x - 9) / 3) % 2 === 0;
      p.set(x, y, band ? stripe : (x > 18 ? '#d8ccb0' : '#ece2c8'));
    }
  }
  for (let x = 9; x <= 21; x++) p.set(x, 15, '#b8ab90');
  // Rigging lines to bow and stern; pennant.
  p.line(15, 2, 27, deck - 2, '#3a2a1a'); p.line(15, 3, 4, 14, '#3a2a1a');
  p.rect(16, 1, 4, 1, stripe); p.set(20, 1, stripe); p.set(16, 2, stripe);
  // Crew: a helmsman on the castle and a sailor at the bow.
  p.set(4, 13, '#e2bc96'); p.set(4, 14, '#3f6aa3');
  p.set(23, 18, '#e2bc96'); p.set(23, 19, '#8a3a2a');
  // Cargo barrels on deck.
  p.rect(18, 18, 2, 2, '#8a6236'); p.set(18, 18, '#a87a46');
  wake(p, 2, 27, keel + 1, frame);
  p.outline('#120c08', 200);
  const prop = makeProp(p.canvas(), 15, keel);
  return prop;
}

/**
 * A river barge facing right: a long, low hull with cargo under a lashed canvas, a small square
 * sail, and a bargeman with a pole at the stern.
 */
export function bargeSprite(variant: number, frame: number): Prop {
  const w = 26, h = 16;
  const p = new Pix(w, h);
  const hull = ['#4e3420', '#6a4a2e', '#86623c'].map(rgb);
  const deck = 10, keel = 12;
  for (let y = deck; y <= keel; y++) for (let x = 2 + (y - deck); x <= 22 - (y - deck) * 2; x++) p.set(x, y, hull[y === deck ? 2 : y === keel ? 0 : 1]);
  for (let x = 2; x <= 22; x += 3) p.set(x, deck + 1, hull[0]);
  // Cargo under canvas, roped down.
  for (let y = 6; y < deck; y++) for (let x = 7; x <= 17; x++) p.set(x, y, y === 6 ? '#d8ccaa' : (x % 4 === 0 ? '#8a7a5a' : '#bcae8a'));
  for (let x = 8; x <= 16; x += 4) p.line(x, 6, x, deck - 1, '#5a4028');
  // Little mast and furled-ish sail.
  p.line(19, 0, 19, deck - 1, '#4a3420');
  p.rect(18, 1, 4, 4, variant & 1 ? '#c8b890' : '#b8a070'); p.line(18, 1, 21, 1, '#5a4028');
  // Bargeman with a pole.
  p.set(4, 7, '#e2bc96'); p.set(4, 8, '#6a4a7a'); p.set(4, 9, '#6a4a7a');
  p.line(2, 4, 6, 13, '#8a6a44');
  wake(p, 2, 22, keel + 1, frame);
  p.outline('#120c08', 200);
  return makeProp(p.canvas(), 12, keel);
}

/** A faction banner on a pole (drawn live at settlement centres). */
export function bannerSprite(color: string, frame = 0): Prop {
  const p = new Pix(9, 14);
  p.line(1, 0, 1, 13, '#3a2a1a');
  p.set(1, 0, '#c8a040');
  const c = rgb(color), d = shadeOf(c, 0.72);
  // The cloth ripples: columns shift down by a pixel in a wave that moves along each frame.
  for (let x = 2; x <= 6 + frame; x++) {
    const off = Math.round(Math.sin((x - 2) * 1.3 - frame * 1.6) * 0.7 + (x - 2) * 0.12);
    const len = x === 6 + frame ? 3 : 4;
    for (let y = 1; y < 1 + len; y++) p.set(x, y + off, (x + frame) % 3 === 0 ? d : c);
    if (x % 2 === 0 && x < 6 + frame) p.set(x, 1 + len + off, c); // swallowtail points
  }
  p.set(3, 2 + Math.round(Math.sin(1.3 - frame * 1.6) * 0.7), '#f0e6c8'); p.set(4, 3, '#f0e6c8');
  p.outline('#120e0a', 180);
  return makeProp(p.canvas(), 1, 13);
}

// ---- Atlas of props ----------------------------------------------------------------
export interface PropAtlas {
  broadleaf: Prop[];
  autumn: Prop[];
  birch: Prop[];
  tropical: Prop[];
  conifer: Prop[];
  snowConifer: Prop[];
  acacia: Prop[];
  dead: Prop[];
  bush: Prop[];
  boulder: Prop[];
  ore: Record<'copper' | 'iron' | 'gold', Prop[]>;
  /** house[size][variant] for 16 variants. */
  house: Prop[][];
  rowHouse: Prop[];
  sawmill: Prop[];
  animalSawmill: Prop[];
  butcher: Prop[];
  corral: Prop[];
  waterWheel: Canvas[];
  woodcutter: Prop[];
  cows: [Prop, Prop][];
  raft: [Canvas, Canvas];
  windmill: (Prop & { hubX: number; hubY: number })[];
  sails: Canvas[];
  people: Prop[];
  traders: Prop[];
  carts: [Prop, Prop][];
  /** Race homes: [size][variant] (8 variants) and the narrow town version (row-house slots). */
  raceHouse: Record<'elf' | 'orc' | 'dwarf', Prop[][]>;
  raceRow: Record<'elf' | 'orc' | 'dwarf', Prop[]>;
  castle: Prop[];
  blacksmith: Prop[];
  mine: Prop[];
  /** units[race][archer ? 1 : 0] = [facing right, facing left]. */
  /** units[race][archer?1:0][walk frame][facing left?1:0] */
  units: Record<RaceLook, [Prop, Prop][][]>;
  raceWork: Record<RaceStyle, RaceWork>;
  /** ruins[size 0 small, 1 large][variant] */
  ruins: Prop[][];
  /** carts by race: raceCarts[race][variant][facing left?1:0] */
  raceCarts: Record<RaceLook, [Prop, Prop][]>;
  /** folk[race].people / .traders [variant][walk frame][facing left?1:0] */
  folk: Record<RaceLook, { people: [Prop, Prop][][]; traders: [Prop, Prop][][] }>;
  /** boats.ship / boats.riverBoat [variant][wake frame][facing left?1:0] */
  boats: Record<'ship' | 'riverBoat', [Prop, Prop][][]>;
  /** banners[race][flutter frame] */
  banners: Record<RaceLook, Prop[]>;
}

const range = (n: number) => Array.from({ length: n }, (_, k) => k);

/** Mirror a prop horizontally (for movers facing left). */
export function mirrored(p: Prop): Prop {
  const flip = (c: Canvas) => {
    const o = newCanvas(c.width, c.height);
    const x = ctx2d(o);
    x.translate(c.width, 0); x.scale(-1, 1); x.drawImage(c, 0, 0);
    return o;
  };
  const fx = (q?: [number, number]): [number, number] | undefined => q && [p.sprite.width - 1 - q[0], q[1]];
  return { ...makeProp(flip(p.sprite), p.sprite.width - 1 - p.ax, p.ay), smoke: fx(p.smoke), glow: fx(p.glow) };
}

export function buildPropAtlas(): PropAtlas {
  const a = buildBaseAtlas();
  const base = { mine: a.mine, sawmill: a.sawmill, animalSawmill: a.animalSawmill, butcher: a.butcher, corral: a.corral, woodcutter: a.woodcutter, blacksmith: a.blacksmith, windmill: a.windmill };
  return { ...a, raceWork: { elf: raceWork(base, 'elf'), orc: raceWork(base, 'orc'), dwarf: raceWork(base, 'dwarf') } };
}

function buildBaseAtlas(): Omit<PropAtlas, 'raceWork'> {
  const ruins = [0, 1].map((sz) => range(3).map((v) => ruinSprite(sz as 0 | 1, v)));
  const folkSet = (r: RaceLook, pack: boolean, n: number, salt: number) => range(n).map((v) => [0, 1].map((fr) => { const f = folkSprite(r, v * 5 + salt, pack, fr); return [f, mirrored(f)] as [Prop, Prop]; }));
  return {
    ruins,
    raceCarts: Object.fromEntries((Object.keys(RACE_LOOK) as RaceLook[]).map((r) => [r, range(4).map((v) => {
      const c = oxCart(v, r); return [c, mirrored(c)] as [Prop, Prop];
    })])) as PropAtlas['raceCarts'],
    folk: Object.fromEntries((Object.keys(RACE_LOOK) as RaceLook[]).map((r) => [r, { people: folkSet(r, false, 8, 0), traders: folkSet(r, true, 4, 3) }])) as PropAtlas['folk'],
    boats: {
      ship: range(4).map((v) => [0, 1].map((fr) => { const b = cogSprite(v, fr); return [b, mirrored(b)] as [Prop, Prop]; })),
      riverBoat: range(2).map((v) => [0, 1].map((fr) => { const b = bargeSprite(v, fr); return [b, mirrored(b)] as [Prop, Prop]; })),
    },
    broadleaf: range(6).map((k) => broadleaf(100 + k, k % 3 === 0 ? LEAVES.deep : LEAVES.green)),
    autumn: range(3).map((k) => broadleaf(200 + k, LEAVES.autumn)),
    birch: range(3).map((k) => broadleaf(300 + k, LEAVES.birch, true)),
    tropical: range(4).map((k) => broadleaf(400 + k, LEAVES.tropical)),
    conifer: range(4).map((k) => conifer(500 + k, false)),
    snowConifer: range(4).map((k) => conifer(600 + k, true)),
    acacia: range(3).map((k) => acacia(700 + k)),
    dead: range(2).map((k) => deadTree(800 + k)),
    bush: range(4).map((k) => bush(900 + k, k % 2 ? LEAVES.green : LEAVES.deep)),
    boulder: range(4).map((k) => boulder(1000 + k)),
    ore: {
      copper: range(2).map((k) => boulder(1100 + k, '#d0783a')),
      iron: range(2).map((k) => boulder(1200 + k, '#8a4a36')),
      gold: range(2).map((k) => boulder(1300 + k, '#f2cf3c')),
    },
    house: [0, 1, 2].map((s) => range(16).map((v) => house(s as 0 | 1 | 2, v))),
    rowHouse: range(16).map((v) => rowHouse(v)),
    sawmill: range(2).map((v) => sawmill(v)),
    animalSawmill: range(2).map((v) => animalSawmill(v)),
    butcher: range(2).map((v) => butcherShop(v)),
    corral: range(2).map((v) => corral(v)),
    waterWheel: waterWheelFrames(),
    woodcutter: range(2).map((v) => woodcutterCamp(v)),
    cows: range(2).map((v) => { const c = cow(v); return [c, mirrored(c)]; }),
    raft: (() => { const r = logRaftSprite(); const f = newCanvas(r.width, r.height); const x = ctx2d(f); x.translate(r.width, 0); x.scale(-1, 1); x.drawImage(r, 0, 0); return [r, f]; })(),
    windmill: range(4).map((v) => windmillTower(v * 3)),
    sails: windmillSails(),
    people: range(8).map((v) => person(v)),
    traders: range(4).map((v) => person(v * 3 + 1, true)),
    carts: range(4).map((v) => { const c = oxCart(v); return [c, mirrored(c)]; }),
    raceHouse: {
      elf: [0, 1, 2].map((sz) => range(8).map((v) => treeHouse(sz as 0 | 1 | 2, v))),
      orc: [0, 1, 2].map((sz) => range(8).map((v) => orcHut(sz as 0 | 1 | 2, v))),
      dwarf: [0, 1, 2].map((sz) => range(8).map((v) => dwarfHouse(sz as 0 | 1 | 2, v))),
    },
    raceRow: { elf: range(8).map((v) => treeHouse(0, v, true)), orc: range(8).map((v) => orcHut(0, v, true)), dwarf: range(8).map((v) => dwarfHouse(0, v, true)) },
    castle: range(2).map((v) => castle(v, RACE_COLORS.dwarf)),
    blacksmith: range(2).map((v) => blacksmithShop(v)),
    mine: range(2).map((v) => mineEntrance(v)),
    units: Object.fromEntries((Object.keys(RACE_LOOK) as RaceLook[]).map((r) => [r, [false, true].map((archer) => [0, 1].map((fr) => {
      const u = unitSprite(r, RACE_COLORS[r], archer, fr); return [u, mirrored(u)] as [Prop, Prop];
    }))])) as PropAtlas['units'],
    banners: Object.fromEntries((Object.keys(RACE_LOOK) as RaceLook[]).map((r) => [r, [0, 1].map((fr) => bannerSprite(RACE_COLORS[r], fr))])) as PropAtlas['banners'],
  };
}
