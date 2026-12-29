// The library behind a message channel, for an app that runs it out of sight: an Android app's WebView, a worker, an
// iframe. Everything is JSON text over one port, both ways. The app does the networking: a page may not reach most
// providers (CORS), and this way the app sees every address contacted.
//
//   app → library   { t: "call", id, method: "providers" | "models" | "check" | "refresh" | "chat" | "ping", args }
//                   { t: "cancel", id }
//   library → app   { t: "started", id } at once (none: the page is gone, the app makes another), then
//                   { t: "value", id, value } once, or { t: "chunk", id, value }… then { t: "done", id };
//                   { t: "error", id, error: { code, message, status?, retryable?, retryAfterMs? } }
//   library → app   { t: "fetch", id, call, url, method, headers: [[name, value]…], body: base64 | null }
//                   { t: "abort", id }
//   app → library   { t: "head", id, status, headers }, { t: "data", id, data: base64 }…, { t: "end", id };
//                   { t: "fail", id, message }
//
// Ids are the asker's: calls and fetches count apart, and `call` is the call a fetch is for, so an app that stops one can
// stop its requests itself. The app must not follow redirects: some of the headers that hold a key would go along. "ping"
// answers true: a page may stop answering without a word, in the middle of a chat too. In a page, the first message of all
// is the catalog (webview.ts).

import type { Catalog } from "./catalog.ts";
import { ChatError, type ChatRequest, createProviders, ProviderError, type Settings } from "./index.ts";

