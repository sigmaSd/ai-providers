// What @opencode/ai expects of Node, for a page. Imported first (webview.ts): the library looks for these as it loads.

import { Buffer } from "buffer/";

const g = globalThis as {
  process?: unknown;
  Buffer?: unknown;
  setImmediate?: unknown;
  clearImmediate?: unknown;
};

g.Buffer ??= Buffer;
g.process ??= { env: {}, versions: {} };

// Its scheduler falls back to setTimeout, which a page nobody sees gets once a second at most: an answer would crawl
// with the app in the background. Messages aren't held back.
if (!g.setImmediate) {
  const waiting = new Map<number, () => void>();
  const { port1, port2 } = new MessageChannel();
  let next = 1;
  port1.onmessage = (event: MessageEvent<number>) => {
    const run = waiting.get(event.data);
    waiting.delete(event.data);
    run?.();
  };
  g.setImmediate = (run: (...args: unknown[]) => void, ...args: unknown[]) => {
    const id = next++;
    waiting.set(id, () => run(...args));
    port2.postMessage(id);
    return id;
  };
  g.clearImmediate = (id: number) => void waiting.delete(id);
}
