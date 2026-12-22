import { hexDistance } from './hex';
import { MOVER_TYPES } from './movers';
import { PathFinder } from './path';
import { hash2, streamSeed } from './rng';
import { B, T } from './terrain';
import type { World } from './world';

// One-time settlement placement: where people already live when the game starts.
// Sites are scored from the finished landscape and chosen greedily with spacing; each
// settlement lays out housing, a windmill, fields and roads around its centre. Everything is
// derived from named hash streams, so the same seed always gives the same towns.

export const LAND_USE = {
  NONE: 0,
  PLAZA: 1,
  HOUSING: 2,
  WHEAT: 3,
  GREENS: 4,
  WINDMILL: 5,
} as const;
export type LandUse = (typeof LAND_USE)[keyof typeof LAND_USE];

export const BUILDING = {
  HOUSE_SMALL: 0,
  HOUSE: 1,
  HOUSE_LARGE: 2,
  WINDMILL: 3,
} as const;
export type BuildingKind = (typeof BUILDING)[keyof typeof BUILDING];
export const BUILDING_NAMES = ['Small house', 'House', 'Large house', 'Windmill'] as const;

/**
 * Sub-hex slots a building can stand in. Slot 0 is the centre (one big building per hex);
 * slots 1-2 split the hex in two; slots 3-5 in three. The renderer maps slots to pixels.
 */
export interface Building {
  kind: BuildingKind;
  hex: number;
  slot: number;
  /** Cosmetic variant (roof colour, gable or ridge, chimney). */
  variant: number;
  settlement: number;
}

export const TIER_NAMES = ['Hamlet', 'Village', 'Town'] as const;

export interface Settlement {
  id: number;
  center: number;
  /** 0 hamlet, 1 village, 2 town. */
  tier: number;
  /** Hexes the settlement occupies (housing, plaza, windmill). */
  hexes: number[];
  fields: number[];
}

/** A road between two settlements, as a hex path. */
export interface Road {
  from: number;
  to: number;
  path: number[];
}

const HOUSING_HEXES = [2, 5, 9];
const FIELD_HEXES = [3, 6, 9];

