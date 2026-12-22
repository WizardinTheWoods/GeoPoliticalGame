import { MOVER_TYPES, type MoverKey } from './movers';
import type { Command, CommandResult } from './protocol';
import { BUILDING, LAND_USE, type Building } from './settlements';
import { BUILDING_TYPES, freeSlot, makeBuilding } from './buildings';
import type { Simulation } from './sim';
import { hexDistance } from './hex';
import { B, BIOMES, T } from './terrain';

// Creative-mode commands. Each one validates against the world, mutates it, and returns the
// hexes whose drawing changed (plus whether the building/road lists changed), so the renderer
// re-bakes only what it must. The UI never edits the world directly.


const ok = (dirty: number[], lists = false): CommandResult => ({ ok: true, dirty, lists });
const no = (reason: string): CommandResult => ({ ok: false, reason });

function withNeighbours(sim: Simulation, i: number): number[] {
  const out = [i];
  for (let d = 0; d < 6; d++) { const j = sim.world.nbr[i * 6 + d]; if (j >= 0) out.push(j); }
  return out;
}

function buildingsOn(sim: Simulation, i: number): Building[] {
  return sim.world.buildings.filter((b) => b.hex === i);
}

function buildable(sim: Simulation, i: number): string | null {
  const w = sim.world;
  const t = w.terrain[i];
  if (t !== T.FLAT && t !== T.HILLS) return 'Buildings need flat land or hills.';
  if (w.biome[i] === B.GLACIER) return 'Nothing can be built on glacier ice.';
  if (w.landUse[i] === LAND_USE.PLAZA) return 'That is the town square.';
  return null;
}

