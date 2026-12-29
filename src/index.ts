// The library: every provider of the catalog behind one chat format.
//
//   const ai = createProviders({ catalog });
//   ai.providers()                                    who there is, what each needs from the user
//   await ai.models("groq", settings)                 what it can answer with
//   for await (const chunk of ai.chat("groq", settings, { model, messages })) …
//
// bridge.ts puts the same thing behind a message channel, for an app whose screen and network are elsewhere (an
// Android app and its WebView).

import type { Catalog, CatalogModel, CatalogProvider } from "./catalog.ts";
import { chat, ChatError, type ChatChunk, type ChatRequest } from "./chat.ts";
import { MODELS_DEV, refreshed } from "./models-dev.ts";
import {
  type Field,
  fields,
  isFree,
  keyOf,
  kind,
  listing,
  openToAll,
  ProviderError,
  reserved,
  route,
  secrets,
  type Settings,
  supported,
  trial,
} from "./routes.ts";
import { efforts } from "./thinking.ts";

export type { Catalog, CatalogModel, CatalogProvider } from "./catalog.ts";
export type { ChatChunk, ChatDelta, ChatMessage, ChatRequest, ContentPart, ToolCall } from "./chat.ts";
export { ChatError } from "./chat.ts";
export type { Field, Settings } from "./routes.ts";
export { ProviderError } from "./routes.ts";

export interface ProviderInfo {
  id: string;
  name: string;
  doc?: string;
  /** What to ask the user for. */
  fields: Field[];
  /** How many models it has, and how many of them cost nothing (their number of requests is often limited). */
  models: number;
  free: number;
  /** "plan": they come with a subscription; "local": a program on the user's own computer. */
  kind?: "plan" | "local";
  /** Its free models answer without any key. */
  keyless?: true;
}

export type ModelInfo = Omit<CatalogModel, "npm" | "api" | "thinking" | "free" | "tools"> & {
  name: string;
  /** Whether it can call tools; missing for a model the catalog doesn't know. */
  tools?: boolean;
  /** It costs nothing. */
  free?: true;
  /** What `reasoning_effort` takes for it, "none" when its thinking can be turned off. Missing: nothing to choose. */
  efforts?: string[];
};

function info(provider: CatalogProvider, model: CatalogModel): ModelInfo {
  const { npm: _npm, api: _api, thinking: _thinking, free: _free, tools, ...rest } = model;
  const choices = efforts(provider, model);
  return {
    ...rest,
    name: model.name ?? model.id,
    ...(provider.models.includes(model) && { tools: tools === true }),
    ...(isFree(provider, model) && { free: true as const }),
    ...(choices && { efforts: choices }),
  };
}

export interface Options {
  catalog: Catalog;
  /** Sends every request; the platform's own when missing. One that ignores `redirect: "error"` must not follow them. */
  fetch?: typeof fetch;
}

/** More than this of what a provider says of a failure is a page of its site, not a reason. */
const LONGEST = 1000;

/** [e] without the user's keys: a provider may repeat the one it refuses, and an app shows and keeps what it says. */
function clean(e: unknown, provider: CatalogProvider, settings: Settings): unknown {
  if (!(e instanceof Error)) return e;
  let message = e.message;
  for (const s of secrets(provider, settings)) message = message.replaceAll(s, "[key]");
  if (message.length > LONGEST) message = message.slice(0, LONGEST) + "…";
  if (message === e.message) return e;
  if (!(e instanceof ChatError)) return new Error(message);
  return new ChatError(e.code, message, {
    retryable: e.retryable,
    ...(e.status !== undefined && { status: e.status }),
    ...(e.retryAfterMs !== undefined && { retryAfterMs: e.retryAfterMs }),
  });
}

