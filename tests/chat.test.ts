// The chat itself, the same scenario through each API: streaming, thinking, tools, what must go back to the provider,
// pictures, settings, errors, stopping.

import { expect, test } from "vite-plus/test";
import { type ChatError, type ChatMessage, createProviders, type Settings } from "../src/index.ts";
import { catalog, settingsFor, whole } from "./_catalog.ts";
import { type Answer, wire } from "./_wire.ts";

/** A provider and a thinking model for each API. */
const APIS = [
  {
    api: "chat-completions",
    provider: "deepseek",
    settings: { DEEPSEEK_API_KEY: "KEY" },
    thinks: "reasoning_content",
  },
  { api: "responses", provider: "openai", settings: { OPENAI_API_KEY: "KEY" }, thinks: "ENCRYPTED" },
  { api: "messages", provider: "anthropic", settings: { ANTHROPIC_API_KEY: "KEY" }, thinks: "SIGNED" },
  { api: "gemini", provider: "google", settings: { GEMINI_API_KEY: "KEY" }, thinks: "THOUGHT" },
  { api: "cohere", provider: "cohere", settings: { COHERE_API_KEY: "KEY" }, thinks: null },
  {
    api: "converse",
    provider: "amazon-bedrock",
    settings: { AWS_BEARER_TOKEN_BEDROCK: "KEY", AWS_REGION: "eu-west-1" },
    thinks: "SIGNED",
  },
] as const;

const modelOf = (id: string) => {
  const models = catalog.providers
    .find((p) => p.id === id)!
    .models.filter((m) => !m.npm && !m.api && m.tools);
  const best = models.find(
    (m) => m.thinking && m.input?.includes("image") && (id !== "amazon-bedrock" || m.id.includes("claude")),
  );
  return best ?? models.find((m) => m.thinking) ?? models[0]!;
};

const tools = [
  {
    type: "function" as const,
    function: {
      name: "weather",
      description: "Weather of a city",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    },
  },
];
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

