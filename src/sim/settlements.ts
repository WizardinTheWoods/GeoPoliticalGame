import { hexDistance } from './hex';
import { MOVER_TYPES } from './movers';
import { PathFinder } from './path';
import { hash2, streamSeed } from './rng';
import { B, T } from './terrain';
import type { World } from './world';
import { BUILDING, BUILDING_TYPES, makeBuilding, type BuildingKind } from './buildings';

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
  /** Dense town district: cobbled ground, terraced row houses. */
  URBAN: 6,
  /** (Unused: herds are entities now and graze any open grass.) */
  PASTURE: 7,
  /** A sawmill or woodcutter camp. */
  INDUSTRY: 8,
} as const;
export type LandUse = (typeof LAND_USE)[keyof typeof LAND_USE];
/** Land uses that hold buildings (they block fields, trees and canals). */
export const BUILT_USES: ReadonlySet<number> = new Set([LAND_USE.PLAZA, LAND_USE.HOUSING, LAND_USE.WINDMILL, LAND_USE.URBAN, LAND_USE.INDUSTRY]);

export { BUILDING, BUILDING_TYPES, type Building, type BuildingKind } from './buildings';
export const BUILDING_NAMES = BUILDING_TYPES.map((t) => t.name);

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
  const add = (kind: BuildingKind, i: number, slot: number, k: number, settlement: number) => {
    const b = makeBuilding(world.nextBuildingId++, kind, i, slot, Math.floor(h(i, 10 + k) * 16), settlement, 0.6 + h(i, 30 + k) * 0.4);
    world.buildings.push(b);
  };
  const forestNear = (i: number) => {
    let n2 = 0;
    for (let d = 0; d < 6; d++) { const j = nbr[i * 6 + d]; if (j >= 0 && forest[j] >= 2) n2++; }
    return n2;
  };
  const riverNear = (i: number) => {
    for (let d = 0; d < 6; d++) { const j = nbr[i * 6 + d]; if (j >= 0 && terrain[j] === T.RIVER) return true; }
    return false;
  };

  centers.forEach((center, id) => {
    const tier = id < Math.ceil(centers.length * 0.2) ? 2 : id < Math.ceil(centers.length * 0.6) ? 1 : 0;
    const s: Settlement = { id, center, tier, hexes: [], fields: [] };
    world.settlements.push(s);

    // Hexes around the centre, nearest first (hash breaks ties so layouts vary).
    const ring = ringHexes(world, center, 6)
      .filter((r) => buildable(r.i))
      .sort((a, b) => a.d - b.d || h(a.i, 2) - h(b.i, 2));

    if (tier === 2 && buildable(center)) {
      landUse[center] = LAND_USE.PLAZA;
      s.hexes.push(center);
    }
    const housing = ring.filter((r) => r.d <= 2).slice(0, HOUSING_HEXES[tier]);
    for (const { i, d } of housing) {
      if (landUse[i] !== LAND_USE.NONE) continue;
      s.hexes.push(i);
      if (tier === 2 && d <= 1) {
        // Town core: a cobbled block of terraced row houses (6-8 per hex).
        landUse[i] = LAND_USE.URBAN;
        const count = 6 + Math.floor(h(i, 3) * 3);
        for (let k = 0; k < count; k++) add(BUILDING.ROW_HOUSE, i, 6 + k, k, id);
        continue;
      }
      landUse[i] = LAND_USE.HOUSING;
      const r = h(i, 3);
      const pattern: number[][] = tier === 2 && r < 0.3 ? [[BUILDING.HOUSE_LARGE, 0]]
        : r < 0.35 ? [[BUILDING.HOUSE, 1], [BUILDING.HOUSE, 2]]
        : r < 0.7 ? [[BUILDING.HOUSE_SMALL, 3], [BUILDING.HOUSE_SMALL, 4], [BUILDING.HOUSE_SMALL, 5]]
        : [[BUILDING.HOUSE, 1], [BUILDING.HOUSE_SMALL, 4]];
      pattern.forEach(([kind, slot], k) => add(kind as BuildingKind, i, slot, k, id));
    }

    // Fields on fertile flat land just outside the houses.
    const fields = ring.filter((r) => r.d >= 2 && r.d <= 4 && landUse[r.i] === LAND_USE.NONE && terrain[r.i] === T.FLAT && fertility[r.i] >= 0.4)
      .slice(0, FIELD_HEXES[tier]);
    for (const { i } of fields) {
      landUse[i] = h(i, 4) < 0.65 ? LAND_USE.WHEAT : LAND_USE.GREENS;
      s.fields.push(i);
    }

    // A windmill beside the fields for villages and towns (on hills if possible).
    if (tier >= 1) {
      const spot = ring
        .filter((r) => r.d >= 2 && r.d <= 4 && landUse[r.i] === LAND_USE.NONE)
        .sort((a, b) => (terrain[b.i] === T.HILLS ? 1 : 0) - (terrain[a.i] === T.HILLS ? 1 : 0) || a.d - b.d)[0];
      if (spot) {
        landUse[spot.i] = LAND_USE.WINDMILL;
        s.hexes.push(spot.i);
        add(BUILDING.WINDMILL, spot.i, 0, 5, id);
      }
    }

    // Timber: a woodcutter camp at the nearest forest edge, and a sawmill for villages and towns
    // (beside a river if there is one, so log rafts can reach it).
    const camp = ring.find((r) => r.d >= 2 && landUse[r.i] === LAND_USE.NONE && forestNear(r.i) >= 2);
    if (camp) {
      landUse[camp.i] = LAND_USE.INDUSTRY;
      s.hexes.push(camp.i);
      add(BUILDING.WOODCUTTER, camp.i, 0, 6, id);
    }
    if (tier >= 1 && camp) {
      const mill = ring.filter((r) => r.d >= 1 && r.d <= 3 && landUse[r.i] === LAND_USE.NONE)
        .sort((a, b) => Number(riverNear(b.i)) - Number(riverNear(a.i)) || a.d - b.d)[0];
      if (mill) {
        landUse[mill.i] = LAND_USE.INDUSTRY;
        s.hexes.push(mill.i);
        // Beside a river: a water-powered sawmill. Otherwise oxen turn the saw.
        add(riverNear(mill.i) ? BUILDING.SAWMILL : BUILDING.ANIMAL_SAWMILL, mill.i, 0, 7, id);
      }
    }

    // Cattle: herds grazing open grass nearby. Villages and towns keep them from a corral, whose
    // ranchers move them between pastures; a hamlet's herd just grazes where it is.
    const grazeOk = (i: number) => terrain[i] === T.FLAT && landUse[i] === LAND_USE.NONE && forest[i] <= 1 &&
      (biome[i] === B.GRASSLAND || biome[i] === B.SAVANNA || biome[i] === B.TEMPERATE_FOREST || biome[i] === B.COLD_DESERT) && fertility[i] >= 0.15;
    const grazing = ring.filter((r) => r.d >= 2 && r.d <= 5 && grazeOk(r.i));
    let corralId = -1;
    if (tier >= 1 && grazing.length) {
      const spot = ring.find((r) => r.d >= 1 && r.d <= 4 && landUse[r.i] === LAND_USE.NONE && (terrain[r.i] === T.FLAT || terrain[r.i] === T.HILLS));
      if (spot) {
        landUse[spot.i] = LAND_USE.INDUSTRY;
        s.hexes.push(spot.i);
        add(BUILDING.CORRAL, spot.i, 0, 10, id);
        corralId = world.buildings[world.buildings.length - 1].id;
      }
    }
    const pastures = grazing.filter((r) => landUse[r.i] === LAND_USE.NONE).slice(0, 1 + tier);
    for (const { i } of pastures) {
      world.herds.push({ id: world.nextHerdId++, size: 4 + Math.floor(h(i, 8) * 5), hex: i, state: 'grazing', home: corralId, hunger: 0 });
    }

    // A butcher's shop near the centre of villages and towns that keep cattle.
    if (tier >= 1 && pastures.length) {
      const shop = ring.find((r) => r.d >= 1 && r.d <= 2 && landUse[r.i] === LAND_USE.NONE);
      if (shop) {
        landUse[shop.i] = LAND_USE.HOUSING;
        s.hexes.push(shop.i);
        add(BUILDING.BUTCHER, shop.i, 1, 8, id);
        add(BUILDING.HOUSE_SMALL, shop.i, 4, 9, id);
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
