import { BUILDING, BUILDING_TYPES, type Building } from './buildings';
import { hexDistance } from './hex';
import { LandType, MOVER_TYPES, type Mover } from './movers';
import { CARGO_KEYS, RESOURCES, type ResourceKey } from './resources';
import { LAND_USE } from './settlements';
import type { Simulation } from './sim';
import { BIOMES, T } from './terrain';
import { SIM_TUNABLES } from './tunables';

// The economy runs on a CADENCE (every ECON_PERIOD_TICKS ticks, i.e. once per sim-second at
// 10 ms ticks), never every tick, and its cost scales with buildings and movers, not map size.
//
//   1. labour     settlement residents fill industrial jobs (abstract: numbers, no walking)
//   2. people     houses fill up slowly; everyone eats
//   3. farming    wheat fields → grain at the nearest windmill → milled into food by its workers;
//                 vegetable fields make food directly
//   3b. livestock herds breed on pastures (the head count is the livestock resource); butchers
//                 slaughter nearby cattle into food; animal sawmills take draft animals from herds
//   4. timber     woodcutters walk to the forest, fell trees (forest thins, regrows later), carry
//                 logs home; camps ship logs by river raft or ox cart; sawmill workers turn logs
//                 into wood (water sawmills: fast, 90% yield; animal sawmills: slow, 50%, need oxen)
//   5. errands    a few residents visibly walk to another building, go inside, and come home
//   6. rates      production per minute, for the top bar
//
// Movers with a task are handled here when they arrive; the movement system moves everyone.

export const ECON_PERIOD_TICKS = 100;

/** Base rates, per sim-minute (scaled by SIM_TUNABLES.productionScale). */
export const RATES = {
  grainPerWheatField: 6,
  millFoodPerWorker: 4,
  foodPerGreensField: 4,
  /** Calves per cow per sim-minute on a pasture (herds stop growing at MAX_HERD). */
  calvesPerCow: 0.05,
  /** Cattle a butcher worker slaughters per sim-minute, and the food each one gives. */
  butcherPerWorker: 0.5,
  foodPerCow: 12,
  foodPerPerson: 0.1,
  logsPerChop: 10,
  chopSeconds: 6,
  /** Chance per house per sim-second that a new resident moves in (if there is food). */
  moveInChance: 0.004,
};

interface Visit { personHome: number; target: number; until: number }

export interface EconStats {
  population: number;
  employed: number;
  /** Net change per sim-minute, per resource. */
  rates: Record<ResourceKey, number>;
}

export class Economy {
  private visits: Visit[] = [];
  /** Hexes where trees were felled: when each next regrows one step, and how dense it was. */
  private regrow = new Map<number, { at: number; max: number }>();
  private fieldCache: { version: number; greens: number[]; pastures: number[]; wheat: number[] } | null = null;
  private byId = new Map<number, Building>();
  private byIdRef: Building[] | null = null;
  private byIdLen = -1;
  private produced: Record<ResourceKey, number> = { wood: 0, gold: 0, copper: 0, iron: 0, food: 0, livestock: 0 };
  stats: EconStats = { population: 0, employed: 0, rates: { wood: 0, gold: 0, copper: 0, iron: 0, food: 0, livestock: 0 } };

  constructor(private readonly sim: Simulation) {}

  building(id: number): Building | undefined {
    const list = this.sim.world.buildings;
    if (list !== this.byIdRef || list.length !== this.byIdLen) {
      this.byId = new Map(list.map((b) => [b.id, b]));
      this.byIdRef = list;
      this.byIdLen = list.length;
    }
    return this.byId.get(id);
  }

