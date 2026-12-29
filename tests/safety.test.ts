// What must not go wrong: keys that travel or show up, answers cut short, limits passed over, things kept for one
// provider and given to another.

import { expect, test } from "vite-plus/test";
import { type ChatMessage, createProviders, type Settings } from "../src/index.ts";
import { catalog, whole } from "./_catalog.ts";
import { type Seen, wire } from "./_wire.ts";

const user: ChatMessage = { role: "user", content: "Hi" };
const tools = [{ type: "function" as const, function: { name: "weather", parameters: { type: "object" } } }];

/** What a provider is sent, for a chat it then refuses. */
async function sent(provider: string, settings: Settings, body: Record<string, unknown>): Promise<Seen> {
  const { fetch, seen } = wire({ text: ["ok"] });
  await whole(
    createProviders({ catalog, fetch }).chat(provider, settings, {
      model: "m",
      messages: [user],
      ...body,
    }),
  );
  return seen[0]!;
}

/** A provider that streams these events. */
const streaming = (...events: object[]) =>
  createProviders({
    catalog,
    fetch: async () =>
      new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      }),
  });

test("a key a provider repeats isn't in the error, nor is a whole page", async () => {
  const key = "sk/SECRET+123";
  const ai = createProviders({
    catalog,
    fetch: async () =>
      Response.json(
        { error: { message: `Bad key ${key} (${encodeURIComponent(key)}) ${"x".repeat(5000)}` } },
        { status: 401 },
      ),
  });
  for (const [provider, name] of [
    ["openai", "OPENAI_API_KEY"],
    ["anthropic", "ANTHROPIC_API_KEY"],
    ["google", "GEMINI_API_KEY"],
    ["groq", "GROQ_API_KEY"],
  ] as const) {
    const e = await whole(ai.chat(provider, { [name]: ` ${key} ` }, { model: "m", messages: [user] })).catch(
      (e: Error) => e,
    );
    expect(e).toMatchObject({ code: "authentication", status: 401 });
    const { message } = e as Error;
    expect(message).toContain("Bad key [key] ([key])");
    expect(message).not.toContain("SECRET");
    expect(message.length).toBeLessThan(1100);
  }
});

test("no request follows a redirect", async () => {
  const asked: (string | undefined)[] = [];
  const ai = createProviders({
    catalog,
    fetch: async (input, init) => {
      asked.push(new Request(input, init).redirect);
      return Response.json({}, { status: 500 });
    },
  });
  const settings = { MISTRAL_API_KEY: "KEY" };
  await whole(ai.chat("mistral", settings, { model: "m", messages: [user] })).catch(() => {});
  await ai.check("mistral", settings);
  await ai.models("kilo", {}, {}).catch(() => {});
  expect(asked.length).toBeGreaterThanOrEqual(3);
  expect(new Set(asked)).toEqual(new Set(["error"]));
});

test("a setting or a model's id can't change where the key goes", async () => {
  const refused = async (provider: string, settings: Settings, model = "m") => {
    const { fetch, seen } = wire({ text: ["no"] });
    const e = await whole(
      createProviders({ catalog, fetch }).chat(provider, settings, { model, messages: [user] }),
    ).catch((e: unknown) => e);
    expect(seen).toEqual([]);
    return (e as { code: string }).code;
  };
  const azure = (name: string) => ({ AZURE_API_KEY: "KEY", AZURE_RESOURCE_NAME: name });
  for (const name of ["thief.example/", "thief.example#", "a@thief.example", "a b", "https://x", ".."])
    expect(await refused("azure", azure(name))).toBe("invalid_setting");
  expect(await refused("amazon-bedrock", { AWS_BEARER_TOKEN_BEDROCK: "KEY", AWS_REGION: "x.example/" })).toBe(
    "invalid_setting",
  );
  const neon = (url: string) => ({ NEON_AI_GATEWAY_TOKEN: "KEY", NEON_AI_GATEWAY_BASE_URL: url });
  const model = catalog.providers.find((p) => p.id === "neon")!.models[0]!.id;
  for (const url of ["http://my.example", "my.example", "https://u:p@my.example", "https://my.example/?a="])
    expect(await refused("neon", neon(url), model)).toBe("invalid_setting");
  for (const id of ["../other?x", "..", "a/../b", "a#b", "a%2f..", "a b"])
    expect(await refused("google", { GEMINI_API_KEY: "KEY" }, id)).toBe("invalid_model");

  expect((await sent("azure", azure(" my-place "), {})).url.host).toBe("my-place.openai.azure.com");
  expect((await sent("neon", neon("https://my.example/base/"), { model })).url.href).toMatch(
    /^https:\/\/my\.example\/base\/\w/,
  );
});

