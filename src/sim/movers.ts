import type { CargoKey } from './resources';
import { BIOMES, T, TERRAIN, WATER, isLand, type WaterKind } from './terrain';
import { SIM_TUNABLES } from './tunables';
import type { World } from './world';

/**
 * A mover is any entity that travels hex to hex: traders, boats, later settlers, armies,
 * wagons and trains. Every mover type has health and a cargo capacity in CU (see resources.ts).
 * Subclasses only decide where a mover may go and what each hex costs to enter.
 *
 * Movers are plain data advanced by the movement system in Simulation.step(). They never run
 * their own timers or loops (see docs/ARCHITECTURE.md, "one clock").
 */
export abstract class MoverType {
  constructor(
    readonly key: string,
    readonly name: string,
    readonly maxHealth: number,
    /** Cargo capacity in CU. */
    readonly cargoCapacity: number,
    /** Hexes per second on cost-1 terrain at full health. */
    readonly speed: number,
    /** People needed to operate it (drivers, sailors). Assigned from the population later. */
    readonly crew: number = 1,
  ) {}
  /** Cheapest possible enterCost; lets A* keep an admissible heuristic. */
  get minCost(): number { return 1; }
  abstract canEnter(world: World, i: number): boolean;
  /** Cost of entering hex i, >= 1. Time to cross a hex = cost / speed. */
  enterCost(_world: World, _i: number): number { return 1; }
  /** May the mover step from i to neighbour j (direction d)? For edge rules such as canal channels. */
  canStep(_world: World, _i: number, _d: number, _j: number): boolean { return true; }
}

export class BoatType extends MoverType {
  constructor(key: string, name: string, maxHealth: number, cargoCapacity: number, speed: number,
    readonly waters: readonly WaterKind[], crew: number) {
    super(key, name, maxHealth, cargoCapacity, speed, crew);
  }
  canEnter(world: World, i: number): boolean {
    return this.waters.includes(world.waterKind(i));
  }
  canStep(world: World, i: number, d: number, j: number): boolean {
    return world.waterStepOk(i, d, j);
  }
}

/**
 * Walks over land. Can ford rivers and canals (slowly). Mountains and glaciers are impassable.
 * Roads halve the cost of a hex (a road across a river is a bridge: no ford penalty).
 */
export class LandType extends MoverType {
  static get FORD_COST() { return SIM_TUNABLES.fordCost; }
  static get ROAD_MULT() { return SIM_TUNABLES.roadMult; }
  override get minCost(): number { return LandType.ROAD_MULT; }
  canEnter(world: World, i: number): boolean {
    const t = world.terrain[i];
    if (t === T.RIVER || t === T.CANAL) return true;
    return isLand(t) && t !== T.MOUNTAIN && Number.isFinite(BIOMES[world.biome[i]].moveCost);
  }
  enterCost(world: World, i: number): number {
    const t = world.terrain[i];
    const road = world.road[i] === 1;
    if (world.waterKind(i) !== WATER.NONE) return road ? LandType.ROAD_MULT : LandType.FORD_COST;
    const base = Math.max(1, BIOMES[world.biome[i]].moveCost * TERRAIN[t].moveMult);
    return road ? Math.max(LandType.ROAD_MULT, base * LandType.ROAD_MULT) : base;
  }
}

/** Wheeled land vehicles (ox carts): can't ford. They cross rivers and canals only on a bridge. */
export class WheeledType extends LandType {
  canEnter(world: World, i: number): boolean {
    const t = world.terrain[i];
    if (t === T.RIVER || t === T.CANAL) return world.road[i] === 1;
    return super.canEnter(world, i);
  }
}

/**
 * Capacity ladder: a trader on foot carries some, an ox cart more, river barges more again,
 * and sea ships the most. Crew = people needed to run it.
 */
export const MOVER_TYPES = {
  /** A rancher driving a herd (the cattle ride as 'livestock' cargo). */
  herd: new LandType('herd', 'Herd and rancher', 30, 25, 0.7, 1),
  /** A townsperson on foot: errands between buildings, woodcutting trips. */
  person: new LandType('person', 'Person', 10, 10, 1.2, 0),
  /** Traders travel in caravans: one mover with `members` traders, cargo capacity pooled. */
  trader: new LandType('trader', 'Trader', 25, 40, 1.5, 1),
  /** Foot soldiers (melee: they hit the hex they stand on and its neighbours). */
  soldier: new LandType('soldier', 'Soldier', 40, 0, 1.0, 0),
  /** Archers shoot anything within their race's range (2 hexes, 3 for elves). */
  archer: new LandType('archer', 'Archer', 30, 0, 1.0, 0),
  /** Slow, heavy, and wheeled: bridges only. */
  cart: new WheeledType('cart', 'Ox cart', 40, 80, 0.7, 1),
  riverBoat: new BoatType('riverBoat', 'River barge', 40, 120, 1.2, [WATER.FRESH], 2),
  ship: new BoatType('ship', 'Cog', 100, 300, 2.0, [WATER.SALT], 6),
  /** Logs lashed together and floated downstream to a sawmill. No crew: the river carries it. */
  logRaft: new BoatType('logRaft', 'Log raft', 20, 40, 0.8, [WATER.FRESH], 0),
} as const;
export type MoverKey = keyof typeof MOVER_TYPES;
export const MOVER_KEYS = Object.keys(MOVER_TYPES) as MoverKey[];

