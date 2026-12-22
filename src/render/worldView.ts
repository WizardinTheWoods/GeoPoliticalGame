import { buildNeighbors } from '../sim/hex';
import type { HexUpdateMessage, WorldMessage } from '../sim/protocol';
import type { RaceKey } from '../sim/factions';

/** The main thread's read-only mirror of the sim's hex fields, kept in sync by worker messages. */
export class WorldView {
  readonly w: number;
  readonly h: number;
  readonly n: number;
  readonly seed: number;
  readonly terrain: Uint8Array;
  readonly ground: Uint8Array;
  readonly biome: Uint8Array;
  readonly temperature: Int8Array;
  readonly fertility: Float32Array;
  readonly forest: Uint8Array;
  readonly deposit: Uint8Array;
  readonly canalLinks: Uint8Array;
  readonly altitude: Float32Array;
  readonly road: Uint8Array;
  readonly landUse: Uint8Array;
  readonly settlements: WorldMessage['settlements'];
  buildings: WorldMessage['buildings'];
  roads: WorldMessage['roads'];
  readonly nbr: Int32Array;
  readonly factions: WorldMessage['factions'];

  constructor(m: WorldMessage) {
    this.w = m.w; this.h = m.h; this.n = m.w * m.h; this.seed = m.seed;
    this.terrain = m.terrain; this.ground = m.ground; this.biome = m.biome; this.temperature = m.temperature;
    this.fertility = m.fertility;
    this.forest = m.forest; this.deposit = m.deposit; this.canalLinks = m.canalLinks;
    this.altitude = m.altitude; this.road = m.road; this.landUse = m.landUse;
    this.settlements = m.settlements; this.buildings = m.buildings; this.roads = m.roads;
    this.nbr = buildNeighbors(m.w, m.h);
    this.factions = m.factions;
  }

  /** Race of a building's settlement (humans for unattached buildings). */
  raceOf(b: { settlement: number }): RaceKey {
    const s = b.settlement >= 0 ? this.settlements[b.settlement] : undefined;
    return s ? this.factions[s.faction]?.race ?? 'human' : 'human';
  }

  raceOfFaction(f: number): RaceKey { return this.factions[f]?.race ?? 'human'; }

  /** Apply a hex update. Returns true when the building or road lists were replaced. */
  apply(u: HexUpdateMessage): boolean {
    u.idx.forEach((i, k) => {
      this.terrain[i] = u.terrain[k];
      this.ground[i] = u.ground[k];
      this.fertility[i] = u.fertility[k];
      this.forest[i] = u.forest[k];
      this.deposit[i] = u.deposit[k];
      this.canalLinks[i] = u.canalLinks[k];
      this.landUse[i] = u.landUse[k];
      this.road[i] = u.road[k];
    });
    if (u.buildings) this.buildings = u.buildings;
    if (u.roads) this.roads = u.roads;
    return !!(u.buildings || u.roads);
  }
}
