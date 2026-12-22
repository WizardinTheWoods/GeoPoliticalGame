import { SimHost } from './host';
import type { FromWorker, ToWorker } from './protocol';

// The sim runs here, off the main thread: a slow tick slows the game clock but never the frame rate.
const ctx = self as unknown as Worker;
const host = new SimHost((msg: FromWorker, transfer: Transferable[] = []) => ctx.postMessage(msg, transfer));
ctx.onmessage = (e: MessageEvent<ToWorker>) => host.handle(e.data);
