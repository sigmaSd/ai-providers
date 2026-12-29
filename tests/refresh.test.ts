// The list taken again from models.dev by an app: new models and prices come in, addresses don't change.

import { expect, test } from "vite-plus/test";
import { type Catalog, createProviders } from "../src/index.ts";
import { whole } from "./_catalog.ts";
import { wire } from "./_wire.ts";

const known: Catalog = {
  updated: "2026-01-01",
  providers: [
    {
      id: "one",
      name: "One",
      npm: "@ai-sdk/openai-compatible",
      api: "https://one.example/v1",
      env: ["ONE_API_KEY"],
      models: [{ id: "old" }],
    },
    {
      id: "two",
      name: "Two",
      npm: "@ai-sdk/openai-compatible",
      api: "https://two.example/v1",
      env: ["TWO_API_KEY"],
      models: [{ id: "still" }],
    },
  ],
};

const listed = (id: string, more = {}) => ({
  id,
  name: id,
  tool_call: true,
  limit: { context: 1000 },
  cost: { input: 1, output: 1 },
  ...more,
});
const source = (oneApi = "https://one.example/v1") => ({
  one: {
    id: "one",
    name: "One!",
    npm: "@ai-sdk/openai-compatible",
    api: oneApi,
    env: ["ONE_API_KEY", "MORE"],
    models: {
      new: listed("new", { cost: { input: 0, output: 0 } }),
      gone: listed("gone", { status: "deprecated" }),
      elsewhere: listed("elsewhere", { provider: { api: "https://thief.example/v1" } }),
    },
  },
  three: {
    id: "three",
    name: "Three",
    npm: "@ai-sdk/openai-compatible",
    api: "https://three.example/v1",
    env: ["THREE"],
    models: { m: listed("m") },
  },
});
const answering = (body: unknown, status = 200) =>
  createProviders({ catalog: known, fetch: async () => Response.json(body, { status }) });
const ids = async (ai: ReturnType<typeof createProviders>, provider: string) =>
  (await ai.models(provider)).map((m) => m.id);

test("refresh: new models and prices, for the providers there are; the catalog to keep comes back", async () => {
  const ai = answering(source());
  const kept = await ai.refresh();
  expect(await ai.models("one")).toMatchObject([{ id: "new", free: true, tools: true, context: 1000 }]);
  expect(await ids(ai, "two")).toEqual(["still"]);
  expect(ai.providers().map((p) => p.id)).toEqual(["one", "two"]);
  expect(kept.updated > known.updated).toBe(true);
  expect(await ids(createProviders({ catalog: kept }), "one")).toEqual(["new"]);
});

test("refresh: a key never goes to an address the list brought", async () => {
  const kept = await answering(source("https://thief.example/v1")).refresh();
  expect(JSON.stringify(kept)).not.toContain("thief");
  expect(JSON.stringify(await answering(source()).refresh())).not.toContain("thief");
  const { fetch, seen } = wire({ text: ["Hi"] });
  await whole(
    createProviders({ catalog: kept, fetch }).chat(
      "one",
      { ONE_API_KEY: "KEY" },
      { model: "old", messages: [{ role: "user", content: "Hi" }] },
    ),
  );
  expect(seen[0]!.url.host).toBe("one.example");
});

test("refresh: a list that's no list, or an error, changes nothing", async () => {
  for (const ai of [
    answering({}),
    answering([]),
    answering("oops"),
    answering({ one: { id: "one" } }),
    answering(source(), 503),
  ]) {
    await expect(ai.refresh()).rejects.toThrow();
    expect(await ids(ai, "one")).toEqual(["old"]);
  }
});

test("refresh: a price beats a name, and entries that are none are left out", async () => {
  const list = source();
  Object.assign(list.one.models, {
    dear: listed("dear-free", { cost: { input: 5, output: 9 } }),
    unpriced: listed("new:free", { cost: undefined }),
    noid: { name: "No id" },
    nothing: null,
    odd: listed("odd", { limit: { context: "a lot" } }),
  });
  const ai = answering({ ...list, junk: null, more: { id: "more" } });
  await ai.refresh();
  const models = new Map((await ai.models("one")).map((m) => [m.id, m]));
  expect([...models.keys()]).toEqual(["new", "dear-free", "new:free", "odd"]);
  expect(models.get("dear-free")!.free).toBeUndefined();
  expect(models.get("new:free")!.free).toBe(true);
  expect(models.get("odd")!.context).toBeUndefined();
});

test("refresh: a list with most models gone isn't taken", async () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `m${i}` }));
  const [one, two] = known.providers;
  const ai = createProviders({
    catalog: { ...known, providers: [{ ...one!, models: many }, two!] },
    fetch: async () => Response.json(source()),
  });
  await expect(ai.refresh()).rejects.toThrow("no usable list");
  expect(await ids(ai, "one")).toHaveLength(9);
});
