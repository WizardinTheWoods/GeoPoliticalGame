// Global sim constants that dev tools may change at runtime (via the 'tune' message, applied
// between ticks). They are game configuration: same seed + same tunables + same commands =
// same game. Rendering has its own set in render/tunables.ts.

export const SIM_TUNABLES = {
  /** Land movement cost multiplier on road hexes (0.5 = twice as fast). */
  roadMult: 0.5,
  /** Cost for land movers to ford a river or canal without a bridge. */
  fordCost: 3,
  /** Multiplies every mover's speed. */
  moverSpeedScale: 1,
  /** Creative mode: building tools cost nothing. */
  creativeFree: 1,
  /** Multiplies all production (farms, mills, cattle, woodcutting, sawmills). */
  productionScale: 1,
  /** Sim-minutes for a felled forest hex to regrow one density step. */
  regrowMinutes: 3,
  /** Factions recruit, raid and fight (1) or live in peace (0). */
  warfare: 1,
  /** Multiplies every settlement's garrison size. */
  garrisonScale: 1,
  /** Sim-minutes between a settlement's raids (randomised ±25%). */
  raidMinutes: 3,
  /** Traders a caravan waits for before it sets out (pooled cargo: capacity × members). */
  caravanSize: 6,
};
export type SimTunableKey = keyof typeof SIM_TUNABLES;

export interface TunableDef<K extends string> {
  key: K;
  label: string;
  min: number;
  max: number;
  step: number;
}

export const SIM_TUNABLE_DEFS: TunableDef<SimTunableKey>[] = [
  { key: 'roadMult', label: 'Road cost multiplier', min: 0.1, max: 1, step: 0.05 },
  { key: 'fordCost', label: 'River ford cost', min: 1, max: 10, step: 0.5 },
  { key: 'moverSpeedScale', label: 'Mover speed ×', min: 0.1, max: 5, step: 0.1 },
  { key: 'creativeFree', label: 'Creative tools free (1/0)', min: 0, max: 1, step: 1 },
  { key: 'productionScale', label: 'Production ×', min: 0, max: 10, step: 0.1 },
  { key: 'regrowMinutes', label: 'Forest regrowth (min per step)', min: 0.2, max: 30, step: 0.2 },
  { key: 'warfare', label: 'Warfare on (1/0)', min: 0, max: 1, step: 1 },
  { key: 'garrisonScale', label: 'Garrison size ×', min: 0, max: 5, step: 0.25 },
  { key: 'raidMinutes', label: 'Minutes between raids', min: 0.5, max: 30, step: 0.5 },
  { key: 'caravanSize', label: 'Caravan size (traders)', min: 1, max: 12, step: 1 },
];

export function setSimTunable(key: string, value: number): boolean {
  const def = SIM_TUNABLE_DEFS.find((d) => d.key === key);
  if (!def || !Number.isFinite(value)) return false;
  SIM_TUNABLES[def.key] = Math.min(def.max, Math.max(def.min, value));
  return true;
}
