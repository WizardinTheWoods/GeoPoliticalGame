import { BUILDING } from '../sim/settlements';
import { MOVER_KEYS } from '../sim/movers';
import { MOVER_STRIDE } from '../sim/sim';
import { T } from '../sim/terrain';
import type { Camera } from './camera';
import { GroundContext, bakeGround, hexRangeFor, overviewRGB } from './ground';
import { HEX_H, HEX_W, ROW_H, hexX, hexY } from './hexgeom';
import { SLOTS, buildingProp, drawProps } from './scatter';
import { CORRAL_PEN, GIN_OFFSET, WATER_WHEEL_OFFSET } from './sprites/props';
import { COWS_PER_SPRITE, HERD_STRIDE } from '../sim/herds';
import type { Prop } from './sprites/props';

/** Offsets for units (and idle caravan members) sharing a hex. */
const FORMATION: readonly [number, number][] = [[0, 0], [-6, 2], [6, 2], [-3, -3], [3, -3], [-9, -1], [9, -1], [0, 5], [-6, 6], [6, 6]];
/** Trader sprites drawn per hex before a caravan strings out over the hexes behind it. */
const CARAVAN_PER_HEX = 3;
import { CARGO_KEYS } from '../sim/resources';
import { BUILDING_STRIDE } from '../sim/economy';
import { hash2 } from '../sim/rng';
import { ctx2d, newCanvas, type Canvas } from './sprites/pixel';
import type { PropAtlas } from './sprites/props';
import type { Atlas } from './sprites/tiles';
import type { WorldView } from './worldView';
import { RENDER_TUNABLES } from './tunables';
import { MS } from '../sim/sim';
import { RACES, racesHostile } from '../sim/factions';
import { BUILDING_TYPES } from '../sim/buildings';

// Canvas 2D renderer. Works with no GPU (browsers rasterise Canvas 2D on the CPU when there is
// none). Two kinds of drawing:
//
//  * BAKED (static, cached): the map is cut into CHUNK x CHUNK world-pixel squares. A chunk is
//    baked once — per-pixel ground (ground.ts), canal channels, then props and buildings with
//    shadows (scatter.ts) — and re-baked only when one of its hexes changes. Chunks are built
//    lazily (BUILD_BUDGET per frame) and evicted LRU. Far out, a one-colour-per-hex overview.
//  * LIVE (every frame): movers (with walk frames), windmill sails, wheels and gins, banners,
//    chimney smoke and forge glow, fires on damaged buildings, burning ruins of destroyed ones,
//    battle effects (arrows, blade flashes), water glints, bird flocks, the hex grid when
//    shown, the hover outline.
//    These effects are render-only and culled to the screen; the sim never sees them.
//
// Everything is drawn through ONE world→screen transform so chunk edges meet without seams.

const CHUNK = 256;
const MAX_CHUNKS = 140;
const BUILD_BUDGET = 2;
/** Below this zoom, draw the overview image instead of chunks. */
export const OVERVIEW_ZOOM = 0.45;
/** World pixels per overview pixel. A hex becomes a 7x6 block. */
const OV = 4;

export interface MoverFrame {
  data: Float32Array;
  receivedAt: number;
}

export class MapRenderer {
  private chunks = new Map<number, Canvas>();
  private readonly cw: number;
  private readonly chh: number;
  private overview: Canvas;
  readonly ground: GroundContext;
  private readonly buildingsByHex = new Map<number, number[]>();
  private readonly windmills: { x: number; y: number; phase: number }[] = [];
  /** Chimneys and forges of standing buildings, in world pixels (from the props' smoke/glow points). */
  private readonly chimneys: { x: number; y: number; phase: number }[] = [];
  private readonly forges: { x: number; y: number; phase: number }[] = [];
  private readonly wheels: { x: number; y: number; phase: number }[] = [];
  private readonly gins: { x: number; y: number; id: number; phase: number }[] = [];
  /** Draft animals per building id, from the latest sim snapshot (animal sawmills show their ox). */
  private animalsById = new Map<number, number>();

  /** Feed the latest building snapshot (for live animations that depend on building state). */
  setBuildingState(snap: Float32Array) {
    this.animalsById.clear();
    this.damaged.length = 0;
    for (let o = 0; o < snap.length; o += BUILDING_STRIDE) {
      if (snap[o + 7] > 0) this.animalsById.set(snap[o], snap[o + 7]);
      const spot = this.spotById.get(snap[o]);
      if (spot) {
        const frac = snap[o + 4] / spot.maxHealth;
        if (frac < 0.8) this.damaged.push({ ...spot, frac, id: snap[o] });
      }
    }
  }
  /** Where each building stands (anchor, sprite width and height), for fires when damaged. */
  private readonly spotById = new Map<number, { x: number; y: number; w: number; h: number; maxHealth: number }>();
  private readonly damaged: { x: number; y: number; w: number; h: number; frac: number; id: number }[] = [];
  fertilityOverlay = false;
  showGrid = false;
  hover = -1;
  lastFrame = { chunksDrawn: 0, chunksBuilt: 0, overview: false, bakeMs: 0 };

  constructor(private readonly view: WorldView, private readonly atlas: Atlas, private readonly props: PropAtlas) {
    const worldW = view.w * HEX_W + HEX_W / 2, worldH = (view.h - 1) * ROW_H + HEX_H;
    this.cw = Math.ceil(worldW / CHUNK);
    this.chh = Math.ceil(worldH / CHUNK);
    this.ground = new GroundContext(view);
    this.indexBuildings();
    this.overview = newCanvas(view.w * 7 + 4, view.h * 6);
    this.rebuildOverview();
  }

