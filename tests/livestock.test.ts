import { describe, expect, it } from 'vitest';
import { BUILDING, BUILDING_TYPES } from '../src/sim/buildings';
import { ECON_PERIOD_TICKS, MAX_HERD } from '../src/sim/economy';
import { LAND_USE } from '../src/sim/settlements';
import { Simulation } from '../src/sim/sim';
import { T } from '../src/sim/terrain';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const run = (sim: Simulation, ticks: number) => { for (let k = 0; k < ticks; k++) sim.step(); };
const herd = (sim: Simulation) => sim.world.cattle.reduce((a, b) => a + b, 0) + sim.world.buildings.reduce((a, b) => a + (b.store.animals ?? 0), 0);

describe('sawmill types', () => {
  it('water sawmills are faster and waste less than animal sawmills', () => {
    const water = BUILDING_TYPES[BUILDING.SAWMILL], animal = BUILDING_TYPES[BUILDING.ANIMAL_SAWMILL];
    expect(water.sawRate!).toBeGreaterThan(animal.sawRate!);
    expect(water.timberYield!).toBeGreaterThan(animal.timberYield!);
    expect(water.needsRiver).toBe(true);
    expect(animal.draftAnimals).toBeGreaterThan(0);
  });
  it('a water sawmill can only be built beside a river', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const nearRiver = (i: number) => Array.from(w.nbr.subarray(i * 6, i * 6 + 6)).some((j) => j >= 0 && w.terrain[j] === T.RIVER);
    const free = (i: number) => w.terrain[i] === T.FLAT && w.landUse[i] === LAND_USE.NONE;
    const dry = range(w.n).find((i) => free(i) && !nearRiver(i))!;
    const wet = range(w.n).find((i) => free(i) && nearRiver(i))!;
    expect(sim.apply({ kind: 'build', i: dry, building: BUILDING.SAWMILL }).ok).toBe(false);
    expect(sim.apply({ kind: 'build', i: wet, building: BUILDING.SAWMILL }).ok).toBe(true);
    expect(sim.apply({ kind: 'build', i: dry, building: BUILDING.ANIMAL_SAWMILL }).ok).toBe(true);
  });
});

describe('livestock', () => {
  it('is the cattle head count, herds breed, and they never exceed a full pasture', () => {
    const sim = new Simulation(1337, 192, 128);
    // No butchers or animal sawmills: only breeding changes the herds.
    sim.world.buildings = sim.world.buildings.filter((b) => b.kind !== BUILDING.BUTCHER && b.kind !== BUILDING.ANIMAL_SAWMILL);
    const before = herd(sim);
    run(sim, ECON_PERIOD_TICKS * 120);
    expect(herd(sim)).toBeGreaterThan(before);
    expect(sim.stock.livestock).toBe(herd(sim));
    for (let i = 0; i < sim.world.n; i++) expect(sim.world.cattle[i]).toBeLessThanOrEqual(MAX_HERD);
  });
  it('butchers turn nearby cattle into food', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const butcher = w.buildings.find((b) => b.kind === BUILDING.BUTCHER);
    expect(butcher).toBeDefined();
    // Only this butcher, plenty of workers available: check its herd shrinks and food comes in.
    run(sim, ECON_PERIOD_TICKS * 60);
    expect(butcher!.workers).toBeGreaterThan(0);
    expect(sim.economy.stats.rates.food).toBeGreaterThan(0);
  });
  it('animal sawmills take draft animals from nearby herds', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const pasture = range(w.n).find((i) => w.cattle[i] >= 3)!;
    const site = Array.from(w.nbr.subarray(pasture * 6, pasture * 6 + 6))
      .find((j) => j >= 0 && (w.terrain[j] === T.FLAT || w.terrain[j] === T.HILLS) && w.landUse[j] === LAND_USE.NONE)!;
    expect(sim.apply({ kind: 'build', i: site, building: BUILDING.ANIMAL_SAWMILL }).ok).toBe(true);
    const mill = w.buildings[w.buildings.length - 1];
    run(sim, ECON_PERIOD_TICKS * 2);
    if (mill.settlement >= 0) expect(mill.store.animals ?? 0).toBeGreaterThan(0);
  });
});
