import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/mapgen';
import { LandType, MOVER_TYPES } from '../src/sim/movers';
import { Simulation } from '../src/sim/sim';
import { B, BIOMES, T, WATER, biomeFor, isFresh } from '../src/sim/terrain';
import { SIM_TUNABLES } from '../src/sim/tunables';

const hashArr = (a: ArrayLike<number>) => { let h = 0; for (let i = 0; i < a.length; i++) h = (Math.imul(h, 31) + Math.round(a[i] * 1000)) | 0; return h; };
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describe('map generation', () => {
  it('is deterministic per seed and differs between seeds', () => {
    const a = generateWorld(42, 96, 64), b = generateWorld(42, 96, 64), c = generateWorld(43, 96, 64);
    expect(hashArr(a.terrain)).toBe(hashArr(b.terrain));
    expect(hashArr(a.biome)).toBe(hashArr(b.biome));
    expect(hashArr(a.fertility)).toBe(hashArr(b.fertility));
    expect(hashArr(a.terrain)).not.toBe(hashArr(c.terrain));
  });
  it('produces every landform and a spread of biomes', () => {
    const w = generateWorld(1337, 192, 128);
    const count = (arr: Uint8Array, v: number) => arr.filter((x) => x === v).length;
    expect(count(w.terrain, T.OCEAN) / w.n).toBeGreaterThan(0.3);
    expect(count(w.terrain, T.OCEAN) / w.n).toBeLessThan(0.55);
    for (const t of [T.LAKE, T.RIVER, T.FLAT, T.HILLS, T.MOUNTAIN]) expect(count(w.terrain, t)).toBeGreaterThan(0);
    expect(count(w.terrain, T.CANAL)).toBe(0); // canals are only ever built
    const landBiomes = new Set(range(w.n).filter((i) => w.terrain[i] !== T.OCEAN && w.terrain[i] !== T.LAKE).map((i) => w.biome[i]));
    expect(landBiomes.size).toBeGreaterThanOrEqual(6);
    expect(landBiomes.has(B.MARINE)).toBe(false);
  });
  it('is colder toward the north edge and at altitude', () => {
    const w = generateWorld(5, 128, 96);
    const meanRow = (r: number) => range(w.w).reduce((s, c) => s + w.temperature[w.idx(c, r)], 0) / w.w;
    expect(meanRow(2)).toBeLessThan(meanRow(w.h - 3) - 15);
    const mt = range(w.n).filter((i) => w.terrain[i] === T.MOUNTAIN);
    const fl = range(w.n).filter((i) => w.terrain[i] === T.FLAT);
    const mean = (xs: number[]) => xs.reduce((s, i) => s + w.temperature[i], 0) / xs.length;
    expect(mean(mt)).toBeLessThan(mean(fl));
  });
  it('keeps water kinds straight and irrigates arid land next to fresh water', () => {
    const w = generateWorld(7, 128, 96);
    for (let i = 0; i < w.n; i++) {
      const t = w.terrain[i];
      if (t === T.RIVER || t === T.LAKE) expect(w.waterKind(i)).toBe(WATER.FRESH);
      if (t === T.OCEAN) expect(w.waterKind(i)).toBe(WATER.SALT);
      if (t === T.FLAT && BIOMES[w.biome[i]].arid && w.hasFreshNeighbor(i)) expect(w.fertility[i]).toBeGreaterThan(0.3);
    }
  });
});

describe('biome matrix', () => {
  it('follows temperature and moisture', () => {
    expect(biomeFor(-10, 20, false, false)).toBe(B.GLACIER);
    expect(biomeFor(28, 3, false, false)).toBe(B.HOT_DESERT);
    // Mapgen adds +4 moisture next to rivers and lakes; with that, a river turns desert into savanna.
    expect(biomeFor(28, 7, false, false)).toBe(B.HOT_DESERT);
    expect(biomeFor(28, 7, false, true)).toBe(B.SAVANNA);
    expect(biomeFor(10, 7, false, false)).toBe(B.GRASSLAND);
    expect(biomeFor(10, 12, false, false)).toBe(B.TEMPERATE_FOREST);
    expect(biomeFor(-1, 12, false, false)).toBe(B.TAIGA);
    expect(biomeFor(26, 25, false, false)).toBe(B.TROPICAL_RAINFOREST);
    expect(biomeFor(15, 25, true, false)).toBe(B.WETLAND);
    expect(biomeFor(15, 25, false, false)).not.toBe(B.WETLAND);
  });
});

