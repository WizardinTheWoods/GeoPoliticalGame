import { hash2 } from '../sim/rng';
import { BUILDING, LAND_USE } from '../sim/settlements';
import { B, DEPOSIT_RESOURCE, T } from '../sim/terrain';
import { hexRangeFor, type GroundContext } from './ground';
import { HEX_H, HEX_W, hexX, hexY } from './hexgeom';
import type { Prop, PropAtlas } from './sprites/props';
import type { WorldView } from './worldView';
import type { RaceKey } from '../sim/factions';
import { RENDER_TUNABLES } from './tunables';

// Static props baked into chunks: trees, bushes, boulders, ore outcrops and buildings.
// Placement is a pure function of (seed, hex, k), so every chunk that overlaps a prop draws it
// identically and chunks join without seams. Props are drawn back to front (by ground y), with
// all shadows first so a shadow never lands on top of a sprite.

/** Sub-hex building slots, as offsets from the hex centre (see settlements.ts). */
export const SLOTS: readonly [number, number][] = [
  [0, 5], [-6, 1], [6, 7], [-7, -2], [6, 0], [-1, 8],
  // Two rows of four terraced houses (towns), back row first.
  [-10, -1], [-3, -1], [4, -1], [11, -1], [-10, 9], [-3, 9], [4, 9], [11, 9],
];

/** The sprite for a building. Elves, orcs and dwarves build their homes in their own style. */
export function buildingProp(a: PropAtlas, kind: number, variant: number, race: RaceKey = 'human'): Prop {
  if (race !== 'human') {
    if (kind === BUILDING.ROW_HOUSE) return a.raceRow[race][variant % 8];
    if (kind === BUILDING.HOUSE_SMALL || kind === BUILDING.HOUSE || kind === BUILDING.HOUSE_LARGE) return a.raceHouse[race][kind][variant % 8];
    const r = a.raceWork[race];
    switch (kind) {
      case BUILDING.BLACKSMITH: return r.blacksmith[variant % r.blacksmith.length];
      case BUILDING.MINE: return r.mine[variant % r.mine.length];
      case BUILDING.WINDMILL: return r.windmill[variant % r.windmill.length];
      case BUILDING.SAWMILL: return r.sawmill[variant % r.sawmill.length];
      case BUILDING.ANIMAL_SAWMILL: return r.animalSawmill[variant % r.animalSawmill.length];
      case BUILDING.BUTCHER: return r.butcher[variant % r.butcher.length];
      case BUILDING.CORRAL: return r.corral[variant % r.corral.length];
      case BUILDING.WOODCUTTER: return r.woodcutter[variant % r.woodcutter.length];
    }
  }
  switch (kind) {
    case BUILDING.CASTLE: return a.castle[variant % a.castle.length];
    case BUILDING.BLACKSMITH: return a.blacksmith[variant % a.blacksmith.length];
    case BUILDING.MINE: return a.mine[variant % a.mine.length];
    case BUILDING.WINDMILL: return a.windmill[variant % a.windmill.length];
    case BUILDING.SAWMILL: return a.sawmill[variant % a.sawmill.length];
    case BUILDING.ANIMAL_SAWMILL: return a.animalSawmill[variant % a.animalSawmill.length];
    case BUILDING.BUTCHER: return a.butcher[variant % a.butcher.length];
    case BUILDING.CORRAL: return a.corral[variant % a.corral.length];
    case BUILDING.WOODCUTTER: return a.woodcutter[variant % a.woodcutter.length];
    case BUILDING.ROW_HOUSE: return a.rowHouse[variant % a.rowHouse.length];
    default: return a.house[kind][variant % 16];
  }
}

interface Placed { prop: Prop; x: number; y: number }

type Pick = (k: number) => Prop;

function treePicker(a: PropAtlas, biome: number, r: (k: number) => number): Pick | null {
  const one = (list: Prop[], k: number) => list[Math.floor(r(k + 50) * list.length)];
  switch (biome) {
    case B.TEMPERATE_FOREST: return (k) => { const v = r(k); return one(v < 0.68 ? a.broadleaf : v < 0.8 ? a.autumn : v < 0.9 ? a.birch : a.conifer, k); };
    case B.GRASSLAND: return (k) => { const v = r(k); return one(v < 0.7 ? a.broadleaf : v < 0.85 ? a.birch : a.autumn, k); };
    case B.TEMPERATE_RAINFOREST: return (k) => one(r(k) < 0.75 ? a.conifer : a.broadleaf, k);
    case B.TAIGA: return (k) => one(r(k) < 0.6 ? a.snowConifer : a.conifer, k);
    case B.TROPICAL_RAINFOREST: return (k) => one(r(k) < 0.85 ? a.tropical : a.broadleaf, k);
    case B.TROPICAL_SEASONAL_FOREST: return (k) => one(r(k) < 0.55 ? a.tropical : a.acacia, k);
    case B.SAVANNA: return (k) => one(a.acacia, k);
    case B.WETLAND: return (k) => { const v = r(k); return one(v < 0.55 ? a.broadleaf : v < 0.85 ? a.bush : a.dead, k); };
    case B.TUNDRA: case B.COLD_DESERT: return (k) => one(r(k) < 0.5 ? a.dead : a.bush, k);
    default: return null;
  }
}

