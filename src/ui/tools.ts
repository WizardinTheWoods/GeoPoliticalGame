import type { Command } from '../sim/protocol';
import { BUILDING } from '../sim/settlements';

// Creative tools: pick one, then click hexes. Each tool turns a click into a Command; the sim
// checks whether it's allowed and replies with a reason if not.

export interface ToolDef {
  id: string;
  label: string;
  group: 'Build' | 'Roads' | 'Land' | 'Spawn';
  hint: string;
  command: (i: number) => Command;
}

export const TOOLS: readonly ToolDef[] = [
  { id: 'house-small', label: 'Small house', group: 'Build', hint: 'Up to three per hex', command: (i) => ({ kind: 'build', i, building: BUILDING.HOUSE_SMALL }) },
  { id: 'house', label: 'House', group: 'Build', hint: 'Up to two per hex', command: (i) => ({ kind: 'build', i, building: BUILDING.HOUSE }) },
  { id: 'house-large', label: 'Large house', group: 'Build', hint: 'Takes a whole hex', command: (i) => ({ kind: 'build', i, building: BUILDING.HOUSE_LARGE }) },
  { id: 'row-house', label: 'Row house', group: 'Build', hint: 'Terraced town house, up to eight per hex', command: (i) => ({ kind: 'build', i, building: BUILDING.ROW_HOUSE }) },
  { id: 'windmill', label: 'Windmill', group: 'Build', hint: 'Mills grain from nearby wheat fields into food', command: (i) => ({ kind: 'build', i, building: BUILDING.WINDMILL }) },
  { id: 'sawmill', label: 'Water sawmill', group: 'Build', hint: 'Beside a river. Fast: 5 logs per worker a minute, 90% become timber', command: (i) => ({ kind: 'build', i, building: BUILDING.SAWMILL }) },
  { id: 'animal-sawmill', label: 'Animal sawmill', group: 'Build', hint: 'Anywhere; takes 2 draft animals from the nearest herd. Slow: 2 logs per worker a minute, 50% become timber', command: (i) => ({ kind: 'build', i, building: BUILDING.ANIMAL_SAWMILL }) },
  { id: 'butcher', label: 'Butcher', group: 'Build', hint: 'Takes cattle from the nearest herd within 6 hexes: 12 food each', command: (i) => ({ kind: 'build', i, building: BUILDING.BUTCHER }) },
  { id: 'corral', label: 'Corral', group: 'Build', hint: 'Ranchers move its herds to fresh grass, pen and feed them (25 head), and bring oxen for new carts', command: (i) => ({ kind: 'build', i, building: BUILDING.CORRAL }) },
  { id: 'woodcutter', label: 'Woodcutter camp', group: 'Build', hint: 'Fells nearby trees and ships logs to a sawmill', command: (i) => ({ kind: 'build', i, building: BUILDING.WOODCUTTER }) },
  { id: 'demolish', label: 'Demolish', group: 'Build', hint: 'Removes buildings and fields on a hex', command: (i) => ({ kind: 'demolish', i }) },
  { id: 'road', label: 'Road / bridge', group: 'Roads', hint: 'On land, or across a river or canal as a bridge', command: (i) => ({ kind: 'road', i }) },
  { id: 'remove-road', label: 'Remove road', group: 'Roads', hint: 'Clears the road on a hex', command: (i) => ({ kind: 'removeRoad', i }) },
  { id: 'chop', label: 'Chop trees', group: 'Land', hint: 'Thins the forest one step (+10 wood)', command: (i) => ({ kind: 'chop', i }) },
  { id: 'plant', label: 'Plant trees', group: 'Land', hint: 'Thickens the forest one step', command: (i) => ({ kind: 'plant', i }) },
  { id: 'wheat', label: 'Wheat field', group: 'Land', hint: 'Flat land with fair soil', command: (i) => ({ kind: 'field', i, crop: 'wheat' }) },
  { id: 'greens', label: 'Vegetable field', group: 'Land', hint: 'Flat land with fair soil', command: (i) => ({ kind: 'field', i, crop: 'greens' }) },
  { id: 'cattle', label: 'Herd (4 cattle)', group: 'Land', hint: 'Places a herd of four, kept by the nearest corral within 6 hexes', command: (i) => ({ kind: 'cattle', i }) },
  { id: 'canal', label: 'Dig canal', group: 'Land', hint: 'Next to fresh water; irrigates dry land', command: (i) => ({ kind: 'digCanal', i }) },
  { id: 'spawn-trader', label: 'Trader', group: 'Spawn', hint: 'Walks between settlements', command: (i) => ({ kind: 'spawn', i, mover: 'trader' }) },
  { id: 'spawn-cart', label: 'Ox cart', group: 'Spawn', hint: 'Land, 80 CU', command: (i) => ({ kind: 'spawn', i, mover: 'cart' }) },
  { id: 'spawn-barge', label: 'River barge', group: 'Spawn', hint: 'Fresh water, 120 CU', command: (i) => ({ kind: 'spawn', i, mover: 'riverBoat' }) },
  { id: 'spawn-ship', label: 'Cog', group: 'Spawn', hint: 'Salt water, 300 CU', command: (i) => ({ kind: 'spawn', i, mover: 'ship' }) },
];

export const toolById = (id: string) => TOOLS.find((t) => t.id === id);

/** The dropdown menu of tools. */
export function buildToolsMenu(root: HTMLElement, onPick: (id: string) => void) {
  root.innerHTML = '';
  const groups = [...new Set(TOOLS.map((t) => t.group))];
  for (const g of groups) {
    const h = document.createElement('h4');
    h.textContent = g;
    const row = document.createElement('div');
    row.className = 'tool-row';
    for (const t of TOOLS.filter((x) => x.group === g)) {
      const b = document.createElement('button');
      b.textContent = t.label;
      b.dataset.tip = `${t.label}\n${t.hint}\nClick again to put it away.`;
      b.dataset.tool = t.id;
      b.onclick = () => onPick(t.id);
      row.append(b);
    }
    root.append(h, row);
  }
}

export function markActiveTool(root: HTMLElement, id: string) {
  root.querySelectorAll<HTMLButtonElement>('button[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === id));
}
