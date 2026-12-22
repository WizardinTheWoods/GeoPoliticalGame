import { RESOURCES, RESOURCE_INFO } from '../sim/resources';
import { RACES, type Faction } from '../sim/factions';
import type { FactionTick } from '../sim/protocol';
import { makeSprite } from '../render/sprites/pixel';
import { ICONS } from '../render/sprites/defs';
import { parseZoomLevel } from './zoomLevel';

/** 'inspect', or a creative tool id from ui/tools.ts. */
export type Tool = string;
import { toolById } from './tools';
export const SPEEDS = [0, 1, 2, 4] as const;

export interface TopBarHandlers {
  onTool(t: Tool): void;
  onFertility(on: boolean): void;
  onGallery(): void;
  onToolsMenu(): void;
  onDev(): void;
  onZoomLevel(level: number): void;
  onSpeed(speed: number): void;
  onError(message: string): void;
  /** The player picked a civilisation to view. */
  onFaction(f: number): void;
}

/** Faction picker, resource bar (that faction's stockpile), speed, zoom level and tool buttons. */
export class TopBar {
  private values = new Map<string, HTMLElement>();
  private inspectBtn!: HTMLButtonElement;
  private toolsBtn!: HTMLButtonElement;
  private speedButtons = new Map<number, HTMLButtonElement>();
  private fertBtn: HTMLButtonElement;
  private zoomInput: HTMLInputElement;
  fertility = false;
  speed = 1;
  private popEl: HTMLElement | null = null;
  private popItem: HTMLElement | null = null;
  private armyEl: HTMLElement | null = null;
  private factionSel: HTMLSelectElement;
  /** Faction whose stockpile the bar shows. */
  viewFaction = 0;

  constructor(root: HTMLElement, private h: TopBarHandlers) {
    root.innerHTML = '';
    const res = document.createElement('div');
    res.className = 'resources';
    for (const k of RESOURCES) {
      const item = document.createElement('div');
      item.className = 'res';
      item.dataset.tip = `${RESOURCE_INFO[k].name}\nFrom ${RESOURCE_INFO[k].source}.\nMeasured in CU (cargo units). The rate is the net change per minute.`;
      const icon = makeSprite(ICONS[k], 2);
      icon.className = 'icon';
      const label = document.createElement('span');
      label.className = 'res-name';
      label.textContent = RESOURCE_INFO[k].name;
      const val = document.createElement('span');
      val.className = 'res-val';
      val.textContent = '–';
      item.append(icon, label, val);
      res.append(item);
      this.values.set(k, val);
    }

    const pop = document.createElement('div');
    pop.className = 'res';
    pop.dataset.tip = 'People\nEveryone living in houses. Half of them can work.';
    const popName = document.createElement('span');
    popName.className = 'res-name';
    popName.textContent = 'People';
    this.popEl = document.createElement('span');
    this.popEl.className = 'res-val';
    this.popEl.textContent = '–';
    pop.append(popName, this.popEl);
    this.popItem = pop;
    const army = document.createElement('div');
    army.className = 'res';
    army.dataset.tip = 'Soldiers and archers\nRecruited from residents. Weapons raise the damage they deal; armour lowers the damage they take.';
    const armyIcon = makeSprite(ICONS.weapons, 2);
    armyIcon.className = 'icon';
    this.armyEl = document.createElement('span');
    this.armyEl.className = 'res-val';
    this.armyEl.textContent = '–';
    army.append(armyIcon, this.armyEl);
    this.factionSel = document.createElement('select');
    this.factionSel.id = 'faction-view';
    this.factionSel.dataset.tip = 'Civilisation\nWhose stockpile and people the bar shows; picking one also flies to its capital. You play the Humans; the others are AI.';
    this.factionSel.addEventListener('change', () => { this.viewFaction = Number(this.factionSel.value); h.onFaction(this.viewFaction); this.factionSel.blur(); });
    this.factionSel.addEventListener('keydown', (e) => e.stopPropagation());
    res.prepend(this.factionSel, pop, army);
    const tools = document.createElement('div');
    tools.className = 'tools';
    const group = () => { const g = document.createElement('div'); g.className = 'group'; tools.append(g); return g; };
    const mk = (parent: HTMLElement, text: string, title: string, onClick: () => void) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.dataset.tip = title;
      b.onclick = onClick;
      parent.append(b);
      return b;
    };

    const speedGroup = group();
    for (const sp of SPEEDS) {
      this.speedButtons.set(sp, mk(speedGroup, sp === 0 ? '⏸' : `${sp}×`, sp === 0 ? 'Pause\nKey: Space' : `Speed ${sp}×\nKey: ${SPEEDS.indexOf(sp)}`, () => this.setSpeed(sp)));
    }

