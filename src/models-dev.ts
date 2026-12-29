// models.dev (MIT), the open list of providers and models that opencode uses, turned into a catalog: only the providers
// and models that answer in text, and only what this library reads. tools/catalog.ts writes src/catalog.json with it,
// and an app refreshes its list between two releases ([refreshed], createProviders().refresh).

import type { Catalog, CatalogModel, CatalogProvider } from "./catalog.ts";

export const MODELS_DEV = "https://models.dev/api.json";

interface SourceModel {
  id: string;
  name: string;
  type?: string;
  status?: string;
  tool_call?: boolean;
  temperature?: boolean;
  modalities?: { input?: string[]; output?: string[] };
  limit?: { context?: number; output?: number };
  cost?: { input?: number; output?: number };
  reasoning_options?: { type: string; values?: string[]; min?: number; max?: number }[];
  provider?: { npm?: string; api?: string };
}
interface SourceProvider {
  id: string;
  name: string;
  npm: string;
  api?: string;
  env: string[];
  doc?: string;
  models: Record<string, SourceModel>;
}

/** A router's 0 isn't its price: it costs what the model it picks does. Those that pick among free ones say so. */
const routes = (m: SourceModel) =>
  /(^|[/\s-])(auto|custom)\b|\brouter\b/i.test(`${m.id} ${m.name}`) && !/free/i.test(`${m.id} ${m.name}`);

/** A model to chat with in text, still offered. (One that also answers in sound makes music, or needs asking for it.) */
const chats = (m: SourceModel) => {
  const output = m.modalities?.output ?? ["text"];
  return (
    (!m.type || m.type === "chat") &&
    m.status !== "deprecated" &&
    output.includes("text") &&
    !output.includes("audio")
  );
};

/** Whether an entry is one: the list comes from the network, and is kept. */
const isModel = (m: unknown): m is SourceModel => {
  const it = m as SourceModel | null;
  return (
    typeof it?.id === "string" && it.id.trim() !== "" && it.id.length < 300 && typeof it.name === "string"
  );
};

const isProvider = (p: unknown): p is SourceProvider => {
  const it = p as SourceProvider | null;
  return (
    typeof it?.id === "string" &&
    typeof it.name === "string" &&
    typeof it.npm === "string" &&
    Array.isArray(it.env) &&
    typeof it.models === "object" &&
    it.models !== null
  );
};

const tokens = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;

/** Its price: nothing at all, something, or unknown. A router's, whose 0 isn't one, is left unsaid. */
function free(m: SourceModel): boolean | undefined {
  const { input, output } = m.cost ?? {};
  if ((input ?? 0) > 0 || (output ?? 0) > 0) return false;
  return input === 0 && output === 0 && !routes(m) ? true : undefined;
}

function model(m: SourceModel): CatalogModel {
  const costs = free(m);
  const effort = m.reasoning_options
    ?.find((o) => o.type === "effort")
    ?.values?.filter((v) => typeof v === "string");
  const budget = m.reasoning_options?.find((o) => o.type === "budget_tokens");
  const toggle = m.reasoning_options?.some((o) => o.type === "toggle");
  return {
    id: m.id,
    ...(m.name !== m.id && { name: m.name }),
    ...(tokens(m.limit?.context) && { context: m.limit.context }),
    ...(tokens(m.limit?.output) && { output: m.limit.output }),
    ...(m.tool_call && { tools: true }),
    ...(m.modalities?.input?.some((i) => i !== "text") && {
      input: m.modalities.input.filter((i) => i !== "text"),
    }),
    ...(m.temperature === false && { temperature: false }),
    // (a price is only worth saying where the name claims there is none)
    ...((costs || (costs === false && /\bfree\b/i.test(m.id))) && { free: costs }),
    ...((effort || budget || toggle) && {
      thinking: {
        ...(effort && { efforts: effort }),
        ...(budget && { budget: [budget.min ?? 0, budget.max ?? 0] as [number, number] }),
        ...(toggle && { toggle: true }),
      },
    }),
    ...(m.provider?.npm && { npm: m.provider.npm }),
    ...(m.provider?.api && { api: m.provider.api }),
  };
}

/** The catalog in what models.dev answers. */
export function fromModelsDev(source: unknown): Catalog {
  const providers: CatalogProvider[] = Object.values(source as Record<string, unknown>)
    .filter(isProvider)
    .map((p) => ({
      id: p.id,
      name: p.name,
      npm: p.npm,
      ...(p.api && { api: p.api }),
      env: p.env,
      ...(p.doc && { doc: p.doc }),
      models: Object.values(p.models).filter(isModel).filter(chats).map(model),
    }))
    .filter((p) => p.models.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
  return { updated: new Date().toISOString().slice(0, 10), providers };
}

/**
 * [known] with the models models.dev lists now. Only the models: keys go where [known] says, so a list tampered with
 * can't have them sent elsewhere. A provider that moved, a new one, or a model on an address or an API that [known]
 * doesn't have there, comes with the library's next version, once tested.
 */
export function refreshed(known: Catalog, source: unknown): Catalog {
  const fresh = fromModelsDev(source);
  const now = new Map(fresh.providers.map((p) => [p.id, p]));
  const providers = known.providers.map((p) => {
    const f = now.get(p.id);
    if (!f || f.npm !== p.npm || f.api !== p.api) return p;
    const places = new Set(p.models.map(place));
    const models = f.models.filter((m) => (!m.npm && !m.api) || places.has(place(m)));
    return models.length > 0 ? { ...p, models } : p;
  });
  // (half of them gone is a list cut short, or something else altogether)
  const count = (list: CatalogProvider[]) => list.reduce((n, p) => n + p.models.length, 0);
  if (fresh.providers.length < known.providers.length / 2 || count(providers) < count(known.providers) / 2)
    throw new Error("models.dev gave no usable list");
  return { updated: fresh.updated, providers };
}

const place = (m: CatalogModel) => `${m.npm ?? ""} ${m.api ?? ""}`;