  private indexBuildings() {
    const view = this.view, props = this.props;
    this.buildingsByHex.clear();
    this.windmills.length = 0;
    // Buildings that were standing and are now gone become burning ruins for a while.
    const before = new Map(this.spotById);
    this.spotById.clear();
    this.chimneys.length = 0;
    this.forges.length = 0;
    this.wheels.length = 0;
    this.gins.length = 0;
    view.buildings.forEach((b, k) => {
      const list = this.buildingsByHex.get(b.hex) ?? [];
      list.push(k);
      this.buildingsByHex.set(b.hex, list);
      {
        const prop = buildingProp(props, b.kind, b.variant, view.raceOf(b));
        {
          const [ax, ay] = this.buildingAnchor(b);
          this.spotById.set(b.id, { x: ax - prop.ax + prop.sprite.width / 2, y: ay, w: prop.sprite.width, h: prop.sprite.height - 4, maxHealth: BUILDING_TYPES[b.kind].maxHealth });
        }
        if (prop.smoke || prop.glow) {
          const [ax, ay] = this.buildingAnchor(b);
          if (prop.smoke) this.chimneys.push({ x: ax - prop.ax + prop.smoke[0] + 1, y: ay - prop.ay + prop.smoke[1], phase: hash2(b.id, 3, 17) });
          if (prop.glow) this.forges.push({ x: ax - prop.ax + prop.glow[0], y: ay - prop.ay + prop.glow[1], phase: hash2(b.id, 5, 17) * 10 });
        }
      }
      if (b.kind === BUILDING.WINDMILL) {
        const race = view.raceOf(b);
        const towers = race === 'human' ? props.windmill : props.raceWork[race].windmill;
        const tower = towers[b.variant % towers.length];
        const col = b.hex % view.w, row = (b.hex / view.w) | 0;
        // Slot 0 sits 5 px below the hex centre (scatter.ts SLOTS).
        const ax = hexX(col, row) + HEX_W / 2, ay = hexY(row) + HEX_H / 2 + 5;
        this.windmills.push({ x: ax - tower.ax + tower.hubX, y: ay - tower.ay + tower.hubY, phase: b.variant });
      }
      if (b.kind === BUILDING.SAWMILL || b.kind === BUILDING.ANIMAL_SAWMILL) {
        const col = b.hex % view.w, row = (b.hex / view.w) | 0;
        const ax = hexX(col, row) + HEX_W / 2, ay = hexY(row) + HEX_H / 2 + 5;
        if (b.kind === BUILDING.SAWMILL) this.wheels.push({ x: ax + WATER_WHEEL_OFFSET[0], y: ay + WATER_WHEEL_OFFSET[1], phase: b.variant });
        else this.gins.push({ x: ax + GIN_OFFSET[0], y: ay + GIN_OFFSET[1], id: b.id, phase: b.variant });
      }
    });
    const now = performance.now();
    for (const [id, spot] of before) {
      if (this.spotById.has(id)) continue;
      this.ruins.push({ x: spot.x, y: spot.y, w: spot.w, h: spot.h, big: spot.w >= 18, born: now, id });
    }
    while (this.ruins.length && now - this.ruins[0].born > MapRenderer.RUIN_MS) this.ruins.shift();
    if (this.ruins.length > 300) this.ruins.splice(0, this.ruins.length - 300);
  }

  /** Ruins of destroyed buildings (render-only): they burn, then smoulder, then fade out. */
  private readonly ruins: { x: number; y: number; w: number; h: number; big: boolean; born: number; id: number }[] = [];
  private static readonly RUIN_MS = 40000;

  /** The building or road lists changed (creative tools): re-index them. Chunks are dirtied separately. */
  listsChanged() {
    this.indexBuildings();
    this.ground.refreshRoads();
  }

  /** Drop every baked chunk (a baked tunable changed). */
  rebakeAll() { this.chunks.clear(); this.rebuildOverview(); }

  /** Where each mover was drawn last frame: [worldX, worldY, moverIndex] triples, for clicking. */
  moverHits: number[] = [];
  /** Mover id to highlight (the one whose panel is open), or -1. */
  selectedMover = -1;
  /** Building id to highlight, or -1. */
  selectedBuilding = -1;

  /** World position (ground anchor) of a building. */
  buildingAnchor(b: { hex: number; slot: number }): [number, number] {
    const col = b.hex % this.view.w, row = (b.hex / this.view.w) | 0;
    const [ox, oy] = SLOTS[b.slot];
    return [Math.round(hexX(col, row) + HEX_W / 2 + ox), Math.round(hexY(row) + HEX_H / 2 + oy)];
  }

  /** The building whose sprite covers a world point (front-most first), or -1 (returns its id). */
  buildingAt(wx: number, wy: number): number {
    let best = -1, bestY = -Infinity;
    for (const b of this.view.buildings) {
      const [x, y] = this.buildingAnchor(b);
      if (Math.abs(x - wx) > 24 || wy > y + 3 || wy < y - 32) continue;
      const p = buildingProp(this.props, b.kind, b.variant, this.view.raceOf(b));
      const left = x - p.ax, top = y - p.ay;
      if (wx < left || wx >= left + p.sprite.width || wy < top || wy >= top + p.sprite.height) continue;
      if (y > bestY) { bestY = y; best = b.id; }
    }
    return best;
  }

  setFertilityOverlay(on: boolean) {
    this.fertilityOverlay = on;
    this.chunks.clear();
    this.rebuildOverview();
  }

