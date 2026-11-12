import { BIOMES, B, DEPOSIT_RESOURCE, T, isFresh, isLand } from '../sim/terrain';
import { MOVER_KEYS } from '../sim/movers';
import { MOVER_STRIDE } from '../sim/sim';
import { hash2 } from '../sim/rng';
import type { Camera } from './camera';
import { HEX_H, HEX_W, HALF_W, ROW_H, hexX, hexY } from './hexgeom';
import { ctx2d, newCanvas, rgb, type Canvas } from './sprites/pixel';
import { VARIANTS, fertilityColor, type Atlas } from './sprites/tiles';
import type { WorldView } from './worldView';

// Canvas 2D renderer. Works with no GPU: browsers rasterise Canvas 2D on the CPU when no
// GPU is present, and accelerate it when one is.
//
// Cost control:
//  * The map is cut into chunks of CHUNK x CHUNK hexes. Each chunk is drawn once into an
//    offscreen canvas and redrawn only when one of its hexes changes. A frame is then a few
//    dozen chunk blits, not tens of thousands of tile draws (this is the main difference from
//    SVG-based map tools, which re-rasterise every path on zoom).
//  * Chunks are built lazily, at most BUILD_BUDGET per frame, and evicted LRU.
//  * When zoomed far out, a 1-colour-per-hex overview image is drawn instead.

const CHUNK = 16;
const CHUNK_PX_W = CHUNK * HEX_W + HALF_W;
const CHUNK_PX_H = (CHUNK - 1) * ROW_H + HEX_H;
const MAX_CHUNKS = 120;
const BUILD_BUDGET = 6;
/** Below this zoom, draw the overview image instead of chunks. */
export const OVERVIEW_ZOOM = 0.45;
/** World pixels per overview pixel. A hex becomes a 7x6 block. */
const OV = 4;
const TREE_SPOTS: readonly [number, number][] = [[4, 9], [15, 6], [9, 15], [17, 15], [12, 21]];
const COLD_BIOMES: ReadonlySet<number> = new Set([B.TAIGA, B.TUNDRA, B.GLACIER]);

export interface MoverFrame {
  data: Float32Array;
  receivedAt: number;
}

export class MapRenderer {
  private chunks = new Map<number, Canvas>();
  private readonly cw: number;
  private readonly chh: number;
  private overview: Canvas;
  fertilityOverlay = false;
  hover = -1;
  lastFrame = { chunksDrawn: 0, chunksBuilt: 0, overview: false };

  constructor(private readonly view: WorldView, private readonly atlas: Atlas) {
    this.cw = Math.ceil(view.w / CHUNK);
    this.chh = Math.ceil(view.h / CHUNK);
    this.overview = newCanvas(view.w * 7 + 4, view.h * 6);
    this.rebuildOverview();
  }

  setFertilityOverlay(on: boolean) {
    this.fertilityOverlay = on;
    this.chunks.clear();
    this.rebuildOverview();
  }

