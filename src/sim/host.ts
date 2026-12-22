import { Simulation } from './sim';
import type { FromWorker, ToWorker } from './protocol';
import type { MapGenOptions } from './mapgen';
import { setSimTunable } from './tunables';

/** How often the host wakes up to run due ticks (ms). Independent of the tick length. */
const PUMP_MS = 16;
/** Most ticks run per wake-up. If the sim falls further behind, it slows down instead of spiralling. */
const MAX_TICKS_PER_PUMP = 250;

/**
 * Owns the sim clock and speaks the worker protocol. Runs inside a Web Worker (normal case)
 * or on the main thread (fallback when workers are blocked).
 *
 * Fixed-timestep clock: real elapsed time x speed is added to an accumulator, and the sim
 * steps in whole ticks of `tickMs` while the accumulator holds one. Timer jitter therefore
 * never changes what a tick does, only how many run per wake-up. One snapshot is posted per
 * wake-up, not per tick, so a 10 ms tick doesn't mean 100 messages a second.
 */
export class SimHost {
  private sim: Simulation | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private speed = 1;
  private acc = 0;
  private last = 0;

  constructor(private readonly post: (msg: FromWorker, transfer?: Transferable[]) => void) {}

  handle(msg: ToWorker) {
    if (msg.type === 'init') this.init(msg.seed, msg.w, msg.h, msg.tickMs, msg.gen);
    else if (msg.type === 'cmd') this.command(msg.cmd);
    else if (msg.type === 'clock') {
      if (msg.speed !== undefined) this.speed = Math.max(0, Math.min(16, msg.speed));
      if (msg.tickMs !== undefined) this.sim?.setTickMs(msg.tickMs);
    } else if (msg.type === 'tune') {
      if (!setSimTunable(msg.key, msg.value)) this.post({ type: 'rejected', reason: `Unknown setting ${msg.key}.` });
      else this.sim?.invalidateMap();
    }
  }

  private init(seed: number, w: number, h: number, tickMs: number, gen: MapGenOptions = {}) {
    if (this.timer) clearInterval(this.timer);
    const t0 = performance.now();
    const sim = (this.sim = new Simulation(seed, w, h, tickMs, gen));
    const genMs = performance.now() - t0;
    const world = sim.world;
    const out = {
      terrain: world.terrain.slice(), ground: world.ground.slice(), biome: world.biome.slice(),
      temperature: Int8Array.from(world.temperature, (t) => Math.round(t)),
      fertility: world.fertility.slice(), forest: world.forest.slice(), deposit: world.deposit.slice(),
      canalLinks: world.canalLinks.slice(), altitude: world.altitude.slice(),
      road: world.road.slice(), landUse: world.landUse.slice(),
    };
    // Settlement lists are plain data; structuredClone keeps the fallback (same-thread) path
    // from sharing mutable objects with the renderer.
    const lists = structuredClone({ settlements: world.settlements, buildings: world.buildings, roads: world.roads, factions: world.factions });
    this.post({ type: 'world', seed, w: world.w, h: world.h, genMs, ...out, ...lists },
      [out.terrain.buffer, out.ground.buffer, out.biome.buffer, out.temperature.buffer,
        out.fertility.buffer, out.forest.buffer, out.deposit.buffer, out.canalLinks.buffer,
        out.altitude.buffer, out.road.buffer, out.landUse.buffer]);
    this.acc = 0;
    this.last = performance.now();
    this.timer = setInterval(() => this.pump(), PUMP_MS);
  }

  private pump() {
    const sim = this.sim;
    if (!sim) return;
    const now = performance.now();
    this.acc += (now - this.last) * this.speed;
    this.last = now;
    let batch = 0;
    const s0 = performance.now();
    while (this.acc >= sim.tickMs && batch < MAX_TICKS_PER_PUMP) {
      sim.step();
      this.acc -= sim.tickMs;
      batch++;
    }
    if (batch === MAX_TICKS_PER_PUMP) this.acc = 0; // behind: drop the backlog rather than spiral
    const movers = sim.moverSnapshot();
    const buildings = sim.economy.snapshot();
    const herds = sim.economy.herds.snapshot();
    const units = sim.military.units();
    const factions = sim.economy.stats.map((st, f) => ({
      stock: { ...sim.stocks[f] }, population: st.population, employed: st.employed, fed: st.fed,
      soldiers: units.reduce((a, m) => a + (m.faction === f ? 1 : 0), 0), rates: { ...st.rates },
    }));
    this.post({
      type: 'tick', tick: sim.tick, tickMs: sim.tickMs, speed: this.speed, factions, movers, buildings, herds,
      stepMs: batch ? (performance.now() - s0) / batch : 0, batch,
    }, [movers.buffer, buildings.buffer, herds.buffer]);
    // Hexes changed by systems this batch (felled or regrown trees).
    // and the building list when a system changed it (buildings destroyed in battle).
    const dirty = sim.drainDirty();
    const lists = sim.listsDirty;
    sim.listsDirty = false;
    if (dirty.length || lists) this.postHexes(dirty, lists);
  }

  private command(cmd: Parameters<Simulation['apply']>[0]) {
    if (!this.sim) return;
    const res = this.sim.apply(cmd);
    if (!res.ok) { this.post({ type: 'rejected', reason: res.reason }); return; }
    this.postHexes(res.dirty, !!res.lists);
  }

  private postHexes(dirty: number[], lists: boolean) {
    if (!this.sim) return;
    const w = this.sim.world;
    const idx = Int32Array.from(dirty);
    const pickU8 = (src: Uint8Array) => Uint8Array.from(idx, (i) => src[i]);
    this.post({
      type: 'hexes', idx,
      terrain: pickU8(w.terrain), ground: pickU8(w.ground), forest: pickU8(w.forest), deposit: pickU8(w.deposit),
      canalLinks: pickU8(w.canalLinks), landUse: pickU8(w.landUse), road: pickU8(w.road),
      fertility: Float32Array.from(idx, (i) => w.fertility[i]),
      ...(lists ? structuredClone({ buildings: w.buildings, roads: w.roads }) : {}),
    });
  }
}