export function createProviders(options: Options) {
  const base = options.fetch ?? globalThis.fetch.bind(globalThis);
  // A key stays where it was sent: browsers and Node take only some of the headers that hold one off a redirect
  const send: typeof fetch = (input, init) => base(input, { ...init, redirect: "error" });
  let catalog = options.catalog;
  const index = () => new Map(catalog.providers.map((p) => [p.id, p]));
  let byId = index();
  const find = (id: string): CatalogProvider => {
    const provider = byId.get(id);
    if (!provider) throw new ProviderError("unknown_provider", `No provider is called ${id}`);
    return provider;
  };
  const usable = (p: CatalogProvider) => p.models.filter((m) => supported(p, m));

  return {
    /** The providers that can be used, by name. */
    providers(): ProviderInfo[] {
      return catalog.providers.flatMap((p) => {
        const models = usable(p);
        if (models.length === 0) return [];
        return [
          {
            id: p.id,
            name: p.name,
            ...(p.doc && { doc: p.doc }),
            fields: fields(p),
            models: models.length,
            // (of a keyless one, what answers without a key)
            free: models.filter((m) => openToAll(p, {})?.(m.id) ?? isFree(p, m)).length,
            ...(kind(p) && { kind: kind(p)! }),
            ...(openToAll(p, {}) && { keyless: true as const }),
          },
        ];
      });
    },

    /**
     * The models of a provider. With [live], what it lists itself right now, when it can be asked: the catalog's
     * details for those it knows, the bare id for the others. Without a key, a gateway
     * that takes none for its free models gives those only, its automatic choice first.
     */
    async models(id: string, settings: Settings = {}, live?: { signal?: AbortSignal }): Promise<ModelInfo[]> {
      const provider = find(id);
      const free = openToAll(provider, settings);
      const open = (list: ModelInfo[]) =>
        free
          ? list
              .filter((m) => free(m.id))
              .sort((a, b) => Number(b.id.includes("auto")) - Number(a.id.includes("auto")))
          : list;
      const known = usable(provider);
      const url = live && listing(provider, settings);
      if (!url) return open(known.map((m) => info(provider, m)));
      const key = keyOf(provider, settings);
      const response = await send(url, {
        headers: { accept: "application/json", ...(key && { authorization: `Bearer ${key}` }) },
        ...(live.signal && { signal: live.signal }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ChatError(
          response.status === 401 || response.status === 403 ? "authentication" : "provider",
          `${provider.name} answered ${response.status} when asked for its models`,
          { status: response.status, retryable: response.status >= 500 || response.status === 429 },
        );
      }
      const list = (await response.json()) as { data?: { id: string }[] } | { id: string }[];
      const rows = Array.isArray(list) ? list : (list.data ?? []);
      // (with those left out of [known], so that what the catalog says of them counts)
      const details = new Map(provider.models.map((m) => [m.id, m]));
      const usableHere = new Set(known);
      return open(
        rows
          .map((r) => details.get(r.id) ?? { id: r.id })
          .filter((m) => !reserved(provider, m))
          .map((m) => info(provider, usableHere.has(m) ? m : { id: m.id })),
      );
    },

    /**
     * Tries the key: fails with "authentication" when the provider refuses it, "missing_setting" when it isn't there.
     * True: it was taken (some list their models to anyone, so not a proof); false: this provider can't be asked.
     */
    async check(id: string, settings: Settings = {}, signal?: AbortSignal): Promise<boolean> {
      const provider = find(id);
      const ask = trial(provider, settings);
      if (!ask) return false;
      const response = await send(ask.url, { headers: ask.headers, ...(signal && { signal }) });
      const said = response.status === 400 ? await response.text() : "";
      if (!said) await response.body?.cancel();
      // (Google and xAI answer 400)
      if (
        response.status === 401 ||
        response.status === 403 ||
        (response.status === 400 && /api.?key/i.test(said))
      )
        throw new ChatError("authentication", `${provider.name} answered ${response.status}`, {
          status: response.status,
        });
      return response.ok;
    },

    /**
     * Takes the models and their prices from models.dev again (about 600 KB), and gives the catalog to keep for the
     * next start. Where each provider is, and so where keys go, stays as in the catalog it was made with. When it
     * fails, nothing changed.
     */
    async refresh(signal?: AbortSignal): Promise<Catalog> {
      const response = await send(MODELS_DEV, {
        headers: { accept: "application/json" },
        ...(signal && { signal }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ChatError("provider", `models.dev answered ${response.status}`, {
          status: response.status,
          retryable: true,
        });
      }
      catalog = refreshed(catalog, await response.json());
      byId = index();
      return catalog;
    },

    /** Asks [body].model of a provider; the answer comes chunk by chunk. A model the catalog doesn't know is asked as it is. */
    async *chat(
      id: string,
      settings: Settings,
      body: ChatRequest & { model: string },
      signal?: AbortSignal,
    ): AsyncGenerator<ChatChunk> {
      const provider = find(id);
      const entry = provider.models.find((m) => m.id === body.model) ?? { id: body.model };
      const model = route(provider, entry, settings);
      try {
        yield* chat(body, { provider, entry, model }, { fetch: send, ...(signal && { signal }) });
      } catch (e) {
        throw signal?.aborted ? e : clean(e, provider, settings);
      }
    },
  };
}

export type Providers = ReturnType<typeof createProviders>;