for (const { api, provider, settings, thinks } of APIS) {
  const model = modelOf(provider).id;
  const run = (body: { messages: ChatMessage[] } & Record<string, unknown>, ...answers: Answer[]) => {
    const { fetch, seen } = wire(...answers);
    return {
      seen,
      got: whole(createProviders({ catalog, fetch }).chat(provider, settings, { model, ...body })),
    };
  };

  test(`${api}: text streams in pieces, with thinking and usage apart`, async () => {
    const got = await run(
      {
        messages: [
          { role: "system", content: "Be brief." },
          { role: "user", content: "Hi" },
        ],
      },
      { thinking: "A greeting.", text: ["Hel", "lo", "!"] },
    ).got;
    expect(got).toMatchObject({ text: "Hello!", finish: "stop" });
    expect(got.thinking).toBe("A greeting.");
    expect(got.pieces).toBe(3);
    expect(got.usage?.prompt_tokens).toBe(12);
    expect(got.usage?.completion_tokens).toBe(5);
  });

  test(`${api}: two tool calls, then their results go back with what the provider wants back`, async () => {
    const first = run(
      { messages: [{ role: "user", content: "Paris or Rome?" }], tools },
      {
        thinking: "Ask both.",
        calls: [
          { id: "t1", name: "weather", args: { city: "Paris" } },
          { id: "t2", name: "weather", args: { city: "Rome" } },
        ],
      },
    );
    const got = await first.got;
    expect(got.finish).toBe("tool_calls");
    expect(got.calls.map((c) => JSON.parse(c.function.arguments).city)).toEqual(["Paris", "Rome"]);
    expect(JSON.stringify(first.seen[0]!.body)).toContain("Weather of a city");

    const messages = (state: string | undefined): ChatMessage[] => [
      { role: "user", content: "Paris or Rome?" },
      { role: "assistant", content: null, tool_calls: got.calls, ...(state && { provider_state: state }) },
      { role: "tool", tool_call_id: got.calls[0]!.id, content: "18 degrees" },
      { role: "tool", tool_call_id: got.calls[1]!.id, content: "24 degrees" },
    ];
    const second = run({ messages: messages(got.state), tools }, { text: ["Rome."] });
    expect((await second.got).text).toBe("Rome.");
    const sent = JSON.stringify(second.seen[0]!.body);
    for (const s of ["18 degrees", "24 degrees", "weather", ...(thinks ? [thinks] : [])])
      expect(sent).toContain(s);

    // arguments shortened, or a call dropped, since: what's kept follows the message
    const [paris, rome] = got.calls;
    const shorter = { ...paris!, function: { name: "weather", arguments: '{"city":"SHORT"}' } };
    const changed = messages(got.state).map((m) =>
      m.tool_calls ? { ...m, tool_calls: [shorter, rome!] } : m,
    );
    const third = run({ messages: changed, tools }, { text: ["Rome."] });
    await third.got;
    expect(JSON.stringify(third.seen[0]!.body)).toContain("SHORT");
    expect(JSON.stringify(third.seen[0]!.body)).not.toContain("Paris\\");
    const dropped = messages(got.state).flatMap((m) =>
      m.tool_calls ? [{ ...m, tool_calls: [rome!] }] : m.tool_call_id === paris!.id ? [] : [m],
    );
    const fourth = run({ messages: dropped, tools }, { text: ["Rome."] });
    await fourth.got;
    expect(JSON.stringify(fourth.seen[0]!.body)).not.toContain(paris!.id);

    // an app that didn't keep it still gets its answer
    const without = run({ messages: messages(undefined), tools }, { text: ["Rome."] });
    expect((await without.got).text).toBe("Rome.");
    // and one provider's isn't handed to another
    const other = run(
      {
        messages: messages(JSON.stringify({ for: "x/y", content: [{ type: "text", text: "LEAK" }] })),
        tools,
      },
      { text: ["Rome."] },
    );
    await other.got;
    expect(JSON.stringify(other.seen[0]!.body)).not.toContain("LEAK");
  });

  test(`${api}: a picture is sent, and the usual settings`, async () => {
    const { seen, got } = run(
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "What is it?" },
              { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
            ],
          },
        ],
        max_tokens: 321,
        stop: "END",
      },
      { text: ["A dot."] },
    );
    await got;
    const sent = JSON.stringify(seen[0]!.body);
    expect(sent).toContain(PNG);
    expect(sent).toContain("321");
  });

  test(`${api}: a refused key, a limit and too long a chat are told apart`, async () => {
    const failing = (status: number, message: string, headers = {}) =>
      whole(
        createProviders({
          catalog,
          fetch: async () =>
            new Response(JSON.stringify({ error: { message, type: "error" }, message }), {
              status,
              headers: { "content-type": "application/json", ...headers },
            }),
        }).chat(provider, settings, { model, messages: [{ role: "user", content: "Hi" }] }),
      ).then(
        () => null,
        (e: ChatError) => e,
      );
    expect(await failing(401, "Invalid API key")).toMatchObject({
      code: "authentication",
      status: 401,
      retryable: false,
    });
    expect(await failing(429, "Too many requests", { "retry-after": "7" })).toMatchObject({
      code: "rate_limit",
      retryable: true,
      retryAfterMs: 7000,
    });
    expect((await failing(400, "prompt is too long: 300000 tokens > 200000 maximum"))?.code).toBe(
      "context_overflow",
    );
    expect(await failing(500, "Oops")).toMatchObject({ code: "provider", retryable: true });
  });
}

