// Buildings are entities: each instance has state (residents, people inside, workers, health,
// storage) on top of its type's fixed numbers. Types are table rows, so a new building is a row.
// People mostly move between buildings abstractly (numbers change); some trips are shown as
// walking sprites that leave one building and enter another (economy.ts).

export const BUILDING = {
  HOUSE_SMALL: 0,
  HOUSE: 1,
  HOUSE_LARGE: 2,
  WINDMILL: 3,
  SAWMILL: 4,
  WOODCUTTER: 5,
  ROW_HOUSE: 6,
  ANIMAL_SAWMILL: 7,
  BUTCHER: 8,
  CORRAL: 9,
  BLACKSMITH: 10,
  MINE: 11,
  CASTLE: 12,
} as const;
export type BuildingKind = (typeof BUILDING)[keyof typeof BUILDING];

export type Industry = 'none' | 'mill' | 'sawmill' | 'woodcutter' | 'butcher' | 'ranch' | 'smith' | 'mine' | 'castle';
export type StoreKey = 'logs' | 'grain' | 'animals' | 'progress';

export interface BuildingType {
  name: string;
  /** People who can live here. */
  residents: number;
  /** Workers the building can employ. */
  jobs: number;
  maxHealth: number;
  industry: Industry;
  /** Sub-hex slots this type may use (see SLOT_CONFLICTS). */
  slots: readonly number[];
  /** Storage capacity per stored good. */
  storeCap: number;
  /** Sawmills: logs sawn per worker per sim-minute, and the share of each log that becomes timber. */
  sawRate?: number;
  timberYield?: number;
  /** Draft animals the building needs to run at full speed (taken from nearby herds). */
  draftAnimals?: number;
  /** Sawmills: must be built beside a river (water wheel). */
  needsRiver?: boolean;
  /** Where it may stand: 'mountain' (castles) or on an ore 'deposit' (mines). Default: flat land or hills. */
  site?: 'mountain' | 'deposit';
  /** Damage taken by defenders standing beside it is multiplied by this (castles). */
  defense?: number;
}

export const BUILDING_TYPES: readonly BuildingType[] = [
  { name: 'Small house', residents: 4, jobs: 0, maxHealth: 60, industry: 'none', slots: [3, 4, 5], storeCap: 0 },
  { name: 'House', residents: 6, jobs: 0, maxHealth: 80, industry: 'none', slots: [1, 2], storeCap: 0 },
  { name: 'Large house', residents: 12, jobs: 0, maxHealth: 120, industry: 'none', slots: [0], storeCap: 0 },
  { name: 'Windmill', residents: 0, jobs: 3, maxHealth: 100, industry: 'mill', slots: [0], storeCap: 200 },
  { name: 'Water sawmill', residents: 0, jobs: 6, maxHealth: 120, industry: 'sawmill', slots: [0], storeCap: 400, sawRate: 5, timberYield: 0.9, needsRiver: true },
  { name: 'Woodcutter camp', residents: 0, jobs: 4, maxHealth: 50, industry: 'woodcutter', slots: [0], storeCap: 200 },
  { name: 'Row house', residents: 5, jobs: 0, maxHealth: 70, industry: 'none', slots: [6, 7, 8, 9, 10, 11, 12, 13], storeCap: 0 },
  { name: 'Animal sawmill', residents: 0, jobs: 4, maxHealth: 90, industry: 'sawmill', slots: [0], storeCap: 300, sawRate: 2, timberYield: 0.5, draftAnimals: 2 },
  { name: 'Butcher', residents: 0, jobs: 2, maxHealth: 60, industry: 'butcher', slots: [1, 2], storeCap: 10 },
  /** Ranchers work here: they drive the corral's herds to grass, pen and feed them, and bring oxen for new carts. Holds 25 head. */
  { name: 'Corral', residents: 0, jobs: 2, maxHealth: 60, industry: 'ranch', slots: [0], storeCap: 100 },
  /** Turns iron and wood into weapons and armour. */
  { name: 'Blacksmith', residents: 0, jobs: 3, maxHealth: 80, industry: 'smith', slots: [1, 2], storeCap: 0 },
  /** Digs the ore of the deposit it stands on (copper, iron or gold). */
  { name: 'Mine', residents: 0, jobs: 5, maxHealth: 80, industry: 'mine', slots: [0], storeCap: 0, site: 'deposit' },
  /** A hold carved into a mountain: houses a garrison and halves the damage its defenders take. */
  { name: 'Castle', residents: 16, jobs: 0, maxHealth: 600, industry: 'castle', slots: [0], storeCap: 0, site: 'mountain', defense: 0.5 },
];

/**
 * Which sub-hex slots overlap on screen. Slot 0 takes the whole hex; 1-2 split it in two;
 * 3-5 in three; 6-13 are two rows of four narrow terraced houses (towns).
 */
const ROW = [6, 7, 8, 9, 10, 11, 12, 13];
export const SLOT_CONFLICTS: readonly (readonly number[])[] = [
  [1, 2, 3, 4, 5, ...ROW], [0, 3, 5, ...ROW], [0, 4, 5, ...ROW], [0, 1, ...ROW], [0, 2, ...ROW], [0, 1, 2, ...ROW],
  ...ROW.map(() => [0, 1, 2, 3, 4, 5]),
];

export interface Building {
  /** Stable id (never reused), so panels and snapshots can follow a building across list changes. */
  id: number;
  kind: BuildingKind;
  hex: number;
  slot: number;
  /** Cosmetic variant (roof, gable or ridge, chimney). */
  variant: number;
  /** Settlement it belongs to, or -1. Workers come from its settlement. */
  settlement: number;
  /** People who live here. */
  residents: number;
  /** People inside right now (residents at home plus visitors). */
  inside: number;
  /** Workers currently assigned (abstract: they are counted, not walked). */
  workers: number;
  health: number;
  store: Partial<Record<StoreKey, number>>;
}

export function makeBuilding(id: number, kind: BuildingKind, hex: number, slot: number, variant: number, settlement: number, fill: number): Building {
  const t = BUILDING_TYPES[kind];
  const residents = Math.round(t.residents * fill);
  return { id, kind, hex, slot, variant, settlement, residents, inside: residents, workers: 0, health: t.maxHealth, store: {} };
}

/** First free slot on a hex for a building kind, given the buildings already there. */
export function freeSlot(existing: readonly Building[], kind: BuildingKind): number | undefined {
  const taken = new Set(existing.map((b) => b.slot));
  return BUILDING_TYPES[kind].slots.find((s) => !taken.has(s) && !SLOT_CONFLICTS[s].some((c) => taken.has(c)));
}
