import { describe, expect, it } from 'vitest';
import { BUILDING, BUILDING_TYPES } from '../src/sim/buildings';
import { ECON_PERIOD_TICKS } from '../src/sim/economy';
import { CORRAL_CAP, HERD_CAP } from '../src/sim/herds';
import { MOVER_TYPES } from '../src/sim/movers';
import { LAND_USE } from '../src/sim/settlements';
import { Simulation } from '../src/sim/sim';
import { T } from '../src/sim/terrain';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const run = (sim: Simulation, ticks: number) => { for (let k = 0; k < ticks; k++) sim.step(); };
/** Livestock = sum of herd sizes, plus cattle currently being driven (they ride as mover cargo). */
const counted = (sim: Simulation) =>
  sim.world.herds.reduce((a, h) => a + (h.state === 'driven' ? 0 : h.size), 0) +
  sim.movers.reduce((a, m) => a + (m.task?.kind === 'drive' ? (m.cargo.livestock ?? 0) : 0), 0);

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

describe('herds', () => {
  it('livestock is exactly the sum of herd sizes, every economy step', () => {
    const sim = new Simulation(1337, 192, 128);
    for (let k = 0; k < 120; k++) {
      run(sim, ECON_PERIOD_TICKS);
      for (const f of sim.world.factions) expect(sim.stocks[f.id].livestock).toBe(sim.economy.herds.total(f.id));
    }
    expect(counted(sim)).toBeGreaterThan(0);
  });
  it('villages keep herds from a corral, and herds stay within their caps', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    expect(w.buildings.some((b) => b.kind === BUILDING.CORRAL)).toBe(true);
    expect(w.herds.some((h) => h.home >= 0)).toBe(true);
    run(sim, ECON_PERIOD_TICKS * 240);
    for (const h of w.herds) expect(h.size).toBeLessThanOrEqual(HERD_CAP);
    for (const c of w.buildings.filter((b) => b.kind === BUILDING.CORRAL)) {
      const penned = w.herds.filter((h) => h.state === 'penned' && h.home === c.id).reduce((a, h) => a + h.size, 0);
      expect(penned).toBeLessThanOrEqual(CORRAL_CAP);
    }
  });
  it('ranchers move grazing herds when their grass runs low', () => {
    const sim = new Simulation(1337, 192, 128);
    const start = new Map(sim.world.herds.map((h) => [h.id, h.hex]));
    let drove = false;
    for (let k = 0; k < ECON_PERIOD_TICKS * 600 && !drove; k++) { sim.step(); drove = sim.movers.some((m) => m.task?.kind === 'drive'); }
    expect(drove).toBe(true);
    run(sim, ECON_PERIOD_TICKS * 60);
    expect(sim.world.herds.some((h) => start.has(h.id) && start.get(h.id) !== h.hex)).toBe(true);
  });
  it('a herd with no grass and no rancher goes hungry and shrinks; poorer grass lasts less', () => {
    const sim = new Simulation(1337, 192, 128);
    const herds = sim.economy.herds;
    const w = sim.world;
    const rich = range(w.n).find((i) => herds.grazable(i) && w.fertility[i] > 0.8)!;
    const poor = range(w.n).find((i) => herds.grazable(i) && w.fertility[i] < 0.35)!;
    expect(herds.capacity(rich)).toBeGreaterThan(herds.capacity(poor));
    const desert = range(w.n).find((i) => w.terrain[i] === T.FLAT && !herds.grazable(i) && w.landUse[i] === LAND_USE.NONE)!;
    const h = herds.add(10, desert, -1, 'grazing', 0);
    run(sim, ECON_PERIOD_TICKS * 300);
    expect(h.size).toBeLessThan(10);
  });
  it('butchers take from their faction\'s nearest herd and make meat', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const butcher = w.buildings.find((b) => b.kind === BUILDING.BUTCHER)!;
    expect(butcher).toBeDefined();
    const f = sim.factionOf(butcher);
    expect(sim.economy.herds.take(butcher.hex, 50, 1, f)).toBe(1);
    const other = (f + 1) % w.factions.length;
    const before = w.herds.filter((h) => h.faction === other).reduce((a, h) => a + h.size, 0);
    sim.economy.herds.take(butcher.hex, 6, 1, f);
    expect(w.herds.filter((h) => h.faction === other).reduce((a, h) => a + h.size, 0)).toBe(before);
    let made = 0;
    for (let k = 0; k < 60; k++) { const m0 = sim.stocks[f].meat; run(sim, ECON_PERIOD_TICKS); made += Math.max(0, sim.stocks[f].meat - m0); }
    expect(butcher.workers).toBeGreaterThan(0);
    expect(made).toBeGreaterThan(0);
  });
  it('animal sawmills keep their draft animals as a working herd', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const herd = w.herds.find((h) => h.size >= 4 && h.state === 'grazing')!;
    const site = Array.from(w.nbr.subarray(herd.hex * 6, herd.hex * 6 + 6))
      .find((j) => j >= 0 && (w.terrain[j] === T.FLAT || w.terrain[j] === T.HILLS) && w.landUse[j] === LAND_USE.NONE)!;
    expect(sim.apply({ kind: 'build', i: site, building: BUILDING.ANIMAL_SAWMILL }).ok).toBe(true);
    const mill = w.buildings[w.buildings.length - 1];
    run(sim, ECON_PERIOD_TICKS * 2);
    if (mill.settlement >= 0) {
      const team = w.herds.find((h) => h.state === 'working' && h.home === mill.id);
      expect(team?.size).toBeGreaterThan(0);
      for (const f of sim.world.factions) expect(sim.stocks[f.id].livestock).toBe(sim.economy.herds.total(f.id));
    }
  });
  it('worn-out carts are replaced with an ox from a corral herd', () => {
    const sim = new Simulation(1337, 192, 128);
    const carts = () => sim.movers.filter((m) => m.type === MOVER_TYPES.cart);
    const before = carts().length;
    for (const c of carts()) c.health = 0; // wear them all out
    run(sim, 2);
    expect(carts().length).toBe(0);
    let replaced = false;
    for (let k = 0; k < ECON_PERIOD_TICKS * 300 && !replaced; k++) { sim.step(); replaced = carts().length > 0; }
    expect(before).toBeGreaterThan(0);
    expect(replaced).toBe(true);
  });
});
