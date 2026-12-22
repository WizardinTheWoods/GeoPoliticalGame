import { generateWorld } from './mapgen';
import { LandType, MOVER_KEYS, MOVER_TYPES, Mover, TASK_CODES, type MoverType } from './movers';
import { PathFinder } from './path';
import type { Command, CommandResult } from './protocol';
import { applyCreative } from './commands';
import { ECON_PERIOD_TICKS, Economy } from './economy';
import { Military } from './military';
import { Caravans } from './caravans';
import { PLAYER_FACTION } from './factions';
import { SIM_TUNABLES } from './tunables';
import type { MapGenOptions } from './mapgen';
import { CARGO_KEYS, START_STOCK, type Stockpile } from './resources';
import { stream, type Rng } from './rng';
import { BUILT_USES, LAND_USE } from './settlements';
import { opposite } from './hex';
import { B, T, isFresh } from './terrain';
import { labelComponents, type Components, type World } from './world';

/** Default sim tick length. Everything in the sim happens on tick boundaries. */
export const DEFAULT_TICK_MS = 10;
export const CANAL_COST: Partial<Stockpile> = { wood: 5, grain: 15 };
const NC = CARGO_KEYS.length;
/** Layout of one mover in the snapshot sent to the renderer (Float32Array, MOVER_STRIDE floats each). */
export const MS = {
  TYPE: 0, AT: 1, NEXT: 2, PROGRESS: 3, SPEED: 4, USED: 5, CAPACITY: 6, HEALTH: 7, MAX_HEALTH: 8, CREW: 9,
  CARGO: 10, DEST: 10 + NC, ID: 11 + NC, TASK: 12 + NC, MEMBERS: 13 + NC, FACTION: 14 + NC, EQUIP: 15 + NC,
  /** The hexes one and two steps back along the path (caravans string out over them). */
  BACK1: 16 + NC, BACK2: 17 + NC,
} as const;
export const MOVER_STRIDE = 18 + NC;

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
  dt: number;
  /** One stockpile per faction (index = faction id). */
  readonly stocks: Stockpile[];
  /** The player's stockpile. */
  get stock(): Stockpile { return this.stocks[PLAYER_FACTION]; }
  tick = 0;
  private nextMoverId = 0;
  readonly economy: Economy;
  readonly military: Military;
  readonly caravans: Caravans;
  /** Set when a system (not a command) changed the building list; the host resends it. */
  listsDirty = false;
  /** Bumped by every successful command; caches keyed on world contents compare against it. */
  worldVersion = 0;
  /** Hexes changed by systems (felled or regrown trees) since the host last drained them. */
  private dirty = new Set<number>();
  /** Bumped whenever hexes change, so cached reachability is rebuilt. */
  private mapVersion = 0;
  private reach = new Map<MoverType, { version: number; comps: Components }>();
  /** Dig order of each canal hex, so a new canal extends the most recent adjacent one. */
  private canalSeq = new Map<number, number>();

  constructor(readonly seed: number, w: number, h: number, public tickMs = DEFAULT_TICK_MS, gen: MapGenOptions = {}) {
    this.dt = tickMs / 1000;
    this.world = generateWorld(seed, w, h, gen);
    this.stocks = this.world.factions.map(() => ({ ...START_STOCK }));
    this.rng = stream(seed, 'sim');
    this.paths = new PathFinder(this.world);
    this.economy = new Economy(this);
    this.military = new Military(this);
    this.caravans = new Caravans(this);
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

  setTickMs(ms: number) {
    this.tickMs = Math.max(1, Math.min(1000, Math.round(ms)));
    this.dt = this.tickMs / 1000;
  }

  /** Call after any change that affects where or how cheaply movers can travel. */
  invalidateMap() { this.mapVersion++; }

  spawnMover(type: MoverType, at: number): Mover { return this.spawn(type, at); }

  removeMovers(list: Mover[]) {
    const gone = new Set(list);
    for (let k = this.movers.length - 1; k >= 0; k--) if (gone.has(this.movers[k])) this.movers.splice(k, 1);
  }

  /** A* path for a mover type between two hexes (respecting its terrain, costs and edge rules). */
  landPath(type: MoverType, from: number, to: number): number[] | null {
    if (from === to) return [from];
    return this.paths.find(from, to, (i) => type.canEnter(this.world, i), (i) => type.enterCost(this.world, i),
      (i, d, j) => type.canStep(this.world, i, d, j), type.minCost);
  }

  markDirty(i: number) { this.dirty.add(i); }

  /** Faction of a building (its settlement's), or the player's for unattached buildings. */
  factionOf(b: { settlement: number }): number {
    return b.settlement >= 0 ? this.world.settlements[b.settlement].faction : PLAYER_FACTION;
  }

  /**
   * Remove buildings (demolished or destroyed). Clears the land use of hexes left empty and
   * unhomes herds whose corral is gone. Returns the hexes that changed.
   */
  removeBuildings(ids: ReadonlySet<number>): number[] {
    const w = this.world;
    const hexes = new Set(w.buildings.filter((b) => ids.has(b.id)).map((b) => b.hex));
    if (!hexes.size) return [];
    w.buildings = w.buildings.filter((b) => !ids.has(b.id));
    for (const i of hexes) if (!w.buildings.some((b) => b.hex === i)) { w.landUse[i] = LAND_USE.NONE; this.markDirty(i); }
    const alive = new Set(w.buildings.map((b) => b.id));
    for (const h of w.herds) if (h.home >= 0 && !alive.has(h.home)) { h.home = -1; if (h.state === 'penned' || h.state === 'working') h.state = 'grazing'; }
    this.listsDirty = true;
    return [...hexes];
  }

  /** Hexes changed by systems since the last call (the host sends them to the renderer). */
  drainDirty(): number[] {
    if (!this.dirty.size) return [];
    const out = [...this.dirty];
    this.dirty.clear();
    return out;
  }

  private spawn(type: MoverType, at: number): Mover {
    const m = new Mover(this.nextMoverId++, type, at);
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
    // Land traffic starts in settlements: an ox cart per village or town, and a trader per
    // settlement gathering for a caravan.
    const towns = this.world.settlements;
    for (const s of towns) {
      this.caravans.spawnTrader(s);
      if (s.tier >= 1) { const c = this.spawn(MOVER_TYPES.cart, s.center); c.owner = s.id; c.faction = s.faction; }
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
      if (m.moving || m.task || m.type !== MOVER_TYPES.cart && m.type instanceof LandType) continue;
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
    for (const m of this.movers) this.economy.herds.wear(m, m.advance(this.dt));
    this.economy.step();
    this.military.step();
    if (this.tick % ECON_PERIOD_TICKS === 0) this.caravans.step();
  }

  apply(cmd: Command): CommandResult {
    const res = applyCreative(this, cmd);
    if (res.ok) this.worldVersion++;
    return res;
  }

  digCanal(i: number): CommandResult {
    const w = this.world;
    if (i < 0 || i >= w.n) return { ok: false, reason: 'Off the map.' };
    const t = w.terrain[i];
    if (t !== T.FLAT && t !== T.HILLS) return { ok: false, reason: 'Canals can only be dug on flat land or hills.' };
    if (w.biome[i] === B.GLACIER) return { ok: false, reason: 'Canals cannot be dug through glacier ice.' };
    if (BUILT_USES.has(w.landUse[i])) {
      return { ok: false, reason: 'Canals cannot be dug through buildings.' };
    }
    if (!w.hasFreshNeighbor(i)) return { ok: false, reason: 'A canal must connect to fresh water (river, lake or canal).' };
    if (!SIM_TUNABLES.creativeFree) {
      for (const [k, v] of Object.entries(CANAL_COST) as [keyof Stockpile, number][]) {
        if (this.stock[k] < v) return { ok: false, reason: `Not enough ${k} (needs ${v}).` };
      }
      for (const [k, v] of Object.entries(CANAL_COST) as [keyof Stockpile, number][]) this.stock[k] -= v;
    }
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

  /** Every mover packed as MOVER_STRIDE floats (layout in MS). Cargo follows RESOURCES order. */
  moverSnapshot(): Float32Array {
    const out = new Float32Array(this.movers.length * MOVER_STRIDE);
    this.movers.forEach((m, k) => {
      const o = k * MOVER_STRIDE;
      out[o + MS.TYPE] = MOVER_KEYS.indexOf(m.type.key as never);
      out[o + MS.AT] = m.at;
      out[o + MS.NEXT] = m.next;
      out[o + MS.PROGRESS] = m.progress;
      out[o + MS.SPEED] = m.segmentSpeed;
      out[o + MS.USED] = m.cargoUsed;
      out[o + MS.CAPACITY] = m.capacity;
      out[o + MS.HEALTH] = m.health;
      out[o + MS.MAX_HEALTH] = m.type.maxHealth;
      out[o + MS.CREW] = m.type.crew;
      CARGO_KEYS.forEach((r, j) => { out[o + MS.CARGO + j] = m.cargo[r] ?? 0; });
      out[o + MS.ID] = m.id;
      out[o + MS.TASK] = m.task ? TASK_CODES[m.task.kind] : 0;
      out[o + MS.DEST] = m.path.length ? m.path[m.path.length - 1] : m.at;
      out[o + MS.MEMBERS] = m.members;
      out[o + MS.FACTION] = m.faction;
      out[o + MS.EQUIP] = m.equip;
      out[o + MS.BACK1] = m.back(1);
      out[o + MS.BACK2] = m.back(2);
    });
    return out;
  }
}