  /** Called after the sim changes hexes: drop every chunk the hex (plus its props) can touch. */
  markDirty(indices: ArrayLike<number>) {
    const ctx = ctx2d(this.overview);
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      const col = i % this.view.w, row = (i / this.view.w) | 0;
      const x = hexX(col, row), y = hexY(row);
      for (let cy = Math.floor((y - 40) / CHUNK); cy <= Math.floor((y + HEX_H + 24) / CHUNK); cy++) {
        for (let cx = Math.floor((x - 24) / CHUNK); cx <= Math.floor((x + HEX_W + 24) / CHUNK); cx++) this.chunks.delete(cy * this.cw + cx);
      }
      this.paintOverviewHex(ctx, i);
    }
  }

  private paintOverviewHex(ctx: CanvasRenderingContext2D, i: number) {
    const v = this.view;
    const col = i % v.w, row = (i / v.w) | 0;
    let [r, g, b] = overviewRGB(v, this.ground.oceanDist, i);
    if (this.fertilityOverlay && v.terrain[i] !== T.OCEAN) {
      const f = v.fertility[i];
      r = 122 + (63 - 122) * f; g = 46 + (174 - 46) * f; b = 46 + (63 - 46) * f;
    }
    // Simple relief: lighter when higher than the upper-left neighbour.
    const nw = v.nbr[i * 6 + 2];
    const shade = nw >= 0 ? Math.max(0.75, Math.min(1.25, 1 + (v.altitude[i] - v.altitude[nw]) * 2.5)) : 1;
    ctx.fillStyle = `rgb(${(r * shade) | 0},${(g * shade) | 0},${(b * shade) | 0})`;
    ctx.fillRect(col * 7 + (row & 1) * 4, row * 6, 7, 6);
  }

  private rebuildOverview() {
    const ctx = ctx2d(this.overview);
    ctx.clearRect(0, 0, this.overview.width, this.overview.height);
    for (let i = 0; i < this.view.n; i++) this.paintOverviewHex(ctx, i);
  }

  private buildChunk(cx: number, cy: number): Canvas {
    const ox = cx * CHUNK, oy = cy * CHUNK;
    const c = newCanvas(CHUNK, CHUNK);
    const ctx = ctx2d(c);
    const img = ctx.createImageData(CHUNK, CHUNK);
    bakeGround(this.ground, img, ox, oy, this.fertilityOverlay);
    ctx.putImageData(img, 0, 0);
    // Canal channels, per hex.
    const v = this.view;
    const { r0, r1, c0, c1 } = hexRangeFor(ox, oy, CHUNK, CHUNK, v, 0);
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const i = row * v.w + col;
      if (v.terrain[i] === T.CANAL) ctx.drawImage(this.atlas.canal[v.canalLinks[i]], hexX(col, row) - ox, hexY(row) - oy);
    }
    drawProps(ctx, v, this.ground, this.props, this.buildingsByHex, ox, oy, CHUNK, CHUNK);
    return c;
  }

  draw(ctx: CanvasRenderingContext2D, cam: Camera, dpr: number, movers: MoverFrame | null, now: number) {
    const W = ctx.canvas.width, H = ctx.canvas.height;
    const s = cam.zoom * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0d1b2a';
    ctx.fillRect(0, 0, W, H);
    const stats = { chunksDrawn: 0, chunksBuilt: 0, overview: cam.zoom < OVERVIEW_ZOOM, bakeMs: this.lastFrame.bakeMs };

    // One shared world→screen transform for everything world-anchored (no seams between chunks).
    ctx.setTransform(s, 0, 0, s, Math.round(-cam.x * s), Math.round(-cam.y * s));
    ctx.imageSmoothingEnabled = false;
    const vx0 = cam.x, vy0 = cam.y, vx1 = cam.x + W / s, vy1 = cam.y + H / s;

    if (stats.overview) {
      ctx.drawImage(this.overview, 0, 0, this.overview.width * OV, this.overview.height * OV);
    } else {
      ctx.imageSmoothingEnabled = cam.zoom < 1;
      const cx0 = Math.max(0, Math.floor(vx0 / CHUNK)), cy0 = Math.max(0, Math.floor(vy0 / CHUNK));
      const cx1 = Math.min(this.cw - 1, Math.floor(vx1 / CHUNK)), cy1 = Math.min(this.chh - 1, Math.floor(vy1 / CHUNK));
      // Build the chunks nearest the screen centre first.
      const order: [number, number][] = [];
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) order.push([cx, cy]);
      const mx = (vx0 + vx1) / 2 / CHUNK, my = (vy0 + vy1) / 2 / CHUNK;
      order.sort((a, b) => (a[0] + 0.5 - mx) ** 2 + (a[1] + 0.5 - my) ** 2 - ((b[0] + 0.5 - mx) ** 2 + (b[1] + 0.5 - my) ** 2));
      for (const [cx, cy] of order) {
        const key = cy * this.cw + cx;
        let c = this.chunks.get(key);
        const ox = cx * CHUNK, oy = cy * CHUNK;
        if (c) {
          this.chunks.delete(key); // refresh LRU position
          this.chunks.set(key, c);
        } else if (stats.chunksBuilt < BUILD_BUDGET) {
          const t0 = performance.now();
          c = this.buildChunk(cx, cy);
          stats.bakeMs = performance.now() - t0;
          stats.chunksBuilt++;
          this.chunks.set(key, c);
          if (this.chunks.size > MAX_CHUNKS) this.chunks.delete(this.chunks.keys().next().value!);
        } else {
          // Not baked yet: show the overview for this area for a frame or two.
          ctx.drawImage(this.overview, ox / OV, oy / OV, CHUNK / OV, CHUNK / OV, ox, oy, CHUNK, CHUNK);
          continue;
        }
        ctx.drawImage(c, ox, oy);
        stats.chunksDrawn++;
      }
    }

    ctx.imageSmoothingEnabled = false;
    if (!stats.overview) {
      if (this.showGrid && cam.zoom >= 0.7) this.drawGrid(ctx, vx0, vy0, vx1, vy1);
      this.drawSails(ctx, now, vx0, vy0, vx1, vy1);
      this.drawMillWorks(ctx, now, vx0, vy0, vx1, vy1);
      this.drawHerds(ctx, now, vx0, vy0, vx1, vy1);
      this.drawBanners(ctx, vx0, vy0, vx1, vy1);
      if (cam.zoom >= 0.8) this.drawSmoke(ctx, now, vx0, vy0, vx1, vy1);
      if (cam.zoom >= 0.6) this.drawGlints(ctx, now, vx0, vy0, vx1, vy1);
      this.drawRuins(ctx, now, vx0, vy0, vx1, vy1);
      this.drawFires(ctx, now, vx0, vy0, vx1, vy1);
      if (this.selectedBuilding >= 0) {
        const b = this.view.buildings.find((x) => x.id === this.selectedBuilding);
        if (b) {
          const [x, y] = this.buildingAnchor(b);
          ctx.strokeStyle = '#ffd75e'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.ellipse(x, y, 11, 5, 0, 0, Math.PI * 2); ctx.stroke();
        }
      }
    }
    if (movers) this.drawMovers(ctx, movers, now, cam.zoom);
    if (!stats.overview && cam.zoom >= 0.6) this.drawBirds(ctx, now, vx0, vy0, vx1, vy1);
    if (this.hover >= 0 && !stats.overview) {
      const col = this.hover % this.view.w, row = (this.hover / this.view.w) | 0;
      ctx.drawImage(this.atlas.hover, hexX(col, row), hexY(row));
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.lastFrame = stats;
  }

  private drawGrid(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
    const { r0, r1, c0, c1 } = hexRangeFor(x0, y0, x1 - x0, y1 - y0, this.view, 0);
    ctx.globalAlpha = 0.35;
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) ctx.drawImage(this.atlas.grid, hexX(col, row), hexY(row));
    ctx.globalAlpha = 1;
  }

  /** Windmill sails turn slowly (about one revolution every 8 s), each mill out of phase. */
  private drawSails(ctx: CanvasRenderingContext2D, now: number, x0: number, y0: number, x1: number, y1: number) {
    const frames = this.props.sails;
    const half = frames[0].width / 2;
    for (const m of this.windmills) {
      if (m.x < x0 - 20 || m.x > x1 + 20 || m.y < y0 - 20 || m.y > y1 + 20) continue;
      const f = Math.floor((now / 250 + m.phase) % frames.length);
      ctx.drawImage(frames[f], Math.round(m.x - half + 0.5), Math.round(m.y - half + 0.5));
    }
  }

  /** Water wheels turn; at animal sawmills with oxen, an ox walks the gin ring pulling the sweep. */
  private drawMillWorks(ctx: CanvasRenderingContext2D, now: number, x0: number, y0: number, x1: number, y1: number) {
    const frames = this.props.waterWheel;
    const half = frames[0].width / 2;
    const inView = (x: number, y: number) => x > x0 - 30 && x < x1 + 30 && y > y0 - 30 && y < y1 + 30;
    for (const m of this.wheels) {
      if (!inView(m.x, m.y)) continue;
      const f = Math.floor((now / 180 + m.phase) % frames.length);
      ctx.drawImage(frames[f], Math.round(m.x - half + 0.5), Math.round(m.y - half + 0.5));
    }
    for (const g of this.gins) {
      if (!inView(g.x, g.y) || !this.animalsById.get(g.id)) continue;
      const t = now / 2400 + g.phase;
      const ox = g.x + Math.cos(t) * 6.5, oy = g.y + Math.sin(t) * 2.6;
      ctx.strokeStyle = '#5a3e24'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(g.x + 0.5, g.y - 5); ctx.lineTo(Math.round(ox) + 0.5, Math.round(oy) - 2); ctx.stroke();
      const ox2 = this.props.cows[1][-Math.sin(t) < 0 ? 1 : 0];
      ctx.drawImage(ox2.sprite, Math.round(ox) - ox2.ax, Math.round(oy) - ox2.ay);
    }
  }

  /** Latest herd snapshot ([id, hex, size, state, home, grass, grassCap] each). */
  private herds: Float32Array = new Float32Array(0);
  /** Herd id to highlight, or -1. */
  selectedHerd = -1;
  private herdHits: number[] = [];

  setHerds(snap: Float32Array) { this.herds = snap; }

  /** Where a parked herd is drawn: penned herds inside their corral, others around the hex centre. */
  private herdSpot(home: number, hex: number, state: number): [number, number] {
    if (state === 1) {
      const c = this.view.buildings.find((b) => b.id === home);
      if (c) { const [x, y] = this.buildingAnchor(c); return [x + CORRAL_PEN[0] + CORRAL_PEN[2] / 2, y + CORRAL_PEN[1] + CORRAL_PEN[3] / 2]; }
    }
    const col = hex % this.view.w, row = (hex / this.view.w) | 0;
    return [hexX(col, row) + HEX_W / 2, hexY(row) + HEX_H / 2];
  }

  /** Herds: one cow sprite per COWS_PER_SPRITE head (a full corral of 25 shows 8), wandering a little. */
  private drawHerds(ctx: CanvasRenderingContext2D, now: number, x0: number, y0: number, x1: number, y1: number) {
    const snap = this.herds;
    const hits: number[] = [];
    for (let o = 0; o < snap.length; o += HERD_STRIDE) {
      const [id, hex, size, state, home] = [snap[o], snap[o + 1], snap[o + 2], snap[o + 3], snap[o + 4]];
      if (state === 2 || state === 3 || size <= 0) continue; // driven herds are movers; working ones are at the gin
      const [cx, cy] = this.herdSpot(home, hex, state);
      if (cx < x0 - 30 || cx > x1 + 30 || cy < y0 - 30 || cy > y1 + 30) continue;
      hits.push(cx, cy, id);
      const sprites = Math.min(8, Math.ceil(size / COWS_PER_SPRITE));
      const spreadX = state === 1 ? CORRAL_PEN[2] - 4 : 20, spreadY = state === 1 ? CORRAL_PEN[3] - 1 : 12;
      for (let k = 0; k < sprites; k++) {
        const phase = hash2(id, k, 41) * 6.28, speed = 0.00025 + hash2(id, k, 42) * 0.0002;
        const bx = cx + (hash2(id, k, 43) - 0.5) * spreadX, by = cy + (hash2(id, k, 44) - 0.5) * spreadY;
        const t = now * speed + phase;
        const x = Math.round(bx + Math.sin(t) * (state === 1 ? 1.5 : 3)), y = Math.round(by + Math.sin(t * 0.7) * 1);
        const prop = this.props.cows[(id + k) % this.props.cows.length][Math.cos(t) < 0 ? 1 : 0];
        ctx.globalAlpha = RENDER_TUNABLES.shadowAlpha;
        ctx.drawImage(prop.shadow, x - prop.ax + prop.sx, y - prop.ay + prop.sy);
        ctx.globalAlpha = 1;
        ctx.drawImage(prop.sprite, x - prop.ax, y - prop.ay);
      }
      if (id === this.selectedHerd) {
        ctx.strokeStyle = '#ffd75e'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.ellipse(cx, cy + 2, spreadX / 2 + 5, spreadY / 2 + 4, 0, 0, Math.PI * 2); ctx.stroke();
      }
    }
    this.herdHits = hits;
  }

  /** The herd drawn nearest a world point (within `radius`), or -1. */
  herdAt(wx: number, wy: number, radius: number): number {
    let best = -1, bd = radius * radius;
    for (let k = 0; k < this.herdHits.length; k += 3) {
      const dx = this.herdHits[k] - wx, dy = this.herdHits[k + 1] - wy;
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = this.herdHits[k + 2]; }
    }
    return best;
  }

  private drawMovers(ctx: CanvasRenderingContext2D, f: MoverFrame, now: number, zoom: number) {
    const { w } = this.view;
    const centre = (i: number): [number, number] => {
      const col = i % w, row = (i / w) | 0;
      return [hexX(col, row) + HEX_W / 2, hexY(row) + HEX_H / 2 + 3];
    };
    const elapsed = (now - f.receivedAt) / 1000;
    // Far out, draw movers bigger than life so they stay visible.
    const boost = RENDER_TUNABLES.moverBoost && zoom < 1 ? Math.min(3, 1 / zoom) : 1;
    const hits: number[] = [];
    const list: { x: number; y: number; k: number; left: boolean; moving: boolean }[] = [];
    for (let k = 0; k < f.data.length; k += MOVER_STRIDE) {
      const from = f.data[k + 1], to = f.data[k + 2];
      // Extrapolate between sim snapshots so motion looks smooth at 60 fps.
      const p = Math.min(1, f.data[k + 3] + f.data[k + 4] * elapsed);
      const [ax, ay] = centre(from), [bx, by] = centre(to);
      list.push({ x: ax + (bx - ax) * p, y: ay + (by - ay) * p, k, left: bx < ax, moving: from !== to });
    }
    // Units sharing a hex stand in a small formation instead of on top of each other.
    const crowd = new Map<number, number>();
    for (const it of list) {
      const key = MOVER_KEYS[f.data[it.k + MS.TYPE]];
      if (key !== 'soldier' && key !== 'archer') continue;
      const hex = f.data[it.k + MS.AT];
      const n = crowd.get(hex) ?? 0;
      crowd.set(hex, n + 1);
      const [ox, oy] = FORMATION[n % FORMATION.length];
      it.x += ox; it.y += oy;
    }
    list.sort((a, b) => a.y - b.y);
    const fighters: Parameters<MapRenderer['drawBattle']>[2] = [];
    for (const it of list) {
      const key = MOVER_KEYS[f.data[it.k + MS.TYPE]];
      if (key !== 'soldier' && key !== 'archer') continue;
      const faction = f.data[it.k + MS.FACTION];
      fighters.push({ x: it.x, y: it.y, race: this.view.raceOfFaction(faction), faction, archer: key === 'archer', id: f.data[it.k + MS.ID] });
    }
    for (const { x, y, k, left, moving } of list) {
      const key = MOVER_KEYS[f.data[k + MS.TYPE]];
      const id = f.data[k + MS.ID];
      hits.push(x, y - 4 * boost, id);
      if (id === this.selectedMover) {
        ctx.strokeStyle = '#ffd75e';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(x, y, 9 * boost, 4 * boost, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (key === 'herd') {
        // A rancher walking a herd: cows (density sprites) trailing behind the rancher.
        const head = f.data[k + MS.CARGO + CARGO_KEYS.indexOf('livestock')];
        const cows = Math.min(8, Math.ceil(head / COWS_PER_SPRITE));
        const dir = left ? 1 : -1;
        for (let c = 0; c < cows; c++) {
          const cp = this.props.cows[(id + c) % this.props.cows.length][left ? 1 : 0];
          const cx2 = x + dir * (6 + (c % 3) * 6) * boost, cy2 = y + ((c / 3) | 0) * 3 * boost - 2 * boost;
          ctx.drawImage(cp.sprite, Math.round(cx2 - cp.ax * boost), Math.round(cy2 - cp.ay * boost), cp.sprite.width * boost, cp.sprite.height * boost);
        }
        const folk = this.props.folk[this.view.raceOfFaction(f.data[k + MS.FACTION])].people;
        const r = folk[id % folk.length][moving ? (Math.floor(now / 200) + id) & 1 : 0][left ? 1 : 0];
        ctx.drawImage(r.sprite, Math.round(x - r.ax * boost), Math.round(y - r.ay * boost), r.sprite.width * boost, r.sprite.height * boost);
        continue;
      }
      if (key === 'soldier' || key === 'archer') {
        const race = this.view.raceOfFaction(f.data[k + MS.FACTION]);
        // Walking units alternate two poses (~3 steps a second); standing ones hold the first.
        const step = moving ? (Math.floor(now / 160) + id) & 1 : 0;
        const prop = this.props.units[race][key === 'archer' ? 1 : 0][step][left ? 1 : 0];
        this.drawProp(ctx, prop, x, y, boost);
        const hp = f.data[k + MS.HEALTH] / f.data[k + MS.MAX_HEALTH];
        if (hp < 0.999) {
          const bw = 8 * boost, bx = Math.round(x - bw / 2), by = Math.round(y - (prop.ay + 3) * boost);
          ctx.fillStyle = '#1a1010'; ctx.fillRect(bx, by, bw, 2);
          ctx.fillStyle = hp > 0.5 ? '#6ad04a' : hp > 0.25 ? '#e8c040' : '#e05a3a'; ctx.fillRect(bx, by, Math.max(1, Math.round(bw * hp)), 2);
        }
        continue;
      }
      if (key === 'trader') {
        this.drawCaravan(ctx, f, k, x, y, left, boost, centre);
        continue;
      }
      if (key === 'cart' || key === 'person') {
        const folk = this.props.folk[this.view.raceOfFaction(f.data[k + MS.FACTION])].people;
        const prop = key === 'person' ? folk[id % folk.length][moving ? (Math.floor(now / 200) + id) & 1 : 0][left ? 1 : 0]
          : this.props.raceCarts[this.view.raceOfFaction(f.data[k + MS.FACTION])][id % 4][left ? 1 : 0];
        const sw = prop.sprite.width * boost, sh = prop.sprite.height * boost;
        const dx = Math.round(x - prop.ax * boost), dy = Math.round(y - prop.ay * boost);
        ctx.globalAlpha = RENDER_TUNABLES.shadowAlpha;
        ctx.drawImage(prop.shadow, dx + prop.sx * boost, dy + prop.sy * boost, prop.shadow.width * boost, prop.shadow.height * boost);
        ctx.globalAlpha = 1;
        ctx.drawImage(prop.sprite, dx, dy, sw, sh);
      } else if (key === 'ship' || key === 'riverBoat') {
        const kinds = this.props.boats[key];
        const wakeFrame = moving ? (Math.floor(now / 220) + id) & 1 : 0;
        const prop = kinds[id % kinds.length][wakeFrame][left ? 1 : 0];
        // Boats bob gently; the shadow is left out (it would fall on the water as a dark blot).
        const bobY = Math.round(Math.sin(now / 420 + id) * 0.6);
        ctx.drawImage(prop.sprite, Math.round(x - prop.ax * boost), Math.round(y - prop.ay * boost + bobY), prop.sprite.width * boost, prop.sprite.height * boost);
      } else {
        const sprites = key === 'logRaft' ? this.props.raft : this.atlas.movers[key];
        if (!sprites) continue;
        const img = left ? sprites[1] : sprites[0];
        const dw = img.width * boost, dh = img.height * boost;
        ctx.drawImage(img, Math.round(x - dw / 2), Math.round(y - dh / 2 - 3), dw, dh);
      }
    }
    if (zoom >= 0.6 && fighters.length <= 400) this.drawBattle(ctx, now, fighters);
    this.moverHits = hits;
  }

  private drawProp(ctx: CanvasRenderingContext2D, prop: Prop, x: number, y: number, boost: number) {
    const dx = Math.round(x - prop.ax * boost), dy = Math.round(y - prop.ay * boost);
    ctx.globalAlpha = RENDER_TUNABLES.shadowAlpha;
    ctx.drawImage(prop.shadow, dx + prop.sx * boost, dy + prop.sy * boost, prop.shadow.width * boost, prop.shadow.height * boost);
    ctx.globalAlpha = 1;
    ctx.drawImage(prop.sprite, dx, dy, prop.sprite.width * boost, prop.sprite.height * boost);
  }

  /**
   * A caravan in crowding levels: up to CARAVAN_PER_HEX trader sprites per hex, and a longer
   * caravan strings out over the hexes behind it (the path it just walked). Beyond
   * CARAVAN_PER_HEX × 3 traders, each sprite stands for several.
   */
  private drawCaravan(ctx: CanvasRenderingContext2D, f: MoverFrame, k: number, x: number, y: number, left: boolean, boost: number,
    centre: (i: number) => [number, number]) {
    const members = Math.max(1, f.data[k + MS.MEMBERS]);
    const id = f.data[k + MS.ID];
    const traders = this.props.folk[this.view.raceOfFaction(f.data[k + MS.FACTION])].traders;
    const step = f.data[k + 1] !== f.data[k + 2] ? (Math.floor(performance.now() / 200) + id) & 1 : 0;
    const maxSprites = CARAVAN_PER_HEX * 3;
    const sprites = Math.min(members, maxSprites);
    // The trail: head position, then the hex being left, then one and two hexes back.
    const pts: [number, number][] = [[x, y], centre(f.data[k + MS.AT]), centre(f.data[k + MS.BACK1]), centre(f.data[k + MS.BACK2])];
    const along = (dist: number): [number, number] | null => {
      for (let s2 = 0; s2 < pts.length - 1; s2++) {
        const [ax, ay] = pts[s2], [bx, by] = pts[s2 + 1];
        const len = Math.hypot(bx - ax, by - ay);
        if (len >= dist && len > 0) return [ax + ((bx - ax) * dist) / len, ay + ((by - ay) * dist) / len];
        dist -= len;
      }
      return null;
    };
    const spots: [number, number][] = [];
    for (let g = 0; g * CARAVAN_PER_HEX < sprites; g++) {
      // Group g stands one hex further back; a caravan that isn't moving bunches up in one hex.
      const at = g === 0 ? pts[0] : along(g * HEX_W * 0.75);
      const n = Math.min(CARAVAN_PER_HEX, sprites - g * CARAVAN_PER_HEX);
      for (let j = 0; j < n; j++) {
        if (at) spots.push([at[0] + (j - (n - 1) / 2) * 4 * boost, at[1] + (j % 2) * 2 * boost]);
        else { const [ox, oy] = FORMATION[(g * CARAVAN_PER_HEX + j) % FORMATION.length]; spots.push([x + ox * boost, y + oy * boost]); }
      }
    }
    spots.sort((a, b) => a[1] - b[1]);
    spots.forEach(([sx, sy], j) => {
      const prop = traders[(id + j) % traders.length][step][left ? 1 : 0];
      this.drawProp(ctx, prop, sx, sy, boost);
    });
    if (members > 1) {
      // A small count badge over the head of the caravan.
      ctx.font = `${Math.round(7 * boost)}px monospace`;
      ctx.fillStyle = 'rgba(10,14,20,0.75)';
      const label = String(members);
      const tw = ctx.measureText(label).width + 3;
      ctx.fillRect(Math.round(x - tw / 2), Math.round(y - 17 * boost), tw, 8 * boost);
      ctx.fillStyle = '#ffd75e';
      ctx.fillText(label, Math.round(x - tw / 2 + 1.5), Math.round(y - 11 * boost));
    }
  }

  /** A banner in the faction's colour at each settlement that still stands. */
  /**
   * Chimney smoke: four puffs per chimney rising and drifting downwind, growing and fading;
   * forges flicker. Only chimneys on screen are drawn, and only when zoomed in.
   */
  private drawSmoke(ctx: CanvasRenderingContext2D, now: number, x0: number, y0: number, x1: number, y1: number) {
    const t = now / 1000;
    for (const f of this.forges) {
      if (f.x < x0 - 4 || f.x > x1 + 4 || f.y < y0 - 4 || f.y > y1 + 4) continue;
      const flick = 0.35 + 0.35 * Math.sin(t * 9 + f.phase) * Math.sin(t * 4.3 + f.phase * 2);
      ctx.globalAlpha = Math.max(0.05, flick);
      ctx.fillStyle = '#ffb040'; ctx.fillRect(f.x - 1, f.y - 1, 3, 2);
      ctx.fillStyle = '#fff0a0'; ctx.fillRect(f.x, f.y - 1, 1, 1);
    }
    for (const c of this.chimneys) {
      if (c.x < x0 - 12 || c.x > x1 + 4 || c.y < y0 || c.y > y1 + 20) continue;
      for (let i = 0; i < 4; i++) {
        const age = (t * 0.45 + c.phase + i / 4) % 1;
        const px = c.x + age * 5 + Math.sin(age * 6 + c.phase * 6) * 0.8, py = c.y - age * 11;
        const size = age < 0.35 ? 1 : 2;
        ctx.globalAlpha = 0.75 * (1 - age);
        ctx.fillStyle = age < 0.2 ? '#9a948c' : '#c8c4bc';
        ctx.fillRect(Math.round(px), Math.round(py), size, size);
      }
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Sun glints on open water: each visible water hex flashes a short highlight now and then
   * (deterministic from the hex and the half-second, so nothing is stored).
   */
  private drawGlints(ctx: CanvasRenderingContext2D, now: number, x0: number, y0: number, x1: number, y1: number) {
    const { r0, r1, c0, c1 } = hexRangeFor(x0, y0, x1 - x0, y1 - y0, this.view, 0);
    const slot = Math.floor(now / 450), w = this.view.w, ter = this.view.terrain;
    ctx.fillStyle = '#f2fbff';
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const i = row * w + col, t = ter[i];
      if (t !== T.OCEAN && t !== T.LAKE && t !== T.RIVER) continue;
      const h = hash2(i, slot, 61);
      if (h > (t === T.RIVER ? 0.07 : 0.045)) continue;
      const gx = hexX(col, row) + 6 + Math.floor(hash2(i, slot, 62) * (HEX_W - 12)), gy = hexY(row) + 6 + Math.floor(hash2(i, slot, 63) * (HEX_H - 12));
      const phase = (now % 450) / 450;
      ctx.globalAlpha = Math.sin(phase * Math.PI) * 0.85;
      ctx.fillRect(gx, gy, h < 0.015 ? 3 : 2, 1);
      if (h < 0.01) ctx.fillRect(gx + 1, gy - 1, 1, 1);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * A few flocks of birds wander over the map: a loose V of 3–6 birds, wings flapping in two
   * poses, with faint shadows on the ground below. Paths are functions of time (nothing stored).
   */
  private drawBirds(ctx: CanvasRenderingContext2D, now: number, x0: number, y0: number, x1: number, y1: number) {
    const worldW = this.view.w * HEX_W, worldH = this.view.h * ROW_H;
    const t = now / 1000;
    const FLOCKS = 7;
    for (let f = 0; f < FLOCKS; f++) {
      // Each flock crosses the world on a slow heading, wrapping round, with a gentle wander.
      const ang = hash2(f, 1, 71) * Math.PI * 2, speed = 9 + hash2(f, 2, 71) * 7;
      const fx = ((hash2(f, 3, 71) * worldW + Math.cos(ang) * speed * t + Math.sin(t * 0.13 + f) * 30) % worldW + worldW) % worldW;
      const fy = ((hash2(f, 4, 71) * worldH + Math.sin(ang) * speed * t + Math.cos(t * 0.11 + f) * 24) % worldH + worldH) % worldH;
      if (fx < x0 - 60 || fx > x1 + 60 || fy < y0 - 60 || fy > y1 + 60) continue;
      const n = 3 + Math.floor(hash2(f, 5, 71) * 4);
      const back = -Math.cos(ang), side = -Math.sin(ang);
      for (let b = 0; b < n; b++) {
        const rank = Math.ceil(b / 2), wing = b % 2 ? 1 : -1;
        const bx = fx + back * rank * 6 + (-side) * wing * rank * 4 + Math.sin(t * 2 + b) * 0.8;
        const by = fy + side * rank * 6 + back * wing * rank * 2 + Math.cos(t * 1.7 + b) * 0.8;
        // Shadow on the ground, offset down-right (the birds fly ~20 px up).
        ctx.globalAlpha = 0.18; ctx.fillStyle = '#000';
        ctx.fillRect(Math.round(bx + 12), Math.round(by + 20), 3, 1);
        ctx.globalAlpha = 1;
        const up = (Math.floor(t * 6 + b * 1.7) & 1) === 0;
        ctx.fillStyle = '#2a2622';
        const X = Math.round(bx), Y = Math.round(by);
        ctx.fillRect(X, Y, 1, 1);
        if (up) { ctx.fillRect(X - 1, Y - 1, 1, 1); ctx.fillRect(X + 1, Y - 1, 1, 1); ctx.fillRect(X - 2, Y - 1, 1, 1); ctx.fillRect(X + 2, Y - 1, 1, 1); }
        else { ctx.fillRect(X - 1, Y, 1, 1); ctx.fillRect(X + 1, Y, 1, 1); ctx.fillRect(X - 2, Y + 1, 1, 1); ctx.fillRect(X + 2, Y + 1, 1, 1); }
      }
    }
  }

  /** Ruins: the rubble sprite, burning hard at first, then smouldering, fading out at the end. */
  private drawRuins(ctx: CanvasRenderingContext2D, now: number, x0: number, y0: number, x1: number, y1: number) {
    const t = now / 1000;
    for (const r of this.ruins) {
      if (r.x < x0 - 30 || r.x > x1 + 30 || r.y < y0 - 10 || r.y > y1 + 40) continue;
      const age = (now - r.born) / MapRenderer.RUIN_MS;
      if (age >= 1) continue;
      const prop = this.props.ruins[r.big ? 1 : 0][r.id % this.props.ruins[0].length];
      ctx.globalAlpha = age > 0.85 ? (1 - age) / 0.15 : 1;
      this.drawProp(ctx, prop, r.x, r.y, 1);
      ctx.globalAlpha = 1;
      // Fire for the first 30% of the ruin's life (fewer flames as it burns down), then smoke.
      const flames = age < 0.12 ? 3 : age < 0.22 ? 2 : age < 0.3 ? 1 : 0;
      for (let n = 0; n < flames; n++) {
        const fx = Math.round(r.x + (n - (flames - 1) / 2) * 4), ph = r.id * 1.3 + n * 2.1;
        const hgt = 3 + Math.round(2.5 * (0.5 + 0.5 * Math.sin(t * 12 + ph)));
        const fy = r.y - 2;
        ctx.fillStyle = '#c83a1a'; ctx.fillRect(fx - 1, fy - hgt, 3, hgt);
        ctx.fillStyle = '#f08a28'; ctx.fillRect(fx - 1, fy - hgt + 1, 3, hgt - 1);
        ctx.fillStyle = '#ffd860'; ctx.fillRect(fx, fy - hgt + 2, 1, Math.max(1, hgt - 2));
      }
      const puffs = age < 0.3 ? 5 : age < 0.7 ? 3 : 1;
      for (let i = 0; i < puffs; i++) {
        const a2 = (t * 0.5 + i / puffs + r.id * 0.17) % 1;
        ctx.globalAlpha = (age < 0.3 ? 0.7 : 0.4) * (1 - a2) * (age > 0.85 ? (1 - age) / 0.15 : 1);
        ctx.fillStyle = age < 0.3 ? '#3a3430' : '#6a6460';
        const sz = a2 < 0.4 ? 2 : 3;
        ctx.fillRect(Math.round(r.x + a2 * 8 + Math.sin(a2 * 7 + r.id) * 1.2), Math.round(r.y - 6 - a2 * 20), sz, sz);
      }
      ctx.globalAlpha = 1;
    }
  }

  /**
   * Damaged buildings burn: one to three flickering flames over the roof (more as health falls)
   * under a column of dark smoke.
   */
  private drawFires(ctx: CanvasRenderingContext2D, now: number, x0: number, y0: number, x1: number, y1: number) {
    const t = now / 1000;
    for (const d of this.damaged) {
      if (d.x < x0 - 30 || d.x > x1 + 30 || d.y < y0 - 10 || d.y > y1 + 50) continue;
      const flames = d.frac < 0.3 ? 3 : d.frac < 0.55 ? 2 : 1;
      const roofY = d.y - d.h * 0.7;
      for (let n = 0; n < flames; n++) {
        const fx = Math.round(d.x + (n - (flames - 1) / 2) * Math.max(4, d.w / 4));
        const ph = d.id * 1.7 + n * 2.3;
        const hgt = 3 + Math.round(2 * (0.5 + 0.5 * Math.sin(t * 11 + ph)) + (Math.sin(t * 23 + ph * 3) > 0.6 ? 1 : 0));
        const fy = Math.round(roofY + (n % 2) * 2);
        ctx.fillStyle = '#c83a1a'; ctx.fillRect(fx - 1, fy - hgt, 3, hgt);
        ctx.fillStyle = '#f08a28'; ctx.fillRect(fx - 1, fy - hgt + 1, 3, hgt - 1);
        ctx.fillStyle = '#ffd860'; ctx.fillRect(fx, fy - hgt + 2, 1, Math.max(1, hgt - 2));
        if (Math.sin(t * 17 + ph) > 0.3) { ctx.fillStyle = '#ffb040'; ctx.fillRect(fx + (Math.sin(t * 5 + ph) > 0 ? 1 : -1), fy - hgt - 1, 1, 1); }
        // Smoke column.
        for (let i = 0; i < 5; i++) {
          const age = (t * 0.6 + i / 5 + ph * 0.13) % 1;
          ctx.globalAlpha = 0.7 * (1 - age);
          ctx.fillStyle = age < 0.3 ? '#3a3430' : '#5a5450';
          const sz = age < 0.4 ? 2 : 3;
          ctx.fillRect(Math.round(fx + age * 7 + Math.sin(age * 7 + ph) * 1.2), Math.round(fy - hgt - 2 - age * 18), sz, sz);
        }
        ctx.globalAlpha = 1;
      }
    }
  }

  /**
   * Battle effects, from positions alone: archers loose arrows in an arc at the nearest enemy in
   * range; soldiers touching an enemy flash a blade swing. Purely visual (the sim does the damage).
   */
  private drawBattle(ctx: CanvasRenderingContext2D, now: number, units: { x: number; y: number; race: keyof typeof RACES; faction: number; archer: boolean; id: number }[]) {
    if (units.length < 2) return;
    for (const u of units) {
      const reach = u.archer ? RACES[u.race].archerRange * HEX_W * 1.05 : 15;
      let best: typeof u | null = null, bd = reach * reach;
      for (const v of units) {
        if (v.faction === u.faction || !racesHostile(u.race, v.race)) continue;
        const d = (v.x - u.x) ** 2 + (v.y - u.y) ** 2;
        if (d < bd) { bd = d; best = v; }
      }
      if (!best) continue;
      if (u.archer) {
        const tt = (now / 650 + u.id * 0.37) % 1;
        if (tt > 0.92) continue;
        const sx = u.x, sy = u.y - 7, ex = best.x, ey = best.y - 5;
        const dist = Math.sqrt(bd), arc = dist * 0.28;
        const at = (q: number): [number, number] => [sx + (ex - sx) * q, sy + (ey - sy) * q - Math.sin(Math.PI * q) * arc];
        const [ax, ay] = at(tt), [bx, by] = at(Math.min(1, tt + 0.06));
        const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
        ctx.fillStyle = '#4a3420';
        for (let k = 0; k < 3; k++) ctx.fillRect(Math.round(ax - (dx / len) * k), Math.round(ay - (dy / len) * k), 1, 1);
        ctx.fillStyle = '#dfe4ea'; ctx.fillRect(Math.round(ax + dx / len), Math.round(ay + dy / len), 1, 1);
      } else if ((Math.floor(now / 140) + u.id) % 4 === 0) {
        const mx = Math.round((u.x + best.x) / 2), my = Math.round((u.y + best.y) / 2) - 6;
        ctx.fillStyle = '#f4f0e0';
        ctx.fillRect(mx - 2, my, 1, 1); ctx.fillRect(mx - 1, my - 1, 1, 1); ctx.fillRect(mx, my - 1, 2, 1); ctx.fillRect(mx + 2, my, 1, 1);
        ctx.fillStyle = '#ffd860'; ctx.fillRect(mx, my + 1, 1, 1);
      }
    }
  }

  private drawBanners(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
    const standing = new Set(this.view.buildings.map((b) => b.settlement));
    const w = this.view.w;
    for (const st of this.view.settlements) {
      if (!standing.has(st.id)) continue;
      const col = st.center % w, row = (st.center / w) | 0;
      const x = hexX(col, row) + HEX_W / 2 + 10, y = hexY(row) + HEX_H / 2 - 2;
      if (x < x0 - 20 || x > x1 + 20 || y < y0 - 20 || y > y1 + 30) continue;
      const frames = this.props.banners[this.view.raceOfFaction(st.faction)];
      this.drawProp(ctx, frames[(Math.floor(performance.now() / 300) + st.id) & 1], x, y, 1);
    }
  }

  /** Nearest mover drawn within `radius` world px of a point, or -1. */
  moverAt(wx: number, wy: number, radius: number): number {
    let best = -1, bd = radius * radius;
    for (let k = 0; k < this.moverHits.length; k += 3) {
      const dx = this.moverHits[k] - wx, dy = this.moverHits[k + 1] - wy;
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = this.moverHits[k + 2]; }
    }
    return best;
  }
}