/** Mover lifecycle. See the state diagram in docs/ARCHITECTURE.md. */
export type MoverState = 'idle' | 'moving';

/**
 * What a mover is doing for the economy (economy.ts). Movers without a task wander between
 * settlements (placeholder routing). Building references are building ids.
 */
export type MoverTask =
  | { kind: 'errand'; home: number; target: number; phase: 'go' | 'return' }
  | { kind: 'chop'; home: number; forestHex: number; phase: 'go' | 'chopping' | 'return'; until: number }
  | { kind: 'haul'; from: number; to: number; phase: 'pickup' | 'deliver' }
  | { kind: 'raft'; from: number; to: number }
  | { kind: 'drive'; herd: number; corral: number; purpose: 'graze' | 'pen' | 'cart'; dest: number }
  /** Soldiers: guard their settlement, or raid an enemy one and come home (military.ts). */
  | { kind: 'guard'; home: number }
  | { kind: 'raid'; home: number; target: number; phase: 'go' | 'return' }
  /** Caravans: gather traders at a settlement, then travel to another and trade (caravans.ts). */
  | { kind: 'caravan'; at: number; phase: 'gather' | 'travel'; until: number; dest: number };
export const TASK_CODES = { none: 0, errand: 1, chop: 2, haul: 3, raft: 4, drive: 5, guard: 6, raid: 7, caravan: 8 } as const;

/** Combat numbers per unit type. Archer range comes from the race (factions.ts). */
export const UNIT_STATS: Partial<Record<string, { damage: number }>> = {
  soldier: { damage: 8 },
  archer: { damage: 5 },
};
export const EQUIP = { WEAPONS: 1, ARMOR: 2 } as const;

export class Mover {
  health: number;
  readonly cargo: Partial<Record<CargoKey, number>> = {};
  path: number[] = [];
  /** Cost of entering each path hex (parallel to path). */
  private costs: number[] = [];
  /** Index into path of the hex the mover is leaving. */
  seg = 0;
  /** 0..1 progress toward path[seg + 1]. */
  progress = 0;
  task: MoverTask | null = null;
  /** Settlement that owns it (ox carts), or -1. */
  owner = -1;
  /** Faction it belongs to (soldiers, caravans), or -1. */
  faction = -1;
  /** Caravans: traders travelling together. Cargo capacity is pooled (capacity × members). */
  members = 1;
  /** Soldiers: EQUIP bits (weapons raise damage dealt, armour lowers damage taken). */
  equip = 0;

  constructor(readonly id: number, readonly type: MoverType, public at: number) {
    this.health = type.maxHealth;
  }

  get state(): MoverState { return this.seg < this.path.length - 1 ? 'moving' : 'idle'; }
  get moving(): boolean { return this.state === 'moving'; }
  get next(): number { return this.moving ? this.path[this.seg + 1] : this.at; }
  /** The hex `k` steps back along the path (for drawing a caravan strung out behind its head). */
  back(k: number): number { return this.path.length ? this.path[Math.max(0, this.seg - k)] : this.at; }
  /** Pooled cargo capacity in CU. */
  get capacity(): number { return this.type.cargoCapacity * this.members; }

  get cargoUsed(): number {
    let s = 0;
    for (const v of Object.values(this.cargo)) s += v ?? 0;
    return s;
  }

  /** Loads up to `amount` CU and returns how much fit. */
  load(res: CargoKey, amount: number): number {
    const fit = Math.max(0, Math.min(amount, this.capacity - this.cargoUsed));
    this.cargo[res] = (this.cargo[res] ?? 0) + fit;
    return fit;
  }

  setPath(world: World, path: number[]) {
    this.path = path;
    this.costs = path.map((i) => this.type.enterCost(world, i));
    this.seg = 0;
    this.progress = 0;
  }

  /** Damaged movers slow down, to a minimum of half speed. */
  get effectiveSpeed(): number {
    return this.type.speed * SIM_TUNABLES.moverSpeedScale * (0.5 + 0.5 * (this.health / this.type.maxHealth));
  }

  /** Hexes per second along the current segment (speed / cost of the hex being entered). */
  get segmentSpeed(): number {
    return this.moving ? this.effectiveSpeed / this.costs[this.seg + 1] : 0;
  }

  /** Called once per tick by the movement system. Returns how many hexes it entered. */
  advance(dt: number): number {
    let entered = 0;
    while (dt > 0 && this.moving) {
      const rate = this.segmentSpeed;
      const need = (1 - this.progress) / rate;
      if (need > dt) { this.progress += rate * dt; return entered; }
      dt -= need;
      this.progress = 0;
      this.seg++;
      this.at = this.path[this.seg];
      entered++;
    }
    return entered;
  }
}