describe('sim clock', () => {
  it('advances deterministically in fixed ticks', () => {
    const a = new Simulation(11, 96, 64, 10), b = new Simulation(11, 96, 64, 10);
    for (let k = 0; k < 300; k++) { a.step(); b.step(); }
    expect(a.tick).toBe(300);
    expect(Array.from(a.moverSnapshot())).toEqual(Array.from(b.moverSnapshot()));
  });
  it('moves movers the same distance per sim-second regardless of tick length', () => {
    const fine = new Simulation(11, 96, 64, 10), coarse = new Simulation(11, 96, 64, 50);
    for (let k = 0; k < 100; k++) fine.step(); // 1 s
    for (let k = 0; k < 20; k++) coarse.step(); // 1 s
    const ship = (s: Simulation) => s.movers.find((m) => m.type === MOVER_TYPES.ship)!;
    expect(ship(fine).path).toEqual(ship(coarse).path);
    expect(ship(fine).seg + ship(fine).progress).toBeCloseTo(ship(coarse).seg + ship(coarse).progress, 4);
  });
});

describe('movers', () => {
  it('only travel where their type allows, along adjacent hexes', () => {
    const sim = new Simulation(1337, 128, 96);
    for (let t = 0; t < 500; t++) sim.step();
    expect(sim.movers.some((m) => m.type === MOVER_TYPES.trader)).toBe(true);
    for (const m of sim.movers) {
      for (let k = 0; k < m.path.length; k++) {
        expect(m.type.canEnter(sim.world, m.path[k])).toBe(true);
        if (m.type === MOVER_TYPES.trader) expect(sim.world.terrain[m.path[k]]).not.toBe(T.MOUNTAIN);
        if (k > 0) expect(Array.from(sim.world.nbr.subarray(m.path[k - 1] * 6, m.path[k - 1] * 6 + 6))).toContain(m.path[k]);
      }
    }
  });
  it('all have cargo capacity in CU: traders high, ships higher', () => {
    const { trader, riverBoat, ship } = MOVER_TYPES;
    expect(trader.cargoCapacity).toBeGreaterThan(10);
    expect(riverBoat.cargoCapacity).toBeGreaterThan(trader.cargoCapacity);
    expect(ship.cargoCapacity).toBeGreaterThan(riverBoat.cargoCapacity);
    const sim = new Simulation(3, 64, 48);
    const m = sim.movers.find((x) => x.type === ship)!;
    const free = ship.cargoCapacity - m.cargoUsed;
    expect(m.load('iron', free - 5)).toBe(free - 5);
    expect(m.load('wood', 50)).toBe(5);
    expect(m.cargoUsed).toBe(ship.cargoCapacity);
  });
  it('land movement is slower through forest, hills and fords', () => {
    const w = generateWorld(1337, 128, 96);
    const lt = MOVER_TYPES.trader as LandType;
    const passable = (i: number) => Number.isFinite(BIOMES[w.biome[i]].moveCost);
    const flats = range(w.n).filter((i) => w.terrain[i] === T.FLAT && passable(i) && !w.road[i]);
    const hills = range(w.n).filter((i) => w.terrain[i] === T.HILLS && passable(i) && !w.road[i]);
    const river = range(w.n).find((i) => w.terrain[i] === T.RIVER);
    expect(flats.length && hills.length && river !== undefined).toBeTruthy();
    for (const i of flats) expect(lt.enterCost(w, i)).toBe(Math.max(1, BIOMES[w.biome[i]].moveCost));
    for (const i of hills) expect(lt.enterCost(w, i)).toBeCloseTo(BIOMES[w.biome[i]].moveCost * 1.6);
    const forest = flats.find((i) => w.biome[i] === B.TEMPERATE_FOREST || w.biome[i] === B.TAIGA);
    if (forest !== undefined) expect(lt.enterCost(w, forest)).toBeGreaterThan(1);
    if (!w.road[river!]) expect(lt.enterCost(w, river!)).toBe(LandType.FORD_COST);
    // Roads halve the cost (and bridge rivers).
    const roadHex = range(w.n).find((i) => w.road[i] && w.terrain[i] === T.FLAT);
    if (roadHex !== undefined) expect(lt.enterCost(w, roadHex)).toBe(Math.max(0.5, BIOMES[w.biome[roadHex]].moveCost * 0.5));
  });
});

