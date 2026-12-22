import { BUILDING_TYPES, type Building } from './buildings';
import { hexDistance } from './hex';
import { MOVER_TYPES, type Mover } from './movers';
import { LAND_USE } from './settlements';
import type { Simulation } from './sim';
import { BIOMES, T } from './terrain';
import { SIM_TUNABLES } from './tunables';

// Herds are entities. The livestock resource is exactly the sum of herd sizes.
//
//   grazing  on open grass. Each hex holds grass up to fertility × GRASS_PER_FERTILITY and
//            regrows at fertility² × GRASS_REGROW per minute, so poor land runs out sooner and
//            recovers slower. When grass drops below MOVE_BELOW of capacity, a rancher drives
//            the herd to the best fresh hex near its corral (or pens it if there is none).
//   penned   in a corral (25 head total). Penned cattle eat: grain sent from nearby wheat
//            fields first, then the food stockpile.
//   driven   on the move with a rancher (a 'herd' mover carrying the cattle as cargo).
//   working  draft animals at an animal sawmill.
//
// Fed herds breed; herds unfed for 2 minutes lose a head a minute. Butchers and animal sawmills
// take cattle from the nearest herd. When a settlement is short of ox carts (they wear out), a
// rancher drives a herd to the town centre and one ox becomes a new cart.

export type HerdState = 'grazing' | 'penned' | 'driven' | 'working';
export const HERD_STATE_CODES: Record<HerdState, number> = { grazing: 0, penned: 1, driven: 2, working: 3 };

export interface Herd {
  id: number;
  size: number;
  hex: number;
  state: HerdState;
  /** Home corral (building id), or the animal sawmill for working herds, or -1. */
  home: number;
  /** Sim-minutes since this herd last ate enough. */
  hunger: number;
  /** Faction that owns it. */
  faction: number;
}

export const HERD_CAP = 25;
export const CORRAL_CAP = 25;
/** How many head one cow sprite stands for: a full corral (25) shows 8 sprites. */
export const COWS_PER_SPRITE = CORRAL_CAP / 8;
export const GRAZE_RADIUS = 5;
export const HERD_RATES = {
  grassPerFertility: 100,
  grassRegrow: 30,
  eatPerCow: 1,
  moveBelow: 0.25,
  freshAbove: 0.6,
  feedPerCow: 0.2,
  calvesPerCow: 0.05,
  cartWearPerHex: 0.1,
};

export class Herds {
  /** Grass on hexes that have been grazed (sparse: untouched hexes are full). */
  private grass = new Map<number, number>();

  constructor(private readonly sim: Simulation) {}

  get list(): Herd[] { return this.sim.world.herds; }

  /** Head count of one faction's herds (or all herds). */
  total(faction = -1): number {
    let n = 0;
    for (const h of this.list) if (faction < 0 || h.faction === faction) n += h.size;
    return n;
  }

  grazable(i: number): boolean {
    const w = this.sim.world;
    const t = w.terrain[i], b = w.biome[i];
    return (t === T.FLAT || t === T.HILLS) && w.landUse[i] === LAND_USE.NONE && w.forest[i] <= 1 &&
      BIOMES[b].grazing && w.fertility[i] >= 0.15;
  }

  capacity(i: number): number {
    return this.grazable(i) ? this.sim.world.fertility[i] * HERD_RATES.grassPerFertility : 0;
  }

  grassAt(i: number): number { return this.grass.get(i) ?? this.capacity(i); }

  add(size: number, hex: number, home: number, state: HerdState, faction: number): Herd {
    const w = this.sim.world;
    const h: Herd = { id: w.nextHerdId++, size, hex, state, home, hunger: 0, faction };
    w.herds.push(h);
    return h;
  }

  /** Take up to `n` cattle from the faction's nearest available herd within `radius` of `hex`. */
  take(hex: number, radius: number, n: number, faction: number): number {
    const w = this.sim.world;
    let got = 0;
    while (got < n) {
      let best: Herd | null = null, bd = radius + 1;
      for (const h of this.list) {
        if (h.size === 0 || h.state === 'driven' || h.state === 'working' || h.faction !== faction) continue;
        const d = hexDistance(w.col(h.hex), w.row(h.hex), w.col(hex), w.row(hex));
        if (d < bd || (d === bd && best && h.id < best.id)) { bd = d; best = h; }
      }
      if (!best) break;
      const k = Math.min(n - got, best.size);
      best.size -= k;
      got += k;
    }
    this.prune();
    return got;
  }