test("what a provider wants back goes to it alone, for the same model, and only while the text is the same", async () => {
  const id = catalog.providers
    .find((p) => p.id === "opencode")!
    .models.find(
      (m) =>
        m.npm === "@ai-sdk/google" &&
        catalog.providers.find((p) => p.id === "google")!.models.some((n) => n.id === m.id),
    )!.id;
  const answer = {
    thinking: "PRIVATE",
    text: ["Original "],
    calls: [{ id: "t1", name: "weather", args: {} }],
  };
  const { fetch } = wire(answer);
  const got = await whole(
    createProviders({ catalog, fetch }).chat(
      "google",
      { GEMINI_API_KEY: "KEY" },
      { model: id, messages: [user] },
    ),
  );
  expect(got.state).toContain("PRIVATE");
  const again = async (
    provider: string,
    settings: Settings,
    model: string,
    more: Partial<ChatMessage> = {},
  ) =>
    JSON.stringify(
      (
        await sent(provider, settings, {
          model,
          messages: [
            user,
            {
              role: "assistant",
              content: got.text,
              tool_calls: got.calls,
              provider_state: got.state,
              ...more,
            },
            { role: "tool", tool_call_id: "t1", content: "18 degrees" },
          ],
        })
      ).body,
    );
  const google = { GEMINI_API_KEY: "KEY" };
  expect(await again("google", google, id)).toContain("PRIVATE");
  expect(await again("google", google, id, { content: "Original" })).toContain("PRIVATE");
  for (const other of [
    await again("opencode", { OPENCODE_API_KEY: "KEY" }, id),
    await again("google", google, "gemini-3-flash-preview"),
    await again("google", google, id, {
      tool_calls: [{ ...got.calls[0]!, function: { name: "other", arguments: "{}" } }],
    }),
  ]) {
    expect(other).not.toContain("PRIVATE");
    expect(other).toContain("Original");
  }
  const edited = await again("google", google, id, { content: "Edited" });
  expect(edited).toContain("Edited");
  expect(edited).not.toContain("Original");
});

test("an answer that was cut says so", async () => {
  const gemini = (finish: object) =>
    whole(
      streaming({
        candidates: [{ content: { role: "model", parts: [{ text: "Hel" }] }, ...finish }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      }).chat("google", { GEMINI_API_KEY: "KEY" }, { model: "gemini-3-flash-preview", messages: [user] }),
    );
  await expect(gemini({})).rejects.toMatchObject({ code: "provider" });
  expect((await gemini({ finishReason: "MAX_TOKENS" })).finish).toBe("length");
  // a call cut by the limit: its half arguments come as they are, and the end isn't "tool_calls"
  const call = { index: 0, id: "c", type: "function", function: { name: "weather", arguments: '{"city":' } };
  const cut = await whole(
    streaming(
      { id: "x", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] } }] },
      { id: "x", choices: [{ index: 0, delta: {}, finish_reason: "length" }] },
    ).chat("groq", { GROQ_API_KEY: "KEY" }, { model: "m", messages: [user], tools }),
  );
  expect(cut).toMatchObject({ finish: "length", calls: [{ function: { arguments: '{"city":' } }] });
});

