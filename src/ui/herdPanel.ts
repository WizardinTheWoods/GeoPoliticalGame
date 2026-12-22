import { COWS_PER_SPRITE, CORRAL_CAP, HERD_CAP, HERD_STRIDE } from '../sim/herds';
import type { PropAtlas } from '../render/sprites/props';
import type { WorldView } from '../render/worldView';

const STATE_TEXT = ['Grazing', 'Penned in its corral', 'Being driven by a rancher', 'Working as draft animals'];

/** Find a herd's offset in a snapshot by id, or -1. */
export function herdOffset(snap: Float32Array, id: number): number {
  for (let o = 0; o < snap.length; o += HERD_STRIDE) if (snap[o] === id) return o;
  return -1;
}

/** Panel for one clicked herd: head count, what it is doing, its corral, and the grass left. */
export class HerdPanel {
  id = -1;
  private body: HTMLElement;
  private title: HTMLElement;

  constructor(private readonly root: HTMLElement, props: PropAtlas, private readonly view: () => WorldView | null, onClose: () => void) {
    root.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'panel-head';
    const icon = document.createElement('canvas');
    icon.className = 'pixel';
    const cow = props.cows[0][0].sprite;
    icon.width = cow.width * 4; icon.height = cow.height * 4;
    const c = icon.getContext('2d')!;
    c.imageSmoothingEnabled = false;
    c.drawImage(cow, 0, 0, icon.width, icon.height);
    this.title = document.createElement('h3');
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.onclick = onClose;
    head.append(icon, this.title, close);
    this.body = document.createElement('div');
    this.body.className = 'panel-body';
    root.append(head, this.body);
  }

  open(id: number, snap: Float32Array) {
    this.id = id;
    this.root.classList.remove('hidden');
    this.update(snap);
  }

  close() {
    this.id = -1;
    this.root.classList.add('hidden');
  }

  update(snap: Float32Array) {
    if (this.id < 0) return;
    const o = herdOffset(snap, this.id);
    if (o < 0) { this.title.textContent = 'Herd gone'; this.body.innerHTML = '<p>Slaughtered, or merged into another herd.</p>'; return; }
    const [, hex, size, state, home, grass, cap] = Array.from(snap.subarray(o, o + HERD_STRIDE));
    const view = this.view();
    const corral = view?.buildings.find((b) => b.id === home);
    const w = view?.w ?? 1;
    this.title.textContent = `Herd #${this.id}`;
    const bar = (v: number, max: number, cls: string) =>
      `<div class="bar ${cls}"><span style="width:${Math.round((100 * v) / Math.max(1, max))}%"></span></div>`;
    const rows = [
      `<dt>Cattle</dt><dd>${size} head${bar(size, state === 1 ? CORRAL_CAP : HERD_CAP, 'cargo')}</dd>`,
      `<dt>Doing</dt><dd>${STATE_TEXT[state] ?? ''}</dd>`,
      `<dt>Where</dt><dd>hex (${hex % w}, ${(hex / w) | 0})</dd>`,
      `<dt>Kept by</dt><dd>${corral ? `Corral #${corral.id}` : state === 3 ? 'an animal sawmill' : 'No corral (no rancher to move it)'}</dd>`,
    ];
    if (state === 0) rows.push(`<dt>Grass here</dt><dd>${Math.round(grass)} / ${Math.round(cap)}${bar(grass, cap, 'hp')}${cap > 0 && grass < cap * 0.25 ? ' (running out: a rancher will move them)' : ''}</dd>`);
    if (state === 1) rows.push(`<dt>Feeding</dt><dd>Grain from nearby wheat fields, else the food store</dd>`);
    rows.push(`<dt>On the map</dt><dd>Each cow sprite stands for about ${COWS_PER_SPRITE.toFixed(1)} head</dd>`);
    this.body.innerHTML = `<dl>${rows.join('')}</dl>`;
  }
}
