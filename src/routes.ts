// From a catalog entry and the user's settings to a model of @opencode/ai: which API the provider speaks, its address
// and its key. chat.ts then asks the model. What each provider needs from the user is fields().

import type { LanguageModel } from "@opencode/ai";
import { amazonBedrock } from "@opencode/ai/providers/amazon-bedrock";
import { anthropicCompatible } from "@opencode/ai/providers/anthropic-compatible";
import { anthropic } from "@opencode/ai/providers/anthropic";
import { azure } from "@opencode/ai/providers/azure";
import { cerebras } from "@opencode/ai/providers/cerebras";
import { cloudflareAIGateway } from "@opencode/ai/providers/cloudflare-ai-gateway";
import { cohere } from "@opencode/ai/providers/cohere";
import { deepinfra } from "@opencode/ai/providers/deepinfra";
import { google } from "@opencode/ai/providers/google";
import { googleVertex } from "@opencode/ai/providers/google-vertex";
import { groq } from "@opencode/ai/providers/groq";
import { mistral } from "@opencode/ai/providers/mistral";
import { openai } from "@opencode/ai/providers/openai";
import { openaiCompatible } from "@opencode/ai/providers/openai-compatible";
import { openrouter } from "@opencode/ai/providers/openrouter";
import { togetherai } from "@opencode/ai/providers/togetherai";
import { venice } from "@opencode/ai/providers/venice";
import { vercelAIGateway } from "@opencode/ai/providers/vercel-ai-gateway";
import { xai } from "@opencode/ai/providers/xai";
import type { CatalogModel, CatalogProvider } from "./catalog.ts";

/** What the user gave for a provider, by field name ({ OPENAI_API_KEY: "sk-…" }). */
export type Settings = Record<string, string>;

/** Something a provider needs from the user. */
export interface Field {
  /** Its name in Settings. */
  name: string;
  label: string;
  /** A key: hide it as it's typed, and keep it safe. */
  secret: boolean;
  optional?: true;
}