  /** Draft animals for a building: a 'working' herd parked at it. */
  workingHerd(b: Building): Herd | undefined {
    return this.list.find((h) => h.state === 'working' && h.home === b.id);
  }

  private prune() {
    const w = this.sim.world;
    if (w.herds.some((h) => h.size <= 0 && h.state !== 'driven')) w.herds = w.herds.filter((h) => h.size > 0 || h.state === 'driven');
  }

  private corral(id: number): Building | undefined {
    return this.sim.economy.building(id);
  }

  private pennedAt(c: Building): number {
    let n = 0;
    for (const h of this.list) if (h.state === 'penned' && h.home === c.id) n += h.size;
    return n;
  }

  /** Best fresh grass near a corral, not already taken by another herd. */
  private freshHex(c: Building, exclude: number): number {
    const w = this.sim.world;
    const taken = new Set(this.list.filter((h) => h.state === 'grazing' || h.state === 'driven').map((h) => h.hex));
    const cc = w.col(c.hex), cr = w.row(c.hex);
    let best = -1, bestScore = -1;
    for (let r = Math.max(0, cr - GRAZE_RADIUS); r <= Math.min(w.h - 1, cr + GRAZE_RADIUS); r++) {
      for (let col = Math.max(0, cc - GRAZE_RADIUS - 1); col <= Math.min(w.w - 1, cc + GRAZE_RADIUS + 1); col++) {
        const i = r * w.w + col;
        if (i === exclude || taken.has(i) || hexDistance(cc, cr, col, r) > GRAZE_RADIUS) continue;
        const cap = this.capacity(i);
        if (cap <= 0) continue;
        const g = this.grassAt(i);
        if (g < cap * HERD_RATES.freshAbove) continue;
        if (g > bestScore) { bestScore = g; best = i; }
      }
    }
    return best;
  }

  private drivesFrom(c: Building): number {
    let n = 0;
    for (const m of this.sim.movers) if (m.task?.kind === 'drive' && m.task.corral === c.id) n++;
    return n;
  }

  /** Start a drive: a rancher walks the herd to `dest`. */
  private drive(h: Herd, c: Building, dest: number, purpose: 'graze' | 'pen' | 'cart'): boolean {
    const sim = this.sim;
    const type = MOVER_TYPES.herd;
    const path = sim.landPath(type, h.hex, dest);
    if (!path || path.length < 2) return false;
    const m = sim.spawnMover(type, h.hex);
    m.faction = h.faction;
    m.load('livestock', h.size);
    m.setPath(sim.world, path);
    m.task = { kind: 'drive', herd: h.id, corral: c.id, purpose, dest };
    h.state = 'driven';
    return true;
  }

  /** Cadenced step (once per sim-second). */
  step(dtMin: number) {
    const sim = this.sim, w = sim.world;
    // Grass regrows on grazed hexes (only those are tracked).
    for (const [i, g] of this.grass) {
      const cap = this.capacity(i);
      const f = w.fertility[i];
      const next = Math.min(cap, g + f * f * HERD_RATES.grassRegrow * dtMin);
      if (next >= cap) this.grass.delete(i); else this.grass.set(i, next);
    }
    for (const h of [...this.list]) {
      if (h.state === 'driven' || h.state === 'working') continue;
      const home = h.home >= 0 ? this.corral(h.home) : undefined;
      const ranchers = home && BUILDING_TYPES[home.kind].industry === 'ranch' ? home.workers : 0;
      let fed = false;
      if (h.state === 'grazing') {
        const cap = this.capacity(h.hex);
        const g = this.grassAt(h.hex);
        const eat = h.size * HERD_RATES.eatPerCow * dtMin;
        fed = g >= eat && cap > 0;
        if (cap > 0) this.grass.set(h.hex, Math.max(0, g - eat));
        // Low on grass: a rancher moves the herd on (to fresh grass, else into the corral).
        if (home && ranchers > this.drivesFrom(home) && (cap === 0 || this.grassAt(h.hex) < cap * HERD_RATES.moveBelow)) {
          const fresh = this.freshHex(home, h.hex);
          if (fresh >= 0) this.drive(h, home, fresh, 'graze');
          else if (this.pennedAt(home) + h.size <= CORRAL_CAP) this.drive(h, home, home.hex, 'pen');
        }
      } else if (h.state === 'penned' && home) {
        // Penned cattle eat: grain from nearby fields (stored at the corral), then the
        // faction's grain, then its vegetables.
        let need = h.size * HERD_RATES.feedPerCow * dtMin;
        const grain = Math.min(need, home.store.grain ?? 0);
        home.store.grain = (home.store.grain ?? 0) - grain;
        need -= grain;
        const stock = sim.stocks[h.faction];
        for (const food of ['grain', 'veg'] as const) {
          const v = Math.min(need, stock[food]);
          stock[food] -= v;
          sim.economy.consumed(food, v, h.faction);
          need -= v;
        }
        fed = need <= 1e-6;
        // Fresh grass nearby: drive them out again.
        if (ranchers > this.drivesFrom(home)) {
          const fresh = this.freshHex(home, -1);
          if (fresh >= 0) this.drive(h, home, fresh, 'graze');
        }
      }
      if ((h.state as HerdState) === 'driven') continue;
      // Breed when fed; starve slowly when not.
      if (fed) {
        h.hunger = 0;
        const room = h.state === 'penned' && home ? CORRAL_CAP - this.pennedAt(home) : HERD_CAP - h.size;
        if (h.size >= 2 && room > 0) {
          const expect = h.size * HERD_RATES.calvesPerCow * dtMin * SIM_TUNABLES.productionScale;
          const born = Math.min(room, Math.floor(expect) + (sim.rng() < expect % 1 ? 1 : 0));
          h.size += born;
        }
      } else {
        h.hunger += dtMin;
        if (h.hunger >= 2 && sim.rng() < dtMin) h.size--;
      }
    }
    this.replaceCarts();
    this.prune();
  }

