import { BUILDING_TYPES } from '../src/sim/buildings';
import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/mapgen';
import { MOVER_TYPES } from '../src/sim/movers';
import { streamSeed } from '../src/sim/rng';
import { BUILDING, LAND_USE } from '../src/sim/settlements';
import { Simulation } from '../src/sim/sim';
import { T } from '../src/sim/terrain';

const fingerprint = (w: ReturnType<typeof generateWorld>) => {
  let h = 0;
  const mix = (v: number) => { h = (Math.imul(h, 31) + v) | 0; };
  w.terrain.forEach(mix); w.biome.forEach(mix); w.landUse.forEach(mix); w.road.forEach(mix);
  for (const b of w.buildings) { mix(b.kind); mix(b.hex); mix(b.slot); mix(b.variant); }
  return h;
};

describe('named seed streams', () => {
  it('are stable and differ by name and seed', () => {
    expect(streamSeed(1, 'rivers')).toBe(streamSeed(1, 'rivers'));
    expect(streamSeed(1, 'rivers')).not.toBe(streamSeed(1, 'lakes'));
    expect(streamSeed(1, 'rivers')).not.toBe(streamSeed(2, 'rivers'));
  });
});

describe('settlements', () => {
  const w = generateWorld(1337, 192, 128);
  it('are deterministic for a seed', () => {
    expect(fingerprint(generateWorld(1337, 192, 128))).toBe(fingerprint(w));
    expect(fingerprint(generateWorld(1338, 192, 128))).not.toBe(fingerprint(w));
  });
  it('place towns, villages and hamlets with houses, windmills and fields', () => {
    expect(w.settlements.length).toBeGreaterThanOrEqual(4);
    expect(new Set(w.settlements.map((s) => s.tier)).size).toBeGreaterThan(1);
    const kinds = new Set(w.buildings.map((b) => b.kind));
    for (const k of Object.values(BUILDING)) expect(kinds.has(k)).toBe(true);
    expect(w.landUse.some((u) => u === LAND_USE.WHEAT || u === LAND_USE.GREENS)).toBe(true);
  });
  it('never build on water, only castles and mines on mountains, and clear the forest they use', () => {
    for (const b of w.buildings) {
      const site = BUILDING_TYPES[b.kind].site;
      expect(site === 'mountain' ? [T.MOUNTAIN] : site === 'deposit' ? [T.FLAT, T.HILLS, T.MOUNTAIN] : [T.FLAT, T.HILLS]).toContain(w.terrain[b.hex]);
      expect(w.forest[b.hex]).toBe(0);
    }
    const slots = new Set<string>();
    for (const b of w.buildings) {
      const key = `${b.hex}:${b.slot}`;
      expect(slots.has(key)).toBe(false); // one building per slot
      slots.add(key);
    }
  });
  it('are linked by roads that run over passable land', () => {
    expect(w.roads.length).toBeGreaterThan(0);
    for (const r of w.roads) {
      for (let k = 1; k < r.path.length; k++) {
        expect(Array.from(w.nbr.subarray(r.path[k - 1] * 6, r.path[k - 1] * 6 + 6))).toContain(r.path[k]);
        expect(MOVER_TYPES.trader.canEnter(w, r.path[k])).toBe(true);
        expect(w.road[r.path[k]]).toBe(1);
      }
    }
  });
});

describe('carts', () => {
  it('carry more than traders, less than boats, need a crew, and travel between settlements', () => {
    const { trader, cart, riverBoat } = MOVER_TYPES;
    expect(cart.cargoCapacity).toBeGreaterThan(trader.cargoCapacity);
    expect(cart.cargoCapacity).toBeLessThan(riverBoat.cargoCapacity);
    expect(cart.crew).toBeGreaterThanOrEqual(1);
    const sim = new Simulation(1337, 192, 128);
    const carts = sim.movers.filter((m) => m.type === cart);
    expect(carts.length).toBeGreaterThan(0);
    const centers = new Set(sim.world.settlements.map((s) => s.center));
    for (const c of carts) expect(centers.has(c.at)).toBe(true);
    sim.step();
    for (const c of carts) if (c.path.length) expect(centers.has(c.path[c.path.length - 1])).toBe(true);
  });
});
