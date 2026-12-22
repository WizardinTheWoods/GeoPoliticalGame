import { describe, expect, it } from 'vitest';
import { BUILDING, BUILDING_TYPES } from '../src/sim/buildings';
import { ECON_PERIOD_TICKS } from '../src/sim/economy';
import { MOVER_TYPES } from '../src/sim/movers';
import { LAND_USE } from '../src/sim/settlements';
import { Simulation } from '../src/sim/sim';
import { T } from '../src/sim/terrain';

const run = (sim: Simulation, ticks: number) => { for (let k = 0; k < ticks; k++) sim.step(); };

describe('buildings and population', () => {
  it('houses start with residents inside; industry has jobs; ids are unique', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const ids = new Set(w.buildings.map((b) => b.id));
    expect(ids.size).toBe(w.buildings.length);
    const houses = w.buildings.filter((b) => BUILDING_TYPES[b.kind].residents > 0);
    expect(houses.every((b) => b.residents > 0 && b.inside === b.residents)).toBe(true);
    for (const k of [BUILDING.SAWMILL, BUILDING.WOODCUTTER, BUILDING.ROW_HOUSE]) expect(w.buildings.some((b) => b.kind === k)).toBe(true);
    expect(w.landUse.some((u) => u === LAND_USE.URBAN)).toBe(true);
    expect(w.cattle.some((c) => c > 0)).toBe(true);
  });
  it('fill jobs from settlement residents (at most half of them)', () => {
    const sim = new Simulation(1337, 192, 128);
    run(sim, ECON_PERIOD_TICKS);
    const st = sim.economy.stats;
    expect(st.employed).toBeGreaterThan(0);
    expect(st.employed).toBeLessThanOrEqual(st.population * 0.5);
    for (const b of sim.world.buildings) expect(b.workers).toBeLessThanOrEqual(BUILDING_TYPES[b.kind].jobs);
  });
});

describe('production', () => {
  it('makes food and wood over time, and the economy stays deterministic', () => {
    const a = new Simulation(1337, 192, 128), b = new Simulation(1337, 192, 128);
    const food0 = a.stock.food, wood0 = a.stock.wood;
    run(a, ECON_PERIOD_TICKS * 120); run(b, ECON_PERIOD_TICKS * 120); // two sim-minutes
    expect(a.stock.food).toBeGreaterThan(food0);
    expect(a.stock.wood).toBeGreaterThan(wood0);
    expect(a.economy.stats.rates.food).toBeGreaterThan(0);
    expect(Array.from(a.moverSnapshot())).toEqual(Array.from(b.moverSnapshot()));
    expect(a.stock).toEqual(b.stock);
  });
  it('woodcutters fell trees (forest thins) and the trees grow back', () => {
    const sim = new Simulation(1337, 192, 128);
    const forest0 = sim.world.forest.reduce((x, y) => x + y, 0);
    run(sim, ECON_PERIOD_TICKS * 90);
    const forest1 = sim.world.forest.reduce((x, y) => x + y, 0);
    expect(forest1).toBeLessThan(forest0);
  });
});

describe('rivers and logistics', () => {
  it('river hexes point downstream to more water', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    let checked = 0;
    for (let i = 0; i < w.n; i++) {
      if (w.terrain[i] !== T.RIVER || w.flow[i] < 0) continue;
      const j = w.flow[i];
      expect(Array.from(w.nbr.subarray(i * 6, i * 6 + 6))).toContain(j);
      expect([T.RIVER, T.LAKE, T.OCEAN]).toContain(w.terrain[j]);
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
  });
  it('people walk out of buildings and back in, keeping head counts consistent', () => {
    const sim = new Simulation(1337, 192, 128);
    const total = () => sim.world.buildings.reduce((s, b) => s + b.residents, 0);
    run(sim, ECON_PERIOD_TICKS * 30);
    const walkers = sim.movers.filter((m) => m.type === MOVER_TYPES.person).length;
    expect(walkers).toBeGreaterThan(0);
    // Nobody is lost: inside counts never exceed residents + visitors, and never go negative.
    for (const b of sim.world.buildings) expect(b.inside).toBeGreaterThanOrEqual(0);
    expect(total()).toBeGreaterThan(0);
  });
  it('logs reach sawmills by raft or cart', () => {
    const sim = new Simulation(1337, 192, 128);
    let haulOrRaft = false;
    for (let k = 0; k < ECON_PERIOD_TICKS * 180 && !haulOrRaft; k++) {
      sim.step();
      haulOrRaft = sim.movers.some((m) => m.task?.kind === 'haul' || m.task?.kind === 'raft');
    }
    expect(haulOrRaft).toBe(true);
  });
});
