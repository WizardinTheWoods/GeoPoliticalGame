// What a hex IS, in three independent layers, all decided once at world generation:
//   1. terrain  — landform or water body: ocean / lake / river / canal / flat / hills / mountain
//   2. biome    — climate + vegetation (from temperature x moisture), kept even under rivers and canals
//   3. features — forest cover density and mineral deposits
// Gameplay numbers (fertility, movement cost, what can be collected) are looked up from these
// tables, so new content is a table row, not new code.

import type { ResourceKey } from './resources';

export const T = {
  OCEAN: 0,
  LAKE: 1,
  RIVER: 2,
  CANAL: 3,
  FLAT: 4,
  HILLS: 5,
  MOUNTAIN: 6,
} as const;
export type Terrain = (typeof T)[keyof typeof T];

export const WATER = { NONE: 0, FRESH: 1, SALT: 2 } as const;
export type WaterKind = (typeof WATER)[keyof typeof WATER];
export const WATER_NAMES = ['none', 'fresh', 'salt'] as const;

export interface TerrainDef {
  readonly id: Terrain;
  readonly key: string;
  readonly name: string;
  readonly water: WaterKind;
  /** Multiplies the biome's fertility (land only). */
  readonly fertilityMult: number;
  /** Multiplies the biome's land movement cost (land only). */
  readonly moveMult: number;
}

export const TERRAIN: readonly TerrainDef[] = [
  { id: T.OCEAN, key: 'ocean', name: 'Ocean', water: WATER.SALT, fertilityMult: 0, moveMult: 0 },
  { id: T.LAKE, key: 'lake', name: 'Lake', water: WATER.FRESH, fertilityMult: 0, moveMult: 0 },
  { id: T.RIVER, key: 'river', name: 'River', water: WATER.FRESH, fertilityMult: 0, moveMult: 0 },
  { id: T.CANAL, key: 'canal', name: 'Canal', water: WATER.FRESH, fertilityMult: 0, moveMult: 0 },
  { id: T.FLAT, key: 'flat', name: 'Flat', water: WATER.NONE, fertilityMult: 1, moveMult: 1 },
  { id: T.HILLS, key: 'hills', name: 'Hills', water: WATER.NONE, fertilityMult: 0.7, moveMult: 1.6 },
  { id: T.MOUNTAIN, key: 'mountain', name: 'Mountain', water: WATER.NONE, fertilityMult: 0, moveMult: 4 },
];

export const waterOf = (t: number): WaterKind => TERRAIN[t].water;
export const isFresh = (t: number) => TERRAIN[t].water === WATER.FRESH;
export const isLand = (t: number) => TERRAIN[t].water === WATER.NONE;

// ---- Biomes -----------------------------------------------------------------------
// Names and the temperature x moisture matrix are adapted from Azgaar's Fantasy Map Generator
// (MIT, (c) Max Haniyeu), src/model/physical/biomes-generator.ts. Fertility, movement cost,
// colours and resources are our own.

export const B = {
  MARINE: 0,
  HOT_DESERT: 1,
  COLD_DESERT: 2,
  SAVANNA: 3,
  GRASSLAND: 4,
  TROPICAL_SEASONAL_FOREST: 5,
  TEMPERATE_FOREST: 6,
  TROPICAL_RAINFOREST: 7,
  TEMPERATE_RAINFOREST: 8,
  TAIGA: 9,
  TUNDRA: 10,
  GLACIER: 11,
  WETLAND: 12,
} as const;
export type Biome = (typeof B)[keyof typeof B];

/** Tree sprite family used for forest cover in this biome. */
export type TreeKind = 'none' | 'broadleaf' | 'conifer' | 'snowConifer' | 'acacia';
/** Small ground detail painted on the biome's tile texture. */
export type GroundDetail = 'grass' | 'dunes' | 'cracks' | 'snow' | 'reeds' | 'none';

export interface BiomeDef {
  readonly id: Biome;
  readonly name: string;
  /** Soil quality 0..1 on flat land, before fresh-water bonus. */
  readonly fertility: number;
  /** Land movement cost per hex on flat land (1 = easy). Infinity = impassable. */
  readonly moveCost: number;
  /** Forest cover this biome tends to grow (0..3) at average / high moisture. */
  readonly forest: readonly [number, number];
  readonly tree: TreeKind;
  readonly detail: GroundDetail;
  /** Base, dither and detail colours for the pixel-art tile. */
  readonly colors: readonly [string, string, string, string];
  /** Desert-like: fresh water raises fertility to the irrigated level instead of adding a bonus. */
  readonly arid: boolean;
  /** Soil: can wheat be sown here, can vegetables, can cattle graze. */
  readonly wheat: boolean;
  readonly greens: boolean;
  readonly grazing: boolean;
}

