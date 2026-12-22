// App entry: wires the sim link, renderer, camera and UI together. Owns no game rules.
import { Camera } from './render/camera';
import { HEX_H, HEX_W, hexX, hexY, pixelToHex } from './render/hexgeom';
import { MapRenderer, type MoverFrame } from './render/renderer';
import { buildAtlas } from './render/sprites/tiles';
import { buildPropAtlas } from './render/sprites/props';
import { WorldView } from './render/worldView';
import { MOVER_KEYS, MOVER_TYPES } from './sim/movers';
import type { FromWorker, ToWorker } from './sim/protocol';
import { DEFAULT_TICK_MS, MOVER_STRIDE, MS } from './sim/sim';
import { BIOMES, DEPOSIT_RESOURCE, T, TERRAIN, WATER_NAMES, collectable, isLand } from './sim/terrain';
import { startSim, type SimLink } from './simLink';
import { buildGallery } from './ui/gallery';
import { SPEEDS, TopBar, type Tool } from './ui/topbar';
import { buildToolsMenu, markActiveTool, toolById } from './ui/tools';
import { MoverPanel } from './ui/moverPanel';
import { BuildingPanel } from './ui/buildingPanel';
import { HerdPanel } from './ui/herdPanel';
import { hideTip, installTooltips, showTipAt } from './ui/tooltip';
import { BUILDING_TYPES } from './sim/buildings';
import { HERD_STRIDE } from './sim/herds';
import { buildDevTools } from './ui/devtools';
import { RENDER_TUNABLES } from './render/tunables';

const params = new URLSearchParams(location.search);
const intParam = (k: string, def: number, lo: number, hi: number) => {
  const v = Number(params.get(k));
  return Number.isInteger(v) && v >= lo && v <= hi && params.has(k) ? v : def;
};
const seed = intParam('seed', 1337, 0, 2 ** 31);
const mapW = intParam('w', 192, 16, 1024);
const mapH = intParam('h', 128, 16, 1024);
let tickMs = intParam('tick', DEFAULT_TICK_MS, 1, 1000);
RENDER_TUNABLES.targetFps = intParam('fps', RENDER_TUNABLES.targetFps, 5, 144);
let world = { seed, w: mapW, h: mapH };

const canvas = document.getElementById('map') as HTMLCanvasElement;
const ctx = canvas.getContext('2d', { alpha: false })!;
const info = document.getElementById('info')!;
const toast = document.getElementById('toast')!;
const galleryEl = document.getElementById('gallery')!;
const status = document.getElementById('status')!;
const perf = document.getElementById('perf')!;
const toolsMenu = document.getElementById('tools-menu')!;
const devEl = document.getElementById('devtools')!;

const atlas = buildAtlas();
const propAtlas = buildPropAtlas();
buildGallery(galleryEl.querySelector('.gallery-body') as HTMLElement, atlas, propAtlas);
galleryEl.querySelector('.close')!.addEventListener('click', () => galleryEl.classList.add('hidden'));

const cam = new Camera();
let view: WorldView | null = null;
let renderer: MapRenderer | null = null;
let movers: MoverFrame | null = null;
let tool: Tool = 'inspect';
let link: SimLink | null = null;
let lastTick: Extract<FromWorker, { type: 'tick' }> | null = null;
let gridOn = false;
const send = (m: ToWorker) => link?.send(m);

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(text: string) {
  toast.textContent = text;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2500);
}

const moverPanel = new MoverPanel(document.getElementById('mover-panel')!, atlas, propAtlas, () => view?.w ?? 1, () => {
  moverPanel.close();
  if (renderer) renderer.selectedMover = -1;
});

const buildingPanel = new BuildingPanel(document.getElementById('building-panel')!, propAtlas, () => view, () => {
  buildingPanel.close();
  if (renderer) renderer.selectedBuilding = -1;
});

const herdPanel = new HerdPanel(document.getElementById('herd-panel')!, propAtlas, () => view, () => {
  herdPanel.close();
  if (renderer) renderer.selectedHerd = -1;
});
installTooltips();

/** T key and the Tools button: open the menu, or (if a tool is out or the menu is open) put it all away. */
function toggleTools() {
  if (tool !== 'inspect' || !toolsMenu.classList.contains('hidden')) {
    toolsMenu.classList.add('hidden');
    topbar.setTool('inspect');
  } else {
    toolsMenu.classList.remove('hidden');
  }
}