  /** Called after the sim changes hexes. Neighbours are included by the sim because canal links span hexes. */
  markDirty(indices: ArrayLike<number>) {
    const ctx = ctx2d(this.overview);
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      const col = i % this.view.w, row = (i / this.view.w) | 0;
      this.chunks.delete(Math.floor(row / CHUNK) * this.cw + Math.floor(col / CHUNK));
      this.paintOverviewHex(ctx, i);
    }
  }

  private isCold(i: number) {
    return COLD_BIOMES.has(this.view.biome[i]) || this.view.temperature[i] < 0;
  }

  private overviewColor(i: number): string {
    const v = this.view;
    const t = v.terrain[i];
    if (t === T.OCEAN) return '#2b5d8a';
    if (isFresh(t)) return t === T.CANAL ? '#6fb6d6' : '#4f9fc4';
    if (this.fertilityOverlay) return fertilityColor(v.fertility[i]);
    if (t === T.MOUNTAIN) return v.biome[i] === B.GLACIER ? '#dfeef3' : this.isCold(i) ? '#a9a8a4' : '#8a8174';
    const b = BIOMES[v.biome[i]];
    let [r, g, bl] = rgb(b.arid && v.fertility[i] > 0.3 ? '#b8b86a' : b.colors[0]);
    const shade = (t === T.HILLS ? 0.88 : 1) * (v.forest[i] >= 2 ? 0.82 : 1);
    r *= shade; g *= shade; bl *= shade;
    return `rgb(${r | 0},${g | 0},${bl | 0})`;
  }

  private paintOverviewHex(ctx: CanvasRenderingContext2D, i: number) {
    const col = i % this.view.w, row = (i / this.view.w) | 0;
    ctx.fillStyle = this.overviewColor(i);
    ctx.fillRect(col * 7 + (row & 1) * 4, row * 6, 7, 6);
  }

  private rebuildOverview() {
    const ctx = ctx2d(this.overview);
    ctx.clearRect(0, 0, this.overview.width, this.overview.height);
    for (let i = 0; i < this.view.n; i++) this.paintOverviewHex(ctx, i);
  }

  private drawHex(ctx: CanvasRenderingContext2D, i: number, x: number, y: number) {
    const v = this.view, a = this.atlas;
    const t = v.terrain[i];
    const variant = Math.floor(hash2(i, 3, v.seed) * VARIANTS);
    if (t === T.OCEAN) { ctx.drawImage(a.ocean[variant], x, y); return; }
    if (t === T.LAKE || t === T.RIVER) { ctx.drawImage(a.fresh[variant], x, y); return; }

    // Land, or a canal dug through land: draw the land underneath first.
    const landform = t === T.CANAL ? v.ground[i] : t;
    const biome = v.biome[i];
    if (landform === T.MOUNTAIN) {
      ctx.drawImage(a.mountain[this.isCold(i) ? 1 : 0][variant], x, y);
    } else {
      const irrigated = BIOMES[biome].arid && v.fertility[i] > 0.3;
      ctx.drawImage((irrigated ? a.irrigated[biome] : a.biome[biome])[variant], x, y);
      if (landform === T.HILLS) ctx.drawImage(a.hills[variant], x, y);
    }
    if (t === T.CANAL) ctx.drawImage(a.canal[v.canalLinks[i]], x, y);
    const f = v.forest[i];
    const kind = BIOMES[biome].tree;
    if (f > 0 && isLand(t) && kind !== 'none') {
      const count = f === 1 ? 2 : f === 2 ? 3 : 5;
      for (let k = 0; k < count; k++) {
        const [sx, sy] = TREE_SPOTS[(k + variant) % TREE_SPOTS.length];
        // Temperate forests mix in some conifers.
        const tree = kind === 'broadleaf' && hash2(i, k, 11) < 0.3 ? a.trees.conifer : a.trees[kind];
        ctx.drawImage(tree, x + sx, y + sy);
      }
    }
    const dep = DEPOSIT_RESOURCE[v.deposit[i]];
    if (dep) ctx.drawImage(a.icons[dep], x + 9, y + 20);
    if (this.fertilityOverlay && isLand(t)) ctx.drawImage(a.fertility[Math.round(v.fertility[i] * 10)], x, y);
  }

  private buildChunk(cx: number, cy: number): Canvas {
    const c = newCanvas(CHUNK_PX_W, CHUNK_PX_H);
    const ctx = ctx2d(c);
    const { w, h } = this.view;
    const ox = cx * CHUNK * HEX_W, oy = cy * CHUNK * ROW_H;
    for (let row = cy * CHUNK; row < Math.min(h, (cy + 1) * CHUNK); row++) {
      for (let col = cx * CHUNK; col < Math.min(w, (cx + 1) * CHUNK); col++) {
        this.drawHex(ctx, row * w + col, hexX(col, row) - ox, hexY(row) - oy);
      }
    }
    return c;
  }

  draw(ctx: CanvasRenderingContext2D, cam: Camera, dpr: number, movers: MoverFrame | null, now: number) {
    const W = ctx.canvas.width, H = ctx.canvas.height;
    const s = cam.zoom * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0d1b2a';
    ctx.fillRect(0, 0, W, H);
    const sx = (wx: number) => Math.round((wx - cam.x) * s);
    const sy = (wy: number) => Math.round((wy - cam.y) * s);
    const stats = { chunksDrawn: 0, chunksBuilt: 0, overview: cam.zoom < OVERVIEW_ZOOM };

    // All map bitmaps are drawn through ONE world→screen transform. Rounding each chunk's
    // rectangle separately leaves 1-px seams at non-integer zoom; a shared transform makes
    // neighbouring chunk edges land on exactly the same device pixel.
    ctx.setTransform(s, 0, 0, s, Math.round(-cam.x * s), Math.round(-cam.y * s));
    if (stats.overview) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.overview, 0, 0, this.overview.width * OV, this.overview.height * OV);
    } else {
      ctx.imageSmoothingEnabled = cam.zoom < 1;
      const [wx1, wy1] = [cam.x + W / s, cam.y + H / s];
      const cx0 = Math.max(0, Math.floor((cam.x - HALF_W) / (CHUNK * HEX_W)));
      const cy0 = Math.max(0, Math.floor((cam.y - HEX_H) / (CHUNK * ROW_H)));
      const cx1 = Math.min(this.cw - 1, Math.floor(wx1 / (CHUNK * HEX_W)));
      const cy1 = Math.min(this.chh - 1, Math.floor(wy1 / (CHUNK * ROW_H)));
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cy * this.cw + cx;
          let c = this.chunks.get(key);
          const ox = cx * CHUNK * HEX_W, oy = cy * CHUNK * ROW_H;
          if (c) {
            this.chunks.delete(key); // refresh LRU position
            this.chunks.set(key, c);
          } else if (stats.chunksBuilt < BUILD_BUDGET) {
            c = this.buildChunk(cx, cy);
            stats.chunksBuilt++;
            this.chunks.set(key, c);
            if (this.chunks.size > MAX_CHUNKS) this.chunks.delete(this.chunks.keys().next().value!);
          } else {
            // Not built yet: show the overview for this area for a frame or two.
            ctx.drawImage(this.overview, ox / OV, oy / OV, CHUNK_PX_W / OV, CHUNK_PX_H / OV, ox, oy, CHUNK_PX_W, CHUNK_PX_H);
            continue;
          }
          ctx.drawImage(c, ox, oy);
          stats.chunksDrawn++;
        }
      }
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    if (movers) this.drawMovers(ctx, movers, now, sx, sy, s);
    if (this.hover >= 0 && !stats.overview) {
      const col = this.hover % this.view.w, row = (this.hover / this.view.w) | 0;
      const x = hexX(col, row), y = hexY(row);
      ctx.drawImage(this.atlas.hover, sx(x), sy(y), sx(x + HEX_W) - sx(x), sy(y + HEX_H) - sy(y));
    }
    this.lastFrame = stats;
  }

  private drawMovers(ctx: CanvasRenderingContext2D, f: MoverFrame, now: number,
    sx: (x: number) => number, sy: (y: number) => number, s: number) {
    const { w } = this.view;
    const centre = (i: number): [number, number] => {
      const col = i % w, row = (i / w) | 0;
      return [hexX(col, row) + HEX_W / 2, hexY(row) + HEX_H / 2];
    };
    const elapsed = (now - f.receivedAt) / 1000;
    const scale = Math.max(1, Math.round(s));
    for (let k = 0; k < f.data.length; k += MOVER_STRIDE) {
      const sprites = this.atlas.movers[MOVER_KEYS[f.data[k]]];
      if (!sprites) continue;
      const from = f.data[k + 1], to = f.data[k + 2];
      // Extrapolate between sim snapshots so motion looks smooth at 60 fps.
      const p = Math.min(1, f.data[k + 3] + f.data[k + 4] * elapsed);
      const [ax, ay] = centre(from), [bx, by] = centre(to);
      const x = ax + (bx - ax) * p, y = ay + (by - ay) * p;
      const img = bx < ax ? sprites[1] : sprites[0];
      const dw = img.width * scale, dh = img.height * scale;
      ctx.drawImage(img, sx(x) - dw / 2, sy(y) - dh / 2 - 2 * scale, dw, dh);
    }
  }
}
