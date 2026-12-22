import { generateWorld } from './mapgen';
import { LandType, MOVER_KEYS, MOVER_TYPES, Mover, type MoverType } from './movers';
import { PathFinder } from './path';
import type { Command, CommandResult } from './protocol';
import { RESOURCES, START_STOCK, type Stockpile } from './resources';
import { stream, type Rng } from './rng';
import { LAND_USE } from './settlements';
import { opposite } from './hex';
import { B, T, isFresh } from './terrain';
import { labelComponents, type Components, type World } from './world';

/** Default sim tick length. Everything in the sim happens on tick boundaries. */
export const DEFAULT_TICK_MS = 10;
export const CANAL_COST: Partial<Stockpile> = { wood: 5, food: 15 };
/** Floats per mover in the snapshot sent to the renderer. */
export const MOVER_STRIDE = 7;

/**
 * The whole game state, advanced one fixed tick at a time by step(). Contains no DOM and no
 * wall-clock time: the host decides when to call step(), the sim decides what a tick does.
 * Same seed + same tick length + same commands at the same ticks = same game.
 */
export class Simulation {
  readonly world: World;
  readonly rng: Rng;
  readonly paths: PathFinder;
  readonly movers: Mover[] = [];
  readonly dt: number;
  stock: Stockpile = { ...START_STOCK };
  tick = 0;
  /** Bumped whenever hexes change, so cached reachability is rebuilt. */
  private mapVersion = 0;
  private reach = new Map<MoverType, { version: number; comps: Components }>();
  /** Dig order of each canal hex, so a new canal extends the most recent adjacent one. */
  private canalSeq = new Map<number, number>();

  constructor(readonly seed: number, w: number, h: number, readonly tickMs = DEFAULT_TICK_MS) {
    this.dt = tickMs / 1000;
    this.world = generateWorld(seed, w, h);
    this.rng = stream(seed, 'sim');
    this.paths = new PathFinder(this.world);
    this.spawnDemoMovers();
  }

  /** Connected areas a mover type can travel, cached until the map changes. */
  reachable(type: MoverType): Components {
    const hit = this.reach.get(type);
    if (hit && hit.version === this.mapVersion) return hit.comps;
    const comps = labelComponents(this.world, (i) => type.canEnter(this.world, i), (i, d, j) => type.canStep(this.world, i, d, j));
    this.reach.set(type, { version: this.mapVersion, comps });
    return comps;
  }

  private spawn(type: MoverType, at: number): Mover {
    const m = new Mover(this.movers.length, type, at);
    this.movers.push(m);
    return m;
  }

  /** Demo traffic until settlements exist: cogs at sea, barges on rivers, loaded traders on land. */
  private spawnDemoMovers() {
    const pick = (cells: number[]) => cells[Math.floor(this.rng() * cells.length)];
    const largest = (c: Components) => [...c.cells].sort((a, b) => b.length - a.length);
    const sea = largest(this.reachable(MOVER_TYPES.ship))[0];
    if (sea) for (let k = 0; k < 8; k++) this.spawn(MOVER_TYPES.ship, pick(sea));
    for (const body of largest(this.reachable(MOVER_TYPES.riverBoat)).filter((b) => b.length >= 8).slice(0, 6)) {
      this.spawn(MOVER_TYPES.riverBoat, pick(body));
    }
    // Land traffic starts in settlements: an ox cart per village or town, a trader per settlement.
    const towns = this.world.settlements;
    for (const s of towns) {
      const t = this.spawn(MOVER_TYPES.trader, s.center);
      for (const r of RESOURCES) t.load(r, Math.floor(this.rng() * 15));
      if (s.tier >= 1) {
        const c = this.spawn(MOVER_TYPES.cart, s.center);
        c.load('food', 20 + Math.floor(this.rng() * 40));
        c.load('wood', Math.floor(this.rng() * 20));
      }
    }
    if (towns.length === 0) {
      const land = largest(this.reachable(MOVER_TYPES.trader))[0];
      if (land) for (let k = 0; k < 10; k++) this.spawn(MOVER_TYPES.trader, pick(land));
    }
  }