const applyGrid = () => { if (renderer) renderer.showGrid = gridOn || tool !== 'inspect'; };
const topbar = new TopBar(document.getElementById('topbar')!, {
  onTool: (t) => {
    tool = t;
    canvas.style.cursor = t === 'inspect' ? 'default' : 'crosshair';
    markActiveTool(toolsMenu, t);
    applyGrid();
  },
  onFaction: (f) => {
    if (!view) return;
    const st = view.settlements.find((x) => x.faction === f && x.tier === 2) ?? view.settlements.find((x) => x.faction === f);
    if (!st) return;
    const c = st.center % view.w, r = (st.center / view.w) | 0;
    cam.centerOn(hexX(c, r) + HEX_W / 2, hexY(r) + HEX_H / 2, canvas.clientWidth, canvas.clientHeight);
  },
  onToolsMenu: () => toggleTools(),
  onDev: () => devEl.classList.toggle('hidden'),
  onFertility: (on) => renderer?.setFertilityOverlay(on),
  onGallery: () => galleryEl.classList.toggle('hidden'),
  onZoomLevel: (level) => cam.setLevelAt(canvas.clientWidth / 2, canvas.clientHeight / 2, level),
  onSpeed: (speed) => send({ type: 'clock', speed }),
  onError: showToast,
});

function onSimMessage(m: FromWorker) {
  switch (m.type) {
    case 'world': {
      view = new WorldView(m);
      renderer = new MapRenderer(view, atlas, propAtlas);
      applyGrid();
      moverPanel.close();
      buildingPanel.close();
      herdPanel.close();
      if (topbar.fertility) renderer.setFertilityOverlay(true);
      // Open on the first town (settlements are ordered best site first), else near the centre.
      const town = view.settlements.find((st) => st.tier === 2) ?? view.settlements[0];
      const target = town ? town.center : Math.floor(view.h / 2) * view.w + Math.floor(view.w / 2);
      const c = target % view.w, r = (target / view.w) | 0;
      cam.zoom = 2;
      cam.centerOn(hexX(c, r) + HEX_W / 2, hexY(r) + HEX_H / 2, canvas.clientWidth, canvas.clientHeight);
      status.textContent = `seed ${m.seed} · ${m.w}×${m.h} hexes · generated in ${m.genMs.toFixed(0)} ms`;
      world = { seed: m.seed, w: m.w, h: m.h };
      topbar.setFactions(m.factions);
      moverPanel.factions = m.factions;
      break;
    }
    case 'tick':
      movers = { data: m.movers, receivedAt: performance.now() };
      lastTick = m;
      topbar.setStock(m.factions);
      moverPanel.update(m.movers);
      buildingPanel.update(m.buildings);
      renderer?.setBuildingState(m.buildings);
      renderer?.setHerds(m.herds);
      herdPanel.update(m.herds);
      break;
    case 'hexes':
      if (view?.apply(m)) { renderer?.listsChanged(); buildingPanel.update(lastTick?.buildings ?? null); }
      renderer?.markDirty(m.idx);
      updateInfo();
      break;
    case 'rejected':
      showToast(m.reason);
      break;
  }
}
// Picking the tool that is already out puts it away.
buildToolsMenu(toolsMenu, (id) => { topbar.setTool(id === tool ? 'inspect' : id); toolsMenu.classList.add('hidden'); });
buildDevTools(devEl, {
  onRebake: () => renderer?.rebakeAll(),
  onSimTune: (key, value) => send({ type: 'tune', key, value }),
  onTickMs: (ms) => { tickMs = ms; send({ type: 'clock', tickMs: ms }); },
  onRegenerate: (s, w, h, gen) => {
    world = { seed: s, w, h };
    send({ type: 'init', seed: s, w, h, tickMs, gen });
    send({ type: 'clock', speed: topbar.speed });
  },
}, { ...world, tickMs });

void startSim({ type: 'init', seed, w: mapW, h: mapH, tickMs }, onSimMessage).then((l) => {
  link = l;
  send({ type: 'clock', speed: topbar.speed });
  if (l.mode === 'main-thread') console.info('Web Workers unavailable: running the sim on the main thread.');
});

// ---- Input --------------------------------------------------------------------------
let mouse: [number, number] = [-1, -1];
let drag: { x: number; y: number; cx: number; cy: number; moved: boolean } | null = null;

function hexUnderMouse(): number {
  if (!view) return -1;
  const [wx, wy] = cam.toWorld(mouse[0], mouse[1]);
  return pixelToHex(wx, wy, view.w, view.h);
}

function moversAt(i: number): string[] {
  if (!movers) return [];
  const out: string[] = [];
  const d = movers.data;
  for (let k = 0; k < d.length; k += MOVER_STRIDE) {
    if (d[k + MS.AT] !== i) continue;
    out.push(`${MOVER_TYPES[MOVER_KEYS[d[k + MS.TYPE]]].name} ${d[k + MS.USED]}/${d[k + MS.CAPACITY]} CU`);
  }
  return out;
}

