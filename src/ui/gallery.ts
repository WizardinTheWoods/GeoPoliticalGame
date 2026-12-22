import { BARGE, ICONS, SHIP, TRADER, TREES, UNIT_SPRITES, type SpriteDef } from '../render/sprites/defs';
import { makeSprite } from '../render/sprites/pixel';
import type { Atlas } from '../render/sprites/tiles';
import type { Prop, PropAtlas } from '../render/sprites/props';
import { B, BIOMES } from '../sim/terrain';

/** Overlay listing every sprite at a readable scale, for reviewing the art. */
export function buildGallery(root: HTMLElement, atlas: Atlas, props: PropAtlas) {
  root.innerHTML = '';
  const section = (title: string) => {
    const h = document.createElement('h3');
    h.textContent = title;
    const grid = document.createElement('div');
    grid.className = 'gallery-grid';
    root.append(h, grid);
    return grid;
  };
  const cell = (grid: HTMLElement, canvas: HTMLCanvasElement, label: string) => {
    const c = document.createElement('figure');
    canvas.className = 'pixel';
    const cap = document.createElement('figcaption');
    cap.textContent = label;
    c.append(canvas, cap);
    grid.append(c);
  };
  const sprite = (grid: HTMLElement, d: SpriteDef, scale: number) => cell(grid, makeSprite(d, scale), d.label);
  const compose = (layers: HTMLCanvasElement[], scale = 3) => {
    const c = document.createElement('canvas');
    c.width = 28 * scale; c.height = 32 * scale;
    const x = c.getContext('2d')!;
    x.imageSmoothingEnabled = false;
    for (const l of layers) x.drawImage(l, 0, 0, c.width, c.height);
    return c;
  };

  const propCell = (grid: HTMLElement, p: Prop, label: string, scale = 4) => {
    const pad = 2;
    const c = document.createElement('canvas');
    c.width = (Math.max(p.sprite.width, p.shadow.width) + pad * 2) * scale;
    c.height = (p.sprite.height + 4 + pad * 2) * scale;
    const x = c.getContext('2d')!;
    x.imageSmoothingEnabled = false;
    x.scale(scale, scale);
    x.fillStyle = '#5f9d37';
    x.fillRect(0, 0, c.width, c.height);
    x.globalAlpha = 0.28;
    x.drawImage(p.shadow, pad + p.sx, pad + p.sy);
    x.globalAlpha = 1;
    x.drawImage(p.sprite, pad, pad);
    cell(grid, c, label);
  };
  const bld = section('Buildings (3/4 view, on grass with shadows)');
  ['Small house', 'House', 'Large house'].forEach((name, s) => {
    for (const v of [0, 1, 3, 6, 9, 14]) propCell(bld, props.house[s][v], `${name} · v${v}`, s === 2 ? 4 : 5);
  });
  props.windmill.forEach((w, k) => propCell(bld, w, `Windmill · v${k}`, 5));
  for (const v of [0, 1, 2, 5, 6, 11]) propCell(bld, props.rowHouse[v], `Row house · v${v}`, 6);
  props.sawmill.forEach((p2, k) => propCell(bld, p2, `Water sawmill · v${k} (wheel turns live)`, 5));
  props.animalSawmill.forEach((p2, k) => propCell(bld, p2, `Animal sawmill · v${k} (ox walks the gin live)`, 5));
  props.butcher.forEach((p2, k) => propCell(bld, p2, `Butcher · v${k}`, 5));
  props.woodcutter.forEach((p2, k) => propCell(bld, p2, `Woodcutter camp · v${k}`, 5));
  props.corral.forEach((p2, k) => propCell(bld, p2, `Corral · v${k}`, 5));
  props.blacksmith.forEach((p2, k) => propCell(bld, p2, `Blacksmith · v${k}`, 5));
  props.mine.forEach((p2, k) => propCell(bld, p2, `Mine · v${k}`, 5));
  props.castle.forEach((p2, k) => propCell(bld, p2, `Castle (dwarves, on mountains) · v${k}`, 4));
  const raceName = { elf: 'Elven tree house', orc: 'Orc hut', dwarf: 'Dwarf house' } as const;
  for (const r of ['elf', 'orc', 'dwarf'] as const) props.raceHouse[r].forEach((row, sz) => propCell(bld, row[sz * 2], `${raceName[r]} · size ${sz}`, 4));
  for (const r of ['human', 'elf', 'orc', 'dwarf'] as const) {
    propCell(bld, props.units[r][0][0][0], `${r[0].toUpperCase()}${r.slice(1)} soldier`, 6);
    propCell(bld, props.units[r][0][1][0], `${r[0].toUpperCase()}${r.slice(1)} soldier (step)`, 6);
    propCell(bld, props.units[r][1][0][0], `${r[0].toUpperCase()}${r.slice(1)} archer`, 6);
    propCell(bld, props.units[r][1][1][0], `${r[0].toUpperCase()}${r.slice(1)} archer (step)`, 6);
    propCell(bld, props.banners[r][0], `${r[0].toUpperCase()}${r.slice(1)} banner`, 5);
  }
  props.ruins.forEach((list, sz) => propCell(bld, list[0], `Ruin (burns, then smoulders) · ${sz ? 'large' : 'small'}`, 5));
  const work = section('Race workplaces (the human buildings restyled: elves, orcs, dwarves)');
  for (const r of ['elf', 'orc', 'dwarf'] as const) {
    const W = props.raceWork[r], name = r[0].toUpperCase() + r.slice(1);
    const list: [string, Prop][] = [['blacksmith', W.blacksmith[0]], ['butcher', W.butcher[0]], ['windmill', W.windmill[0]], ['water sawmill', W.sawmill[0]],
      ['animal sawmill', W.animalSawmill[0]], ['woodcutter', W.woodcutter[0]], ['corral', W.corral[0]]];
    for (const [label, pr] of list) propCell(work, pr, `${name} ${label}`, 4);
  }
  const sails = section('Windmill sail frames (animated live)');
  props.sails.forEach((f, k) => { const c = document.createElement('canvas'); c.width = f.width * 4; c.height = f.height * 4; const x = c.getContext('2d')!; x.imageSmoothingEnabled = false; x.drawImage(f, 0, 0, c.width, c.height); cell(sails, c, `frame ${k}`); });
  const vehicles = section('Map-scale movers');
for (const r of ['human', 'elf', 'orc', 'dwarf'] as const) propCell(vehicles, props.raceCarts[r][0][0], `${r} ox cart (80 CU)`, 5);
  props.cows.forEach(([c], k) => propCell(vehicles, c, `Cow · v${k}`, 7));
  { const r = props.raft[0]; const c = document.createElement('canvas'); c.width = r.width * 6; c.height = r.height * 6; const x = c.getContext('2d')!; x.imageSmoothingEnabled = false; x.drawImage(r, 0, 0, c.width, c.height); cell(vehicles, c, 'Log raft (40 CU)'); }
  props.traders.forEach((t, k) => propCell(vehicles, t, `Trader · v${k}`, 6));
  props.boats.ship.forEach((v, k) => propCell(vehicles, v[0][0], `Cog · v${k} (300 CU)`, 4));
  props.boats.riverBoat.forEach((v, k) => propCell(vehicles, v[0][0], `River barge · v${k} (120 CU)`, 5));
  for (const r of ['human', 'elf', 'orc', 'dwarf'] as const) {
    props.folk[r].people.slice(0, 3).forEach((t, k) => propCell(vehicles, t[k & 1][0], `${r} villager · v${k}${k & 1 ? ' (step)' : ''}`, 6));
    propCell(vehicles, props.folk[r].traders[0][0][0], `${r} trader`, 6);
  }
  const nature = section('Trees, bushes and rocks');
  const groups: [string, Prop[]][] = [['Broadleaf', props.broadleaf], ['Autumn', props.autumn], ['Birch', props.birch], ['Tropical', props.tropical],
    ['Conifer', props.conifer], ['Snowy conifer', props.snowConifer], ['Acacia', props.acacia], ['Dead', props.dead], ['Bush', props.bush],
    ['Boulder', props.boulder], ['Copper ore', props.ore.copper], ['Iron ore', props.ore.iron], ['Gold ore', props.ore.gold]];
  for (const [name, list] of groups) propCell(nature, list[0], name, 5);

  const people = section('Peoples (portraits)');
  for (const d of UNIT_SPRITES) sprite(people, d, 5);

  const biomes = section('Biomes (flat land; trees show forest cover)');
  for (const b of BIOMES) {
    if (b.id === B.MARINE) continue;
    const layers = [atlas.biome[b.id][0]];
    if (b.tree !== 'none') {
      const tree = atlas.trees[b.tree];
      const t = document.createElement('canvas');
      t.width = 28; t.height = 32;
      const tx = t.getContext('2d')!;
      [[4, 9], [15, 6], [12, 18]].forEach(([x, y]) => tx.drawImage(tree, x, y));
      layers.push(t);
    }
    cell(biomes, compose(layers), b.name);
  }

  const forms = section('Water and landforms');
  cell(forms, compose([atlas.ocean[0]]), 'Ocean (salt)');
  cell(forms, compose([atlas.fresh[0]]), 'Lake / river (fresh)');
  cell(forms, compose([atlas.biome[B.GRASSLAND][1], atlas.hills[0]]), 'Hills (on grassland)');
  cell(forms, compose([atlas.biome[B.HOT_DESERT][1], atlas.hills[1]]), 'Hills (on desert)');
  cell(forms, compose([atlas.mountain[0][0]]), 'Mountain');
  cell(forms, compose([atlas.mountain[1][0]]), 'Mountain (cold)');
  cell(forms, compose([atlas.irrigated[B.HOT_DESERT][0]]), 'Irrigated desert');
  // Canal masks: bit d set = connected toward direction d (0 E, 1 NE, 2 NW, 3 W, 4 SW, 5 SE).
  cell(forms, compose([atlas.biome[B.HOT_DESERT][2], atlas.canal[0b001001]]), 'Canal, straight (E–W)');
  cell(forms, compose([atlas.biome[B.HOT_DESERT][2], atlas.canal[0b010101]]), 'Canal, junction (E, NW, SW)');
  cell(forms, compose([atlas.biome[B.GRASSLAND][2], atlas.canal[0b100010]]), 'Canal, bend (NE–SE)');

  const movers = section('Movers (all have health and cargo capacity)');
  sprite(movers, TRADER, 5);
  sprite(movers, BARGE, 4);
  sprite(movers, SHIP, 4);
  const misc = section('Trees and resources');
  for (const d of TREES) sprite(misc, d, 5);
  for (const d of Object.values(ICONS)) sprite(misc, d, 4);
}
