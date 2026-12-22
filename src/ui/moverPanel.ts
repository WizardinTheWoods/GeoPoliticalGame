import { MOVER_KEYS, MOVER_TYPES } from '../sim/movers';
import { CARGO_KEYS, CARGO_NAMES } from '../sim/resources';
import { MOVER_STRIDE, MS } from '../sim/sim';
import type { PropAtlas } from '../render/sprites/props';
import type { Atlas } from '../render/sprites/tiles';

const TASK_TEXT = ['Travelling', 'Running an errand', 'Felling trees', 'Hauling logs', 'Floating to a sawmill'];

/** Find a mover's offset in a snapshot by its stable id, or -1. */
export function moverOffset(data: Float32Array, id: number): number {
  for (let o = 0; o < data.length; o += MOVER_STRIDE) if (data[o + MS.ID] === id) return o;
  return -1;
}

/** Panel for one clicked mover: type, health, crew, cargo capacity and contents, task, destination. */
export class MoverPanel {
  id = -1;
  private body: HTMLElement;
  private title: HTMLElement;
  private icon: HTMLCanvasElement;

  constructor(private readonly root: HTMLElement, private readonly atlas: Atlas, private readonly props: PropAtlas,
    private readonly mapW: () => number, onClose: () => void) {
    root.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'panel-head';
    this.icon = document.createElement('canvas');
    this.icon.className = 'pixel';
    this.title = document.createElement('h3');
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.onclick = onClose;
    head.append(this.icon, this.title, close);
    this.body = document.createElement('div');
    this.body.className = 'panel-body';
    root.append(head, this.body);
  }

  open(id: number, data: Float32Array) {
    const o = moverOffset(data, id);
    if (o < 0) return;
    this.id = id;
    this.root.classList.remove('hidden');
    const key = MOVER_KEYS[data[o + MS.TYPE]];
    const src = key === 'cart' ? this.props.carts[id % this.props.carts.length][0].sprite
      : key === 'trader' ? this.props.traders[id % this.props.traders.length].sprite
      : key === 'person' ? this.props.people[id % this.props.people.length].sprite
      : key === 'logRaft' ? this.props.raft[0]
      : this.atlas.movers[key]?.[0];
    if (src) {
      this.icon.width = src.width * 3; this.icon.height = src.height * 3;
      const c = this.icon.getContext('2d')!;
      c.imageSmoothingEnabled = false;
      c.drawImage(src, 0, 0, this.icon.width, this.icon.height);
    }
    this.update(data);
  }

  close() {
    this.id = -1;
    this.root.classList.add('hidden');
  }

  /** Refresh from the latest sim snapshot. Closes if the mover is gone (it went inside a building). */
  update(data: Float32Array) {
    if (this.id < 0) return;
    const o = moverOffset(data, this.id);
    if (o < 0) { this.title.textContent = 'Arrived'; this.body.innerHTML = '<p>It went inside a building.</p>'; return; }
    const type = MOVER_TYPES[MOVER_KEYS[data[o + MS.TYPE]]];
    this.title.textContent = `${type.name} #${this.id}`;
    const used = data[o + MS.USED], cap = data[o + MS.CAPACITY];
    const hp = data[o + MS.HEALTH], maxHp = data[o + MS.MAX_HEALTH];
    const dest = data[o + MS.DEST], at = data[o + MS.AT];
    const w = this.mapW();
    const cargoRows = CARGO_KEYS.map((r, j) => ({ r, v: data[o + MS.CARGO + j] })).filter((x) => x.v > 0);
    const bar = (v: number, max: number, cls: string) =>
      `<div class="bar ${cls}"><span style="width:${Math.round((100 * v) / Math.max(1, max))}%"></span></div>`;
    this.body.innerHTML = `
      <dl>
        <dt>Doing</dt><dd>${TASK_TEXT[data[o + MS.TASK]] ?? 'Travelling'}</dd>
        <dt>Health</dt><dd>${Math.round(hp)} / ${maxHp}${bar(hp, maxHp, 'hp')}</dd>
        <dt>Crew</dt><dd>${data[o + MS.CREW] ? `${data[o + MS.CREW]} needed` : 'None'}</dd>
        <dt>Cargo</dt><dd>${Math.round(used)} / ${cap} CU${bar(used, cap, 'cargo')}</dd>
        <dt>Carrying</dt><dd>${cargoRows.length ? cargoRows.map((x) => `${CARGO_NAMES[x.r]} ${Math.round(x.v)}`).join(', ') : 'Nothing yet'}</dd>
        <dt>Heading to</dt><dd>${dest === at ? 'Here' : `hex (${dest % w}, ${(dest / w) | 0})`}</dd>
      </dl>`;
  }
}
