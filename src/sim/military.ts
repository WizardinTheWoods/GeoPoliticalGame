import { BUILDING_TYPES, type Building } from './buildings';
import { ECON_PERIOD_TICKS } from './economy';
import { RACES, racesHostile } from './factions';
import { hexDistance } from './hex';
import { EQUIP, MOVER_TYPES, UNIT_STATS, type LandType, type Mover } from './movers';
import type { Settlement } from './settlements';
import type { Simulation } from './sim';
import { SIM_TUNABLES } from './tunables';

// Soldiers and archers. Everything here runs on cadences, never per entity:
//
//   recruit  (once per sim-second) settlements keep a garrison: a resident leaves their house
//            to become a soldier or archer (the race decides the mix), taking a set of weapons
//            and of armour from the faction's stock if there is one
//   raid     (once per sim-second) a garrison of 4 or more sends half its units at the nearest
//            hostile settlement every few minutes; raiders attack what they find and walk home
//            when nothing is left in reach
//   combat   (every COMBAT_TICKS) each unit hits the nearest enemy unit in range, else the
//            nearest enemy building. Melee reaches 1 hex; archers reach 2 (elves 3).
//            Damage = base × race strength × 1.5 with weapons; × 0.6 with armour; × the
//            castle's defense for units beside their own castle. Units that see an enemy
//            within their range + 2 walk toward it.
//
// Elves and dwarves fight each other; orcs fight humans and elves. Orcs eat what they kill:
// meat for each unit killed and for each resident of a building they destroy.

export const COMBAT_TICKS = 10;
export const MILITARY = {
  /** Garrison per settlement: base + per tier, plus extra for a castle. */
  garrisonBase: 1,
  garrisonPerTier: 2,
  garrisonCastle: 4,
  /** Chance per settlement per sim-second to recruit when below its garrison. */
  recruitChance: 0.08,
  /** Raiding parties go out only within this many hexes. */
  raidRange: 60,
  /** Meat an orc faction gains per unit killed, and per resident of a destroyed building. */
  meatPerKill: 8,
  meatPerResident: 2,
};

const isUnit = (m: Mover) => m.type === MOVER_TYPES.soldier || m.type === MOVER_TYPES.archer;

/** Spatial buckets: 8×8-hex cells, so a unit only looks at units and buildings nearby. */
const CELL = 8;

export class Military {
  /** Next tick each settlement may send a raid. */
  private nextRaid = new Map<number, number>();
  private bGrid: { ref: Building[]; len: number; cells: Map<number, Building[]> } | null = null;

  private cellKey(i: number): number {
    const w = this.sim.world;
    return ((w.row(i) / CELL) | 0) * 4096 + ((w.col(i) / CELL) | 0);
  }

  /** Everything in the 3×3 cells around hex i (covers any reach up to CELL hexes). */
  private near<T>(cells: Map<number, T[]>, i: number, out: T[]): T[] {
    out.length = 0;
    const k = this.cellKey(i);
    for (const dr of [-4096, 0, 4096]) for (const dc of [-1, 0, 1]) {
      const list = cells.get(k + dr + dc);
      if (list) for (const x of list) out.push(x);
    }
    return out;
  }

  private buildingCells(): Map<number, Building[]> {
    const list = this.sim.world.buildings;
    if (this.bGrid && this.bGrid.ref === list && this.bGrid.len === list.length) return this.bGrid.cells;
    const cells = new Map<number, Building[]>();
    for (const b of list) {
      const k = this.cellKey(b.hex);
      const c = cells.get(k);
      if (c) c.push(b); else cells.set(k, [b]);
    }
    this.bGrid = { ref: list, len: list.length, cells };
    return cells;
  }

  constructor(private readonly sim: Simulation) {}

  units(): Mover[] { return this.sim.movers.filter(isUnit); }

  range(m: Mover): number {
    return m.type === MOVER_TYPES.archer && m.faction >= 0 ? RACES[this.sim.world.factions[m.faction].race].archerRange : 1;
  }

  hostile(a: number, b: number): boolean {
    if (a < 0 || b < 0 || a === b) return false;
    const f = this.sim.world.factions;
    return racesHostile(f[a].race, f[b].race);
  }

  step() {
    const sim = this.sim;
    if (!SIM_TUNABLES.warfare) return;
    if (sim.tick % ECON_PERIOD_TICKS === 0) { this.recruit(); this.raids(); }
    if (sim.tick % COMBAT_TICKS === 0) this.combat(COMBAT_TICKS * sim.dt);
  }

  private garrisonOf(s: Settlement, units: Mover[]): Mover[] {
    return units.filter((m) => m.task && (m.task.kind === 'guard' || m.task.kind === 'raid') && m.task.home === s.id);
  }

  private hasCastle(s: Settlement): boolean {
    return this.sim.world.buildings.some((b) => b.settlement === s.id && BUILDING_TYPES[b.kind].industry === 'castle');
  }