/** Props standing on one hex, in world pixels. */
export function propsForHex(view: WorldView, g: GroundContext, a: PropAtlas, i: number, buildingsByHex: Map<number, number[]>): Placed[] {
  const out: Placed[] = [];
  const t = view.terrain[i];
  if (t === T.OCEAN || t === T.LAKE || t === T.RIVER) return out;
  const col = i % view.w, row = (i / view.w) | 0;
  const cx = hexX(col, row) + HEX_W / 2, cy = hexY(row) + HEX_H / 2;
  const salt = g.salt + 777;
  const r = (k: number) => hash2(i, k, salt);
  const place = (prop: Prop, k: number, spreadX = 22, spreadY = 17) => {
    const x = Math.round(cx + (r(k * 3 + 1) - 0.5) * spreadX), y = Math.round(cy + (r(k * 3 + 2) - 0.5) * spreadY);
    if (g.isLandAt(x, y)) out.push({ prop, x, y });
  };

  // Buildings first claim the hex.
  const bs = buildingsByHex.get(i);
  if (bs) {
    for (const bi of bs) {
      const b = view.buildings[bi];
      const [ox, oy] = SLOTS[b.slot];
      out.push({ prop: buildingProp(a, b.kind, b.variant, view.raceOf(b)), x: Math.round(cx + ox), y: Math.round(cy + oy) });
    }
    return out;
  }
  const use = view.landUse[i];
  if (use !== LAND_USE.NONE || t === T.CANAL) return out;

  const landform = t;
  const biome = view.biome[i];
  if (landform === T.MOUNTAIN) {
    // A few boulders on bare rock (not on the snowfields).
    if (view.altitude[i] < 0.9 && r(90) < 0.35) place(a.boulder[Math.floor(r(60) * a.boulder.length)], 0);
    if (view.altitude[i] < 0.8 && r(91) < 0.5 && biome !== B.GLACIER) place(a.conifer[Math.floor(r(92) * 4)], 9);
  } else {
    const pick = treePicker(a, biome, r);
    const density = view.forest[i];
    let n = [0, 3, 6, 10][density];
    if (n === 0 && pick && r(93) < 0.18) n = 1; // lone trees in open country
    if (pick) for (let k = 0; k < n; k++) place(pick(k), k);
    if (r(94) < (biome === B.HOT_DESERT ? 0.05 : 0.2) && biome !== B.GLACIER) place(a.bush[Math.floor(r(95) * a.bush.length)], 20);
    if (landform === T.HILLS && r(96) < 0.35) place(a.boulder[Math.floor(r(97) * a.boulder.length)], 21);
  }
  const dep = DEPOSIT_RESOURCE[view.deposit[i]];
  if (dep) place(a.ore[dep][Math.floor(r(98) * 2)], 30, 8, 6);
  return out;
}

/** Draw all props that can touch the world rectangle (ox, oy, W, H) into a chunk context. */
export function drawProps(ctx: CanvasRenderingContext2D, view: WorldView, g: GroundContext, a: PropAtlas,
  buildingsByHex: Map<number, number[]>, ox: number, oy: number, W: number, H: number) {
  const { r0, r1, c0, c1 } = hexRangeFor(ox, oy, W, H, view, 32);
  const placed: Placed[] = [];
  for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
    placed.push(...propsForHex(view, g, a, row * view.w + col, buildingsByHex));
  }
  placed.sort((p, q) => p.y - q.y || p.x - q.x);
  ctx.globalAlpha = RENDER_TUNABLES.shadowAlpha;
  for (const { prop, x, y } of placed) {
    ctx.drawImage(prop.shadow, x - prop.ax + prop.sx - ox, y - prop.ay + prop.sy - oy);
  }
  ctx.globalAlpha = 1;
  for (const { prop, x, y } of placed) ctx.drawImage(prop.sprite, x - prop.ax - ox, y - prop.ay - oy);
}