/** An error the user can do something about, before anything is sent. */
export class ProviderError extends Error {
  readonly code: "missing_setting" | "unsupported_provider" | "unknown_provider";
  constructor(code: ProviderError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** Providers whose settings in the catalog aren't what a phone needs: a login file, or a choice between several. */
const FIELDS: Record<string, Field[]> = {
  google: [{ name: "GEMINI_API_KEY", label: "API key", secret: true }],
  "amazon-bedrock": [
    { name: "AWS_BEARER_TOKEN_BEDROCK", label: "Bedrock API key", secret: true },
    { name: "AWS_REGION", label: "Region", secret: false },
  ],
  "google-vertex": [{ name: "GOOGLE_VERTEX_API_KEY", label: "Express mode API key", secret: true }],
  "cloudflare-ai-gateway": [
    { name: "CLOUDFLARE_API_TOKEN", label: "API token", secret: true },
    { name: "CLOUDFLARE_ACCOUNT_ID", label: "Account ID", secret: false },
    { name: "CLOUDFLARE_GATEWAY_ID", label: "Gateway ID", secret: false },
  ],
};

/** Free models anyone may ask without a key, as their gateway documents (kilo.ai/docs/gateway/authentication). */
const KEYLESS = new Set(["kilo"]);

const FREE_ID = /[/:-]free$/;

/** What a keyless gateway answers without a key: the models it names free (a price of 0 in its list isn't enough). */
export const openToAll = (provider: CatalogProvider, settings: Settings) =>
  KEYLESS.has(provider.id) && !keyOf(provider, settings) ? (id: string) => FREE_ID.test(id) : undefined;

/** Providers whose own package only wraps the usual chat API, and its address. */
const COMPATIBLE: Record<string, string> = {
  "@ai-sdk/perplexity": "https://api.perplexity.ai",
  "@aihubmix/ai-sdk-provider": "https://aihubmix.com/v1",
};

const isSecret = (name: string) => /KEY|TOKEN|SECRET|PAT$/.test(name);

/** "CLOUDFLARE_ACCOUNT_ID" → "Cloudflare account id"; a lone key is just "API key". */
const label = (name: string, alone: boolean) =>
  alone && isSecret(name)
    ? "API key"
    : name[0] +
      name
        .slice(1)
        .toLowerCase()
        .replaceAll("_", " ")
        .replace(/\bapi\b/, "API");

/** What to ask the user for [provider], in order. */
export function fields(provider: CatalogProvider): Field[] {
  const special = FIELDS[provider.id];
  if (special) return special;
  const secrets = provider.env.filter(isSecret);
  return provider.env.map((name) => ({
    name,
    label: label(name, secrets.length === 1),
    secret: isSecret(name),
    ...(KEYLESS.has(provider.id) && { optional: true as const }),
  }));
}

type Make = (at: {
  provider: CatalogProvider;
  model: CatalogModel;
  key: string | false;
  api: string | undefined;
  settings: Settings;
}) => LanguageModel;

/** The usual chat API at an address, [key] sent as a bearer token. */
const compatible: Make = ({ provider, model, key, api }) => {
  if (!api) throw new ProviderError("unsupported_provider", `${provider.name} has no known address`);
  return openaiCompatible({ baseURL: api, apiKey: key, provider: provider.id }).model(model.id);
};

/** Azure's two catalogs name the same setting differently. */
const resource = (settings: Settings) =>
  settings["AZURE_RESOURCE_NAME"] ?? settings["AZURE_COGNITIVE_SERVICES_RESOURCE_NAME"] ?? "";

/** How each package's API is reached. A package that isn't here can't be used (supported()). */
const MAKE: Record<string, Make> = {
  "@ai-sdk/openai-compatible": compatible,
  "@ai-sdk/alibaba": compatible,
  "@ai-sdk/openai": ({ provider, model, key, api }) =>
    // someone else's address: the same Responses API, without what only OpenAI's own takes
    api
      ? openaiCompatible({ baseURL: api, apiKey: key, provider: provider.id }).model(model.id, {
          api: "responses",
        })
      : openai({ apiKey: key }).model(model.id, { api: "responses" }),
  "@ai-sdk/anthropic": ({ provider, model, key, api }) =>
    api
      ? anthropicCompatible({ baseURL: api, apiKey: key, provider: provider.id }).model(model.id)
      : anthropic({ apiKey: key }).model(model.id, { api: "messages" }),
  "@ai-sdk/google": ({ model, key, api }) =>
    google({ apiKey: key, ...(api && { baseURL: api }) }).model(model.id),
  "@ai-sdk/google-vertex": ({ model, key }) => googleVertex({ apiKey: key || "" }).model(model.id),
  "@ai-sdk/groq": ({ model, key }) => groq({ apiKey: key }).model(model.id),
  "@ai-sdk/mistral": ({ model, key, api }) =>
    mistral({ apiKey: key, ...(api && { baseURL: api }) }).model(model.id),
  "@ai-sdk/xai": ({ model, key }) => xai({ apiKey: key }).model(model.id),
  "@ai-sdk/cerebras": ({ model, key }) => cerebras({ apiKey: key }).model(model.id),
  "@ai-sdk/cohere": ({ model, key, api }) =>
    cohere({ apiKey: key, ...(api && { baseURL: api }) }).model(model.id),
  "@ai-sdk/togetherai": ({ model, key }) => togetherai({ apiKey: key }).model(model.id),
  "@ai-sdk/deepinfra": ({ model, key }) => deepinfra({ apiKey: key }).model(model.id),
  "@ai-sdk/gateway": ({ model, key }) => vercelAIGateway({ apiKey: key }).model(model.id),
  "@openrouter/ai-sdk-provider": ({ model, key, api }) =>
    openrouter({ apiKey: key, ...(api && { baseURL: api }) }).model(model.id),
  "venice-ai-sdk-provider": ({ model, key }) => venice({ apiKey: key }).model(model.id),
  "@ai-sdk/azure": ({ model, key, settings }) =>
    azure({ apiKey: key, resourceName: resource(settings) }).model(model.id),
  "@ai-sdk/amazon-bedrock": ({ model, key, settings }) =>
    amazonBedrock({ apiKey: key, auth: "bearer", region: settings["AWS_REGION"] ?? "" }).model(model.id),
  "ai-gateway-provider": ({ model, key, settings }) =>
    cloudflareAIGateway({
      accountId: settings["CLOUDFLARE_ACCOUNT_ID"] ?? "",
      gatewayId: settings["CLOUDFLARE_GATEWAY_ID"] ?? "",
      apiKey: key,
    }).model(model.id),
  "@ai-sdk/perplexity": compatible,
  "@aihubmix/ai-sdk-provider": compatible,
};

/** Whether [model] of [provider] can be used here: its API is known, and its address needs nothing fields() doesn't ask. */
export function supported(provider: CatalogProvider, model: CatalogModel): boolean {
  if (!((model.npm ?? provider.npm) in MAKE)) return false;
  const asked = new Set(fields(provider).map((f) => f.name));
  const template = model.api ?? provider.api ?? "";
  return [...template.matchAll(/\$\{(\w+)\}/g)].every(([, name]) => asked.has(name!));
}

/**
 * Why a provider's prices of 0 don't mean free: its models come with a subscription ("plan"), or it's a program on the
 * user's own computer ("local"). Undefined: they do.
 */
export function kind(provider: CatalogProvider): "plan" | "local" | undefined {
  if (/\b(token|coding) plan\b|\bfor coding\b/i.test(provider.name) || provider.id === "opencode-go")
    return "plan";
  return /^https?:\/\/(127\.0\.0\.1|localhost)\b/.test(provider.api ?? "") ? "local" : undefined;
}

/** Whether a model costs nothing: its price says so, or its name does (one newer than the catalog). */
export const isFree = (provider: CatalogProvider, model: CatalogModel) =>
  kind(provider) === undefined && (model.free === true || FREE_ID.test(model.id));

/** The address with its ${NAMES} filled in from the settings. */
function address(template: string, settings: Settings): string {
  return template.replaceAll(/\$\{(\w+)\}/g, (_, name: string) => {
    const value = settings[name]?.trim();
    if (!value) throw new ProviderError("missing_setting", `${label(name, false)} is missing`);
    return value;
  });
}

/** The address of [provider]'s own list of models, for those that speak the usual API; null for the others. */
export function listing(provider: CatalogProvider, settings: Settings): string | null {
  const api = provider.api ?? COMPATIBLE[provider.npm];
  return provider.npm === "@ai-sdk/openai-compatible" && api
    ? address(api, settings).replace(/\/+$/, "") + "/models"
    : null;
}

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

/** Where a key can be tried at no cost, for the providers whose API isn't the usual one, or lists its models to anyone. */
const CHECKS: Record<string, { url: string; headers?: (key: string) => Record<string, string> }> = {
  openai: { url: "https://api.openai.com/v1/models" },
  anthropic: {
    url: "https://api.anthropic.com/v1/models",
    headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
  },
  google: {
    url: "https://generativelanguage.googleapis.com/v1beta/models",
    headers: (key) => ({ "x-goog-api-key": key }),
  },
  openrouter: { url: "https://openrouter.ai/api/v1/key" },
  groq: { url: "https://api.groq.com/openai/v1/models" },
  mistral: { url: "https://api.mistral.ai/v1/models" },
  xai: { url: "https://api.x.ai/v1/models" },
  cerebras: { url: "https://api.cerebras.ai/v1/models" },
  cohere: { url: "https://api.cohere.com/v1/models" },
  togetherai: { url: "https://api.together.ai/v1/models" },
};

/** The request that says whether the key is taken; null when there's none to try, or no way to. */
export function trial(provider: CatalogProvider, settings: Settings) {
  const key = keyOf(provider, settings);
  if (!key) return null;
  const own = CHECKS[provider.id];
  const url = own?.url ?? listing(provider, settings);
  return url ? { url, headers: { accept: "application/json", ...(own?.headers ?? bearer)(key) } } : null;
}

/** The provider's key among [settings], or false when it was left out and may be. */
export function keyOf(provider: CatalogProvider, settings: Settings): string | false {
  for (const field of fields(provider)) {
    const value = settings[field.name]?.trim();
    if (!value && !field.optional)
      throw new ProviderError("missing_setting", `${provider.name}: ${field.label} is missing`);
  }
  const field = fields(provider).find((f) => f.secret);
  return (field && settings[field.name]?.trim()) || false;
}

/** The model of [provider] to ask, set up with the user's [settings]. */
export function route(provider: CatalogProvider, model: CatalogModel, settings: Settings): LanguageModel {
  const npm = model.npm ?? provider.npm;
  const make = MAKE[npm];
  if (!make) throw new ProviderError("unsupported_provider", `${provider.name} isn't supported (${npm})`);
  const key = keyOf(provider, settings);
  const template = model.api ?? provider.api ?? COMPATIBLE[npm];
  return make({ provider, model, key, api: template && address(template, settings), settings });
}
