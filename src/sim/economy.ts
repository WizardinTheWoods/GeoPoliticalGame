import { BUILDING, BUILDING_TYPES, type Building } from './buildings';
import { hexDistance } from './hex';
import { LandType, MOVER_TYPES, type Mover } from './movers';
import { CARGO_KEYS, RESOURCES, type ResourceKey } from './resources';
import { LAND_USE } from './settlements';
import type { Simulation } from './sim';
import { BIOMES, DEPOSIT_RESOURCE, T } from './terrain';
import { RACES } from './factions';
import { SIM_TUNABLES } from './tunables';
import { Herds } from './herds';

// The economy runs on a CADENCE (every ECON_PERIOD_TICKS ticks, i.e. once per sim-second at
// 10 ms ticks), never every tick, and its cost scales with buildings and movers, not map size.
//
// Everything is per faction: each building produces into its settlement's faction's stockpile.
//
//   1. labour     settlement residents fill industrial jobs (abstract: numbers, no walking)
//   2. people     each race eats only its diet (orcs meat; dwarves meat and vegetables; humans
//                 and elves grain, vegetables and meat). Fed houses fill up (at the race's growth
//                 rate); starving ones empty
//   3. farming    wheat fields → the nearest windmill → milled into grain by its workers;
//                 vegetable fields grow vegetables
//   3b. livestock herds (herds.ts): grazing, ranchers' drives, penning and feeding, breeding;
//                 butchers and animal sawmills take cattle from the nearest herd
//   4. timber     woodcutters walk to the forest, fell trees (forest thins, regrows later), carry
//                 logs home; camps ship logs by river raft or ox cart; sawmill workers turn logs
//                 into wood (water sawmills: fast, 90% yield; animal sawmills: slow, 50%, need oxen)
//   4b. industry  mines dig their deposit's ore; blacksmiths turn iron and wood into weapons
//                 and armour (whichever the faction has less of)
//   5. errands    a few residents visibly walk to another building, go inside, and come home
//   6. rates      production per minute, for the top bar
//
// Movers with a task are handled here when they arrive; the movement system moves everyone.

export const ECON_PERIOD_TICKS = 100;

/** Base rates, per sim-minute (scaled by SIM_TUNABLES.productionScale). */
export const RATES = {
  grainPerWheatField: 6,
  millGrainPerWorker: 4,
  vegPerGreensField: 4,
  /** Cattle a butcher worker slaughters per sim-minute, and the meat each one gives. */
  butcherPerWorker: 0.5,
  meatPerCow: 12,
  /** Food each person eats per sim-minute, split across the foods of their diet. */
  foodPerPerson: 0.1,
  /** Ore a miner digs per sim-minute. */
  orePerMiner: 1.5,
  /** Weapons or armour a smith makes per sim-minute; each takes 1 iron and 0.5 wood. */
  smithPerWorker: 0.5,
  /** Chance per resident per sim-second of leaving a starving house. */
  starveLeave: 0.002,
  logsPerChop: 10,
  chopSeconds: 6,
  /** Chance per house per sim-second that a new resident moves in (if there is food). */
  moveInChance: 0.004,
};

interface Visit { personHome: number; target: number; until: number }

export interface EconStats {
  population: number;
  employed: number;
  /** Soldiers and archers alive. */
  soldiers: number;
  /** Share of last minute's food need that was met (0..1). */
  fed: number;
  /** Net change per sim-minute, per resource. */
  rates: Record<ResourceKey, number>;
}

const zeroes = (): Record<ResourceKey, number> => Object.fromEntries(RESOURCES.map((r) => [r, 0])) as Record<ResourceKey, number>;

export class Economy {
  private visits: Visit[] = [];
  /** Hexes where trees were felled: when each next regrows one step, and how dense it was. */
  private regrow = new Map<number, { at: number; max: number }>();
  /** Field hexes, and the faction of the nearest settlement (within 8) for vegetable fields. */
  private fieldCache: { version: number; greens: { i: number; faction: number }[]; wheat: number[] } | null = null;
  /** Herds of cattle: grazing, penning, feeding, breeding, ranchers' drives (herds.ts). */
  readonly herds: Herds;
  private byId = new Map<number, Building>();
  private byIdRef: Building[] | null = null;
  private byIdLen = -1;
  private produced: Record<ResourceKey, number>[];
  /** Per faction (index = faction id). */
  stats: EconStats[];

  constructor(private readonly sim: Simulation) {
    this.herds = new Herds(sim);
    const nf = sim.world.factions.length;
    this.produced = Array.from({ length: nf }, zeroes);
    this.stats = Array.from({ length: nf }, () => ({ population: 0, employed: 0, soldiers: 0, fed: 1, rates: zeroes() }));
  }

  /** Record a resource used up outside production (for the per-minute rates). */
  consumed(r: ResourceKey, v: number, faction: number) { this.produced[faction][r] -= v; }