  /** Called every tick; does work only every ECON_PERIOD_TICKS. */
  step() {
    const sim = this.sim;
    this.handleArrivals();
    if (sim.tick % ECON_PERIOD_TICKS !== 0) return;
    const dtMin = (ECON_PERIOD_TICKS * sim.dt) / 60; // sim-minutes per economy step
    const scale = SIM_TUNABLES.productionScale;
    this.produced = { wood: 0, gold: 0, copper: 0, iron: 0, food: 0, livestock: 0 };
    const herd0 = this.herdTotal();
    this.labour();
    this.people(dtMin);
    this.farming(dtMin * scale);
    this.timber(dtMin * scale);
    this.livestock(dtMin * scale);
    this.errands();
    this.regrowth();
    // Livestock is the head count on the map (plus draft animals working in buildings).
    sim.stock.livestock = this.herdTotal();
    this.produced.livestock = sim.stock.livestock - herd0;
    // Rates: smooth over about half a minute.
    const k = Math.min(1, dtMin * 2);
    for (const r of RESOURCES) {
      this.stats.rates[r] += ((this.produced[r] / dtMin) - this.stats.rates[r]) * k;
    }
  }

  // ---- 1. Labour ------------------------------------------------------------------
  private labour() {
    const w = this.sim.world;
    const pools = new Map<number, number>();
    let population = 0, employed = 0;
    for (const b of w.buildings) {
      if (BUILDING_TYPES[b.kind].residents === 0) continue;
      population += b.residents;
      pools.set(b.settlement, (pools.get(b.settlement) ?? 0) + b.residents);
    }
    // Half of residents can work. Mills first (food), then woodcutters, then sawmills.
    const order = { mill: 0, butcher: 1, woodcutter: 2, sawmill: 3, none: 9 } as const;
    const jobs = w.buildings.filter((b) => BUILDING_TYPES[b.kind].jobs > 0)
      .sort((a, b) => order[BUILDING_TYPES[a.kind].industry] - order[BUILDING_TYPES[b.kind].industry] || a.id - b.id);
    const left = new Map<number, number>();
    for (const [s, p] of pools) left.set(s, Math.floor(p * 0.5));
    for (const b of jobs) {
      const avail = b.settlement >= 0 ? (left.get(b.settlement) ?? 0) : 0;
      b.workers = Math.min(BUILDING_TYPES[b.kind].jobs, avail);
      left.set(b.settlement, avail - b.workers);
      employed += b.workers;
    }
    this.stats.population = population;
    this.stats.employed = employed;
  }

  // ---- 2. People ------------------------------------------------------------------
  private people(dtMin: number) {
    const sim = this.sim;
    const eat = this.stats.population * RATES.foodPerPerson * dtMin;
    sim.stock.food = Math.max(0, sim.stock.food - eat);
    this.produced.food -= eat;
    if (sim.stock.food <= 0) return; // nobody moves in while there is no food
    for (const b of sim.world.buildings) {
      const cap = BUILDING_TYPES[b.kind].residents;
      if (b.residents < cap && b.settlement >= 0 && sim.rng() < RATES.moveInChance * (cap - b.residents)) {
        b.residents++;
        b.inside++;
      }
    }
  }

  // ---- 3. Farming -----------------------------------------------------------------
  private fields() {
    const w = this.sim.world;
    if (this.fieldCache && this.fieldCache.version === this.sim.worldVersion) return this.fieldCache;
    const greens: number[] = [], pastures: number[] = [], wheat: number[] = [];
    // Rebuilt only when the world changes (a command), not per step.
    for (let i = 0; i < w.n; i++) {
      const u = w.landUse[i];
      if (u === LAND_USE.GREENS) greens.push(i);
      else if (u === LAND_USE.WHEAT) wheat.push(i);
      if (w.cattle[i] > 0) pastures.push(i);
    }
    this.fieldCache = { version: this.sim.worldVersion, greens, pastures, wheat };
    return this.fieldCache;
  }

