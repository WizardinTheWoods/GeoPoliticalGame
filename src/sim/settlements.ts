import { hexDistance } from './hex';
import { MOVER_TYPES } from './movers';
import { PathFinder } from './path';
import { hash2, streamSeed } from './rng';
import { B, BIOMES, T } from './terrain';
import { RACES, type RaceKey } from './factions';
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
  /** A sawmill, woodcutter camp, corral, blacksmith or mine. */
  INDUSTRY: 8,
  /** A castle on a mountain (the mountain ground stays). */
  FORT: 9,
} as const;
export type LandUse = (typeof LAND_USE)[keyof typeof LAND_USE];
/** Land uses that hold buildings (they block fields, trees and canals). */
export const BUILT_USES: ReadonlySet<number> = new Set([LAND_USE.PLAZA, LAND_USE.HOUSING, LAND_USE.WINDMILL, LAND_USE.URBAN, LAND_USE.INDUSTRY, LAND_USE.FORT]);

export { BUILDING, BUILDING_TYPES, type Building, type BuildingKind } from './buildings';
export const BUILDING_NAMES = BUILDING_TYPES.map((t) => t.name);

export const TIER_NAMES = ['Hamlet', 'Village', 'Town'] as const;

export interface Settlement {
  id: number;
  center: number;
  /** 0 hamlet, 1 village, 2 town. */
  tier: number;
  /** Faction (civilisation) it belongs to; its race decides where it was founded and what it eats. */
  faction: number;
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
  if (!world.factions.length) return;
  const salt = streamSeed(seed, 'settlements');
  const h = (i: number, k: number) => hash2(i, k, salt);
  const buildable = (i: number) =>
    (terrain[i] === T.FLAT || terrain[i] === T.HILLS) && biome[i] !== B.GLACIER && landUse[i] === LAND_USE.NONE;

  // 1. Score candidate sites per race, on its homeland terrain:
  //    humans: fertile flat land anywhere, better beside fresh water or the coast
  //    elves:  inside large forests        orcs: savanna and swamps
  //    dwarves: hills at the foot of mountains
  const landHexes = terrain.reduce((a, t) => a + (t !== T.OCEAN && t !== T.LAKE ? 1 : 0), 0);
  const around = (i: number, f: (j: number) => number) => {
    let v = 0;
    for (const { i: j } of ringHexes(world, i, 2)) v += f(j);
    return v;
  };
  const fresh = (i: number) => {
    for (let d = 0; d < 6; d++) { const j = nbr[i * 6 + d]; if (j >= 0 && (terrain[j] === T.RIVER || terrain[j] === T.LAKE)) return true; }
    return false;
  };
  const coast = (i: number) => {
    for (let d = 0; d < 6; d++) { const j = nbr[i * 6 + d]; if (j >= 0 && terrain[j] === T.OCEAN) return true; }
    return false;
  };
  const FOREST_BIOMES: ReadonlySet<number> = new Set([B.TEMPERATE_FOREST, B.TEMPERATE_RAINFOREST, B.TROPICAL_RAINFOREST, B.TROPICAL_SEASONAL_FOREST, B.TAIGA]);
  const siteScore: Record<RaceKey, (i: number) => number> = {
    human: (i) => terrain[i] === T.FLAT && fertility[i] >= 0.5 && biome[i] !== B.WETLAND
      ? fertility[i] + (fresh(i) ? 0.25 : 0) + (coast(i) ? 0.1 : 0) : -1,
    elf: (i) => {
      if ((terrain[i] !== T.FLAT && terrain[i] !== T.HILLS) || !FOREST_BIOMES.has(biome[i])) return -1;
      const trees = around(i, (j) => forest[j]); // 19 hexes, up to 3 each
      return trees >= 30 ? trees / 57 + (fresh(i) ? 0.1 : 0) : -1;
    },
    orc: (i) => terrain[i] === T.FLAT && (biome[i] === B.SAVANNA || biome[i] === B.WETLAND)
      ? 0.5 + fertility[i] * 0.5 + (fresh(i) ? 0.1 : 0) : -1,
    dwarf: (i) => {
      if (terrain[i] !== T.HILLS || biome[i] === B.GLACIER) return -1;
      const peaks = around(i, (j) => (terrain[j] === T.MOUNTAIN ? 1 : 0));
      return peaks >= 2 ? Math.min(1, peaks / 8) + fertility[i] * 0.3 : -1;
    },
  };
  const races = world.factions.map((f) => f.race);
  const pools = races.map((race) => {
    const list: { i: number; score: number }[] = [];
    for (let i = 0; i < n; i++) {
      if (!buildable(i)) continue;
      const sc = siteScore[race](i);
      if (sc >= 0) list.push({ i, score: sc + h(i, 1) * 0.15 });
    }
    return list.sort((a, b) => b.score - a.score || a.i - b.i);
  });

  // 2. Pick sites in turns (humans, elves, orcs, dwarves, humans, ...) with spacing; humans take
  //    two turns in four. Each race's first site becomes its capital.
  const want = Math.max(4, Math.round(landHexes / 900));
  const spacing = 10;
  const centers: { i: number; faction: number }[] = [];
  const turns = [0, 1, 0, 2, 3].map((k) => k % races.length);
  const cursor = pools.map(() => 0);
  for (let t = 0, stuck = 0; centers.length < want && stuck < turns.length; t++) {
    const f = turns[t % turns.length];
    const pool = pools[f];
    let placed = false;
    while (cursor[f] < pool.length) {
      const ci = pool[cursor[f]++].i;
      if (centers.some((o) => hexDistance(world.col(o.i), world.row(o.i), world.col(ci), world.row(ci)) < spacing)) continue;
      centers.push({ i: ci, faction: f });
      placed = true;
      break;
    }
    stuck = placed ? 0 : stuck + 1;
  }
  const rankInFaction = centers.map((c, k) => centers.slice(0, k).filter((o) => o.faction === c.faction).length);
  const countOf = (f: number) => centers.filter((o) => o.faction === f).length;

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

