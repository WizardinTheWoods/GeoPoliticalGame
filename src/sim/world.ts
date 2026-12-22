import { buildNeighbors } from './hex';
import { BIOMES, T, TERRAIN, isFresh, isLand, type WaterKind } from './terrain';
import type { Road, Settlement } from './settlements';
import type { Building } from './buildings';
import type { Herd } from './herds';
import { makeFactions, type Faction } from './factions';

/**
 * Tier-0 "field" state: one entry per hex, stored as typed arrays (struct-of-arrays).
 * Index i = row * w + col (odd-r offset layout, see hex.ts). Written by mapgen once and by
 * sim commands afterwards. Nothing here changes per tick.
 */
export class World {
  readonly n: number;
  /** Landform or water body (T.*). */
  readonly terrain: Uint8Array;
  /** The landform under a canal or river (what the hex was before it became water). */
  readonly ground: Uint8Array;
  /** Climate/vegetation (B.*). Kept under rivers and canals. MARINE for ocean and lakes. */
  readonly biome: Uint8Array;
  /** Mean temperature in °C, from latitude and altitude. */
  readonly temperature: Float32Array;
  readonly elevation: Float32Array;
  /** Persistent elevation map, 0 at sea level to 1 at the highest peaks (percentile-curved). */
  readonly altitude: Float32Array;
  readonly moisture: Float32Array;
  readonly fertility: Float32Array;
  /** Forest cover density 0..3, drawn as a tree overlay (not entities). */
  readonly forest: Uint8Array;
  readonly deposit: Uint8Array;
  /** Canal channels: bit d set = this canal hex is linked toward direction d. Canals form paths, not lattices. */
  readonly canalLinks: Uint8Array;
  /** 1 where a road runs through the hex (land movers go twice as fast). */
  readonly road: Uint8Array;
  /** What a settlement uses the hex for (LAND_USE.*). */
  readonly landUse: Uint8Array;
  /** River flow: the next hex downstream (from the river's carve order), or -1. */
  readonly flow: Int32Array;
  nextBuildingId = 0;
  /** Herds of cattle (entities). The livestock resource is the sum of their sizes. */
  herds: Herd[] = [];
  /** Civilisations, one per race (factions.ts). Settlements belong to one. */
  readonly factions: Faction[] = makeFactions();
  nextHerdId = 0;
  readonly nbr: Int32Array;
  settlements: Settlement[] = [];
  buildings: Building[] = [];
  roads: Road[] = [];

  constructor(readonly w: number, readonly h: number) {
    const n = (this.n = w * h);
    this.terrain = new Uint8Array(n);
    this.ground = new Uint8Array(n);
    this.biome = new Uint8Array(n);
    this.temperature = new Float32Array(n);
    this.elevation = new Float32Array(n);
    this.altitude = new Float32Array(n);
    this.moisture = new Float32Array(n);
    this.fertility = new Float32Array(n);
    this.forest = new Uint8Array(n);
    this.deposit = new Uint8Array(n);
    this.canalLinks = new Uint8Array(n);
    this.road = new Uint8Array(n);
    this.landUse = new Uint8Array(n);
    this.flow = new Int32Array(n).fill(-1);
    this.nbr = buildNeighbors(w, h);
  }

  col(i: number) { return i % this.w; }
  row(i: number) { return (i / this.w) | 0; }
  idx(col: number, row: number) { return row * this.w + col; }
  waterKind(i: number): WaterKind { return TERRAIN[this.terrain[i]].water; }

  hasFreshNeighbor(i: number): boolean {
    for (let d = 0; d < 6; d++) {
      const j = this.nbr[i * 6 + d];
      if (j >= 0 && isFresh(this.terrain[j])) return true;
    }
    return false;
  }

  /**
   * Fertility = biome soil quality x landform multiplier, plus fresh water. Fresh water next to
   * an arid hex irrigates it (raises it to 0.55 x landform); elsewhere it adds 0.15.
   */
  computeFertility(i: number): void {
    const t = this.terrain[i];
    if (!isLand(t) || t === T.MOUNTAIN) { this.fertility[i] = 0; return; }
    const b = BIOMES[this.biome[i]];
    const mult = TERRAIN[t].fertilityMult;
    let f = b.fertility * mult;
    if (b.fertility > 0 && this.hasFreshNeighbor(i)) f = b.arid ? Math.max(f, 0.55 * mult) : f + 0.15;
    this.fertility[i] = Math.min(1, f);
  }

  /**
   * May a boat move from i to its neighbour j (in direction d)? Water to water is always fine,
   * except that a step into or out of a canal must follow a dug channel link.
   */
  waterStepOk(i: number, d: number, j: number): boolean {
    if (this.terrain[i] === T.CANAL && !(this.canalLinks[i] & (1 << d))) return false;
    if (this.terrain[j] === T.CANAL && !(this.canalLinks[j] & (1 << ((d + 3) % 6)))) return false;
    return true;
  }

  isIrrigatedArid(i: number): boolean {
    return isLand(this.terrain[i]) && BIOMES[this.biome[i]].arid && this.fertility[i] > 0.3;
  }
}

export interface Components {
  /** Component id per hex, -1 where not passable. */
  label: Int32Array;
  /** Hex indices of each component. */
  cells: number[][];
}

/**
 * Connected components of hexes where `passable(i)` is true and steps satisfy `canStep`.
 * Used to keep destinations reachable.
 */
export function labelComponents(world: World, passable: (i: number) => boolean,
  canStep: (i: number, d: number, j: number) => boolean = () => true): Components {
  const label = new Int32Array(world.n).fill(-1);
  const cells: number[][] = [];
  const stack: number[] = [];
  for (let s = 0; s < world.n; s++) {
    if (label[s] >= 0 || !passable(s)) continue;
    const id = cells.length;
    const list: number[] = [];
    cells.push(list);
    label[s] = id;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      list.push(i);
      for (let d = 0; d < 6; d++) {
        const j = world.nbr[i * 6 + d];
        if (j >= 0 && label[j] < 0 && passable(j) && canStep(i, d, j)) { label[j] = id; stack.push(j); }
      }
    }
  }
  return { label, cells };
}