  private farming(dt: number) {
    const sim = this.sim, w = sim.world;
    const f = this.fields();
    const mills = w.buildings.filter((b) => b.kind === BUILDING.WINDMILL);
    // Each wheat field sends grain to the nearest windmill within 4 hexes.
    for (const i of f.wheat) {
      let best: Building | null = null, bd = 5;
      for (const m of mills) {
        const d = hexDistance(w.col(m.hex), w.row(m.hex), w.col(i), w.row(i));
        if (d < bd) { bd = d; best = m; }
      }
      if (best) best.store.grain = Math.min(BUILDING_TYPES[best.kind].storeCap, (best.store.grain ?? 0) + RATES.grainPerWheatField * dt);
    }
    for (const m of mills) {
      const milled = Math.min(m.store.grain ?? 0, m.workers * RATES.millFoodPerWorker * dt);
      m.store.grain = (m.store.grain ?? 0) - milled;
      this.gain('food', milled);
    }
    this.gain('food', f.greens.length * RATES.foodPerGreensField * dt);
  }

  private herdTotal(): number {
    let n = 0;
    for (const i of this.fields().pastures) n += this.sim.world.cattle[i];
    for (const b of this.sim.world.buildings) n += b.store.animals ?? 0;
    return n;
  }

  /** Take one cow from the pasture nearest `hex` (within `radius`). Returns false if there are none. */
  private takeCow(hex: number, radius: number): boolean {
    const w = this.sim.world;
    let best = -1, bd = radius + 1;
    for (const i of this.fields().pastures) {
      if (w.cattle[i] === 0) continue;
      const d = hexDistance(w.col(i), w.row(i), w.col(hex), w.row(hex));
      if (d < bd || (d === bd && best >= 0 && i < best)) { bd = d; best = i; }
    }
    if (best < 0) return false;
    w.cattle[best]--;
    this.sim.markDirty(best);
    return true;
  }

  // ---- Livestock: herds breed on pastures; butchers turn cattle into food ---------
  private livestock(dt: number) {
    const sim = this.sim, w = sim.world;
    for (const i of this.fields().pastures) {
      const c = w.cattle[i];
      if (c < 2 || c >= MAX_HERD) continue;
      // Expected calves this step; the fraction becomes a chance, so small herds still grow.
      const expect = c * RATES.calvesPerCow * dt;
      const born = Math.floor(expect) + (sim.rng() < expect % 1 ? 1 : 0);
      if (born > 0) { w.cattle[i] = Math.min(MAX_HERD, c + born); sim.markDirty(i); }
    }
    for (const b of w.buildings) {
      if (BUILDING_TYPES[b.kind].industry !== 'butcher' || b.workers === 0) continue;
      // Carcasses in progress are tracked as a fraction in the store.
      let due = (b.store.progress ?? 0) + b.workers * RATES.butcherPerWorker * dt;
      while (due >= 1 && this.takeCow(b.hex, 5)) { due -= 1; this.gain('food', RATES.foodPerCow); }
      b.store.progress = Math.min(due, 1); // a carcass part-way done (0..1)
    }
  }

  private gain(r: ResourceKey, v: number) {
    this.sim.stock[r] += v;
    this.produced[r] += v;
  }

  // ---- 4. Timber ------------------------------------------------------------------
  private timber(dt: number) {
    const sim = this.sim, w = sim.world;
    for (const b of w.buildings) {
      const ind = BUILDING_TYPES[b.kind].industry;
      if (ind === 'sawmill') {
        const type = BUILDING_TYPES[b.kind];
        // Animal-powered mills need their draft animals; they fetch them from nearby herds.
        let power = 1;
        if (type.draftAnimals) {
          while ((b.store.animals ?? 0) < type.draftAnimals && this.takeCow(b.hex, 5)) b.store.animals = (b.store.animals ?? 0) + 1;
          power = (b.store.animals ?? 0) / type.draftAnimals;
        }
        const sawn = Math.min(b.store.logs ?? 0, b.workers * (type.sawRate ?? 3) * power * dt);
        b.store.logs = (b.store.logs ?? 0) - sawn;
        this.gain('wood', sawn * (type.timberYield ?? 1));
        // With nothing to saw, sawmill hands fell nearby trees themselves.
        if ((b.store.logs ?? 0) < RATES.logsPerChop) this.sendChoppers(b, Math.ceil(b.workers / 3));
      } else if (ind === 'woodcutter') {
        this.sendChoppers(b, b.workers);
        if ((b.store.logs ?? 0) >= 30) this.shipLogs(b);
      }
    }
  }

