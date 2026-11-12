import { BARGE, ICONS, SHIP, TRADER, TREES, UNIT_SPRITES, type SpriteDef } from '../render/sprites/defs';
import { makeSprite } from '../render/sprites/pixel';
import type { Atlas } from '../render/sprites/tiles';
import { B, BIOMES } from '../sim/terrain';

/** Overlay listing every sprite at a readable scale, for reviewing the art. */
export function buildGallery(root: HTMLElement, atlas: Atlas) {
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

  const people = section('Peoples');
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
