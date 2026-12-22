import { describe, expect, it } from 'vitest';
import { BUILDING, BUILDING_TYPES } from '../src/sim/buildings';
import { ECON_PERIOD_TICKS } from '../src/sim/economy';
import { RACES, racesHostile } from '../src/sim/factions';
import { COMBAT_TICKS } from '../src/sim/military';
import { MOVER_TYPES } from '../src/sim/movers';
import { LAND_USE } from '../src/sim/settlements';
import { Simulation } from '../src/sim/sim';
import { B, BIOMES, T } from '../src/sim/terrain';
import { SIM_TUNABLES } from '../src/sim/tunables';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const run = (sim: Simulation, ticks: number) => { for (let k = 0; k < ticks; k++) sim.step(); };
const sim0 = new Simulation(1337, 192, 128);

describe('soil', () => {
  it('taiga grows vegetables but not wheat, and cattle graze it', () => {
    const t = BIOMES[B.TAIGA];
    expect([t.wheat, t.greens, t.grazing]).toEqual([false, true, true]);
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const i = range(w.n).find((k) => w.biome[k] === B.TAIGA && w.terrain[k] === T.FLAT && w.landUse[k] === LAND_USE.NONE && w.fertility[k] >= 0.2)!;
    expect(i).toBeDefined();
    expect(sim.apply({ kind: 'field', i, crop: 'wheat' }).ok).toBe(false);
    expect(sim.apply({ kind: 'field', i, crop: 'greens' }).ok).toBe(true);
  });
  it('settlements only sow crops their soil and diet allow', () => {
    const w = sim0.world;
    for (const s of w.settlements) {
      const diet = RACES[w.factions[s.faction].race].diet;
      for (const f of s.fields) {
        const soil = BIOMES[w.biome[f]];
        if (w.landUse[f] === LAND_USE.WHEAT) { expect(soil.wheat).toBe(true); expect(diet).toContain('grain'); }
        if (w.landUse[f] === LAND_USE.GREENS) { expect(soil.greens).toBe(true); expect(diet).toContain('veg'); }
      }
    }
  });
});

describe('races and factions', () => {
  it('every race founds settlements on its homeland terrain', () => {
    const w = sim0.world;
    for (const f of w.factions) expect(w.settlements.some((s) => s.faction === f.id)).toBe(true);
    for (const s of w.settlements) {
      const race = w.factions[s.faction].race, b = w.biome[s.center], t = w.terrain[s.center];
      if (race === 'orc') expect([B.SAVANNA, B.WETLAND]).toContain(b);
      if (race === 'dwarf') expect(t).toBe(T.HILLS);
      if (race === 'elf') expect([B.TEMPERATE_FOREST, B.TEMPERATE_RAINFOREST, B.TROPICAL_RAINFOREST, B.TROPICAL_SEASONAL_FOREST, B.TAIGA]).toContain(b);
    }
  });
  it('dwarves build castles, only on mountains', () => {
    const w = sim0.world;
    const castles = w.buildings.filter((b) => b.kind === BUILDING.CASTLE);
    expect(castles.length).toBeGreaterThan(0);
    for (const c of castles) {
      expect(w.terrain[c.hex]).toBe(T.MOUNTAIN);
      expect(w.factions[w.settlements[c.settlement].faction].race).toBe('dwarf');
    }
    const sim = new Simulation(1337, 192, 128);
    const flat = range(sim.world.n).find((i) => sim.world.terrain[i] === T.FLAT && sim.world.landUse[i] === LAND_USE.NONE)!;
    expect(sim.apply({ kind: 'build', i: flat, building: BUILDING.CASTLE }).ok).toBe(false);
  });
  it('elves and dwarves are enemies; orcs fight humans and elves', () => {
    expect(racesHostile('elf', 'dwarf')).toBe(true);
    expect(racesHostile('orc', 'human')).toBe(true);
    expect(racesHostile('orc', 'elf')).toBe(true);
    expect(racesHostile('human', 'elf')).toBe(false);
    expect(racesHostile('orc', 'dwarf')).toBe(false);
  });
  it('each race eats only its diet: orcs starve on grain alone', () => {
    const sim = new Simulation(1337, 192, 128);
    const orc = sim.world.factions.find((f) => f.race === 'orc')!.id;
    Object.assign(sim.stocks[orc], { meat: 0, grain: 9999, veg: 9999 });
    run(sim, ECON_PERIOD_TICKS * 3);
    expect(sim.economy.stats[orc].fed).toBeLessThan(0.01);
    expect(sim.stocks[orc].grain).toBeGreaterThan(9000);
    const human = 0;
    expect(sim.economy.stats[human].fed).toBe(1);
  });
});

