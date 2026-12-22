import { describe, expect, it } from 'vitest';
import { MOVER_TYPES } from '../src/sim/movers';
import { BUILDING, LAND_USE } from '../src/sim/settlements';
import { MOVER_STRIDE, MS, Simulation } from '../src/sim/sim';
import { B, BIOMES, T } from '../src/sim/terrain';
import { SIM_TUNABLES, setSimTunable } from '../src/sim/tunables';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const fresh = () => new Simulation(1337, 192, 128);
const empty = (sim: Simulation) => range(sim.world.n).filter((i) =>
  sim.world.terrain[i] === T.FLAT && sim.world.landUse[i] === LAND_USE.NONE && !sim.world.road[i] && sim.world.biome[i] !== B.GLACIER);

describe('creative commands', () => {
  it('build houses into free slots, refuse when full, and demolish', () => {
    const sim = fresh();
    const i = empty(sim)[0];
    for (let k = 0; k < 3; k++) expect(sim.apply({ kind: 'build', i, building: BUILDING.HOUSE_SMALL }).ok).toBe(true);
    expect(sim.apply({ kind: 'build', i, building: BUILDING.HOUSE_SMALL }).ok).toBe(false);
    expect(sim.apply({ kind: 'build', i, building: BUILDING.WINDMILL }).ok).toBe(false);
    expect(sim.world.landUse[i]).toBe(LAND_USE.HOUSING);
    const res = sim.apply({ kind: 'demolish', i });
    expect(res.ok && res.lists).toBe(true);
    expect(sim.world.buildings.some((b) => b.hex === i)).toBe(false);
    expect(sim.world.landUse[i]).toBe(LAND_USE.NONE);
  });
  it('refuse to build on water or mountains', () => {
    const sim = fresh();
    const w = sim.world;
    const water = range(w.n).find((i) => w.terrain[i] === T.OCEAN)!;
    const mountain = range(w.n).find((i) => w.terrain[i] === T.MOUNTAIN)!;
    expect(sim.apply({ kind: 'build', i: water, building: BUILDING.HOUSE }).ok).toBe(false);
    expect(sim.apply({ kind: 'build', i: mountain, building: BUILDING.HOUSE }).ok).toBe(false);
  });
  it('build roads and bridges that connect to neighbours, and remove them', () => {
    const sim = fresh();
    const w = sim.world;
    const river = range(w.n).find((i) => w.terrain[i] === T.RIVER && !w.road[i])!;
    expect(sim.apply({ kind: 'road', i: river }).ok).toBe(true); // a bridge
    expect(MOVER_TYPES.cart.enterCost(w, river)).toBe(SIM_TUNABLES.roadMult);
    const a = empty(sim)[5];
    const b = Array.from(w.nbr.subarray(a * 6, a * 6 + 6)).find((j) => j >= 0 && w.terrain[j] === T.FLAT && !w.road[j])!;
    sim.apply({ kind: 'road', i: a });
    const res = sim.apply({ kind: 'road', i: b });
    expect(res.ok && res.lists).toBe(true);
    expect(w.roads.some((r) => r.path.includes(a) && r.path.includes(b))).toBe(true);
    expect(sim.apply({ kind: 'road', i: b }).ok).toBe(false); // already a road
    expect(sim.apply({ kind: 'removeRoad', i: b }).ok).toBe(true);
    expect(w.road[b]).toBe(0);
    expect(w.roads.some((r) => r.path.includes(b))).toBe(false);
  });
  it('removing a hex from the middle of a generated road splits it', () => {
    const sim = fresh();
    const w = sim.world;
    const road = w.roads.find((r) => r.path.length > 6)!;
    const mid = road.path[3];
    sim.apply({ kind: 'removeRoad', i: mid });
    for (const r of w.roads) expect(r.path.includes(mid)).toBe(false);
  });
  it('chop and plant trees, and plant fields', () => {
    const sim = fresh();
    const w = sim.world;
    const forest = range(w.n).find((i) => w.forest[i] >= 2 && w.landUse[i] === LAND_USE.NONE && !w.road[i])!;
    const before = w.forest[forest], wood = sim.stock.wood;
    expect(sim.apply({ kind: 'chop', i: forest }).ok).toBe(true);
    expect(w.forest[forest]).toBe(before - 1);
    expect(sim.stock.wood).toBe(wood + 10);
    const open = empty(sim).find((i) => BIOMES[w.biome[i]].tree !== 'none' && w.forest[i] < 3 && w.fertility[i] >= 0.2)!;
    expect(sim.apply({ kind: 'plant', i: open }).ok).toBe(true);
    const plot = empty(sim).find((i) => w.fertility[i] >= 0.2)!;
    expect(sim.apply({ kind: 'field', i: plot, crop: 'wheat' }).ok).toBe(true);
    expect(w.landUse[plot]).toBe(LAND_USE.WHEAT);
    expect(sim.apply({ kind: 'field', i: plot, crop: 'greens' }).ok).toBe(false); // already used
  });
  it('spawn movers only where they can travel, with empty cargo in the snapshot', () => {
    const sim = fresh();
    const w = sim.world;
    const sea = range(w.n).find((i) => w.terrain[i] === T.OCEAN)!;
    const land = empty(sim)[0];
    expect(sim.apply({ kind: 'spawn', i: land, mover: 'ship' }).ok).toBe(false);
    expect(sim.apply({ kind: 'spawn', i: sea, mover: 'ship' }).ok).toBe(true);
    expect(sim.apply({ kind: 'spawn', i: land, mover: 'cart' }).ok).toBe(true);
    const snap = sim.moverSnapshot();
    const last = (sim.movers.length - 1) * MOVER_STRIDE;
    expect(snap[last + MS.CAPACITY]).toBe(MOVER_TYPES.cart.cargoCapacity);
    expect(snap[last + MS.USED]).toBe(0);
    expect(snap[last + MS.CREW]).toBe(MOVER_TYPES.cart.crew);
  });
});

describe('sim tunables', () => {
  it('clamp to their ranges and reject unknown keys', () => {
    expect(setSimTunable('roadMult', 99)).toBe(true);
    expect(SIM_TUNABLES.roadMult).toBe(1);
    expect(setSimTunable('nope', 1)).toBe(false);
    setSimTunable('roadMult', 0.5);
  });
});
