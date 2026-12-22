import { MOVER_KEYS, MOVER_TYPES } from '../sim/movers';
import { RESOURCES, RESOURCE_INFO } from '../sim/resources';
import { MOVER_STRIDE, MS } from '../sim/sim';
import type { PropAtlas } from '../render/sprites/props';
import type { Atlas } from '../render/sprites/tiles';

/** Panel for one clicked mover: type, health, crew, cargo capacity and contents, destination. */
export class MoverPanel {
  index = -1;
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

  open(index: number, data: Float32Array) {
    this.index = index;
    this.root.classList.remove('hidden');
    const key = MOVER_KEYS[data[index * MOVER_STRIDE + MS.TYPE]];
    const src = key === 'cart' ? this.props.carts[index % this.props.carts.length][0].sprite
      : key === 'trader' ? this.props.traders[index % this.props.traders.length].sprite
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
    this.index = -1;
    this.root.classList.add('hidden');
  }

  /** Refresh from the latest sim snapshot. */
  update(data: Float32Array) {
    if (this.index < 0) return;
    const o = this.index * MOVER_STRIDE;
    if (o >= data.length) { this.close(); return; }
    const type = MOVER_TYPES[MOVER_KEYS[data[o + MS.TYPE]]];
    this.title.textContent = `${type.name} #${this.index}`;
    const used = data[o + MS.USED], cap = data[o + MS.CAPACITY];
    const hp = data[o + MS.HEALTH], maxHp = data[o + MS.MAX_HEALTH];
    const dest = data[o + MS.DEST], at = data[o + MS.AT];
    const w = this.mapW();
    const cargoRows = RESOURCES.map((r, j) => ({ r, v: data[o + MS.CARGO + j] })).filter((x) => x.v > 0);
    const bar = (v: number, max: number, cls: string) =>
      `<div class="bar ${cls}"><span style="width:${Math.round((100 * v) / Math.max(1, max))}%"></span></div>`;
    this.body.innerHTML = `
      <dl>
        <dt>Health</dt><dd>${Math.round(hp)} / ${maxHp}${bar(hp, maxHp, 'hp')}</dd>
        <dt>Crew</dt><dd>${data[o + MS.CREW]} needed</dd>
        <dt>Cargo</dt><dd>${used} / ${cap} CU${bar(used, cap, 'cargo')}</dd>
        <dt>Carrying</dt><dd>${cargoRows.length ? cargoRows.map((x) => `${RESOURCE_INFO[x.r].name} ${x.v}`).join(', ') : 'Nothing yet'}</dd>
        <dt>Heading to</dt><dd>${dest === at ? 'Waiting' : `hex (${dest % w}, ${(dest / w) | 0})`}</dd>
      </dl>`;
  }
}
