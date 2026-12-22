import { hash2 } from '../../sim/rng';
import { ctx2d, newCanvas, rgb, type Canvas } from './pixel';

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
const ROOFS = [
  ['#7e2e22', '#9a3a2a', '#b44c36', '#c8664a'], // red tile
  ['#7a5e32', '#96743e', '#ae8a4c', '#c4a060'], // thatch
  ['#3e4652', '#4e5866', '#5f6b7a', '#75818f'], // slate
  ['#3c5430', '#4b673c', '#5c7c4a', '#71935c'], // green (moss shingle)
].map((r) => r.map(rgb));
const WALLS = [
  { wall: rgb('#d8c79c'), shade: rgb('#b9a47a'), timber: rgb('#5a3a22') }, // plaster + timber
  { wall: rgb('#a8a090'), shade: rgb('#8a8274'), timber: rgb('#6a6458') }, // stone
];
const WINDOW = rgb('#9ec4dc'), WINDOW_DARK = rgb('#4a6a80'), DOOR = rgb('#4a2e1c'), STONE = rgb('#7a756c');

/** House sizes: front width, roof depth, wall height. */
const HOUSE_DIMS = [{ W: 9, D: 4, H: 4 }, { W: 12, D: 5, H: 5 }, { W: 17, D: 6, H: 6 }];

/**
 * A house in 3/4 view: roof slope facing the viewer (or a gable end, for `gable`), front wall
 * with timber framing, windows and a door, and a shaded side wall on the right.
 */
export function house(size: 0 | 1 | 2, variant: number): Prop {
  const { W, D, H } = HOUSE_DIMS[size];
  const roof = ROOFS[(variant >> 1) % ROOFS.length];
  const walls = WALLS[(variant >> 3) % 2 === 1 && size > 0 ? 1 : 0];
  const gable = size < 2 && (variant & 1) === 1;
  const chimney = (variant & 4) !== 0 || size === 2;
  const S = size === 0 ? 2 : 3; // visible side-wall depth
  const top = 3; // room for chimney
  const peak = gable ? Math.ceil(W / 2) : D;
  const w = W + S + 4, h = top + peak + H + 2;
  const p = new Pix(w, h);
  const x0 = 1, wallTop = top + peak; // front wall spans x0+1 .. x0+W

  if (!gable) {
    // Roof slope: rows of tiles, lighter at the ridge, overhanging the walls by 1 px.
    for (let r = 0; r < D; r++) {
      for (let x = x0; x <= x0 + W + S + 1; x++) {
        const onSide = x > x0 + W + 1;
        let tone = r === 0 ? 3 : r % 2 === 1 ? 2 : 1;
        if (onSide) tone = Math.max(0, tone - 2);
        if (x === x0) tone = Math.min(3, tone + 1);
        p.set(x, top + r, roof[tone]);
      }
    }
  } else {
    // Gable end facing the viewer, roof plane receding on the right.
    const cx = x0 + (W + 1) / 2;
    for (let r = 0; r < peak; r++) {
      const hw = ((r + 1) / peak) * ((W + 2) / 2);
      for (let x = Math.round(cx - hw); x <= Math.round(cx + hw); x++) {
        const edge = x <= Math.round(cx - hw) + 1 || x >= Math.round(cx + hw) - 1;
        if (edge) p.set(x, top + r, roof[x < cx ? 3 : 1]);
        else p.set(x, top + r, r === peak - 1 ? walls.timber : walls.wall);
      }
      for (let x = Math.round(cx + hw) + 1; x <= x0 + W + S + 1; x++) p.set(x, top + r, roof[(r & 1) ? 1 : 0]);
    }
    p.set(cx, top + Math.floor(peak * 0.6), WINDOW_DARK);
  }
  if (chimney) {
    const cxm = x0 + Math.round(W * 0.7);
    p.rect(cxm, top - 2, 2, 3, STONE);
    p.set(cxm, top - 2, rgb('#5a5650'));
  }
  // Front wall.
  for (let y = wallTop; y < wallTop + H; y++) for (let x = x0 + 1; x <= x0 + W; x++) p.set(x, y, walls.wall);
  // Side wall (shaded, facing away from the sun).
  for (let y = wallTop; y < wallTop + H; y++) for (let x = x0 + W + 1; x <= x0 + W + S; x++) p.set(x, y, walls.shade);
  // Timber framing on plaster houses.
  if (walls === WALLS[0]) {
    for (let x = x0 + 1; x <= x0 + W; x++) p.set(x, wallTop, walls.timber);
    for (const x of [x0 + 1, x0 + W, x0 + Math.ceil(W / 2)]) for (let y = wallTop; y < wallTop + H; y++) p.set(x, y, walls.timber);
  }
  // Stone footing.
  for (let x = x0 + 1; x <= x0 + W + S; x++) p.set(x, wallTop + H - 1, x > x0 + W ? shadeOf(STONE, 0.8) : STONE);
  // Door and windows.
  const doorX = x0 + Math.ceil(W / 2) - (size === 0 ? 1 : 2);
  p.rect(doorX, wallTop + H - 3, 2, 3, DOOR);
  if (H >= 5) {
    const wy = wallTop + 1;
    for (const wx of size === 2 ? [x0 + 3, x0 + 7, x0 + W - 5] : [x0 + 3, x0 + W - 3]) {
      if (Math.abs(wx - doorX) < 2) continue;
      p.rect(wx, wy + 1, 2, 2, WINDOW);
      p.set(wx, wy + 1, WINDOW_DARK);
    }
  } else {
    p.rect(x0 + 2, wallTop + 1, 1, 1, WINDOW);
    p.rect(x0 + W - 1, wallTop + 1, 1, 1, WINDOW);
  }
  p.outline('#211810', 200);
  return makeProp(p.canvas(), Math.floor(x0 + (W + S) / 2), h - 2);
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

/** Ox cart facing right: a seated driver, cargo sacks, one big wheel, and the ox pulling. */
export function oxCart(variant: number): Prop {
  const w = 27, h = 13;
  const p = new Pix(w, h);
  const wood = rgb('#7a5a36'), woodDark = rgb('#5a3e24');
  // Cart bed and side board.
  p.rect(1, 6, 11, 2, wood);
  for (let x = 1; x <= 11; x++) p.set(x, 5, woodDark);
  // Cargo: sacks and a crate.
  p.rect(2, 3, 3, 2, '#cdb98c'); p.rect(5, 2, 3, 3, '#bfa978'); p.set(5, 2, '#d8c79c');
  p.rect(8, 3, 3, 2, '#8a6a3a'); p.set(8, 3, '#a07c48');
  // Driver on the front bench.
  const skin = SKINS[variant % SKINS.length], tunic = TUNICS[(variant >> 2) % TUNICS.length];
  p.rect(11, 0, 2, 1, '#3a2616'); p.rect(11, 1, 2, 1, skin); p.rect(10, 2, 3, 3, tunic);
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
  windmill: (Prop & { hubX: number; hubY: number })[];
  sails: Canvas[];
  people: Prop[];
  traders: Prop[];
  carts: [Prop, Prop][];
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
  return makeProp(flip(p.sprite), p.sprite.width - 1 - p.ax, p.ay);
}

export function buildPropAtlas(): PropAtlas {
  return {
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
    windmill: range(4).map((v) => windmillTower(v * 3)),
    sails: windmillSails(),
    people: range(8).map((v) => person(v)),
    traders: range(4).map((v) => person(v * 3 + 1, true)),
    carts: range(4).map((v) => { const c = oxCart(v); return [c, mirrored(c)]; }),
  };
}
