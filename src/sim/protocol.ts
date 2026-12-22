// Messages between the main thread (render/UI) and the sim. The UI never mutates sim state:
// it sends Commands (the AI factions will use the same Command API) and clock changes.
import type { Stockpile } from './resources';
import type { Building, Road, Settlement } from './settlements';

export type Command = { kind: 'digCanal'; i: number };
export type CommandResult = { ok: true; dirty: number[] } | { ok: false; reason: string };

export type ToWorker =
  | { type: 'init'; seed: number; w: number; h: number; tickMs: number }
  | { type: 'cmd'; cmd: Command }
  /** speed: sim seconds per real second (0 = paused). */
  | { type: 'clock'; speed: number };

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
}

export interface TickMessage {
  type: 'tick';
  tick: number;
  tickMs: number;
  speed: number;
  stock: Stockpile;
  /** See Simulation.moverSnapshot(). */
  movers: Float32Array;
  /** Mean real time spent per sim tick during the last batch. */
  stepMs: number;
  /** Ticks run in the last batch. */
  batch: number;
}

export type FromWorker = WorldMessage | HexUpdateMessage | TickMessage | { type: 'rejected'; reason: string };