/** A MessagePort, or what Android's addWebMessageListener puts in the page. */
export interface Port {
  postMessage(text: string): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export type ToLibrary =
  | { t: "call"; id: string; method: string; args: unknown[] }
  | { t: "cancel"; id: string }
  | { t: "head"; id: string; status: number; headers: [string, string][] }
  | { t: "data"; id: string; data: string }
  | { t: "end"; id: string }
  | { t: "fail"; id: string; message: string };

export interface BridgeError {
  code: string;
  message: string;
  status?: number;
  retryable?: boolean;
  retryAfterMs?: number;
}

export type ToApp =
  | { t: "started"; id: string }
  | { t: "value"; id: string; value: unknown }
  | { t: "chunk"; id: string; value: unknown }
  | { t: "done"; id: string }
  | { t: "error"; id: string; error: BridgeError }
  | {
      t: "fetch";
      id: string;
      call: string;
      url: string;
      method: string;
      headers: [string, string][];
      body: string | null;
    }
  | { t: "abort"; id: string };

function toBase64(bytes: Uint8Array): string {
  let s = "";
  // (a call takes only so many arguments)
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

function described(e: unknown): BridgeError {
  if (e instanceof ChatError)
    return {
      code: e.code,
      message: e.message,
      retryable: e.retryable,
      ...(e.status !== undefined && { status: e.status }),
      ...(e.retryAfterMs !== undefined && { retryAfterMs: e.retryAfterMs }),
    };
  if (e instanceof ProviderError) return { code: e.code, message: e.message };
  return { code: "failed", message: e instanceof Error ? e.message : String(e) };
}

/** Statuses whose Response may hold no body. */
const EMPTY = new Set([204, 205, 304]);

/** Serves the library on [port]. */
export function serve(port: Port, catalog: Catalog): void {
  const post = (message: ToApp) => port.postMessage(JSON.stringify(message));

  interface Fetching {
    head(status: number, headers: [string, string][]): void;
    data(bytes: Uint8Array<ArrayBuffer>): void;
    end(): void;
    fail(error: Error): void;
  }
  const fetches = new Map<string, Fetching>();
  let count = 0;

  /** The app's network, for one [call]. */
  const viaApp =
    (call: string): typeof fetch =>
    async (input, init) => {
      const request = new Request(input, init);
      request.signal.throwIfAborted();
      const body = request.body ? toBase64(new Uint8Array(await request.arrayBuffer())) : null;
      request.signal.throwIfAborted(); // stopped while a big one was read
      const id = String(count++);
      return await new Promise<Response>((resolve, reject) => {
        let stream: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | undefined;
        const over = () => {
          fetches.delete(id);
          request.signal.removeEventListener("abort", stop);
        };
        const stop = () => {
          if (!fetches.has(id)) return;
          over();
          post({ t: "abort", id });
          const why = request.signal.reason;
          reject(why);
          stream?.error(why);
        };
        fetches.set(id, {
          head(status, headers) {
            if (stream) return;
            const content = EMPTY.has(status)
              ? null
              : new ReadableStream<Uint8Array<ArrayBuffer>>({
                  start: (c) => {
                    stream = c;
                  },
                  cancel: () => {
                    if (!fetches.has(id)) return;
                    over();
                    post({ t: "abort", id });
                  },
                });
            resolve(new Response(content, { status, headers }));
          },
          data: (bytes) => stream?.enqueue(bytes),
          end() {
            over();
            stream?.close();
            reject(new TypeError("The answer ended before it began")); // (nothing, once there was a head)
          },
          fail(error) {
            over();
            reject(error);
            stream?.error(error);
          },
        });
        request.signal.addEventListener("abort", stop);
        post({
          t: "fetch",
          id,
          call,
          url: request.url,
          method: request.method,
          headers: [...request.headers],
          body,
        });
      });
    };

  let list = catalog;
  const calls = new Map<string, AbortController>();

  const call = async (id: string, method: string, args: unknown[]) => {
    const controller = new AbortController();
    calls.set(id, controller);
    post({ t: "started", id });
    const { signal } = controller;
    const library = createProviders({ catalog: list, fetch: viaApp(id) });
    try {
      switch (method) {
        case "ping":
          post({ t: "value", id, value: true });
          break;
        case "providers":
          post({ t: "value", id, value: library.providers() });
          break;
        case "models": {
          const [provider, settings, live] = args as [string, Settings | undefined, boolean | undefined];
          post({
            t: "value",
            id,
            value: await library.models(provider, settings ?? {}, live ? { signal } : undefined),
          });
          break;
        }
        case "check": {
          const [provider, settings] = args as [string, Settings];
          post({ t: "value", id, value: await library.check(provider, settings, signal) });
          break;
        }
        case "refresh":
          // as text: the app keeps it as it is, and starts the library with it next time
          list = await library.refresh(signal);
          post({ t: "value", id, value: JSON.stringify(list) });
          break;
        case "chat": {
          const [provider, settings, body] = args as [string, Settings, ChatRequest & { model: string }];
          for await (const value of library.chat(provider, settings, body, signal))
            post({ t: "chunk", id, value });
          post({ t: "done", id });
          break;
        }
        default:
          throw new Error(`No method is called ${method}`);
      }
    } catch (e) {
      post({
        t: "error",
        id,
        error: signal.aborted ? { code: "cancelled", message: "Cancelled" } : described(e),
      });
    } finally {
      calls.delete(id);
      controller.abort(); // a request it no longer needs
    }
  };

  /** What the app says of a fetch; when it makes no sense, the fetch fails rather than wait for more. */
  const heard = (id: string, tell: (f: Fetching) => void) => {
    const f = fetches.get(id);
    if (!f) return;
    try {
      tell(f);
    } catch (e) {
      f.fail(new TypeError(e instanceof Error ? e.message : String(e)));
      post({ t: "abort", id });
    }
  };

  port.onmessage = (event) => {
    const m = JSON.parse(String(event.data)) as ToLibrary;
    switch (m.t) {
      case "call":
        void call(m.id, m.method, m.args);
        break;
      case "cancel":
        calls.get(m.id)?.abort(new Error("Cancelled"));
        break;
      case "head":
        heard(m.id, (f) => f.head(m.status, m.headers));
        break;
      case "data":
        heard(m.id, (f) => f.data(fromBase64(m.data)));
        break;
      case "end":
        fetches.get(m.id)?.end();
        break;
      case "fail":
        fetches.get(m.id)?.fail(new TypeError(m.message));
        break;
    }
  };
}
