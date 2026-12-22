// Every resource amount and every vehicle's cargo capacity is measured in the same unit,
// the cargo unit (CU). One CU is "one standard load" of anything. This keeps stockpiles,
// wagons, boats and (later) trains interchangeable. Each faction keeps its own stockpile.

export const RESOURCES = ['wood', 'gold', 'copper', 'iron', 'grain', 'veg', 'meat', 'livestock', 'weapons', 'armor'] as const; // top-bar order
export type ResourceKey = (typeof RESOURCES)[number];
export type Stockpile = Record<ResourceKey, number>;

/** The three foods. Each race eats some of them (factions.ts RACES[r].diet). */
export const FOODS = ['grain', 'veg', 'meat'] as const;
export type FoodKey = (typeof FOODS)[number];

/** Everything a mover can carry: the resources plus raw logs (felled timber on its way to a sawmill). */
export const CARGO_KEYS = [...RESOURCES, 'logs'] as const;
export type CargoKey = (typeof CARGO_KEYS)[number];
export const CARGO_NAMES: Record<CargoKey, string> = {
  wood: 'Wood', gold: 'Gold', copper: 'Copper', iron: 'Iron', grain: 'Grain', veg: 'Vegetables', meat: 'Meat',
  livestock: 'Livestock', weapons: 'Weapons', armor: 'Armour', logs: 'Logs',
};

export const RESOURCE_INFO: Record<ResourceKey, { name: string; source: string }> = {
  wood: { name: 'Wood', source: 'sawmills (logs from woodcutters)' },
  gold: { name: 'Gold', source: 'gold mines' },
  copper: { name: 'Copper', source: 'copper mines' },
  iron: { name: 'Iron', source: 'iron mines' },
  grain: { name: 'Grain', source: 'wheat fields, milled at windmills' },
  veg: { name: 'Vegetables', source: 'vegetable fields' },
  meat: { name: 'Meat', source: 'butchers (cattle), and orc kills' },
  livestock: { name: 'Livestock', source: 'the cattle in your herds (their total head count)' },
  weapons: { name: 'Weapons', source: 'blacksmiths (iron and wood)' },
  armor: { name: 'Armour', source: 'blacksmiths (iron and wood)' },
};

/** Starting stockpile for every faction. */
export const START_STOCK: Stockpile = {
  wood: 150, gold: 20, copper: 40, iron: 25, grain: 120, veg: 120, meat: 120, livestock: 0, weapons: 0, armor: 0,
};