export function applyCreative(sim: Simulation, cmd: Command): CommandResult {
  const w = sim.world;
  const i = 'i' in cmd ? cmd.i : -1;
  if (i < 0 || i >= w.n) return no('Off the map.');
  const t = w.terrain[i];

  switch (cmd.kind) {
    case 'build': {
      const why = buildable(sim, i);
      if (why) return no(why);
      const here = buildingsOn(sim, i);
      const type = BUILDING_TYPES[cmd.building];
      if (!type) return no('Unknown building.');
      if (type.needsRiver) {
        let river = false;
        for (let d = 0; d < 6; d++) { const j = w.nbr[i * 6 + d]; if (j >= 0 && w.terrain[j] === T.RIVER) river = true; }
        if (!river) return no(`A ${type.name.toLowerCase()} needs a river beside it to turn its wheel.`);
      }
      const slot = freeSlot(here, cmd.building);
      if (slot === undefined) return no(here.length ? 'No room left on that hex for that building.' : 'That building does not fit here.');
      // Belong to the nearest settlement within 8 hexes (workers come from there), if any.
      let settlement = -1, best = 9;
      for (const st of w.settlements) {
        const d = hexDistance(w.col(st.center), w.row(st.center), w.col(i), w.row(i));
        if (d < best) { best = d; settlement = st.id; }
      }
      // New houses start empty; people move in over time (economy.ts).
      w.buildings.push(makeBuilding(w.nextBuildingId++, cmd.building, i, slot, (sim.tick + i * 7) % 16, settlement, 0));
      w.landUse[i] = cmd.building === BUILDING.WINDMILL ? LAND_USE.WINDMILL
        : type.industry !== 'none' ? LAND_USE.INDUSTRY
        : cmd.building === BUILDING.ROW_HOUSE ? LAND_USE.URBAN : (w.landUse[i] === LAND_USE.URBAN ? LAND_USE.URBAN : LAND_USE.HOUSING);
      w.forest[i] = 0;
      w.cattle[i] = 0;
      return ok([i], true);
    }
    case 'demolish': {
      const before = w.buildings.length;
      w.buildings = w.buildings.filter((b) => b.hex !== i);
      const had = before !== w.buildings.length;
      const use = w.landUse[i];
      if (!had && use === LAND_USE.NONE) return no('Nothing to demolish there.');
      w.landUse[i] = LAND_USE.NONE;
      w.cattle[i] = 0;
      return ok([i], had);
    }
    case 'road': {
      if (w.road[i]) return no('There is already a road there.');
      const bridge = t === T.RIVER || t === T.CANAL;
      if (!bridge && t !== T.FLAT && t !== T.HILLS) return no(t === T.MOUNTAIN ? 'Roads cannot cross mountains (yet).' : 'Roads need land, or a river or canal to bridge.');
      if (w.biome[i] === B.GLACIER) return no('Roads cannot be built on glacier ice.');
      w.road[i] = 1;
      w.forest[i] = 0;
      // Join to every neighbouring road hex.
      for (let d = 0; d < 6; d++) {
        const j = w.nbr[i * 6 + d];
        if (j >= 0 && w.road[j]) w.roads.push({ from: -1, to: -1, path: [j, i] });
      }
      sim.invalidateMap();
      return ok(withNeighbours(sim, i), true);
    }
    case 'removeRoad': {
      if (!w.road[i]) return no('There is no road there.');
      w.road[i] = 0;
      // Split any road path that runs through the hex.
      const next = [];
      for (const r of w.roads) {
        if (!r.path.includes(i)) { next.push(r); continue; }
        let piece: number[] = [];
        for (const h of [...r.path, -1]) {
          if (h === i || h === -1) { if (piece.length >= 2) next.push({ from: -1, to: -1, path: piece }); piece = []; }
          else piece.push(h);
        }
      }
      w.roads = next;
      sim.invalidateMap();
      return ok(withNeighbours(sim, i), true);
    }
    case 'chop': {
      if (w.forest[i] === 0) return no('No trees to chop there.');
      w.forest[i]--;
      sim.stock.wood += 10;
      return ok([i]);
    }
    case 'plant': {
      if (t !== T.FLAT && t !== T.HILLS) return no('Trees need flat land or hills.');
      if (w.landUse[i] !== LAND_USE.NONE || w.road[i]) return no('Something is already using that hex.');
      if (BIOMES[w.biome[i]].tree === 'none') return no(`Trees don't grow in ${BIOMES[w.biome[i]].name.toLowerCase()}.`);
      if (w.forest[i] >= 3) return no('That forest is already dense.');
      w.forest[i]++;
      return ok([i]);
    }
    case 'field': {
      if (t !== T.FLAT) return no('Fields need flat land.');
      if (w.landUse[i] !== LAND_USE.NONE) return no('Something is already using that hex.');
      if (w.fertility[i] < 0.2) return no('The soil is too poor to farm.');
      w.landUse[i] = cmd.crop === 'wheat' ? LAND_USE.WHEAT : LAND_USE.GREENS;
      w.forest[i] = 0;
      return ok([i]);
    }
    case 'cattle': {
      if (t !== T.FLAT && t !== T.HILLS) return no('Cattle need flat land or hills.');
      if (w.landUse[i] !== LAND_USE.NONE && w.landUse[i] !== LAND_USE.PASTURE) return no('Something is already using that hex.');
      const b = w.biome[i];
      if (b === B.GLACIER || b === B.HOT_DESERT || b === B.WETLAND) return no(`Cattle can't graze in ${BIOMES[b].name.toLowerCase()}.`);
      if (w.cattle[i] >= 8) return no('That pasture is full.');
      w.landUse[i] = LAND_USE.PASTURE;
      w.cattle[i] = Math.min(8, w.cattle[i] + 2);
      w.forest[i] = 0;
      return ok([i]);
    }
    case 'spawn': {
      const type = MOVER_TYPES[cmd.mover as MoverKey];
      if (!type) return no('Unknown mover type.');
      if (!type.canEnter(w, i)) return no(`A ${type.name.toLowerCase()} can't go there.`);
      sim.spawnMover(type, i);
      return ok([]);
    }
    case 'digCanal':
      return sim.digCanal(i);
  }
}
