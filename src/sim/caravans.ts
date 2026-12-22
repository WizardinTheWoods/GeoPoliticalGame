import { racesHostile } from './factions';
import { MOVER_TYPES, type Mover } from './movers';
import type { ResourceKey } from './resources';
import type { Settlement } from './settlements';
import type { Simulation } from './sim';
import { SIM_TUNABLES } from './tunables';

// Caravans. A trader is one mover; traders waiting at the same settlement merge into a single
// caravan mover (`members` traders, cargo capacity pooled: one cargo record, capacity × members)
// until it holds SIM_TUNABLES.caravanSize traders or has waited GATHER_SECONDS. Then it loads
// its faction's most plentiful trade good and travels as one unit to another settlement that
// isn't hostile. There it unloads into that faction's stockpile (a foreign buyer pays gold) and
// starts gathering again, so traders keep pooling up. Runs once per sim-second.

export const GATHER_SECONDS = 20;
/** Goods caravans carry. */
const TRADE_GOODS: readonly ResourceKey[] = ['wood', 'grain', 'veg', 'meat', 'copper', 'iron', 'gold'];
/** Gold a foreign buyer pays per CU delivered. */
export const GOLD_PER_CU = 0.05;
/** Chance per village or town per sim-second to send out a new trader, and the cap per faction. */
const SPAWN_CHANCE = 0.02;
const TRADERS_PER_SETTLEMENT = 2;

export class Caravans {
  constructor(private readonly sim: Simulation) {}

  list(): Mover[] { return this.sim.movers.filter((m) => m.type === MOVER_TYPES.trader); }

  spawnTrader(s: Settlement): Mover {
    const m = this.sim.spawnMover(MOVER_TYPES.trader, s.center);
    m.faction = s.faction;
    m.task = { kind: 'caravan', at: s.id, phase: 'gather', until: this.sim.tick + this.gatherTicks(), dest: -1 };
    return m;
  }

  private gatherTicks() { return Math.round((GATHER_SECONDS * 1000) / this.sim.tickMs); }

  step() {
    const sim = this.sim, w = sim.world;
    const caravans = this.list();
    // New traders, up to a cap per faction (counting every trader in every caravan).
    for (const s of w.settlements) {
      if (s.tier < 1 || sim.rng() > SPAWN_CHANCE) continue;
      const mine = w.settlements.filter((o) => o.faction === s.faction).length;
      const traders = caravans.reduce((a, m) => a + (m.faction === s.faction ? m.members : 0), 0);
      if (traders < mine * TRADERS_PER_SETTLEMENT) caravans.push(this.spawnTrader(s));
    }
    const gone: Mover[] = [];
    const size = Math.max(1, Math.round(SIM_TUNABLES.caravanSize));
    for (const m of caravans) {
      const t = m.task;
      if (gone.includes(m)) continue;
      if (!t || t.kind !== 'caravan') { // an untasked trader (spawned by the tool): gather where it stands
        const here = w.settlements.find((s) => s.center === m.at) ?? this.nearest(m.at);
        if (here) m.task = { kind: 'caravan', at: here.id, phase: 'gather', until: sim.tick + this.gatherTicks(), dest: -1 };
        continue;
      }
      if (t.phase === 'travel') {
        if (m.moving) continue;
        this.arrive(m, t.dest);
        m.task = { kind: 'caravan', at: t.dest, phase: 'gather', until: sim.tick + this.gatherTicks(), dest: -1 };
        continue;
      }
      if (m.moving) continue;
      // Gathering: absorb other gathering traders of the same faction at this settlement.
      for (const o of caravans) {
        if (o === m || gone.includes(o) || o.faction !== m.faction || o.moving || m.members >= size) continue;
        const ot = o.task;
        if (!ot || ot.kind !== 'caravan' || ot.phase !== 'gather' || ot.at !== t.at || o.at !== m.at) continue;
        const take = Math.min(o.members, size - m.members);
        m.members += take;
        o.members -= take;
        for (const [k, v] of Object.entries(o.cargo)) if (v) m.cargo[k as ResourceKey] = (m.cargo[k as ResourceKey] ?? 0) + v;
        for (const k of Object.keys(o.cargo)) delete o.cargo[k as ResourceKey];
        t.until = Math.max(t.until, ot.until);
        if (o.members <= 0) gone.push(o);
      }
      if (m.members >= size || sim.tick >= t.until) this.depart(m, t.at);
    }
    if (gone.length) sim.removeMovers(gone);
  }

  private nearest(hex: number): Settlement | undefined {
    const w = this.sim.world;
    let best: Settlement | undefined, bd = Infinity;
    for (const s of w.settlements) {
      const d = Math.abs(w.col(s.center) - w.col(hex)) + Math.abs(w.row(s.center) - w.row(hex));
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  /** Load the faction's most plentiful trade good and set out for a friendly settlement. */
  private depart(m: Mover, from: number) {
    const sim = this.sim, w = sim.world;
    const fr = w.factions;
    const comps = sim.reachable(m.type);
    const here = comps.label[m.at];
    const options = w.settlements.filter((s) => s.id !== from && comps.label[s.center] === here &&
      !(m.faction >= 0 && racesHostile(fr[m.faction].race, fr[s.faction].race)));
    if (!options.length) { if (m.task?.kind === 'caravan') m.task.until = sim.tick + this.gatherTicks(); return; }
    const dest = options[Math.floor(sim.rng() * options.length)];
    const path = sim.landPath(m.type, m.at, dest.center);
    if (!path || path.length < 2) return;
    if (m.faction >= 0 && m.cargoUsed === 0) {
      const stock = sim.stocks[m.faction];
      const good = TRADE_GOODS.reduce((a, b) => (stock[b] > stock[a] ? b : a));
      const got = m.load(good, Math.floor(stock[good] * 0.25));
      stock[good] -= got;
    }
    m.setPath(w, path);
    m.task = { kind: 'caravan', at: from, phase: 'travel', until: 0, dest: dest.id };
  }

  /** Unload into the destination faction's stockpile; a foreign buyer pays in gold. */
  private arrive(m: Mover, destId: number) {
    const sim = this.sim;
    const dest = sim.world.settlements[destId];
    if (!dest) return;
    const buyer = sim.stocks[dest.faction];
    let delivered = 0;
    for (const [k, v] of Object.entries(m.cargo)) {
      if (!v || k === 'logs') continue;
      buyer[k as ResourceKey] += v;
      delivered += v;
      delete m.cargo[k as ResourceKey];
    }
    if (m.faction >= 0 && m.faction !== dest.faction && delivered > 0) {
      const pay = Math.min(buyer.gold, delivered * GOLD_PER_CU);
      buyer.gold -= pay;
      sim.stocks[m.faction].gold += pay;
    }
  }
}