test("the answer's limit is kept, and thinking fits in it", async () => {
  const bedrock = { AWS_BEARER_TOKEN_BEDROCK: "KEY", AWS_REGION: "eu-west-1" };
  const nova = catalog.providers
    .find((p) => p.id === "amazon-bedrock")!
    .models.find((m) => /amazon\.nova-2-/.test(m.id) && m.thinking?.efforts?.includes("high"))!.id;
  const ask = { model: nova, reasoning_effort: "high", tools, tool_choice: "none" };
  const limited = (await sent("amazon-bedrock", bedrock, { ...ask, max_tokens: 512 })).body;
  expect(limited.inferenceConfig.maxTokens).toBe(512);
  expect(limited.additionalModelRequestFields).toEqual({
    reasoningConfig: { type: "enabled", maxReasoningEffort: "medium" },
  });
  // no tools are none, where that can't be asked for; but a chat that used some still brings them
  expect(limited.toolConfig).toBeUndefined();
  const used = [
    user,
    {
      role: "assistant",
      tool_calls: [{ id: "t", type: "function", function: { name: "weather", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "t", content: "18" },
  ];
  expect((await sent("amazon-bedrock", bedrock, { ...ask, messages: used })).body.toolConfig).toBeDefined();
  const haiku = async (max_tokens?: number) =>
    (
      await sent(
        "anthropic",
        { ANTHROPIC_API_KEY: "KEY" },
        { model: "claude-haiku-4-5", reasoning_effort: "high", max_tokens },
      )
    ).body;
  expect(await haiku(512)).toMatchObject({ max_tokens: 512, thinking: { type: "disabled" } });
  const more = await haiku(4000);
  expect(more.thinking.budget_tokens).toBeLessThan(4000);
});

test("Cloudflare's gateway gets its own key and names on every API", async () => {
  const settings = { CLOUDFLARE_API_TOKEN: "KEY", CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_GATEWAY_ID: "gw" };
  const claude = await sent("cloudflare-ai-gateway", settings, { model: "anthropic/claude-sonnet-4.6" });
  expect(claude.url.href).toBe("https://gateway.ai.cloudflare.com/v1/acc/gw/anthropic/v1/messages");
  expect(claude.headers.get("cf-aig-authorization")).toBe("Bearer KEY");
  expect(claude.headers.get("x-api-key")).toBeNull();
  expect(claude.body.model).toBe("claude-sonnet-4-6");
  const gpt = await sent("cloudflare-ai-gateway", settings, { model: "openai/gpt-4.1-mini" });
  expect(gpt.url.pathname).toBe("/v1/acc/gw/openai/responses");
  expect(gpt.headers.get("cf-aig-authorization")).toBe("Bearer KEY");
  expect(gpt.body.model).toBe("gpt-4.1-mini");
});

test("a picture given by its address goes as a picture", async () => {
  const picture = (url: string) => ({
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url } }] }],
  });
  const at = "https://example.org/photo.png?size=2";
  expect((await sent("groq", { GROQ_API_KEY: "KEY" }, picture(at))).body.messages[0].content[0]).toEqual({
    type: "image_url",
    image_url: { url: at },
  });
  expect(
    (await sent("openai", { OPENAI_API_KEY: "KEY" }, picture(at))).body.input[0].content[0],
  ).toMatchObject({
    type: "input_image",
    image_url: at,
  });
  expect(
    (await sent("anthropic", { ANTHROPIC_API_KEY: "KEY" }, picture("https://example.org/p"))).body.messages[0]
      .content[0],
  ).toMatchObject({ type: "image", source: { type: "url", url: "https://example.org/p" } });
});

test("a model that can't call tools says so, and one the catalog doesn't know says nothing", async () => {
  const list = {
    updated: "2026-12-29",
    providers: [
      {
        id: "kilo",
        name: "Kilo",
        npm: "@ai-sdk/openai-compatible",
        api: "https://api.kilo.ai/api/gateway",
        env: ["KILO_API_KEY"],
        models: [{ id: "with/free", tools: true as const }, { id: "without/free" }],
      },
    ],
  };
  const ai = createProviders({
    catalog: list,
    fetch: async () =>
      Response.json({ data: [{ id: "with/free" }, { id: "without/free" }, { id: "new/free" }] }),
  });
  const tools = (models: { id: string; tools?: boolean }[]) =>
    Object.fromEntries(models.map((m) => [m.id, m.tools]));
  expect(tools(await ai.models("kilo"))).toEqual({ "with/free": true, "without/free": false });
  expect(tools(await ai.models("kilo", {}, {}))).toEqual({
    "with/free": true,
    "without/free": false,
    "new/free": undefined,
  });
});