  private activeFor(id: number, kind: string) {
    let n = 0;
    for (const m of this.sim.movers) if (m.task && m.task.kind === kind && 'home' in m.task && m.task.home === id) n++;
    return n;
  }

  /** Send woodcutters (walking sprites) from a building to the nearest standing forest. */
  private sendChoppers(b: Building, max: number) {
    const sim = this.sim, w = sim.world;
    if (max <= 0 || this.activeFor(b.id, 'chop') >= max || sim.rng() > 0.5) return;
    const target = nearestForest(sim, b.hex, 4);
    if (target < 0) return;
    const person = MOVER_TYPES.person;
    const path = sim.landPath(person, b.hex, target);
    if (!path) return;
    const m = sim.spawnMover(person, b.hex);
    m.setPath(w, path);
    m.task = { kind: 'chop', home: b.id, forestHex: target, phase: 'go', until: 0 };
  }

  /** Ship a camp's logs to the nearest sawmill: by raft if the river leads there, else by cart. */
  private shipLogs(camp: Building) {
    const sim = this.sim, w = sim.world;
    const sawmills = w.buildings.filter((b) => BUILDING_TYPES[b.kind].industry === 'sawmill');
    if (!sawmills.length) return;
    if (sim.movers.some((m) => m.task && (m.task.kind === 'raft' || m.task.kind === 'haul') && m.task.from === camp.id)) return;
    // River: follow the downstream pointers from a river hex beside the camp.
    for (let d = 0; d < 6; d++) {
      const r = w.nbr[camp.hex * 6 + d];
      if (r < 0 || w.terrain[r] !== T.RIVER) continue;
      const route = downstreamTo(sim, r, sawmills);
      if (!route) continue;
      const raft = sim.spawnMover(MOVER_TYPES.logRaft, r);
      const load = raft.load('logs', camp.store.logs ?? 0);
      camp.store.logs = (camp.store.logs ?? 0) - load;
      raft.setPath(w, route.path);
      raft.task = { kind: 'raft', from: camp.id, to: route.mill.id };
      return;
    }
    // Land: hand the job to the nearest free ox cart.
    let best: Mover | null = null, bd = Infinity;
    for (const m of sim.movers) {
      if (m.type !== MOVER_TYPES.cart || m.task) continue;
      const dd = hexDistance(w.col(m.at), w.row(m.at), w.col(camp.hex), w.row(camp.hex));
      if (dd < bd) { bd = dd; best = m; }
    }
    if (!best) return;
    const mill = sawmills.reduce((a, b) =>
      hexDistance(w.col(a.hex), w.row(a.hex), w.col(camp.hex), w.row(camp.hex)) <= hexDistance(w.col(b.hex), w.row(b.hex), w.col(camp.hex), w.row(camp.hex)) ? a : b);
    const path = sim.landPath(best.type as LandType, best.at, camp.hex);
    if (!path) return;
    best.setPath(w, path);
    best.task = { kind: 'haul', from: camp.id, to: mill.id, phase: 'pickup' };
  }