function updateInfo() {
  if (!view || !renderer) return;
  const i = renderer.hover;
  if (i < 0) { info.textContent = 'Drag or WASD to pan · wheel or zoom box to zoom · hover a hex to inspect'; return; }
  const t = view.terrain[i];
  const def = TERRAIN[t];
  const parts = [`(${i % view.w}, ${(i / view.w) | 0})`];
  if (t === T.OCEAN || t === T.LAKE || t === T.RIVER) parts.push(`${def.name} · ${WATER_NAMES[def.water]} water`);
  else {
    const landform = t === T.CANAL ? view.ground[i] : t;
    parts.push(`${BIOMES[view.biome[i]].name} · ${TERRAIN[landform].name.toLowerCase()}`);
    if (t === T.CANAL) parts.push('canal (fresh water)');
  }
  parts.push(`${view.temperature[i]} °C`);
  if (isLand(t)) parts.push(`fertility ${view.fertility[i].toFixed(2)}${BIOMES[view.biome[i]].arid && view.fertility[i] > 0.3 ? ' (irrigated)' : ''}`);
  if (view.forest[i]) parts.push(`forest ${'▮'.repeat(view.forest[i])}`);
  const dep = DEPOSIT_RESOURCE[view.deposit[i]];
  if (dep) parts.push(`${dep} deposit`);
  const can = collectable(t, view.fertility[i], view.forest[i], view.deposit[i]);
  if (can.length) parts.push(`collect: ${can.join(', ')}`);
  parts.push(...moversAt(i));
  info.textContent = parts.join(' · ');
}

canvas.addEventListener('pointerdown', (e) => {
  drag = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, moved: false };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  mouse = [e.offsetX, e.offsetY];
  if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (drag.moved) { cam.x = drag.cx - dx / cam.zoom; cam.y = drag.cy - dy / cam.zoom; }
  }
  if (renderer) { renderer.hover = hexUnderMouse(); updateInfo(); hoverTip(e.clientX, e.clientY); }
});

/** Name whatever is under the cursor (mover, herd or building) in a tooltip beside it. */
function hoverTip(cx: number, cy: number) {
  if (!renderer || !view || drag?.moved) { hideTip(); return; }
  const [wx, wy] = cam.toWorld(mouse[0], mouse[1]);
  const m = movers ? renderer.moverAt(wx, wy, 8 / Math.min(1, cam.zoom)) : -1;
  if (m >= 0 && movers) {
    for (let o = 0; o < movers.data.length; o += MOVER_STRIDE) {
      if (movers.data[o + MS.ID] !== m) continue;
      const type = MOVER_TYPES[MOVER_KEYS[movers.data[o + MS.TYPE]]];
      const used = movers.data[o + MS.USED], cap = movers.data[o + MS.CAPACITY];
      const fac = movers.data[o + MS.FACTION], members = movers.data[o + MS.MEMBERS];
      const who = fac >= 0 && view.factions[fac] ? `${view.factions[fac].name} · ` : '';
      const line = type.key === 'soldier' || type.key === 'archer'
        ? `${who}health ${Math.round(movers.data[o + MS.HEALTH])} / ${movers.data[o + MS.MAX_HEALTH]}`
        : `${who}${members > 1 ? `caravan of ${members} · ` : ''}cargo ${Math.round(used)} / ${cap} CU`;
      showTipAt(`${type.name}\n${line}\nClick for details`, cx, cy);
      return;
    }
  }
  const h = lastTick ? renderer.herdAt(wx, wy, 14) : -1;
  if (h >= 0 && lastTick) {
    for (let o = 0; o < lastTick.herds.length; o += HERD_STRIDE) {
      if (lastTick.herds[o] !== h) continue;
      const size = lastTick.herds[o + 2], state = lastTick.herds[o + 3];
      showTipAt(`Herd: ${size} cattle\n${['Grazing', 'Penned', 'On the move', 'Working'][state]}\nClick for details`, cx, cy);
      return;
    }
  }
  const b = renderer.buildingAt(wx, wy);
  if (b >= 0) {
    const bd = view.buildings.find((x) => x.id === b);
    if (bd) {
      const t = BUILDING_TYPES[bd.kind];
      showTipAt(`${t.name}\n${t.residents ? `Home for up to ${t.residents}` : `Up to ${t.jobs} workers`}\nClick for details`, cx, cy);
      return;
    }
  }
  hideTip();
}
canvas.addEventListener('pointerup', () => {
  if (drag && !drag.moved && renderer && view) {
    const [wx, wy] = cam.toWorld(mouse[0], mouse[1]);
    const def = toolById(tool);
    if (def) {
      const i = hexUnderMouse();
      if (i >= 0) send({ type: 'cmd', cmd: def.command(i) });
    } else {
      // Inspect: click a mover (boat, cart, trader, person) for its cargo, else a building for its stats.
      const m = movers ? renderer.moverAt(wx, wy, 10 / Math.min(1, cam.zoom)) : -1;
      const herd = m < 0 && lastTick ? renderer.herdAt(wx, wy, 14) : -1;
      if (m >= 0 && movers) { moverPanel.open(m, movers.data); renderer.selectedMover = m; }
      else if (herd >= 0 && lastTick) { herdPanel.open(herd, lastTick.herds); renderer.selectedHerd = herd; }
      else {
        const b = renderer.buildingAt(wx, wy);
        if (b >= 0) { buildingPanel.open(b, lastTick?.buildings ?? null); renderer.selectedBuilding = b; }
      }
    }
  }
  drag = null;
});
canvas.addEventListener('pointerleave', () => { if (renderer) { renderer.hover = -1; updateInfo(); } hideTip(); });
// One mouse-wheel notch (deltaY ≈ 100) zooms by RENDER_TUNABLES.wheelStep (default 1.3×).
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY; // lines → pixels (Firefox)
  cam.zoomAt(e.offsetX, e.offsetY, Math.exp((-dy * Math.log(RENDER_TUNABLES.wheelStep)) / 100));
}, { passive: false });