export const BIOMES: readonly BiomeDef[] = [
  { id: B.MARINE, name: 'Marine', fertility: 0, moveCost: Infinity, forest: [0, 0], tree: 'none', detail: 'none', colors: ['#2b5d8a', '#285885', '#2f6391', '#5d8fc0'], arid: false, wheat: false, greens: false, grazing: false },
  { id: B.HOT_DESERT, name: 'Hot desert', fertility: 0.05, moveCost: 2.5, forest: [0, 0], tree: 'none', detail: 'dunes', colors: ['#e2c886', '#dcc17c', '#e8d193', '#c4a85f'], arid: true, wheat: false, greens: false, grazing: false },
  { id: B.COLD_DESERT, name: 'Cold desert', fertility: 0.12, moveCost: 2, forest: [0, 0], tree: 'none', detail: 'cracks', colors: ['#b9b38a', '#b2ac82', '#c0ba92', '#8f8a66'], arid: true, wheat: false, greens: true, grazing: true },
  { id: B.SAVANNA, name: 'Savanna', fertility: 0.45, moveCost: 1.2, forest: [0, 1], tree: 'acacia', detail: 'grass', colors: ['#c2b860', '#bab05a', '#cac067', '#9a9244'], arid: false, wheat: true, greens: true, grazing: true },
  { id: B.GRASSLAND, name: 'Grassland', fertility: 0.7, moveCost: 1, forest: [0, 1], tree: 'broadleaf', detail: 'grass', colors: ['#7fae4a', '#79a746', '#85b54f', '#5e8c35'], arid: false, wheat: true, greens: true, grazing: true },
  { id: B.TROPICAL_SEASONAL_FOREST, name: 'Tropical seasonal forest', fertility: 0.6, moveCost: 1.5, forest: [1, 2], tree: 'acacia', detail: 'grass', colors: ['#8fb540', '#88ad3c', '#96bc46', '#6b8f2c'], arid: false, wheat: true, greens: true, grazing: true },
  { id: B.TEMPERATE_FOREST, name: 'Temperate deciduous forest', fertility: 0.75, moveCost: 1.5, forest: [2, 3], tree: 'broadleaf', detail: 'grass', colors: ['#5c9a3c', '#58943a', '#62a142', '#457d2e'], arid: false, wheat: true, greens: true, grazing: true },
  { id: B.TROPICAL_RAINFOREST, name: 'Tropical rainforest', fertility: 0.55, moveCost: 2, forest: [3, 3], tree: 'broadleaf', detail: 'grass', colors: ['#4f9a32', '#4a922f', '#56a237', '#3a7a24'], arid: false, wheat: false, greens: true, grazing: false },
  { id: B.TEMPERATE_RAINFOREST, name: 'Temperate rainforest', fertility: 0.6, moveCost: 2, forest: [3, 3], tree: 'conifer', detail: 'grass', colors: ['#3f7f45', '#3b7841', '#448749', '#2f6234'], arid: false, wheat: true, greens: true, grazing: true },
  { id: B.TAIGA, name: 'Taiga', fertility: 0.25, moveCost: 2, forest: [2, 3], tree: 'snowConifer', detail: 'snow', colors: ['#5d7a4c', '#587347', '#638151', '#e8eef2'], arid: false, wheat: false, greens: true, grazing: true },
  { id: B.TUNDRA, name: 'Tundra', fertility: 0.08, moveCost: 2.5, forest: [0, 0], tree: 'none', detail: 'snow', colors: ['#9a8a68', '#938362', '#a1916f', '#e8eef2'], arid: false, wheat: false, greens: false, grazing: true },
  { id: B.GLACIER, name: 'Glacier', fertility: 0, moveCost: Infinity, forest: [0, 0], tree: 'none', detail: 'none', colors: ['#dfeef3', '#d6e8ee', '#e8f4f7', '#b8d4de'], arid: false, wheat: false, greens: false, grazing: false },
  { id: B.WETLAND, name: 'Wetland', fertility: 0.35, moveCost: 3, forest: [1, 1], tree: 'broadleaf', detail: 'reeds', colors: ['#4c8a5a', '#478354', '#529160', '#7fb0a0'], arid: false, wheat: false, greens: true, grazing: false },
];

// Rows: moisture band 0 (dry) .. 4 (wet). Columns: 20 - temperature °C, clamped 0..25.
// Values are biome ids. Adapted from Azgaar's FMG (MIT).
const BIOME_MATRIX: readonly (readonly number[])[] = [
  [1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 10],
  [3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 9, 9, 9, 9, 10, 10, 10],
  [5, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 9, 9, 9, 9, 9, 10, 10, 10],
  [5, 6, 6, 6, 6, 6, 6, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 9, 9, 9, 9, 9, 9, 10, 10, 10],
  [7, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 9, 9, 9, 9, 9, 9, 9, 10, 10],
];

/**
 * Pick a land biome. temperatureC in °C. moisture on Azgaar's scale (~0..40; bands of 5).
 * `freshNearby` (river or lake adjacent) blocks hot desert, as in Azgaar.
 */
export function biomeFor(temperatureC: number, moisture: number, lowland: boolean, freshNearby: boolean): Biome {
  if (temperatureC < -5) return B.GLACIER;
  if (temperatureC >= 25 && !freshNearby && moisture < 8) return B.HOT_DESERT;
  if (temperatureC > -2 && lowland && moisture > 23) return B.WETLAND;
  const band = Math.min((moisture / 5) | 0, 4);
  const col = Math.min(Math.max(Math.round(20 - temperatureC), 0), 25);
  return BIOME_MATRIX[band][col] as Biome;
}

/** Mineral deposits. Wood comes from forest cover and food from fertility, so they are not deposits. */
export const DEPOSIT = { NONE: 0, COPPER: 1, IRON: 2, GOLD: 3 } as const;
export const DEPOSIT_RESOURCE = [null, 'copper', 'iron', 'gold'] as const;

/** What can be gathered on a land hex, derived from its layers (for UI and, later, the economy). */
export function collectable(terrain: number, fertility: number, forest: number, deposit: number): ResourceKey[] {
  if (!isLand(terrain)) return [];
  const out: ResourceKey[] = [];
  if (fertility >= 0.2) out.push('grain', 'veg');
  if (forest > 0) out.push('wood');
  const dep = DEPOSIT_RESOURCE[deposit];
  if (dep) out.push(dep);
  return out;
}