  /** Settlements short of ox carts get a new one: a rancher drives cattle to the centre. */
  private replaceCarts() {
    const sim = this.sim, w = sim.world;
    for (const s of w.settlements) {
      const want = s.tier; // hamlet 0, village 1, town 2
      if (!want) continue;
      const have = sim.movers.filter((m) => m.type === MOVER_TYPES.cart && m.owner === s.id).length
        + sim.movers.filter((m) => m.task?.kind === 'drive' && m.task.purpose === 'cart' && this.corral(m.task.corral)?.settlement === s.id).length;
      if (have >= want) continue;
      const corrals = w.buildings.filter((b) => BUILDING_TYPES[b.kind].industry === 'ranch' && b.settlement === s.id && b.workers > this.drivesFrom(b));
      for (const c of corrals) {
        const h = this.list.find((x) => x.home === c.id && x.size >= 3 && (x.state === 'grazing' || x.state === 'penned'));
        if (h && this.drive(h, c, s.center, 'cart')) break;
      }
    }
  }

  /** A drive arrived. Returns true when the herd mover should be removed. */
  arrive(m: Mover): boolean {
    const t = m.task;
    if (!t || t.kind !== 'drive') return false;
    const sim = this.sim;
    const h = this.list.find((x) => x.id === t.herd);
    if (!h) return true;
    h.hex = t.dest;
    h.size = m.cargo.livestock ?? h.size;
    if (t.purpose === 'pen') h.state = 'penned';
    else h.state = 'grazing';
    if (t.purpose === 'cart' && h.size > 0) {
      const c = this.corral(t.corral);
      const cart = sim.spawnMover(MOVER_TYPES.cart, t.dest);
      cart.owner = c?.settlement ?? -1;
      cart.faction = h.faction;
      h.size -= 1; // the ox now pulls the cart
    }
    this.prune();
    return true;
  }

  /** Carts wear as they travel; a broken cart is removed (its settlement will want a new one). */
  wear(m: Mover, hexes: number) {
    if (m.type !== MOVER_TYPES.cart || hexes <= 0) return;
    m.health -= hexes * HERD_RATES.cartWearPerHex;
  }

  /** Snapshot for the renderer: [id, hex, size, state, home, grass, grassCapacity] each. */
  snapshot(): Float32Array {
    const out = new Float32Array(this.list.length * HERD_STRIDE);
    this.list.forEach((h, k) => {
      const o = k * HERD_STRIDE;
      out[o] = h.id; out[o + 1] = h.hex; out[o + 2] = h.size; out[o + 3] = HERD_STATE_CODES[h.state];
      out[o + 4] = h.home; out[o + 5] = this.grassAt(h.hex); out[o + 6] = this.capacity(h.hex);
    });
    return out;
  }
}

export const HERD_STRIDE = 7;
