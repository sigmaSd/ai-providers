// A chat request in the format everyone speaks (OpenAI's Chat Completions, as llama-server and Ollama take it), asked
// to any provider's model, and its answer streamed back in the same format. An app that talks to one server this way
// talks to every provider without another change.
//
// One thing is added to the format: `provider_state`, on the answer's last chunk. Some providers want back, with the
// next request, what came with an answer besides its text (Claude's signed thinking, Gemini's thought signatures,
// OpenAI's encrypted reasoning). The app keeps that string with the message and sends it back as it is; without it
// the chat goes on, but a model that was thinking between two tool calls may lose its thread, or refuse.

import { AI, AIError } from "@opencode/ai";
import type { LanguageModel, LLMRequestInput } from "@opencode/ai";
import type { CatalogModel, CatalogProvider } from "./catalog.ts";
import { thinking } from "./thinking.ts";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } | string }
  | { type: "input_audio"; input_audio: { data: string; format: string } }
  | { type: "file"; file: { file_data: string; filename?: string } };

export interface ToolCall {
  id: string;
  type?: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content?: string | ContentPart[] | null;
  reasoning_content?: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /** What the provider wants back with this answer, as it came (see above). */
  provider_state?: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: {
    type: "function";
    function: { name: string; description?: string; parameters?: Record<string, unknown> };
  }[];
  tool_choice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  top_p?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  seed?: number;
  stop?: string | string[];
  /** One of the efforts models() gives for the model. */
  reasoning_effort?: string;
  /** The usual API's own extra fields: sent as they are to the providers that speak it, ignored by the others. */
  [other: string]: unknown;
}

export interface ChatDelta {
  role?: "assistant";
  content?: string;
  reasoning_content?: string;
  tool_calls?: {
    index: number;
    id?: string;
    type?: "function";
    function: { name?: string; arguments?: string };
  }[];
  provider_state?: string;
}

export interface ChatChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: { index: 0; delta: ChatDelta; finish_reason: string | null }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: { cached_tokens: number };
    completion_tokens_details?: { reasoning_tokens: number };
  };
}

/** Fields read here, or that only say how the answer comes back: never passed on as extras. */
const KNOWN = new Set(
  (
    "messages tools tool_choice max_tokens max_completion_tokens temperature top_p frequency_penalty presence_penalty " +
    "seed stop reasoning_effort model stream stream_options n return_progress"
  ).split(" "),
);

type Message = NonNullable<LLMRequestInput["messages"]>[number];
type UserPart =
  | { type: "text"; text: string }
  | { type: "media"; media: string; mediaType?: string; filename?: string };

const text = (content: ChatMessage["content"]): string =>
  typeof content === "string"
    ? content
    : (content ?? []).map((p) => (p.type === "text" ? p.text : "")).join("");

const PICTURES: Record<string, string> = { png: "image/png", gif: "image/gif", webp: "image/webp" };