  // ---- 5. Errands (people visibly entering and leaving buildings) -----------------
  private errands() {
    const sim = this.sim, w = sim.world;
    // People finishing a visit come out and walk home.
    const now = sim.tick;
    const due = this.visits.filter((v) => v.until <= now);
    this.visits = this.visits.filter((v) => v.until > now);
    for (const v of due) {
      const target = this.building(v.target), home = this.building(v.personHome);
      if (target) target.inside = Math.max(0, target.inside - 1);
      if (!target || !home) { if (home) home.inside++; continue; }
      const path = sim.landPath(MOVER_TYPES.person, target.hex, home.hex);
      if (!path) { home.inside++; continue; }
      const m = sim.spawnMover(MOVER_TYPES.person, target.hex);
      m.setPath(w, path);
      m.task = { kind: 'errand', home: home.id, target: target.id, phase: 'return' };
    }
    // A few residents set out per settlement.
    for (const s of w.settlements) {
      const mine = w.buildings.filter((b) => b.settlement === s.id);
      const walking = sim.movers.filter((m) => m.task?.kind === 'errand' && mine.some((b) => b.id === (m.task as { home: number }).home)).length;
      if (walking >= 2 + s.tier * 2 || sim.rng() > 0.35) continue;
      const homes = mine.filter((b) => b.residents > 0 && b.inside > 0);
      if (!homes.length || mine.length < 2) continue;
      const home = homes[Math.floor(sim.rng() * homes.length)];
      const others = mine.filter((b) => b.hex !== home.hex);
      if (!others.length) continue;
      const target = others[Math.floor(sim.rng() * others.length)];
      const path = sim.landPath(MOVER_TYPES.person, home.hex, target.hex);
      if (!path) continue;
      home.inside--;
      const m = sim.spawnMover(MOVER_TYPES.person, home.hex);
      m.setPath(w, path);
      m.task = { kind: 'errand', home: home.id, target: target.id, phase: 'go' };
    }
  }

  // ---- Arrivals (every tick, cheap: only movers that just stopped) ---------------
  private handleArrivals() {
    const sim = this.sim, w = sim.world;
    const gone: Mover[] = [];
    for (const m of sim.movers) {
      const t = m.task;
      if (!t || m.moving) continue;
      if (t.kind === 'errand') {
        const dest = this.building(t.phase === 'go' ? t.target : t.home);
        if (dest) dest.inside++;
        if (t.phase === 'go' && dest) {
          this.visits.push({ personHome: t.home, target: t.target, until: sim.tick + 300 + Math.floor(sim.rng() * 900) });
        }
        gone.push(m);
      } else if (t.kind === 'chop') {
        if (t.phase === 'go') {
          t.phase = 'chopping';
          t.until = sim.tick + Math.round((RATES.chopSeconds * 1000) / sim.tickMs);
        } else if (t.phase === 'chopping' && sim.tick >= t.until) {
          if (w.forest[t.forestHex] > 0) {
            const before = w.forest[t.forestHex];
            w.forest[t.forestHex]--;
            const prev = this.regrow.get(t.forestHex);
            this.regrow.set(t.forestHex, { at: sim.tick + this.regrowTicks(), max: Math.max(prev?.max ?? 0, before) });
            sim.markDirty(t.forestHex);
            m.load('logs', RATES.logsPerChop * SIM_TUNABLES.productionScale);
          }
          const home = this.building(t.home);
          const path = home ? sim.landPath(m.type as LandType, m.at, home.hex) : null;
          if (!home || !path) { gone.push(m); continue; }
          m.setPath(w, path);
          t.phase = 'return';
        } else if (t.phase === 'return') {
          const home = this.building(t.home);
          if (home) home.store.logs = Math.min(BUILDING_TYPES[home.kind].storeCap, (home.store.logs ?? 0) + (m.cargo.logs ?? 0));
          gone.push(m);
        }
      } else if (t.kind === 'haul') {
        const from = this.building(t.from), to = this.building(t.to);
        if (!from || !to) { m.task = null; continue; }
        if (t.phase === 'pickup') {
          const got = m.load('logs', from.store.logs ?? 0);
          from.store.logs = (from.store.logs ?? 0) - got;
          const path = sim.landPath(m.type as LandType, m.at, to.hex);
          if (!path) { m.task = null; continue; }
          m.setPath(w, path);
          t.phase = 'deliver';
        } else {
          to.store.logs = Math.min(BUILDING_TYPES[to.kind].storeCap, (to.store.logs ?? 0) + (m.cargo.logs ?? 0));
          m.cargo.logs = 0;
          m.task = null; // back to general traffic
        }
      } else if (t.kind === 'raft') {
        const mill = this.building(t.to);
        if (mill) mill.store.logs = Math.min(BUILDING_TYPES[mill.kind].storeCap, (mill.store.logs ?? 0) + (m.cargo.logs ?? 0));
        gone.push(m);
      }
    }
    if (gone.length) sim.removeMovers(gone);
  }