  centers.forEach(({ i: center, faction }, id) => {
    // Each race's capital is a town, the next ones villages, the rest hamlets.
    const rank = rankInFaction[id];
    const tier = rank === 0 ? 2 : rank < Math.ceil(countOf(faction) * 0.6) ? 1 : 0;
    const race = RACES[races[faction]];
    const eats = (food: 'grain' | 'veg' | 'meat') => race.diet.includes(food);
    const s: Settlement = { id, center, tier, faction, hexes: [], fields: [] };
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
        // Town core: a cobbled block of eight terraced row houses, 5 people each (40 per hex).
        landUse[i] = LAND_USE.URBAN;
        for (let k = 0; k < 8; k++) add(BUILDING.ROW_HOUSE, i, 6 + k, k, id);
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

    // Fields of what the race eats, where the soil allows it (taiga grows vegetables, not wheat).
    const crops = (i: number) => {
      const bd = BIOMES[biome[i]];
      return { wheat: eats('grain') && bd.wheat, greens: eats('veg') && bd.greens };
    };
    const fields = ring.filter((r) => r.d >= 2 && r.d <= 4 && landUse[r.i] === LAND_USE.NONE && terrain[r.i] === T.FLAT &&
      fertility[r.i] >= 0.25 && (crops(r.i).wheat || crops(r.i).greens)).slice(0, FIELD_HEXES[tier]);
    for (const { i } of fields) {
      const c = crops(i);
      landUse[i] = c.wheat && (!c.greens || h(i, 4) < 0.65) ? LAND_USE.WHEAT : LAND_USE.GREENS;
      s.fields.push(i);
    }

    // A windmill beside the wheat for villages and towns (on hills if possible).
    if (tier >= 1 && fields.some(({ i }) => landUse[i] === LAND_USE.WHEAT)) {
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
    // Meat-eaters (orcs, dwarves) keep more herds.
    const grazeOk = (i: number) => (terrain[i] === T.FLAT || terrain[i] === T.HILLS) && landUse[i] === LAND_USE.NONE && forest[i] <= 1 &&
      BIOMES[biome[i]].grazing && fertility[i] >= 0.15;
    const grazing = ring.filter((r) => r.d >= 2 && r.d <= 6 && grazeOk(r.i));
    const herdCount = 1 + tier + (race.diet.length === 1 ? 2 : race.diet.length === 2 ? 1 : 0);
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
    const pastures = grazing.filter((r) => landUse[r.i] === LAND_USE.NONE).slice(0, herdCount);
    for (const { i } of pastures) {
      world.herds.push({ id: world.nextHerdId++, size: 4 + Math.floor(h(i, 8) * 5), hex: i, state: 'grazing', home: corralId, hunger: 0, faction });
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

    // A mine on the nearest ore deposit (mountains included), and a blacksmith in villages and towns.
    if (tier >= 1) {
      const ore = ringHexes(world, center, 6).filter((r) => world.deposit[r.i] > 0 && landUse[r.i] === LAND_USE.NONE &&
        (terrain[r.i] === T.FLAT || terrain[r.i] === T.HILLS || terrain[r.i] === T.MOUNTAIN)).sort((a, b) => a.d - b.d || a.i - b.i)[0];
      if (ore) {
        landUse[ore.i] = LAND_USE.INDUSTRY;
        s.hexes.push(ore.i);
        add(BUILDING.MINE, ore.i, 0, 11, id);
      }
      const forge = ring.find((r) => r.d >= 1 && r.d <= 3 && landUse[r.i] === LAND_USE.NONE);
      if (forge) {
        landUse[forge.i] = LAND_USE.INDUSTRY;
        s.hexes.push(forge.i);
        add(BUILDING.BLACKSMITH, forge.i, 1, 12, id);
      }
    }

    // Dwarves build castles: a hold in the nearest mountain.
    if (races[faction] === 'dwarf' && tier >= 1) {
      const peak = ringHexes(world, center, 3).filter((r) => terrain[r.i] === T.MOUNTAIN && landUse[r.i] === LAND_USE.NONE && biome[r.i] !== B.GLACIER)
        .sort((a, b) => a.d - b.d || a.i - b.i)[0];
      if (peak) {
        landUse[peak.i] = LAND_USE.FORT;
        s.hexes.push(peak.i);
        add(BUILDING.CASTLE, peak.i, 0, 13, id);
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
  // A road through a large house's hex: rebuild it as two houses either side of the street.
  const onRoad = new Set(world.roads.flatMap((r) => r.path));
  for (const b of world.buildings) {
    if (b.kind !== BUILDING.HOUSE_LARGE || !onRoad.has(b.hex)) continue;
    const s0 = b.settlement;
    b.kind = BUILDING.HOUSE; b.slot = 1;
    b.residents = Math.min(b.residents, BUILDING_TYPES[BUILDING.HOUSE].residents); b.inside = b.residents;
    b.health = BUILDING_TYPES[BUILDING.HOUSE].maxHealth;
    add(BUILDING.HOUSE, b.hex, 2, 40, s0);
  }
  // Settlement hexes count as road too (streets).
  for (const s of world.settlements) for (const i of s.hexes) if (terrain[i] !== T.MOUNTAIN) world.road[i] = 1;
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
