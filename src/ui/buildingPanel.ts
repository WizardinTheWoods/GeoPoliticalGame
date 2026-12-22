import { BUILDING_TYPES } from '../sim/buildings';
import { BUILDING_STRIDE } from '../sim/economy';
import { TIER_NAMES } from '../sim/settlements';
import { buildingProp } from '../render/scatter';
import type { PropAtlas } from '../render/sprites/props';
import type { WorldView } from '../render/worldView';

/** Panel for one clicked building: residents, people inside, workers, health and storage, live. */
export class BuildingPanel {
  id = -1;
  private body: HTMLElement;
  private title: HTMLElement;
  private icon: HTMLCanvasElement;

  constructor(private readonly root: HTMLElement, private readonly props: PropAtlas, private readonly view: () => WorldView | null, onClose: () => void) {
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

  open(id: number, snapshot: Float32Array | null) {
    const b = this.view()?.buildings.find((x) => x.id === id);
    if (!b) return;
    this.id = id;
    this.root.classList.remove('hidden');
    const p = buildingProp(this.props, b.kind, b.variant, this.view()?.raceOf(b)).sprite;
    this.icon.width = p.width * 3; this.icon.height = p.height * 3;
    const c = this.icon.getContext('2d')!;
    c.imageSmoothingEnabled = false;
    c.clearRect(0, 0, this.icon.width, this.icon.height);
    c.drawImage(p, 0, 0, this.icon.width, this.icon.height);
    this.update(snapshot);
  }

  close() {
    this.id = -1;
    this.root.classList.add('hidden');
  }

  update(snapshot: Float32Array | null) {
    if (this.id < 0) return;
    const view = this.view();
    const b = view?.buildings.find((x) => x.id === this.id);
    if (!view || !b) { this.close(); return; }
    let live = [b.residents, b.inside, b.workers, b.health, b.store.logs ?? 0, b.store.grain ?? 0, b.store.animals ?? 0];
    if (snapshot) {
      for (let o = 0; o < snapshot.length; o += BUILDING_STRIDE) {
        if (snapshot[o] === this.id) { live = Array.from(snapshot.subarray(o + 1, o + BUILDING_STRIDE)); break; }
      }
    }
    const [residents, inside, workers, health, logs, grain, animals] = live;
    const t = BUILDING_TYPES[b.kind];
    const s = view.settlements.find((x) => x.id === b.settlement);
    this.title.textContent = t.name;
    const bar = (v: number, max: number, cls: string) =>
      `<div class="bar ${cls}"><span style="width:${Math.round((100 * v) / Math.max(1, max))}%"></span></div>`;
    const rows: string[] = [];
    rows.push(`<dt>Belongs to</dt><dd>${s ? `${TIER_NAMES[s.tier]} #${s.id}` : 'No settlement nearby'}</dd>`);
    if (t.residents) rows.push(`<dt>Residents</dt><dd>${residents} / ${t.residents}${bar(residents, t.residents, 'cargo')}</dd>`);
    rows.push(`<dt>Inside now</dt><dd>${inside}${t.residents ? '' : ' visitors'}</dd>`);
    if (t.jobs) rows.push(`<dt>Workers</dt><dd>${workers} / ${t.jobs}${bar(workers, t.jobs, 'cargo')}${!s ? ' (needs a settlement within 8 hexes)' : ''}</dd>`);
    rows.push(`<dt>Health</dt><dd>${Math.round(health)} / ${t.maxHealth}${bar(health, t.maxHealth, 'hp')}</dd>`);
    if (t.industry === 'mill' || t.industry === 'ranch') rows.push(`<dt>${t.industry === 'ranch' ? 'Feed grain' : 'Grain stored'}</dt><dd>${Math.round(grain)} / ${t.storeCap}</dd>`);
    if (t.industry === 'sawmill' || t.industry === 'woodcutter') rows.push(`<dt>Logs stored</dt><dd>${Math.round(logs)} / ${t.storeCap}</dd>`);
    if (t.sawRate) rows.push(`<dt>Output</dt><dd>${t.sawRate} logs per worker a minute → ${Math.round((t.timberYield ?? 1) * 100)}% timber</dd>`);
    if (t.draftAnimals) rows.push(`<dt>Draft animals</dt><dd>${animals} / ${t.draftAnimals}${animals < t.draftAnimals ? ' (takes them from the nearest herd within 6 hexes)' : ''}</dd>`);
    const what: Record<string, string> = {
      mill: 'Grinds grain from wheat fields within 4 hexes into food. More workers, faster milling.',
      sawmill: t.needsRiver ? 'Water-powered: saws logs into timber fast and wastes little. Logs arrive by ox cart or raft; with none to saw, its hands fell nearby trees.'
        : 'Oxen walk the gin to drive the saw: slow, and half of each log is wasted. Logs arrive by ox cart or raft; with none to saw, its hands fell nearby trees.',
      butcher: 'Takes cattle from the nearest herd within 6 hexes and turns each into 12 food. Herds regrow by breeding.',
      smith: 'Its smiths turn iron and wood into weapons and armour (1 iron and ½ wood each), whichever the faction has less of. Soldiers pick them up.',
      mine: 'Its miners dig the ore of the deposit it stands on.',
      castle: 'A hold carved into the mountain. It houses a garrison, and defenders beside it take half damage.',
      ranch: 'Its ranchers drive the corral\'s herds to fresh grass, pen them when grass runs out (feeding them grain from nearby fields, else food), and bring an ox to town when a new cart is needed. Holds 25 head.',
      woodcutter: 'Sends woodcutters to fell nearby trees and ships the logs to the nearest sawmill by river or cart.',
      none: 'Home for residents. Some go out on errands and come back.',
    };
    rows.push(`<dt>Does</dt><dd>${what[t.industry]}</dd>`);
    this.body.innerHTML = `<dl>${rows.join('')}</dl>`;
  }
}
