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

// Newer than some of the browsers and WebViews this is for (webview.js is made for Chrome 110)
const add = (to: object, name: string, value: unknown) => {
  if (!(name in to)) Object.defineProperty(to, name, { value, configurable: true, writable: true });
};
add(URL, "parse", (url: string, base?: string) => {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
});
add(AbortSignal, "any", (signals: AbortSignal[]) => {
  const all = new AbortController();
  for (const s of signals) {
    if (s.aborted) all.abort(s.reason);
    else s.addEventListener("abort", () => all.abort(s.reason), { once: true, signal: all.signal });
  }
  return all.signal;
});
// (half of an emoji: a text cut in its middle)
const HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
add(String.prototype, "toWellFormed", function (this: string) {
  return this.replace(HALF, "\uFFFD");
});
add(String.prototype, "isWellFormed", function (this: string) {
  return this.search(HALF) < 0;
});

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