  private regrowTicks() {
    return Math.round((SIM_TUNABLES.regrowMinutes * 60 * 1000) / this.sim.tickMs);
  }

  // ---- Forest regrowth (only felled hexes are tracked) ---------------------------
  private regrowth() {
    const sim = this.sim, w = sim.world;
    for (const [i, r] of this.regrow) {
      if (r.at > sim.tick) continue;
      if (w.landUse[i] !== LAND_USE.NONE || w.road[i] || w.forest[i] >= r.max) { this.regrow.delete(i); continue; }
      w.forest[i]++;
      sim.markDirty(i);
      if (w.forest[i] >= r.max) this.regrow.delete(i);
      else r.at = sim.tick + this.regrowTicks();
    }
  }

  /** Building state for the renderer: [id, residents, inside, workers, health, logs, grain, animals] each. */
  snapshot(): Float32Array {
    const list = this.sim.world.buildings;
    const out = new Float32Array(list.length * BUILDING_STRIDE);
    list.forEach((b, k) => {
      const o = k * BUILDING_STRIDE;
      out[o] = b.id; out[o + 1] = b.residents; out[o + 2] = b.inside; out[o + 3] = b.workers;
      out[o + 4] = b.health; out[o + 5] = b.store.logs ?? 0; out[o + 6] = b.store.grain ?? 0; out[o + 7] = b.store.animals ?? 0;
    });
    return out;
  }
}

export const BUILDING_STRIDE = 8;
/** Cattle a pasture hex can hold. */
export const MAX_HERD = 8;
export const CARGO_COUNT = CARGO_KEYS.length;

/** Nearest hex within `radius` that has standing trees and nothing built on it, or -1. */
function nearestForest(sim: Simulation, from: number, radius: number): number {
  const w = sim.world;
  const fc = w.col(from), fr = w.row(from);
  let best = -1, bd = Infinity;
  for (let r = Math.max(0, fr - radius); r <= Math.min(w.h - 1, fr + radius); r++) {
    for (let c = Math.max(0, fc - radius - 1); c <= Math.min(w.w - 1, fc + radius + 1); c++) {
      const i = r * w.w + c;
      if (w.forest[i] === 0 || w.landUse[i] !== LAND_USE.NONE || BIOMES[w.biome[i]].tree === 'none') continue;
      const d = hexDistance(fc, fr, c, r);
      if (d <= radius && d < bd) { bd = d; best = i; }
    }
  }
  return best;
}

/**
 * Follow the river downstream from hex `start` (stored flow pointers, one lookup per step) until
 * a hex next to a sawmill. Returns the path and the sawmill, or null if the water never passes one.
 */
function downstreamTo(sim: Simulation, start: number, mills: Building[]): { path: number[]; mill: Building } | null {
  const w = sim.world;
  const millAt = new Map(mills.map((m) => [m.hex, m]));
  const path = [start];
  let cur = start;
  for (let step = 0; step < 400; step++) {
    for (let d = 0; d < 6; d++) {
      const j = w.nbr[cur * 6 + d];
      const mill = j >= 0 ? millAt.get(j) : undefined;
      if (mill && path.length > 1) return { path, mill };
    }
    const next = w.flow[cur];
    if (next < 0 || w.terrain[next] === T.OCEAN || w.terrain[next] === T.LAKE) return null;
    path.push(next);
    cur = next;
  }
  return null;
}