  // ---- Recruitment ------------------------------------------------------------------
  private recruit() {
    const sim = this.sim, w = sim.world;
    const units = this.units();
    for (const s of w.settlements) {
      const want = Math.round((MILITARY.garrisonBase + MILITARY.garrisonPerTier * s.tier + (this.hasCastle(s) ? MILITARY.garrisonCastle : 0)) * SIM_TUNABLES.garrisonScale);
      const garrison = this.garrisonOf(s, units);
      // Guards at home pick up weapons and armour from the store when there are any.
      const stock = sim.stocks[s.faction];
      for (const m of garrison) {
        if (m.task?.kind !== 'guard' || m.moving) continue;
        if (!(m.equip & EQUIP.WEAPONS) && stock.weapons >= 1) { stock.weapons--; sim.economy.consumed('weapons', 1, s.faction); m.equip |= EQUIP.WEAPONS; }
        if (!(m.equip & EQUIP.ARMOR) && stock.armor >= 1) { stock.armor--; sim.economy.consumed('armor', 1, s.faction); m.equip |= EQUIP.ARMOR; }
      }
      if (garrison.length >= want || sim.rng() > MILITARY.recruitChance) continue;
      // A resident of the fullest house leaves it to serve.
      let house: Building | null = null;
      for (const b of w.buildings) if (b.settlement === s.id && b.residents > 1 && (!house || b.residents > house.residents)) house = b;
      if (!house) continue;
      house.residents--;
      house.inside = Math.max(0, house.inside - 1);
      const race = RACES[w.factions[s.faction].race];
      const type = sim.rng() < race.archerShare ? MOVER_TYPES.archer : MOVER_TYPES.soldier;
      const m = sim.spawnMover(type, house.hex);
      m.faction = s.faction;
      if (stock.weapons >= 1) { stock.weapons--; sim.economy.consumed('weapons', 1, s.faction); m.equip |= EQUIP.WEAPONS; }
      if (stock.armor >= 1) { stock.armor--; sim.economy.consumed('armor', 1, s.faction); m.equip |= EQUIP.ARMOR; }
      m.task = { kind: 'guard', home: s.id };
      this.walk(m, this.guardSpot(s));
    }
  }

  /** A hex beside the settlement centre for a guard to stand on. */
  private guardSpot(s: Settlement): number {
    const w = this.sim.world;
    const opts = [s.center];
    for (let d = 0; d < 6; d++) { const j = w.nbr[s.center * 6 + d]; if (j >= 0 && MOVER_TYPES.soldier.canEnter(w, j)) opts.push(j); }
    return opts[Math.floor(this.sim.rng() * opts.length)];
  }

  private walk(m: Mover, to: number): boolean {
    const path = this.sim.landPath(m.type as LandType, m.at, to);
    if (!path || path.length < 2) return false;
    m.setPath(this.sim.world, path);
    return true;
  }

  // ---- Raids --------------------------------------------------------------------------
  private raids() {
    const sim = this.sim, w = sim.world;
    const units = this.units();
    const periodTicks = Math.round((SIM_TUNABLES.raidMinutes * 60 * 1000) / sim.tickMs);
    for (const s of w.settlements) {
      const due = this.nextRaid.get(s.id);
      if (due === undefined) { this.nextRaid.set(s.id, sim.tick + Math.round(periodTicks * (0.5 + sim.rng()))); continue; }
      if (sim.tick < due) continue;
      this.nextRaid.set(s.id, sim.tick + Math.round(periodTicks * (0.75 + sim.rng() * 0.5)));
      const guards = this.garrisonOf(s, units).filter((m) => m.task?.kind === 'guard');
      if (guards.length < 4) continue;
      // Nearest hostile settlement that still has buildings.
      let target: Settlement | null = null, bd = MILITARY.raidRange + 1;
      for (const o of w.settlements) {
        if (!this.hostile(s.faction, o.faction) || !w.buildings.some((b) => b.settlement === o.id)) continue;
        const d = hexDistance(w.col(s.center), w.row(s.center), w.col(o.center), w.row(o.center));
        if (d < bd) { bd = d; target = o; }
      }
      if (!target) continue;
      const party = guards.slice(0, Math.ceil(guards.length / 2));
      for (const m of party) {
        if (!this.walk(m, target.center)) continue;
        m.task = { kind: 'raid', home: s.id, target: target.id, phase: 'go' };
      }
    }
  }

