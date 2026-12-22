// Messages between the main thread (render/UI) and the sim. The UI never mutates sim state:
// it sends Commands (the AI factions will use the same Command API) and clock changes.
import type { Stockpile } from './resources';
import type { Faction } from './factions';
import type { Building, Road, Settlement } from './settlements';

import type { BuildingKind } from './settlements';
import type { MapGenOptions } from './mapgen';

/** Everything the player (or, later, an AI faction) can do to the world. */
export type Command =
  | { kind: 'digCanal'; i: number }
  | { kind: 'build'; i: number; building: BuildingKind }
  | { kind: 'demolish'; i: number }
  | { kind: 'road'; i: number }
  | { kind: 'removeRoad'; i: number }
  | { kind: 'chop'; i: number }
  | { kind: 'plant'; i: number }
  | { kind: 'field'; i: number; crop: 'wheat' | 'greens' }
  | { kind: 'cattle'; i: number }
  | { kind: 'spawn'; i: number; mover: string };
/** `dirty`: hexes whose drawing changed. `lists`: the building or road lists changed. */
export type CommandResult = { ok: true; dirty: number[]; lists?: boolean } | { ok: false; reason: string };

export type ToWorker =
  | { type: 'init'; seed: number; w: number; h: number; tickMs: number; gen?: MapGenOptions }
  | { type: 'cmd'; cmd: Command }
  /** speed: sim seconds per real second (0 = paused). tickMs: change the tick length. */
  | { type: 'clock'; speed?: number; tickMs?: number }
  /** Change a sim tunable (dev tools). */
  | { type: 'tune'; key: string; value: number };

export interface WorldMessage {
  type: 'world';
  seed: number;
  w: number;
  h: number;
  terrain: Uint8Array;
  ground: Uint8Array;
  biome: Uint8Array;
  /** °C, rounded. */
  temperature: Int8Array;
  fertility: Float32Array;
  forest: Uint8Array;
  deposit: Uint8Array;
  canalLinks: Uint8Array;
  /** Persistent elevation map 0..1. */
  altitude: Float32Array;
  road: Uint8Array;
  landUse: Uint8Array;
  settlements: Settlement[];
  buildings: Building[];
  roads: Road[];
  factions: Faction[];
  genMs: number;
}

export interface HexUpdateMessage {
  type: 'hexes';
  idx: Int32Array;
  terrain: Uint8Array;
  ground: Uint8Array;
  fertility: Float32Array;
  forest: Uint8Array;
  deposit: Uint8Array;
  canalLinks: Uint8Array;
  landUse: Uint8Array;
  road: Uint8Array;
  /** Present when the building or road lists changed. */
  buildings?: Building[];
  roads?: Road[];
}

export interface TickMessage {
  type: 'tick';
  tick: number;
  tickMs: number;
  speed: number;
  /** Per faction (index = faction id). */
  factions: FactionTick[];
  /** See Simulation.moverSnapshot(). */
  movers: Float32Array;
  /** Building state, BUILDING_STRIDE floats each (economy.ts snapshot). */
  buildings: Float32Array;
  /** Herds, HERD_STRIDE floats each (herds.ts snapshot). */
  herds: Float32Array;
  /** Mean real time spent per sim tick during the last batch. */
  stepMs: number;
  /** Ticks run in the last batch. */
  batch: number;
}

export interface FactionTick {
  stock: Stockpile;
  population: number;
  employed: number;
  soldiers: number;
  /** Share of the food need met (0..1). */
  fed: number;
  /** Net change per sim-minute, per resource. */
  rates: Record<string, number>;
}

export type FromWorker = WorldMessage | HexUpdateMessage | TickMessage | { type: 'rejected'; reason: string };