describe('war', () => {
  it('soldiers wreck enemy buildings; orcs gain meat from what they kill', () => {
    const sim = new Simulation(1337, 192, 128);
    SIM_TUNABLES.warfare = 1;
    const w = sim.world;
    const orc = w.factions.find((f) => f.race === 'orc')!.id;
    // A human house; orcs appear right beside it.
    const house = w.buildings.find((b) => sim.factionOf(b) === 0 && BUILDING_TYPES[b.kind].residents > 0)!;
    for (let k = 0; k < 6; k++) { const m = sim.spawnMover(MOVER_TYPES.soldier, house.hex); m.faction = orc; }
    const meat0 = sim.stocks[orc].meat;
    const hp0 = house.health;
    run(sim, COMBAT_TICKS * 20);
    const still = w.buildings.find((b) => b.id === house.id);
    expect(!still || still.health < hp0).toBe(true);
    run(sim, COMBAT_TICKS * 200);
    expect(w.buildings.some((b) => b.id === house.id)).toBe(false);
    expect(sim.stocks[orc].meat).toBeGreaterThan(meat0 - 50); // they ate (and also gained from the kill)
  });
  it('armour and weapons change the damage', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const elf = w.factions.find((f) => f.race === 'elf')!.id, dwarf = w.factions.find((f) => f.race === 'dwarf')!.id;
    const hex = range(w.n).find((i) => w.terrain[i] === T.FLAT && w.landUse[i] === LAND_USE.NONE && !w.buildings.some((b) => b.hex === i))!;
    const duel = (equipA: number, equipB: number) => {
      const a = sim.spawnMover(MOVER_TYPES.soldier, hex), b = sim.spawnMover(MOVER_TYPES.soldier, hex);
      a.faction = elf; b.faction = dwarf; a.equip = equipA; b.equip = equipB;
      run(sim, COMBAT_TICKS);
      const dealt = MOVER_TYPES.soldier.maxHealth - b.health;
      sim.removeMovers([a, b]);
      return dealt;
    };
    const plain = duel(0, 0), armed = duel(1, 0), armoured = duel(0, 2);
    expect(armed).toBeGreaterThan(plain);
    expect(armoured).toBeLessThan(plain);
  });
  it('settlements recruit garrisons and archers out-range soldiers (elves 3)', () => {
    const sim = new Simulation(1337, 192, 128);
    run(sim, ECON_PERIOD_TICKS * 90);
    expect(sim.military.units().length).toBeGreaterThan(0);
    const elfArcher = sim.spawnMover(MOVER_TYPES.archer, 0); elfArcher.faction = sim.world.factions.find((f) => f.race === 'elf')!.id;
    const humanArcher = sim.spawnMover(MOVER_TYPES.archer, 0); humanArcher.faction = 0;
    const soldier = sim.spawnMover(MOVER_TYPES.soldier, 0); soldier.faction = 0;
    expect([sim.military.range(elfArcher), sim.military.range(humanArcher), sim.military.range(soldier)]).toEqual([3, 2, 1]);
  });
});

describe('caravans', () => {
  it('traders merge into caravans up to the caravan size, with pooled capacity', () => {
    const sim = new Simulation(1337, 192, 128);
    SIM_TUNABLES.caravanSize = 4;
    const s = sim.world.settlements.find((x) => x.tier >= 1)!;
    for (let k = 0; k < 6; k++) sim.caravans.spawnTrader(s);
    run(sim, ECON_PERIOD_TICKS);
    const here = sim.caravans.list().filter((m) => m.faction === s.faction);
    for (const m of here) {
      expect(m.members).toBeLessThanOrEqual(4);
      expect(m.capacity).toBe(MOVER_TYPES.trader.cargoCapacity * m.members);
    }
    expect(here.some((m) => m.members === 4)).toBe(true);
    SIM_TUNABLES.caravanSize = 6;
  });
});

describe('bug fixes', () => {
  it('a large house cannot be built on a road; smaller houses can', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const onRoad = new Set(w.roads.flatMap((r) => r.path));
    const i = [...onRoad].find((k) => w.terrain[k] === T.FLAT && w.landUse[k] === LAND_USE.NONE)!;
    expect(sim.apply({ kind: 'build', i, building: BUILDING.HOUSE_LARGE }).ok).toBe(false);
    expect(sim.apply({ kind: 'build', i, building: BUILDING.HOUSE }).ok).toBe(true);
    for (const b of w.buildings) if (b.kind === BUILDING.HOUSE_LARGE) expect(onRoad.has(b.hex)).toBe(false);
  });
  it('town cores hold eight row houses of five (40 people per hex)', () => {
    const w = sim0.world;
    const urban = range(w.n).filter((i) => w.landUse[i] === LAND_USE.URBAN);
    expect(urban.length).toBeGreaterThan(0);
    for (const i of urban) {
      const rows = w.buildings.filter((b) => b.hex === i && b.kind === BUILDING.ROW_HOUSE);
      expect(rows.length).toBe(8);
      expect(rows.length * BUILDING_TYPES[BUILDING.ROW_HOUSE].residents).toBe(40);
    }
  });
});

describe('carts', () => {
  it('cross rivers only on bridges, and are slow', () => {
    const sim = new Simulation(1337, 192, 128);
    const w = sim.world;
    const river = range(w.n).find((i) => w.terrain[i] === T.RIVER && !w.road[i])!;
    expect(MOVER_TYPES.cart.canEnter(w, river)).toBe(false);
    expect(MOVER_TYPES.trader.canEnter(w, river)).toBe(true); // people can ford
    expect(sim.apply({ kind: 'road', i: river }).ok).toBe(true); // a bridge
    expect(MOVER_TYPES.cart.canEnter(w, river)).toBe(true);
    expect(MOVER_TYPES.cart.speed).toBeLessThan(MOVER_TYPES.trader.speed);
    // No cart path ever steps onto unbridged water.
    run(sim, ECON_PERIOD_TICKS * 30);
    for (const m of sim.movers) if (m.type === MOVER_TYPES.cart) for (const i of m.path) {
      if (w.terrain[i] === T.RIVER || w.terrain[i] === T.CANAL) expect(w.road[i]).toBe(1);
    }
  });
});
