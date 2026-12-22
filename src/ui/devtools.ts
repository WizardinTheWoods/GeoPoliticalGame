import { RENDER_TUNABLES, RENDER_TUNABLE_DEFS, type RenderTunableKey } from '../render/tunables';
import { SIM_TUNABLES, SIM_TUNABLE_DEFS, type TunableDef } from '../sim/tunables';
import type { MapGenOptions } from '../sim/mapgen';

export interface DevToolsHandlers {
  /** A baked render setting changed: re-bake the map. */
  onRebake(): void;
  onSimTune(key: string, value: number): void;
  onTickMs(ms: number): void;
  onRegenerate(seed: number, w: number, h: number, gen: MapGenOptions): void;
}

/** Live sliders for global constants, plus world regeneration. Toggle with the backquote key. */
export function buildDevTools(root: HTMLElement, h: DevToolsHandlers, current: { seed: number; w: number; h: number; tickMs: number }) {
  root.innerHTML = '';
  const section = (title: string) => {
    const s = document.createElement('section');
    const t = document.createElement('h4');
    t.textContent = title;
    s.append(t);
    root.append(s);
    return s;
  };
  const slider = <K extends string>(parent: HTMLElement, def: TunableDef<K>, value: number, onInput: (v: number) => void) => {
    const row = document.createElement('label');
    row.className = 'dev-row';
    const name = document.createElement('span');
    name.textContent = def.label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(def.min); input.max = String(def.max); input.step = String(def.step);
    input.value = String(value);
    input.id = `dev-${def.key}`;
    const out = document.createElement('output');
    out.textContent = String(value);
    input.oninput = () => { out.textContent = input.value; };
    input.onchange = () => onInput(Number(input.value));
    row.append(name, input, out);
    parent.append(row);
  };

  const render = section('Rendering');
  for (const def of RENDER_TUNABLE_DEFS) {
    slider(render, def, RENDER_TUNABLES[def.key], (v) => {
      RENDER_TUNABLES[def.key as RenderTunableKey] = v;
      if (def.rebake) h.onRebake();
    });
  }

  const sim = section('Simulation');
  slider(sim, { key: 'tickMs', label: 'Sim tick (ms)', min: 1, max: 200, step: 1 }, current.tickMs, (v) => h.onTickMs(v));
  for (const def of SIM_TUNABLE_DEFS) {
    slider(sim, def, SIM_TUNABLES[def.key], (v) => { SIM_TUNABLES[def.key] = v; h.onSimTune(def.key, v); });
  }

  const world = section('World generation');
  const field = (label: string, id: string, value: number) => {
    const row = document.createElement('label');
    row.className = 'dev-row';
    const name = document.createElement('span');
    name.textContent = label;
    const input = document.createElement('input');
    input.type = 'number';
    input.id = id;
    input.value = String(value);
    row.append(name, input);
    world.append(row);
    return input;
  };
  const seed = field('Seed', 'dev-seed', current.seed);
  const w = field('Width (hexes)', 'dev-w', current.w);
  const hh = field('Height (hexes)', 'dev-h', current.h);
  const ocean = field('Ocean %', 'dev-ocean', 42);
  const latTop = field('Latitude at top', 'dev-lat-top', 62);
  const latBottom = field('Latitude at bottom', 'dev-lat-bottom', 8);
  const go = document.createElement('button');
  go.textContent = 'Regenerate world';
  go.onclick = () => {
    const clamp = (v: number, lo: number, hi: number, d: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
    h.onRegenerate(clamp(Number(seed.value), 0, 2 ** 31, 1337), clamp(Number(w.value), 32, 512, 192), clamp(Number(hh.value), 32, 384, 128), {
      oceanFraction: clamp(Number(ocean.value), 10, 80, 42) / 100,
      latitudeTop: clamp(Number(latTop.value), -90, 90, 62),
      latitudeBottom: clamp(Number(latBottom.value), -90, 90, 8),
    });
  };
  world.append(go);
}