describe('canals', () => {
  it('can only be dug next to fresh water, keep the biome, and irrigate arid neighbours', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const far = range(w.n).find((i) => w.terrain[i] === T.FLAT && !w.hasFreshNeighbor(i));
    expect(sim.apply({ kind: 'digCanal', i: far! }).ok).toBe(false);
    const mountain = range(w.n).find((i) => w.terrain[i] === T.MOUNTAIN && w.hasFreshNeighbor(i));
    if (mountain !== undefined) expect(sim.apply({ kind: 'digCanal', i: mountain }).ok).toBe(false);

    const site = range(w.n).find((i) => w.terrain[i] === T.FLAT && w.landUse[i] === 0 && w.hasFreshNeighbor(i) && w.forest[i] > 0)!;
    const biomeBefore = w.biome[site];
    const before = { ...sim.stock };
    SIM_TUNABLES.creativeFree = 0; // check the paid path
    expect(sim.apply({ kind: 'digCanal', i: site }).ok).toBe(true);
    SIM_TUNABLES.creativeFree = 1;
    expect(w.terrain[site]).toBe(T.CANAL);
    expect(w.ground[site]).toBe(T.FLAT);
    expect(w.biome[site]).toBe(biomeBefore);
    expect(w.forest[site]).toBe(0);
    expect(isFresh(w.terrain[site])).toBe(true);
    expect(sim.stock.wood).toBeLessThan(before.wood);
    for (let d = 0; d < 6; d++) {
      const j = w.nbr[site * 6 + d];
      if (j >= 0 && w.terrain[j] === T.FLAT && BIOMES[w.biome[j]].arid) expect(w.fertility[j]).toBeGreaterThan(0.3);
    }
  });
});

describe('canal channels', () => {
  it('link each new canal to exactly one parent, so canals form paths not lattices', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const bits = (m: number) => [0, 1, 2, 3, 4, 5].filter((d) => m & (1 << d)).length;
    // Dig a chain outward from a river: each step picks a land neighbour of the last canal.
    const free = (i: number) => w.terrain[i] === T.FLAT && w.landUse[i] === 0;
    let cur = range(w.n).find((i) => free(i) && w.hasFreshNeighbor(i))!;
    const chain: number[] = [];
    for (let k = 0; k < 6; k++) {
      sim.stock.wood = 999; sim.stock.grain = 999;
      expect(sim.apply({ kind: 'digCanal', i: cur }).ok).toBe(true);
      chain.push(cur);
      const next = Array.from(w.nbr.subarray(cur * 6, cur * 6 + 6)).find((j) => j >= 0 && free(j));
      if (next === undefined) break;
      cur = next;
    }
    expect(chain.length).toBeGreaterThan(2);
    expect(bits(w.canalLinks[chain[0]])).toBeGreaterThanOrEqual(1);
    for (let k = 1; k < chain.length - 1; k++) expect(bits(w.canalLinks[chain[k]])).toBe(2); // parent + child
    expect(bits(w.canalLinks[chain[chain.length - 1]])).toBe(1);
    // Links are reciprocal between canals.
    for (const i of chain) {
      for (let d = 0; d < 6; d++) {
        const j = w.nbr[i * 6 + d];
        if ((w.canalLinks[i] & (1 << d)) && w.terrain[j] === T.CANAL) expect(w.canalLinks[j] & (1 << ((d + 3) % 6))).toBeTruthy();
      }
    }
  });
  it('make boats follow dug channels, not every adjacent canal hex', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const i = range(w.n).find((x) => w.terrain[x] === T.FLAT && w.landUse[x] === 0 && w.hasFreshNeighbor(x))!;
    expect(sim.apply({ kind: 'digCanal', i }).ok).toBe(true);
    const linked = [0, 1, 2, 3, 4, 5].filter((d) => w.canalLinks[i] & (1 << d));
    for (let d = 0; d < 6; d++) {
      const j = w.nbr[i * 6 + d];
      if (j < 0 || !isFresh(w.terrain[j])) continue;
      expect(MOVER_TYPES.riverBoat.canStep(w, i, d, j)).toBe(linked.includes(d));
    }
  });
});