/** A picture, or the address of one: its type isn't in an address, and has to be said for it to go as a picture. */
function picture(url: string): UserPart {
  if (!/^https?:/i.test(url)) return { type: "media", media: url };
  const ending = /\.(\w+)(?:[?#]|$)/.exec(url)?.[1]?.toLowerCase() ?? "";
  return { type: "media", media: url, mediaType: PICTURES[ending] ?? "image/jpeg" };
}

function part(p: ContentPart): UserPart {
  switch (p.type) {
    case "text":
      return { type: "text", text: p.text };
    case "image_url":
      return picture(typeof p.image_url === "string" ? p.image_url : p.image_url.url);
    case "input_audio": {
      const type = p.input_audio.format === "mp3" ? "audio/mpeg" : `audio/${p.input_audio.format}`;
      return { type: "media", media: `data:${type};base64,${p.input_audio.data}` };
    }
    case "file":
      return {
        type: "media",
        media: p.file.file_data,
        ...(p.file.filename && { filename: p.file.filename }),
      };
  }
}

/** Arguments as the model wrote them; some leave them empty when there are none. */
function parsed(json: string): unknown {
  try {
    return json.trim() ? JSON.parse(json) : {};
  } catch {
    return {}; // a call cut short: its result says what went wrong
  }
}

interface State {
  /** Who it is for: another provider, API or model isn't given it. */
  for: string;
  content: readonly unknown[];
}

/** The provider by its name here: several share an API, and what one gave (its model's thinking) isn't the others'. */
const stateFor = ({ provider, model, entry }: Target) =>
  JSON.stringify([2, provider.id, model.api.name, entry.id]);

/**
 * What was kept with an answer, when it's for who is asked now and still says what the message says: an app may have
 * edited its text or dropped a call since (then it's rebuilt from the message), or shortened a call's arguments (then
 * those are taken).
 */
function state(message: ChatMessage, to: Target): readonly unknown[] | null {
  if (!message.provider_state) return null;
  let kept: State;
  try {
    kept = JSON.parse(message.provider_state) as State;
  } catch {
    return null;
  }
  if (kept?.for !== stateFor(to) || !Array.isArray(kept.content)) return null;
  const said = message.tool_calls ?? [];
  const calls = new Map(said.map((c) => [c.id, c.function.arguments]));
  const parts = kept.content as {
    type: string;
    id?: string;
    name?: string;
    text?: string;
    providerExecuted?: boolean;
  }[];
  const own = parts.filter((p) => p.type === "tool-call" && !p.providerExecuted);
  if (
    own.length !== said.length ||
    own.some((p, i) => p.id !== said[i]!.id || p.name !== said[i]!.function.name)
  )
    return null;
  // (an app may trim it)
  const words = parts.map((p) => (p.type === "text" ? p.text : "")).join("");
  if (words.trim() !== text(message.content).trim()) return null;
  return parts.map((p) =>
    p.type === "tool-call" && !p.providerExecuted ? { ...p, input: parsed(calls.get(p.id ?? "") ?? "") } : p,
  );
}

/** The conversation as the library takes it: the instructions apart, then the messages. */
function conversation(messages: ChatMessage[], to: Target): { system: string; messages: Message[] } {
  const system: string[] = [];
  const out: unknown[] = [];
  const names = new Map<string, string>();
  for (const m of messages) {
    switch (m.role) {
      case "system":
      case "developer":
        if (out.length === 0) system.push(text(m.content));
        else out.push({ role: "system", content: text(m.content) });
        break;
      case "user":
        out.push({
          role: "user",
          content: typeof m.content === "string" ? m.content : (m.content ?? []).map(part),
        });
        break;
      case "assistant": {
        for (const c of m.tool_calls ?? []) names.set(c.id, c.function.name);
        const said = text(m.content);
        const content = state(m, to) ?? [
          ...(said ? [{ type: "text", text: said }] : []),
          ...(m.tool_calls ?? []).map((c) => ({
            type: "tool-call",
            id: c.id,
            name: c.function.name,
            input: parsed(c.function.arguments),
          })),
        ];
        if (content.length > 0) out.push({ role: "assistant", content });
        break;
      }
      case "tool": {
        const id = m.tool_call_id ?? "";
        const files =
          typeof m.content === "string" ? [] : (m.content ?? []).filter((p) => p.type === "image_url");
        const result =
          files.length === 0
            ? { type: "text", value: text(m.content) }
            : {
                type: "content",
                value: [
                  { type: "text", text: text(m.content) },
                  ...files.map((f) => {
                    const uri = typeof f.image_url === "string" ? f.image_url : f.image_url.url;
                    return { type: "file", uri, mime: /^data:([^;,]+)/.exec(uri)?.[1] ?? "image/jpeg" };
                  }),
                ],
              };
        const content = [{ type: "tool-result", id, name: names.get(id) ?? "tool", result }];
        out.push({ role: "tool", content });
        break;
      }
    }
  }
  return { system: system.join("\n\n"), messages: out as Message[] };
}

/** Who is asked. */
export interface Target {
  provider: CatalogProvider;
  entry: CatalogModel;
  model: LanguageModel;
}

/** The library's request for [body]. */
export function request(body: ChatRequest, to: Target): LLMRequestInput {
  const { model, provider, entry } = to;
  const extra = Object.fromEntries(Object.entries(body).filter(([k, v]) => !KNOWN.has(k) && v !== undefined));
  const choice = body.tool_choice;
  const maxTokens = body.max_completion_tokens ?? body.max_tokens;
  const native = {
    ...(model.api.name === "chat-completions" && extra),
    ...thinking(body.reasoning_effort, model, provider, entry, maxTokens),
  };
  const { system, messages } = conversation(body.messages, to);
  // Bedrock has no way to say "no tools now": they're left out, unless the chat used some (it wants them there then)
  const without =
    choice === "none" && model.api.name === "converse" && !body.messages.some((m) => m.tool_calls?.length);
  return {
    model,
    messages,
    ...(system && { system }),
    ...(body.tools?.length &&
      !without && {
        tools: body.tools.map((t) => ({
          name: t.function.name,
          description: t.function.description ?? "",
          inputSchema: t.function.parameters ?? { type: "object", properties: {} },
        })),
      }),
    ...(choice && {
      toolChoice: typeof choice === "string" ? choice : { type: "tool", name: choice.function.name },
    }),
    ...(maxTokens !== undefined && { maxTokens }),
    ...(body.temperature !== undefined && entry.temperature !== false && { temperature: body.temperature }),
    ...(body.top_p !== undefined && { topP: body.top_p }),
    ...(body.frequency_penalty !== undefined && { frequencyPenalty: body.frequency_penalty }),
    ...(body.presence_penalty !== undefined && { presencePenalty: body.presence_penalty }),
    ...(body.seed !== undefined && { seed: body.seed }),
    ...(body.stop !== undefined && { stop: [body.stop].flat() }),
    ...(Object.keys(native).length > 0 && { native }),
  } as LLMRequestInput;
}

/** Why an answer failed, in words to show, and what an app can do about it. */
export class ChatError extends Error {
  /** "rate_limit", "quota", "authentication", "context_overflow", "invalid_request", "content_filter", "network"… */
  readonly code: string;
  readonly status: number | undefined;
  /** The same request may work later. */
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;
  constructor(
    code: string,
    message: string,
    more: { status?: number; retryable?: boolean; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.code = code;
    this.status = more.status;
    this.retryable = more.retryable ?? false;
    this.retryAfterMs = more.retryAfterMs;
  }
}

const CODES: Record<string, string> = {
  RateLimit: "rate_limit",
  QuotaExceeded: "quota",
  ContextOverflow: "context_overflow",
  PayloadTooLarge: "too_large",
  MediaLimit: "too_large",
  Authentication: "authentication",
  ContentFilter: "content_filter",
  Provider: "provider",
  InvalidOutput: "provider",
  Timeout: "timeout",
  Network: "network",
  Unsupported: "unsupported",
  Incomplete: "provider",
};

export function chatError(e: unknown): unknown {
  if (!(e instanceof AIError)) return e;
  return new ChatError(CODES[e.reason._tag] ?? "invalid_request", e.message, {
    ...(e.status !== undefined && { status: e.status }),
    retryable: e.isRetryable,
    ...(e.retryAfterMs !== undefined && { retryAfterMs: e.retryAfterMs }),
  });
}

const FINISH: Record<string, string> = { "tool-calls": "tool_calls", "content-filter": "content_filter" };

/** Asks [model] and gives its answer chunk by chunk. Stops when [signal] does. */
export async function* chat(
  body: ChatRequest,
  to: Target,
  options: { fetch: typeof fetch; signal?: AbortSignal },
): AsyncGenerator<ChatChunk> {
  const { model, entry } = to;
  const client = AI.make({ fetch: options.fetch });
  const head = {
    id: `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion.chunk" as const,
    created: Math.floor(Date.now() / 1000),
    model: entry.id,
  };
  const chunk = (delta: ChatDelta, finish: string | null = null): ChatChunk => ({
    ...head,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  // the calls in the order they began, and which had their arguments streamed
  const calls = new Map<string, { index: number; streamed: boolean }>();
  const call = (id: string, name: string) => {
    const known = calls.get(id);
    if (known) return { known, delta: null };
    const made = { index: calls.size, streamed: false };
    calls.set(id, made);
    return {
      known: made,
      delta: { index: made.index, id, type: "function" as const, function: { name, arguments: "" } },
    };
  };
  try {
    yield chunk({ role: "assistant", content: "" });
    const events = client.stream(request(body, to), options.signal ? { signal: options.signal } : {});
    for await (const e of events) {
      switch (e.type) {
        case "text-delta":
          yield chunk({ content: e.text });
          break;
        case "reasoning-delta":
          if (e.text) yield chunk({ reasoning_content: e.text });
          break;
        case "tool-input-start": {
          if (e.providerExecuted) break;
          const { delta } = call(e.id, e.name);
          if (delta) yield chunk({ tool_calls: [delta] });
          break;
        }
        case "tool-input-delta": {
          const known = calls.get(e.id);
          if (!known || !e.text) break;
          known.streamed = true;
          yield chunk({ tool_calls: [{ index: known.index, function: { arguments: e.text } }] });
          break;
        }
        case "tool-call": {
          if (e.providerExecuted) break;
          const { known, delta } = call(e.id, e.name);
          if (delta) yield chunk({ tool_calls: [delta] });
          if (!known.streamed)
            yield chunk({
              tool_calls: [{ index: known.index, function: { arguments: JSON.stringify(e.input ?? {}) } }],
            });
          break;
        }
        case "finish": {
          const { reason } = e;
          if (reason === "error")
            throw new ChatError("provider", e.detail ?? "The provider stopped with an error");
          // (Gemini always gives its reason: without one, the answer was cut on its way)
          if (reason === "unknown" && e.raw === undefined && model.api.name === "generate-content")
            throw new ChatError("provider", "The answer was cut before its end", { retryable: true });
          const content = e.message?.content ?? [];
          const kept = JSON.stringify({ for: stateFor(to), content } satisfies State);
          const u = e.usage;
          yield {
            // (text alone needs nothing kept: the message says it all)
            ...chunk(
              needed(content) ? { provider_state: kept } : {},
              FINISH[reason] ?? (reason === "unknown" ? "stop" : reason),
            ),
            ...(u && {
              usage: {
                ...(u.inputTokens !== undefined && { prompt_tokens: u.inputTokens }),
                ...(u.outputTokens !== undefined && { completion_tokens: u.outputTokens }),
                ...(u.totalTokens !== undefined && { total_tokens: u.totalTokens }),
                ...(u.cacheReadInputTokens !== undefined && {
                  prompt_tokens_details: { cached_tokens: u.cacheReadInputTokens },
                }),
                ...(u.reasoningTokens !== undefined && {
                  completion_tokens_details: { reasoning_tokens: u.reasoningTokens },
                }),
              },
            }),
          };
          break;
        }
        default:
          break; // starts, ends and steps: the format has nothing for them
      }
    }
  } catch (e) {
    if (options.signal?.aborted) throw options.signal.reason;
    throw chatError(e);
  }
}

/** Whether an answer holds more than its text and plain calls: thinking, or something of the provider's own. */
const needed = (content: readonly { type: string; native?: unknown }[]) =>
  content.some((p) => (p.type !== "text" && p.type !== "tool-call") || p.native !== undefined);
