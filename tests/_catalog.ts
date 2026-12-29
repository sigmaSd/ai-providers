// The real catalog (with the models the tests name kept in it, as providers retire theirs), settings made up for each provider, and an answer put back together from its chunks.

import { readFileSync } from "node:fs";
import type { Catalog, CatalogModel, ChatChunk, ProviderInfo, Settings, ToolCall } from "../src/index.ts";

/** As models.dev had them on 2026-12-29; gemini-counting is made up: a Gemini that counts its thinking in tokens. */
const NAMED: Record<string, CatalogModel[]> = {
  anthropic: [
    {
      id: "claude-sonnet-5-6",
      name: "Claude Sonnet 5.6",
      context: 1000000,
      output: 128000,
      tools: true,
      input: ["image", "pdf"],
      temperature: false,
      thinking: { efforts: ["low", "medium", "high", "xhigh", "max"] },
    },
    {
      id: "claude-haiku-4-5",
      name: "Claude Haiku 4.5 (latest)",
      context: 200000,
      output: 64000,
      tools: true,
      input: ["image", "pdf"],
      thinking: { budget: [1024, 0], toggle: true },
    },
  ],
  google: [
    {
      id: "gemini-3-flash-preview",
      name: "Gemini 3 Flash Preview",
      context: 1048576,
      output: 65536,
      tools: true,
      input: ["image", "video", "audio", "pdf"],
      thinking: { efforts: ["minimal", "low", "medium", "high"] },
    },
    { id: "gemini-counting", thinking: { budget: [0, 24576], toggle: true } },
  ],
  groq: [
    {
      id: "openai/gpt-oss-120b",
      name: "GPT OSS 120B",
      context: 131072,
      output: 65536,
      tools: true,
      thinking: { efforts: ["low", "medium", "high"] },
    },
  ],
  mistral: [
    {
      id: "mistral-small-latest",
      name: "Mistral Small (latest)",
      context: 262144,
      output: 256000,
      tools: true,
      input: ["image", "pdf"],
      thinking: { efforts: ["none", "high"] },
    },
  ],
  openrouter: [
    {
      id: "google/gemma-4-31b-it:free",
      name: "Gemma 4 31B (free)",
      context: 262144,
      output: 32768,
      tools: true,
      input: ["image", "video"],
      free: true,
      thinking: { toggle: true },
    },
    {
      id: "openrouter/free",
      name: "Free Models Router",
      context: 200000,
      output: 8000,
      tools: true,
      input: ["image"],
      free: true,
    },
    {
      id: "openrouter/auto",
      name: "Auto Router",
      context: 2000000,
      output: 2000000,
      tools: true,
      input: ["image", "audio", "pdf", "video"],
    },
  ],
  zai: [
    {
      id: "glm-4.5-flash",
      name: "GLM-4.5-Flash",
      context: 131072,
      output: 98304,
      tools: true,
      free: true,
      thinking: { toggle: true },
    },
  ],
};

const real = JSON.parse(readFileSync(new URL("../src/catalog.json", import.meta.url), "utf8")) as Catalog;

export const catalog: Catalog = {
  ...real,
  providers: real.providers.map((p) => {
    const named = NAMED[p.id] ?? [];
    return { ...p, models: [...p.models.filter((m) => !named.some((n) => n.id === m.id)), ...named] };
  }),
};

/** Something for each field [provider] asks for; the key is "KEY". */
export const settingsFor = (provider: ProviderInfo): Settings =>
  Object.fromEntries(
    provider.fields.map((f) => [
      f.name,
      f.secret
        ? "KEY"
        : /URL/.test(f.name)
          ? "https://my.example"
          : f.name === "AWS_REGION"
            ? "eu-west-1"
            : "mine",
    ]),
  );

export interface Whole {
  text: string;
  thinking: string;
  calls: ToolCall[];
  finish: string | null;
  usage: ChatChunk["usage"];
  state: string | undefined;
  /** Chunks that brought text. */
  pieces: number;
}

export async function whole(chunks: AsyncIterable<ChatChunk>): Promise<Whole> {
  const w: Whole = {
    text: "",
    thinking: "",
    calls: [],
    finish: null,
    usage: undefined,
    state: undefined,
    pieces: 0,
  };
  for await (const c of chunks) {
    const d = c.choices[0]!.delta;
    if (d.content) w.pieces++;
    w.text += d.content ?? "";
    w.thinking += d.reasoning_content ?? "";
    for (const t of d.tool_calls ?? []) {
      const call = (w.calls[t.index] ??= {
        id: t.id!,
        type: "function",
        function: { name: t.function.name!, arguments: "" },
      });
      call.function.arguments += t.function.arguments ?? "";
    }
    w.finish = c.choices[0]!.finish_reason ?? w.finish;
    w.usage = c.usage ?? w.usage;
    w.state = d.provider_state ?? w.state;
  }
  return w;
}
