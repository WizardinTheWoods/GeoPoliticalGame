import SimWorker from './sim/worker?worker&inline';
import { SimHost } from './sim/host';
import type { FromWorker, ToWorker } from './sim/protocol';

export interface SimLink {
  send(msg: ToWorker): void;
  /** 'worker' normally, 'main-thread' if workers were unavailable. */
  readonly mode: 'worker' | 'main-thread';
}

/**
 * Start the sim in a Web Worker (inlined as a blob, so the build is a single file). If the
 * worker can't start or doesn't answer within 4 s, run the same SimHost on the main thread.
 */
export function startSim(init: ToWorker, onMessage: (m: FromWorker) => void): Promise<SimLink> {
  return new Promise((resolve) => {
    let settled = false;
    const fallback = () => {
      if (settled) return;
      settled = true;
      worker?.terminate();
      // Structured-clone semantics aren't needed: the main thread owns the copies it receives.
      const host = new SimHost((m) => setTimeout(() => onMessage(m), 0));
      host.handle(init);
      resolve({ send: (m) => host.handle(m), mode: 'main-thread' });
    };
    let worker: Worker | undefined;
    try {
      worker = new SimWorker();
    } catch {
      fallback();
      return;
    }
    const timeout = setTimeout(() => fallback(), 4000);
    worker.onerror = () => { clearTimeout(timeout); fallback(); };
    worker.onmessage = (e: MessageEvent<FromWorker>) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        resolve({ send: (m) => worker!.postMessage(m), mode: 'worker' });
      }
      onMessage(e.data);
    };
    worker.postMessage(init);
  });
}