  /** Add to a faction's stockpile and its production tally. */
  gain(r: ResourceKey, v: number, faction: number) {
    this.sim.stocks[faction][r] += v;
    this.produced[faction][r] += v;
  }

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
    for (const p of this.produced) for (const r of RESOURCES) p[r] = 0;
    const factions = sim.world.factions;
    const herd0 = factions.map((f) => this.herds.total(f.id));
    this.labour();
    this.people(dtMin);
    this.farming(dtMin * scale);
    this.timber(dtMin * scale);
    this.industry(dtMin * scale);
    this.herds.step(dtMin);
    this.butchers(dtMin * scale);
    this.errands();
    this.regrowth();
    const k = Math.min(1, dtMin * 2); // rates: smooth over about half a minute
    for (const f of factions) {
      // Livestock is exactly the sum of the faction's herd sizes (draft animals are a 'working' herd).
      sim.stocks[f.id].livestock = this.herds.total(f.id);
      this.produced[f.id].livestock = sim.stocks[f.id].livestock - herd0[f.id];
      const st = this.stats[f.id];
      for (const r of RESOURCES) st.rates[r] += ((this.produced[f.id][r] / dtMin) - st.rates[r]) * k;
    }
  }

  // ---- 1. Labour ------------------------------------------------------------------
  private labour() {
    const sim = this.sim, w = sim.world;
    const pools = new Map<number, number>();
    for (const st of this.stats) { st.population = 0; st.employed = 0; }
    for (const b of w.buildings) {
      if (BUILDING_TYPES[b.kind].residents === 0) continue;
      this.stats[sim.factionOf(b)].population += b.residents;
      pools.set(b.settlement, (pools.get(b.settlement) ?? 0) + b.residents);
    }
    // Half of residents can work. Food first, then ore and arms, then timber.
    const order = { mill: 0, ranch: 1, butcher: 2, mine: 3, smith: 4, woodcutter: 5, sawmill: 6, castle: 9, none: 9 } as const;
    const jobs = w.buildings.filter((b) => BUILDING_TYPES[b.kind].jobs > 0)
      .sort((a, b) => order[BUILDING_TYPES[a.kind].industry] - order[BUILDING_TYPES[b.kind].industry] || a.id - b.id);
    const left = new Map<number, number>();
    for (const [s, p] of pools) left.set(s, Math.floor(p * 0.5));
    for (const b of jobs) {
      const avail = b.settlement >= 0 ? (left.get(b.settlement) ?? 0) : 0;
      b.workers = Math.min(BUILDING_TYPES[b.kind].jobs, avail);
      left.set(b.settlement, avail - b.workers);
      this.stats[sim.factionOf(b)].employed += b.workers;
    }
  }

  // ---- 2. People ------------------------------------------------------------------
  private people(dtMin: number) {
    const sim = this.sim, w = sim.world;
    // Each faction eats from the foods of its race's diet, in proportion to what it has.
    for (const f of w.factions) {
      const stock = sim.stocks[f.id];
      const diet = RACES[f.race].diet;
      const need = this.stats[f.id].population * RATES.foodPerPerson * dtMin;
      const have = diet.reduce((a, d) => a + stock[d], 0);
      const take = Math.min(need, have);
      for (const d of diet) {
        const v = have > 0 ? take * (stock[d] / have) : 0;
        stock[d] -= v;
        this.produced[f.id][d] -= v;
      }
      this.stats[f.id].fed = need > 0 ? take / need : 1;
    }
    for (const b of w.buildings) {
      const cap = BUILDING_TYPES[b.kind].residents;
      if (!cap || b.settlement < 0) continue;
      const f = sim.factionOf(b);
      const fed = this.stats[f].fed;
      if (fed >= 0.999 && b.residents < cap && sim.rng() < RATES.moveInChance * RACES[w.factions[f].race].growth * (cap - b.residents)) {
        b.residents++;
        b.inside++;
      } else if (fed < 0.5 && b.residents > 0 && sim.rng() < RATES.starveLeave * b.residents * (1 - fed)) {
        b.residents--; // starving: someone leaves (or dies)
        b.inside = Math.max(0, b.inside - 1);
      }
    }
  }

  // ---- 3. Farming -----------------------------------------------------------------
  private fields() {
    const w = this.sim.world;
    if (this.fieldCache && this.fieldCache.version === this.sim.worldVersion) return this.fieldCache;
    const greens: { i: number; faction: number }[] = [], wheat: number[] = [];
    // Rebuilt only when the world changes (a command), not per step.
    for (let i = 0; i < w.n; i++) {
      const u = w.landUse[i];
      if (u === LAND_USE.WHEAT) wheat.push(i);
      else if (u === LAND_USE.GREENS) {
        let faction = -1, best = 9;
        for (const st of w.settlements) {
          const d = hexDistance(w.col(st.center), w.row(st.center), w.col(i), w.row(i));
          if (d < best) { best = d; faction = st.faction; }
        }
        if (faction >= 0) greens.push({ i, faction });
      }
    }
    this.fieldCache = { version: this.sim.worldVersion, greens, wheat };
    return this.fieldCache;
  }

  private farming(dt: number) {
    const sim = this.sim, w = sim.world;
    const f = this.fields();
    const mills = w.buildings.filter((b) => b.kind === BUILDING.WINDMILL);
    // Corrals with penned cattle take feed grain too.
    const penned = new Set(w.herds.filter((h) => h.state === 'penned').map((h) => h.home));
    const feeders = w.buildings.filter((b) => BUILDING_TYPES[b.kind].industry === 'ranch' && penned.has(b.id));
    // Each wheat field sends grain to the nearest windmill or feeding corral within 4 hexes.
    for (const i of f.wheat) {
      let best: Building | null = null, bd = 5;
      for (const m of [...feeders, ...mills]) {
        const d = hexDistance(w.col(m.hex), w.row(m.hex), w.col(i), w.row(i));
        if (d < bd) { bd = d; best = m; }
      }
      if (best) best.store.grain = Math.min(BUILDING_TYPES[best.kind].storeCap, (best.store.grain ?? 0) + RATES.grainPerWheatField * dt);
    }
    for (const m of mills) {
      const milled = Math.min(m.store.grain ?? 0, m.workers * RATES.millGrainPerWorker * dt);
      m.store.grain = (m.store.grain ?? 0) - milled;
      this.gain('grain', milled, sim.factionOf(m));
    }
    for (const g of f.greens) this.gain('veg', RATES.vegPerGreensField * dt, g.faction);
  }

  // ---- 4b. Industry: mines and blacksmiths ----------------------------------------
  private industry(dt: number) {
    const sim = this.sim, w = sim.world;
    for (const b of w.buildings) {
      const ind = BUILDING_TYPES[b.kind].industry;
      if (b.workers === 0) continue;
      const f = sim.factionOf(b);
      if (ind === 'mine') {
        const ore = DEPOSIT_RESOURCE[w.deposit[b.hex]];
        if (ore) this.gain(ore, b.workers * RATES.orePerMiner * dt, f);
      } else if (ind === 'smith') {
        const stock = sim.stocks[f];
        const make = Math.min(b.workers * RATES.smithPerWorker * dt, stock.iron, stock.wood / 0.5);
        if (make <= 0) continue;
        this.gain('iron', -make, f);
        this.gain('wood', -make * 0.5, f);
        this.gain(stock.weapons <= stock.armor ? 'weapons' : 'armor', make, f);
      }
    }
  }

  // ---- Butchers: take cattle from the faction's nearest herd, 12 meat each ---------
  private butchers(dt: number) {
    const sim = this.sim;
    for (const b of sim.world.buildings) {
      if (BUILDING_TYPES[b.kind].industry !== 'butcher' || b.workers === 0) continue;
      const f = sim.factionOf(b);
      // A carcass part-way done is kept as a fraction (0..1) in the store.
      let due = (b.store.progress ?? 0) + b.workers * RATES.butcherPerWorker * dt;
      while (due >= 1 && this.herds.take(b.hex, 6, 1, f) === 1) { due -= 1; this.gain('meat', RATES.meatPerCow, f); }
      b.store.progress = Math.min(due, 1);
    }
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
          // Draft animals are a 'working' herd parked at the mill, taken from the nearest herd.
          let team = this.herds.workingHerd(b);
          const short = type.draftAnimals - (team?.size ?? 0);
          if (short > 0) {
            const got = this.herds.take(b.hex, 6, short, sim.factionOf(b));
            if (got > 0) { if (team) team.size += got; else team = this.herds.add(got, b.hex, b.id, 'working', sim.factionOf(b)); }
          }
          b.store.animals = team?.size ?? 0;
          power = (b.store.animals ?? 0) / type.draftAnimals;
        }
        const sawn = Math.min(b.store.logs ?? 0, b.workers * (type.sawRate ?? 3) * power * dt);
        b.store.logs = (b.store.logs ?? 0) - sawn;
        this.gain('wood', sawn * (type.timberYield ?? 1), sim.factionOf(b));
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
    m.faction = sim.factionOf(b);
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
      m.faction = sim.factionOf(home);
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
      m.faction = s.faction;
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
      } else if (t.kind === 'drive') {
        if (this.herds.arrive(m)) gone.push(m);
      } else if (t.kind === 'raft') {
        const mill = this.building(t.to);
        if (mill) mill.store.logs = Math.min(BUILDING_TYPES[mill.kind].storeCap, (mill.store.logs ?? 0) + (m.cargo.logs ?? 0));
        gone.push(m);
      }
    }
    // Worn-out ox carts break down and are removed (their settlement will want a new one).
    for (const m of sim.movers) if (m.type === MOVER_TYPES.cart && m.health <= 0 && !gone.includes(m)) gone.push(m);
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
