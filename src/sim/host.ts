import { Simulation, TICK_SECONDS } from './sim';
import type { FromWorker, ToWorker } from './protocol';

/**
 * Runs a Simulation and speaks the worker protocol. The same host runs inside a Web Worker
 * (normal case) or on the main thread (fallback when a browser or page blocks workers).
 */
export class SimHost {
  private sim: Simulation | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly post: (msg: FromWorker, transfer?: Transferable[]) => void) {}

  handle(msg: ToWorker) {
    if (msg.type === 'init') this.init(msg.seed, msg.w, msg.h);
    else if (msg.type === 'cmd') this.command(msg.cmd);
  }

  private init(seed: number, w: number, h: number) {
    if (this.timer) clearInterval(this.timer);
    const t0 = performance.now();
    const sim = (this.sim = new Simulation(seed, w, h));
    const genMs = performance.now() - t0;
    const world = sim.world;
    const out = {
      terrain: world.terrain.slice(), ground: world.ground.slice(), fertility: world.fertility.slice(),
      forest: world.forest.slice(), deposit: world.deposit.slice(),
    };
    this.post({ type: 'world', seed, w: world.w, h: world.h, genMs, ...out },
      [out.terrain.buffer, out.ground.buffer, out.fertility.buffer, out.forest.buffer, out.deposit.buffer]);
    this.timer = setInterval(() => {
      const s0 = performance.now();
      sim.step();
      const vehicles = sim.vehicleSnapshot();
      this.post({ type: 'tick', tick: sim.tick, stock: { ...sim.stock }, vehicles, stepMs: performance.now() - s0 }, [vehicles.buffer]);
    }, TICK_SECONDS * 1000);
  }

  private command(cmd: Parameters<Simulation['apply']>[0]) {
    if (!this.sim) return;
    const res = this.sim.apply(cmd);
    if (!res.ok) { this.post({ type: 'rejected', reason: res.reason }); return; }
    const w = this.sim.world;
    const idx = Int32Array.from(res.dirty);
    const pickU8 = (src: Uint8Array) => Uint8Array.from(idx, (i) => src[i]);
    this.post({
      type: 'hexes', idx,
      terrain: pickU8(w.terrain), ground: pickU8(w.ground), forest: pickU8(w.forest), deposit: pickU8(w.deposit),
      fertility: Float32Array.from(idx, (i) => w.fertility[i]),
    });
  }
}
