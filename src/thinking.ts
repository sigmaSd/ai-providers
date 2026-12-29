// How hard a model thinks: one `reasoning_effort`, set in each API's own way. The catalog says what the model takes:
// named efforts, a budget of tokens, or only on and off.

import type { LanguageModel } from "@opencode/ai";
import type { CatalogModel, CatalogProvider } from "./catalog.ts";

/** The part of a token budget each effort takes, for the models that count in tokens. */
const SHARE: Record<string, number> = {
  minimal: 0.05,
  low: 0.15,
  medium: 0.4,
  high: 0.75,
  xhigh: 0.9,
  max: 1,
};
const DEFAULT_MOST = 32_000;

function budget(effort: string, range: [number, number]): number {
  const [least, most] = [range[0], range[1] || DEFAULT_MOST];
  return Math.max(least, Math.round((SHARE[effort] ?? 0.4) * most));
}

/** The usual chat API has no switch for thinking: the providers that have one, each its own. */
const SWITCHES: [provider: RegExp, set: (on: boolean) => Record<string, unknown>][] = [
  [/^(zai|zhipuai|deepseek|moonshotai)\b/, (on) => ({ thinking: { type: on ? "enabled" : "disabled" } })],
  [/^alibaba\b/, (on) => ({ enable_thinking: on })],
  [/^openrouter$/, (on) => ({ reasoning: { enabled: on } })],
];

const switchOf = (provider: CatalogProvider) => SWITCHES.find(([id]) => id.test(provider.id))?.[1];

const usual = (provider: CatalogProvider, entry: CatalogModel) =>
  /^@ai-sdk\/(openai-compatible|alibaba|perplexity|groq|cerebras|togetherai|deepinfra)$|aihubmix|venice|openrouter|ai-gateway-provider/.test(
    entry.npm ?? provider.npm,
  );

/** What an app can offer to choose from: the efforts, with "none" when it can be turned off. Undefined: nothing to set. */
export function efforts(provider: CatalogProvider, entry: CatalogModel): string[] | undefined {
  const can = entry.thinking;
  if (!can) return undefined;
  const switched = !usual(provider, entry) || switchOf(provider) !== undefined;
  const off = can.toggle && switched ? ["none"] : [];
  if (can.efforts) return [...new Set([...off, ...can.efforts])];
  if (usual(provider, entry)) return switched ? ["none", "high"] : undefined;
  return [
    ...(off.length > 0 || can.budget?.[0] === 0 ? ["none"] : []),
    ...(can.budget ? ["low", "medium", "high"] : ["high"]),
  ];
}

/** The fewest tokens Claude thinks with; the answer's limit counts them, so it has to be above. */
const CLAUDE_LEAST = 1024;

/**
 * The provider's own options for [effort]; none when it wasn't said, or the model has no such thing, so the provider
 * decides. "none" on a model that can't stop thinking is its least effort. [maxTokens], the answer's limit, comes
 * first: a model that couldn't think within it doesn't.
 */
export function thinking(
  effort: string | undefined,
  model: LanguageModel,
  provider: CatalogProvider,
  entry: CatalogModel,
  maxTokens?: number,
): Record<string, unknown> {
  const can = entry.thinking;
  const choices = efforts(provider, entry);
  if (!effort || !can || !choices) return {};
  if (effort === "none" && !choices.includes("none")) effort = choices[0]!;
  const off = effort === "none";
  const named = can.efforts?.includes(effort) ?? false;
  switch (model.api.name) {
    case "messages":
    case "converse":
      // Bedrock's other models take an effort alone; Nova takes no limit at its highest one, so it's kept below
      if (model.api.name === "converse" && !/claude/i.test(entry.id)) {
        if (effort === "high" && maxTokens !== undefined && /\bamazon\.nova-/.test(entry.id))
          effort = "medium";
        return can.efforts?.includes(effort) ? { effort } : {};
      }
      if (off) return { thinking: { type: "disabled" } };
      if (can.efforts) return { thinking: { type: "adaptive" }, ...(named && { effort }) };
      if (maxTokens !== undefined && maxTokens <= CLAUDE_LEAST) return { thinking: { type: "disabled" } };
      return { thinking: { type: "enabled", budgetTokens: budget(effort, can.budget ?? [1024, 0]) } };
    case "generate-content":
      if (named) return { thinkingConfig: { includeThoughts: true, thinkingLevel: effort } };
      if (off) return { thinkingConfig: { thinkingBudget: 0 } };
      return {
        thinkingConfig: {
          includeThoughts: true,
          ...(can.budget && { thinkingBudget: budget(effort, can.budget) }),
        },
      };
    case "cohere-chat":
      return { thinking: { type: off ? "disabled" : "enabled" } };
    case "responses":
      return named ? { reasoningEffort: effort, ...(!off && { reasoningSummary: "auto" }) } : {};
    default: {
      const set = switchOf(provider);
      if (provider.id === "openrouter" && named) return { reasoning: { effort } };
      return {
        ...(can.toggle && set?.(!off)),
        ...(named && { reasoningEffort: effort }),
      };
    }
  }
}