export function generateSettlements(world: World, seed: number): void {
  const { n, terrain, biome, fertility, forest, landUse, nbr } = world;
  const salt = streamSeed(seed, 'settlements');
  const h = (i: number, k: number) => hash2(i, k, salt);
  const buildable = (i: number) =>
    (terrain[i] === T.FLAT || terrain[i] === T.HILLS) && biome[i] !== B.GLACIER && landUse[i] === LAND_USE.NONE;

  // 1. Score candidate sites: fertile flat land, better beside fresh water or the coast.
  const candidates: { i: number; score: number }[] = [];
  let landHexes = 0;
  for (let i = 0; i < n; i++) {
    if (terrain[i] !== T.OCEAN && terrain[i] !== T.LAKE) landHexes++;
    if (terrain[i] !== T.FLAT || fertility[i] < 0.5 || biome[i] === B.WETLAND) continue;
    let fresh = false, coast = false;
    for (let d = 0; d < 6; d++) {
      const j = nbr[i * 6 + d];
      if (j < 0) continue;
      if (terrain[j] === T.RIVER || terrain[j] === T.LAKE) fresh = true;
      if (terrain[j] === T.OCEAN) coast = true;
    }
    candidates.push({ i, score: fertility[i] + (fresh ? 0.25 : 0) + (coast ? 0.1 : 0) + h(i, 1) * 0.15 });
  }
  candidates.sort((a, b) => b.score - a.score || a.i - b.i);

  // 2. Greedy pick with spacing.
  const want = Math.max(4, Math.round(landHexes / 900));
  const spacing = 10;
  const centers: number[] = [];
  for (const c of candidates) {
    if (centers.length >= want) break;
    const ci = c.i;
    if (centers.some((o) => hexDistance(world.col(o), world.row(o), world.col(ci), world.row(ci)) < spacing)) continue;
    centers.push(ci);
  }

  // 3. Lay out each settlement: best sites become towns, then villages, then hamlets.
  centers.forEach((center, id) => {
    const tier = id < Math.ceil(centers.length * 0.2) ? 2 : id < Math.ceil(centers.length * 0.6) ? 1 : 0;
    const s: Settlement = { id, center, tier, hexes: [], fields: [] };
    world.settlements.push(s);

    // Hexes around the centre, nearest first (hash breaks ties so layouts vary).
    const ring = ringHexes(world, center, 4)
      .filter((r) => buildable(r.i))
      .sort((a, b) => a.d - b.d || h(a.i, 2) - h(b.i, 2));

    const housing = ring.filter((r) => r.d <= 2).slice(0, HOUSING_HEXES[tier]);
    if (tier === 2 && buildable(center)) {
      landUse[center] = LAND_USE.PLAZA;
      s.hexes.push(center);
    }
    for (const { i, d } of housing) {
      if (landUse[i] !== LAND_USE.NONE) continue;
      landUse[i] = LAND_USE.HOUSING;
      s.hexes.push(i);
      const r = h(i, 3);
      const near = d <= 1;
      // Big houses near the centre of bigger settlements; small ones on the edges.
      const pattern: number[][] = tier === 2 && near && r < 0.5 ? [[BUILDING.HOUSE_LARGE, 0]]
        : r < 0.35 ? [[BUILDING.HOUSE, 1], [BUILDING.HOUSE, 2]]
        : r < 0.7 ? [[BUILDING.HOUSE_SMALL, 3], [BUILDING.HOUSE_SMALL, 4], [BUILDING.HOUSE_SMALL, 5]]
        : [[BUILDING.HOUSE, 1], [BUILDING.HOUSE_SMALL, 4]];
      pattern.forEach(([kind, slot], k) => {
        world.buildings.push({ kind: kind as BuildingKind, hex: i, slot, variant: Math.floor(h(i, 10 + k) * 16), settlement: id });
      });
    }

    // Fields on fertile flat land just outside the houses.
    const fields = ring.filter((r) => r.d >= 2 && landUse[r.i] === LAND_USE.NONE && terrain[r.i] === T.FLAT && fertility[r.i] >= 0.4)
      .slice(0, FIELD_HEXES[tier]);
    for (const { i } of fields) {
      landUse[i] = h(i, 4) < 0.65 ? LAND_USE.WHEAT : LAND_USE.GREENS;
      s.fields.push(i);
    }

    // A windmill beside the fields for villages and towns (on hills if possible).
    if (tier >= 1) {
      const spot = ring
        .filter((r) => r.d >= 2 && landUse[r.i] === LAND_USE.NONE)
        .sort((a, b) => (terrain[b.i] === T.HILLS ? 1 : 0) - (terrain[a.i] === T.HILLS ? 1 : 0) || a.d - b.d)[0];
      if (spot) {
        landUse[spot.i] = LAND_USE.WINDMILL;
        s.hexes.push(spot.i);
        world.buildings.push({ kind: BUILDING.WINDMILL, hex: spot.i, slot: 0, variant: Math.floor(h(spot.i, 5) * 16), settlement: id });
      }
    }

    for (const i of [...s.hexes, ...s.fields]) forest[i] = 0;
  });

  // 4. Roads: link each settlement to its two nearest neighbours by land. Paths prefer existing
  //    roads (they are cheaper), so roads merge into a network instead of running in parallel.
  const finder = new PathFinder(world);
  const land = MOVER_TYPES.trader;
  const seen = new Set<string>();
  for (const a of world.settlements) {
    const near = world.settlements
      .filter((b) => b !== a)
      .map((b) => ({ b, d: hexDistance(world.col(a.center), world.row(a.center), world.col(b.center), world.row(b.center)) }))
      .sort((x, y) => x.d - y.d || x.b.id - y.b.id)
      .slice(0, 2);
    for (const { b } of near) {
      const key = a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const path = finder.find(a.center, b.center, (i) => land.canEnter(world, i), (i) => land.enterCost(world, i), undefined, land.minCost);
      if (!path || path.length > 90) continue;
      world.roads.push({ from: a.id, to: b.id, path });
      for (const i of path) world.road[i] = 1;
    }
  }
  // Settlement hexes count as road too (streets).
  for (const s of world.settlements) for (const i of s.hexes) world.road[i] = 1;
}

/** Hexes within `radius` of `center`, including the centre itself (d = 0). */
function ringHexes(world: World, center: number, radius: number): { i: number; d: number }[] {
  const out: { i: number; d: number }[] = [];
  const cc = world.col(center), cr = world.row(center);
  for (let r = Math.max(0, cr - radius); r <= Math.min(world.h - 1, cr + radius); r++) {
    for (let c = Math.max(0, cc - radius - 1); c <= Math.min(world.w - 1, cc + radius + 1); c++) {
      const d = hexDistance(cc, cr, c, r);
      if (d <= radius) out.push({ i: r * world.w + c, d });
    }
  }
  return out;
}
