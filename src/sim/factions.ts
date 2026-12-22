// Races and the factions (civilisations) built from them. Races differ in numbers, not code:
// a race is a table row. Each faction has its own stockpile, settlements and soldiers.

import type { FoodKey } from './resources';

export const RACE_KEYS = ['human', 'elf', 'orc', 'dwarf'] as const;
export type RaceKey = (typeof RACE_KEYS)[number];

export interface Race {
  name: string;
  plural: string;
  /** Banner and unit colour. */
  color: string;
  /** Multiplies the damage its soldiers deal. */
  strength: number;
  /** Multiplies how fast new residents move in. */
  growth: number;
  /** Foods it eats. */
  diet: readonly FoodKey[];
  /** Share of recruits that become archers. */
  archerShare: number;
  /** How far its archers shoot, in hexes. */
  archerRange: number;
}

export const RACES: Record<RaceKey, Race> = {
  human: { name: 'Human', plural: 'Humans', color: '#3f6aa3', strength: 1.0, growth: 1.0, diet: ['grain', 'veg', 'meat'], archerShare: 0.3, archerRange: 2 },
  elf: { name: 'Elf', plural: 'Elves', color: '#3f9a52', strength: 0.9, growth: 0.4, diet: ['grain', 'veg', 'meat'], archerShare: 0.7, archerRange: 3 },
  orc: { name: 'Orc', plural: 'Orcs', color: '#a8402e', strength: 1.4, growth: 1.4, diet: ['meat'], archerShare: 0.15, archerRange: 2 },
  dwarf: { name: 'Dwarf', plural: 'Dwarves', color: '#b08a3a', strength: 1.2, growth: 0.7, diet: ['meat', 'veg'], archerShare: 0.2, archerRange: 2 },
};

/** Who fights whom (both ways). */
const ENEMIES: readonly (readonly [RaceKey, RaceKey])[] = [['elf', 'dwarf'], ['orc', 'human'], ['orc', 'elf']];

export function racesHostile(a: RaceKey, b: RaceKey): boolean {
  return ENEMIES.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

export interface Faction {
  id: number;
  race: RaceKey;
  name: string;
}

/** The player's faction (the top bar shows it by default). */
export const PLAYER_FACTION = 0;

/** One faction per race, in RACE_KEYS order (so the humans are faction 0, the player). */
export function makeFactions(): Faction[] {
  return RACE_KEYS.map((race, id) => ({ id, race, name: RACES[race].plural }));
}