test("stopping ends the answer and the request", async () => {
  let cancelled = false;
  const stop = new AbortController();
  const ai = createProviders({
    catalog,
    fetch: async (input, init) => {
      new Request(input, init).signal.addEventListener("abort", () => (cancelled = true));
      const piece = new TextEncoder().encode(
        `data: ${JSON.stringify({ id: "c", choices: [{ index: 0, delta: { content: "la " } }] })}\n\n`,
      );
      return new Response(
        new ReadableStream({
          async pull(c) {
            await new Promise((r) => setTimeout(r, 5));
            c.enqueue(piece);
          },
          cancel: () => void (cancelled = true),
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  let pieces = 0;
  const why = await (async () => {
    for await (const c of ai.chat(
      "groq",
      { GROQ_API_KEY: "KEY" },
      { model: "any", messages: [{ role: "user", content: "Sing" }] },
      stop.signal,
    ))
      if (c.choices[0]!.delta.content && ++pieces === 3) stop.abort(new Error("stopped"));
  })().catch((e: Error) => e.message);
  expect(why).toBe("stopped");
  expect(pieces).toBe(3);
  await new Promise((r) => setTimeout(r, 30));
  expect(cancelled).toBe(true);
});

test("a missing setting is said before anything is sent", async () => {
  const { fetch, seen } = wire({ text: ["no"] });
  const ai = createProviders({ catalog, fetch });
  const ask = async () => whole(ai.chat("groq", {}, { model: "m", messages: [] }));
  await expect(ask()).rejects.toMatchObject({ code: "missing_setting", message: "Groq: API key is missing" });
  expect(seen).toEqual([]);
});

test("extra fields reach the providers of the usual API", async () => {
  const { fetch, seen } = wire({ text: ["ok"] });
  const ai = createProviders({ catalog, fetch });
  await whole(
    ai.chat(
      "deepseek",
      { DEEPSEEK_API_KEY: "KEY" },
      {
        model: "m",
        messages: [{ role: "user", content: "Hi" }],
        response_format: { type: "json_object" },
        return_progress: true,
      },
    ),
  );
  expect(seen[0]!.body).toMatchObject({ response_format: { type: "json_object" } });
  expect(seen[0]!.body.return_progress).toBeUndefined();
});

test("models: live, the provider's own list with the catalog's details; a refused key is said", async () => {
  const ai = (status: number) =>
    createProviders({
      catalog,
      fetch: async (input, init) => {
        const r = new Request(input, init);
        expect(r.url).toBe("https://api.kilo.ai/api/gateway/models");
        return Response.json(
          { data: [{ id: "kilo-auto/free" }, { id: "new/model" }, { id: "b/new:free" }] },
          { status },
        );
      },
    });
  const ids = async (settings: Settings) => (await ai(200).models("kilo", settings, {})).map((m) => m.id);
  expect(await ids({ KILO_API_KEY: "KEY" })).toEqual(["kilo-auto/free", "new/model", "b/new:free"]);
  // without a key, only what answers without one
  expect(await ids({})).toEqual(["kilo-auto/free", "b/new:free"]);
  await expect(ai(401).models("kilo", { KILO_API_KEY: "bad" }, {})).rejects.toMatchObject({
    code: "authentication",
  });
});

test("thinking: each provider gets its own setting, only one its model takes", async () => {
  const asked = async (provider: string, model: string, effort: string) => {
    const { fetch, seen } = wire({ text: ["Hi"] });
    const ai = createProviders({ catalog, fetch });
    const settings = settingsFor(ai.providers().find((p) => p.id === provider)!);
    await whole(
      ai.chat(provider, settings, {
        model,
        messages: [{ role: "user", content: "Hi" }],
        reasoning_effort: effort,
      }),
    );
    return seen[0]!.body;
  };
  expect((await asked("anthropic", "claude-sonnet-5-6", "high")).output_config).toEqual({ effort: "high" });
  // it can't stop thinking: its least
  expect((await asked("anthropic", "claude-sonnet-5-6", "none")).output_config).toEqual({ effort: "low" });
  expect((await asked("anthropic", "claude-haiku-4-5", "none")).thinking).toEqual({ type: "disabled" });
  expect((await asked("anthropic", "claude-haiku-4-5", "low")).thinking).toEqual({
    type: "enabled",
    budget_tokens: 4800,
  });
  expect(
    (await asked("google", "gemini-3-flash-preview", "none")).generationConfig.thinkingConfig.thinkingLevel,
  ).toBe("minimal");
  expect(
    (await asked("google", "gemini-counting", "none")).generationConfig.thinkingConfig.thinkingBudget,
  ).toBe(0);
  expect((await asked("groq", "openai/gpt-oss-120b", "none")).reasoning_effort).toBe("low");
  expect((await asked("mistral", "mistral-small-latest", "none")).reasoning_effort).toBe("none");
  expect((await asked("openrouter", "google/gemma-4-31b-it:free", "none")).reasoning).toEqual({
    enabled: false,
  });
  expect(await asked("zai", "glm-4.5-flash", "none")).toMatchObject({ thinking: { type: "disabled" } });
  expect((await asked("zai", "glm-4.5-flash", "none")).reasoning_effort).toBeUndefined();
});

test("check: a refused key is told, however the provider says it", async () => {
  const ai = (status: number, body: unknown, seen: Headers[] = []) =>
    createProviders({
      catalog,
      fetch: async (input, init) => {
        seen.push(new Request(input, init).headers);
        return Response.json(body, { status });
      },
    });
  const refused = { code: "authentication" };
  await expect(ai(401, {}).check("mistral", { MISTRAL_API_KEY: "bad" })).rejects.toMatchObject(refused);
  await expect(
    ai(400, { error: { message: "API key not valid" } }).check("google", { GEMINI_API_KEY: "bad" }),
  ).rejects.toMatchObject(refused);
  await expect(ai(200, {}).check("mistral", {})).rejects.toMatchObject({ code: "missing_setting" });
  const seen: Headers[] = [];
  expect(await ai(200, {}, seen).check("anthropic", { ANTHROPIC_API_KEY: "KEY" })).toBe(true);
  expect(seen[0]!.get("x-api-key")).toBe("KEY");
  // out of order isn't a refused key; and with no key there's nothing to try
  expect(await ai(500, {}).check("mistral", { MISTRAL_API_KEY: "KEY" })).toBe(false);
  expect(await ai(401, {}).check("kilo", {})).toBe(false);
});

test("free: what costs nothing, not what comes with a plan, runs at home, or bills for what it picks", async () => {
  const ai = createProviders({ catalog });
  const by = new Map(ai.providers().map((p) => [p.id, p]));
  const free = async (id: string) =>
    (await ai.models(id, { KILO_API_KEY: "KEY" })).filter((m) => m.free).map((m) => m.id);
  expect(by.get("openrouter")!.free).toBeGreaterThan(0);
  expect(await free("openrouter")).toContain("openrouter/free");
  expect(await free("openrouter")).not.toContain("openrouter/auto");
  expect(await free("kilo")).not.toContain("openrouter/auto");
  for (const id of ["zai-coding-plan", "minimax-coding-plan", "kimi-code-plan-global", "opencode-go"])
    expect(by.get(id)).toMatchObject({ kind: "plan", free: 0 });
  expect(by.get("lmstudio")).toMatchObject({ kind: "local", free: 0 });
  expect(await free("zai-coding-plan")).toEqual([]);
});

test("free models a provider keeps for its own app are left out, bundled or live, and the others stay", async () => {
  const rows = ["big-pickle", "hy4-flash-free", "brand-new-free", "gpt-6.3-astra", "brand-new"];
  const ai = createProviders({
    catalog,
    fetch: async () => Response.json({ data: rows.map((id) => ({ id })) }),
  });
  const settings = { OPENCODE_API_KEY: "KEY" };
  const listed = catalog.providers.find((p) => p.id === "opencode")!.models.map((m) => m.id);
  expect(listed).toContain("big-pickle");
  const ids = (await ai.models("opencode", settings)).map((m) => m.id);
  expect(ids.length).toBeGreaterThan(20);
  expect(ids.filter((id) => id === "big-pickle" || id.endsWith("-free"))).toEqual([]);
  const live = (await ai.models("opencode", settings, {})).map((m) => m.id);
  expect(live).toEqual(["gpt-6.3-astra", "brand-new"]);
  expect(ai.providers().find((p) => p.id === "opencode")).toMatchObject({ free: 0, models: ids.length });
  // OpenRouter answers its own to any app
  expect((await ai.models("openrouter")).some((m) => m.id.endsWith(":free"))).toBe(true);
});