  // ---- Combat -------------------------------------------------------------------------
  private combat(dt: number) {
    const sim = this.sim, w = sim.world;
    const units = this.units();
    if (!units.length) return;
    const dist = (a: number, b: number) => hexDistance(w.col(a), w.row(a), w.col(b), w.row(b));
    const castles = w.buildings.filter((b) => BUILDING_TYPES[b.kind].defense);
    const killed = new Set<Mover>();
    const wrecked = new Set<number>();
    const uCells = new Map<number, Mover[]>();
    for (const m of units) {
      const k = this.cellKey(m.at);
      const c = uCells.get(k);
      if (c) c.push(m); else uCells.set(k, [m]);
    }
    const bCells = this.buildingCells();
    const nearU: Mover[] = [], nearB: Building[] = [];
    for (const m of units) {
      if (m.health <= 0 || m.faction < 0) continue;
      const range = this.range(m);
      // Nearest enemy unit (in range, or within sight to walk toward).
      let foe: Mover | null = null, fd = range + 3;
      for (const o of this.near(uCells, m.at, nearU)) {
        if (o.health <= 0 || !this.hostile(m.faction, o.faction)) continue;
        const d = dist(m.at, o.at);
        if (d < fd) { fd = d; foe = o; }
      }
      const raiding = m.task?.kind === 'raid' && m.task.phase === 'go';
      if (foe && fd <= range) {
        if (m.moving) m.setPath(w, [m.at]); // stand and fight
        foe.health -= this.damage(m, dt) * this.taken(foe, castles);
        if (foe.health <= 0 && !killed.has(foe)) { killed.add(foe); this.ate(m.faction, MILITARY.meatPerKill); }
        continue;
      }
      // No unit in reach: hit the nearest enemy building in range.
      let target: Building | null = null, td = range + 1;
      for (const b of this.near(bCells, m.at, nearB)) {
        if (wrecked.has(b.id) || !this.hostile(m.faction, sim.factionOf(b))) continue;
        const d = dist(m.at, b.hex);
        if (d < td) { td = d; target = b; }
      }
      if (target) {
        if (m.moving) m.setPath(w, [m.at]);
        target.health -= this.damage(m, dt);
        if (target.health <= 0) { wrecked.add(target.id); this.ate(m.faction, target.residents * MILITARY.meatPerResident); }
        continue;
      }
      if (m.moving) continue;
      if (foe) { this.walk(m, foe.at); continue; } // close in on an enemy we can see
      if (raiding && m.task?.kind === 'raid') {
        // Arrived with nothing in reach: go for the target's nearest standing building, else home.
        const t = m.task;
        let next: Building | null = null, nd = Infinity;
        for (const b of w.buildings) {
          if (b.settlement !== t.target) continue;
          const d = dist(m.at, b.hex);
          if (d < nd) { nd = d; next = b; }
        }
        if (!next || !this.walkNear(m, next.hex)) {
          t.phase = 'return';
          const home = w.settlements[t.home];
          if (!home || !this.walk(m, this.guardSpot(home))) m.task = { kind: 'guard', home: t.home };
        }
      } else if (m.task?.kind === 'raid' && m.task.phase === 'return') {
        m.task = { kind: 'guard', home: m.task.home };
      } else if (m.task?.kind === 'guard') {
        // A guard that chased an enemy off walks back to its post.
        const home = w.settlements[m.task.home];
        if (home && dist(m.at, home.center) > 2) this.walk(m, this.guardSpot(home));
      }
    }
    if (killed.size) sim.removeMovers([...killed]);
    if (wrecked.size) sim.removeBuildings(wrecked);
  }

  /** Walk to a passable hex next to `hex` (buildings on mountains can't be entered). */
  private walkNear(m: Mover, hex: number): boolean {
    const w = this.sim.world;
    if (MOVER_TYPES.soldier.canEnter(w, hex)) return this.walk(m, hex);
    for (let d = 0; d < 6; d++) {
      const j = w.nbr[hex * 6 + d];
      if (j >= 0 && MOVER_TYPES.soldier.canEnter(w, j) && this.walk(m, j)) return true;
    }
    return false;
  }

  private damage(m: Mover, dt: number): number {
    const race = RACES[this.sim.world.factions[m.faction].race];
    return (UNIT_STATS[m.type.key]?.damage ?? 0) * race.strength * (m.equip & EQUIP.WEAPONS ? 1.5 : 1) * dt;
  }

  /** Damage multiplier for a unit being hit: armour, and its own castle beside it. */
  private taken(m: Mover, castles: Building[]): number {
    const w = this.sim.world;
    let k = m.equip & EQUIP.ARMOR ? 0.6 : 1;
    for (const c of castles) {
      if (this.sim.factionOf(c) === m.faction && hexDistance(w.col(c.hex), w.row(c.hex), w.col(m.at), w.row(m.at)) <= 1) {
        k *= BUILDING_TYPES[c.kind].defense ?? 1;
        break;
      }
    }
    return k;
  }

  /** Orcs eat what they kill. */
  private ate(faction: number, meat: number) {
    if (meat > 0 && this.sim.world.factions[faction].race === 'orc') this.sim.economy.gain('meat', meat, faction);
  }
}