const keys = new Set<string>();
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  const k = e.key.toLowerCase();
  if (k === '`') { devEl.classList.toggle('hidden'); return; }
  if (k === 't') { toggleTools(); return; }
  keys.add(k);
  if (k === 'f') topbar.toggleFertility();
  else if (k === 'c') topbar.setTool('canal');
  else if (k === 'escape') { topbar.setTool('inspect'); toolsMenu.classList.add('hidden'); }
  else if (k === 'g') galleryEl.classList.toggle('hidden');
  else if (k === 'h') { gridOn = !gridOn; applyGrid(); }
  else if (k === ' ') { e.preventDefault(); topbar.setSpeed(topbar.speed === 0 ? 1 : 0); }
  else if (k >= '0' && k <= '3') topbar.setSpeed(SPEEDS[Number(k)]);
  else if (k === '=' || k === '+') cam.setLevelAt(canvas.clientWidth / 2, canvas.clientHeight / 2, Math.min(100, cam.level + 5));
  else if (k === '-') cam.setLevelAt(canvas.clientWidth / 2, canvas.clientHeight / 2, Math.max(1, cam.level - 5));
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));

// ---- Frame loop ---------------------------------------------------------------------
function resize() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * dpr);
  canvas.height = Math.round(canvas.clientHeight * dpr);
}
window.addEventListener('resize', resize);
resize();

// The draw loop runs at most RENDER_TUNABLES.targetFps. It is independent of the sim, which keeps
// its own fixed tick in the worker; movers are extrapolated between sim snapshots either way.
let lastT = performance.now();
let fpsAcc = 0, fpsFrames = 0, fps = 0;
function frame(now: number) {
  requestAnimationFrame(frame);
  const interval = 1000 / RENDER_TUNABLES.targetFps;
  const since = now - lastT;
  if (since < interval - 1) return; // not time for a frame yet (1 ms slack for timer jitter)
  const dt = since / 1000;
  // Keep a steady cadence: carry the overshoot into the next frame's budget.
  lastT = since >= interval ? now - (since % interval) : now;
  const pan = (600 * dt) / cam.zoom;
  if (keys.has('a') || keys.has('arrowleft')) cam.x -= pan;
  if (keys.has('d') || keys.has('arrowright')) cam.x += pan;
  if (keys.has('w') || keys.has('arrowup')) cam.y -= pan;
  if (keys.has('s') || keys.has('arrowdown')) cam.y += pan;
  topbar.showZoomLevel(cam.level);
  if (renderer) {
    const t0 = performance.now();
    renderer.draw(ctx, cam, window.devicePixelRatio || 1, lastTick?.speed === 0 ? freeze(movers) : movers, now);
    fpsAcc += dt; fpsFrames++;
    if (fpsAcc > 0.5) { fps = fpsFrames / fpsAcc; fpsAcc = 0; fpsFrames = 0; }
    const lf = renderer.lastFrame;
    const clock = lastTick
      ? `tick ${lastTick.tick} @ ${lastTick.tickMs} ms · ${lastTick.speed ? `${lastTick.speed}×` : 'paused'} · sim ${lastTick.stepMs.toFixed(3)} ms/tick`
      : 'starting sim…';
    perf.textContent = `${fps.toFixed(0)}/${RENDER_TUNABLES.targetFps} fps · draw ${(performance.now() - t0).toFixed(1)} ms · ${lf.overview ? 'overview' : `${lf.chunksDrawn} chunks (last bake ${lf.bakeMs.toFixed(0)} ms)`} · ${clock}`;
  }
}
/** While paused, stop extrapolating mover positions. */
function freeze(f: MoverFrame | null): MoverFrame | null {
  return f ? { data: f.data, receivedAt: performance.now() } : null;
}
requestAnimationFrame(frame);
