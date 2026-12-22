import { RESOURCES, RESOURCE_INFO, type Stockpile } from '../sim/resources';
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
}

/** Resource bar (wood, gold, copper, iron, food), speed, zoom level and tool buttons. */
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
    res.prepend(pop);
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

  setStock(s: Stockpile, rates?: Record<string, number>, population?: number) {
    for (const k of RESOURCES) {
      const r = rates?.[k] ?? 0;
      const rate = Math.abs(r) >= 0.5 ? ` ${r > 0 ? '+' : '−'}${Math.abs(r).toFixed(0)}/min` : '';
      this.values.get(k)!.textContent = `${Math.floor(s[k]).toLocaleString()}${rate}`;
    }
    if (population !== undefined && this.popEl) this.popEl.textContent = population.toLocaleString();
  }
}
