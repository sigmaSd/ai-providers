// dist/webview.js: the library as one script for a page nobody sees. The app loads it in the page, then posts the page
// one end of a channel (Android: createWebMessageChannel, postWebMessage). The first message on it is the catalog's
// JSON; the rest is bridge.ts's.

import "./globals.ts";
import { type Port, serve } from "./bridge.ts";
import type { Catalog } from "./catalog.ts";

const start = (port: Port, catalog: string) => serve(port, JSON.parse(catalog) as Catalog);

Object.assign(globalThis, { AIProviders: { start } });

globalThis.addEventListener?.("message", (event: MessageEvent) => {
  const port = event.ports[0];
  if (!port) return;
  port.onmessage = (first) => start(port as Port, String(first.data));
});