  /**
   * Routing system (placeholder until real orders and trade exist): land movers head for another
   * reachable settlement; boats pick a random reachable water hex.
   */
  private routeIdle() {
    for (const m of this.movers) {
      if (m.moving) continue;
      const comps = this.reachable(m.type);
      const here = comps.label[m.at];
      const area = comps.cells[here];
      if (!area || area.length < 2) continue;
      const towns = m.type instanceof LandType
        ? this.world.settlements.filter((s) => s.center !== m.at && comps.label[s.center] === here).map((s) => s.center)
        : [];
      for (let tries = 0; tries < 3; tries++) {
        const pool = towns.length ? towns : area;
        const dest = pool[Math.floor(this.rng() * pool.length)];
        if (dest === m.at) continue;
        const path = this.paths.find(m.at, dest, (i) => m.type.canEnter(this.world, i), (i) => m.type.enterCost(this.world, i),
          (i, d, j) => m.type.canStep(this.world, i, d, j), m.type.minCost);
        if (path && path.length > 1) { m.setPath(this.world, path); break; }
      }
    }
  }

  /** One tick. Systems run in a fixed order over plain data; nothing else moves the world. */
  step() {
    this.tick++;
    this.routeIdle();
    for (const m of this.movers) m.advance(this.dt);
  }

  apply(cmd: Command): CommandResult {
    switch (cmd.kind) {
      case 'digCanal': return this.digCanal(cmd.i);
    }
  }

  private digCanal(i: number): CommandResult {
    const w = this.world;
    if (i < 0 || i >= w.n) return { ok: false, reason: 'Off the map.' };
    const t = w.terrain[i];
    if (t !== T.FLAT && t !== T.HILLS) return { ok: false, reason: 'Canals can only be dug on flat land or hills.' };
    if (w.biome[i] === B.GLACIER) return { ok: false, reason: 'Canals cannot be dug through glacier ice.' };
    const use = w.landUse[i];
    if (use === LAND_USE.HOUSING || use === LAND_USE.PLAZA || use === LAND_USE.WINDMILL) {
      return { ok: false, reason: 'Canals cannot be dug through buildings.' };
    }
    if (!w.hasFreshNeighbor(i)) return { ok: false, reason: 'A canal must connect to fresh water (river, lake or canal).' };
    for (const [k, v] of Object.entries(CANAL_COST) as [keyof Stockpile, number][]) {
      if (this.stock[k] < v) return { ok: false, reason: `Not enough ${k} (needs ${v}).` };
    }
    for (const [k, v] of Object.entries(CANAL_COST) as [keyof Stockpile, number][]) this.stock[k] -= v;
    // Link to exactly one parent: the most recently dug adjacent canal, else an adjacent river or lake.
    let parentDir = -1, bestSeq = -1;
    for (let d = 0; d < 6; d++) {
      const j = w.nbr[i * 6 + d];
      if (j < 0 || !isFresh(w.terrain[j])) continue;
      const seq = w.terrain[j] === T.CANAL ? (this.canalSeq.get(j) ?? 0) : -0.5;
      if (seq > bestSeq) { bestSeq = seq; parentDir = d; }
    }
    const parent = w.nbr[i * 6 + parentDir];
    w.canalLinks[i] = 1 << parentDir;
    if (w.terrain[parent] === T.CANAL) w.canalLinks[parent] |= 1 << opposite(parentDir);
    this.canalSeq.set(i, this.canalSeq.size + 1);
    w.ground[i] = t;
    w.terrain[i] = T.CANAL;
    w.forest[i] = 0;
    w.deposit[i] = 0;
    w.landUse[i] = LAND_USE.NONE; // a canal replaces any field it crosses
    const dirty = [i];
    for (let d = 0; d < 6; d++) {
      const j = w.nbr[i * 6 + d];
      if (j >= 0) dirty.push(j);
    }
    for (const j of dirty) w.computeFertility(j);
    this.mapVersion++;
    return { ok: true, dirty };
  }

  /** Per mover: [typeIndex, fromHex, toHex, progress, hexesPerSecond, cargoUsed, cargoCapacity]. */
  moverSnapshot(): Float32Array {
    const out = new Float32Array(this.movers.length * MOVER_STRIDE);
    this.movers.forEach((m, k) => {
      const o = k * MOVER_STRIDE;
      out[o] = MOVER_KEYS.indexOf(m.type.key as never);
      out[o + 1] = m.at;
      out[o + 2] = m.next;
      out[o + 3] = m.progress;
      out[o + 4] = m.segmentSpeed;
      out[o + 5] = m.cargoUsed;
      out[o + 6] = m.type.cargoCapacity;
    });
    return out;
  }
}