    const zoomGroup = group();
    const zl = document.createElement('label');
    zl.className = 'zoom';
    zl.htmlFor = 'zoom-level';
    zl.textContent = 'Zoom';
    this.zoomInput = document.createElement('input');
    this.zoomInput.id = 'zoom-level';
    this.zoomInput.type = 'text';
    this.zoomInput.inputMode = 'numeric';
    this.zoomInput.maxLength = 3;
    this.zoomInput.dataset.tip = 'Zoom level\nA whole number from 1 (whole map) to 100 (closest). Press Enter to apply.';
    const apply = () => {
      const r = parseZoomLevel(this.zoomInput.value);
      if (r.ok) { this.zoomInput.classList.remove('invalid'); h.onZoomLevel(r.level); this.zoomInput.blur(); }
      else { this.zoomInput.classList.add('invalid'); h.onError(r.error); }
    };
    this.zoomInput.addEventListener('keydown', (e) => {
      e.stopPropagation(); // typing digits must not trigger game shortcuts
      if (e.key === 'Enter') apply();
      if (e.key === 'Escape') this.zoomInput.blur();
    });
    this.zoomInput.addEventListener('change', apply);
    zoomGroup.append(zl, this.zoomInput);

    const toolGroup = group();
    this.inspectBtn = mk(toolGroup, 'Inspect [Esc]', 'Inspect\nHover anything to name it; click a mover, herd or building for its details.\nKey: Esc', () => this.setTool('inspect'));
    this.toolsBtn = mk(toolGroup, 'Tools [T]', 'Creative tools\nBuild, roads, trees, fields, canals, herds, movers. Press again to put the tool away.\nKey: T', () => h.onToolsMenu());
    this.toolsBtn.id = 'tools-button';
    this.fertBtn = mk(toolGroup, 'Fertility [F]', 'Fertility overlay\nRed is barren, green is fertile.\nKey: F', () => this.toggleFertility());
    mk(toolGroup, 'Sprites [G]', 'Sprite sheet\nEvery sprite in the game.\nKey: G', () => h.onGallery());
    mk(toolGroup, 'Dev [`]', 'Developer tools\nTune constants live and regenerate the world.\nKey: `', () => h.onDev());
    root.append(res, tools);
    this.setTool('inspect');
    this.setSpeed(1);
  }

  setTool(t: Tool) {
    this.inspectBtn.classList.toggle('active', t === 'inspect');
    this.toolsBtn.classList.toggle('active', t !== 'inspect');
    this.toolsBtn.textContent = t === 'inspect' ? 'Tools [T]' : `Tool: ${toolById(t)?.label ?? t} [T]`;
    this.h.onTool(t);
  }

  setSpeed(sp: number) {
    this.speed = sp;
    for (const [k, b] of this.speedButtons) b.classList.toggle('active', k === sp);
    this.h.onSpeed(sp);
  }

  toggleFertility() {
    this.fertility = !this.fertility;
    this.fertBtn.classList.toggle('active', this.fertility);
    this.h.onFertility(this.fertility);
  }

  /** Show the camera's current level unless the user is typing in the box. */
  showZoomLevel(level: number) {
    if (document.activeElement !== this.zoomInput) this.zoomInput.value = String(level);
  }

  /** Fill the faction picker (once the world arrives). */
  setFactions(list: readonly Faction[]) {
    this.factionSel.innerHTML = '';
    for (const f of list) {
      const o = document.createElement('option');
      o.value = String(f.id);
      o.textContent = f.id === 0 ? `${f.name} (you)` : f.name;
      o.style.color = RACES[f.race].color;
      this.factionSel.append(o);
    }
    this.factionSel.value = String(this.viewFaction);
  }

  setStock(factions: readonly FactionTick[]) {
    const t = factions[this.viewFaction];
    if (!t) return;
    for (const k of RESOURCES) {
      const r = t.rates[k] ?? 0;
      const rate = Math.abs(r) >= 0.5 ? ` ${r > 0 ? '+' : '−'}${Math.abs(r).toFixed(0)}/min` : '';
      this.values.get(k)!.textContent = `${Math.floor(t.stock[k]).toLocaleString()}${rate}`;
    }
    if (this.popEl) this.popEl.textContent = t.population.toLocaleString();
    if (this.popItem) {
      this.popItem.classList.toggle('starving', t.fed < 0.99);
      this.popItem.dataset.tip = `People\nEveryone living in houses; half of them can work (${t.employed} employed).\n${t.fed < 0.99 ? `Starving: only ${Math.round(t.fed * 100)}% of the food they eat is in store. Houses are emptying.` : 'Fed: houses are filling up.'}`;
    }
    if (this.armyEl) this.armyEl.textContent = String(t.soldiers);
  }
}
