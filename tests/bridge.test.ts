// The library behind its message channel, with an app's side played here: it does the fetches, as Android would.

import { expect, test } from "vite-plus/test";
import { type Port, serve, type ToApp, type ToLibrary } from "../src/bridge.ts";
import type { ChatChunk } from "../src/index.ts";
import { catalog, whole } from "./_catalog.ts";
import { type Answer, wire } from "./_wire.ts";

/** An app: calls go in, what it's told comes out, and its fetches are answered with [answers]. */
function app(...answers: Answer[]) {
  const { fetch, seen } = wire(...answers);
  const told: ToApp[] = [];
  const say = (m: ToLibrary) => port.onmessage?.({ data: JSON.stringify(m) });
  const port: Port = {
    onmessage: null,
    postMessage(text) {
      const m = JSON.parse(text) as ToApp;
      told.push(m);
      if (m.t === "fetch") void answer(m);
    },
  };
  const answer = async (m: Extract<ToApp, { t: "fetch" }>) => {
    const response = await fetch(m.url, {
      method: m.method,
      headers: m.headers,
      body: m.body && Buffer.from(m.body, "base64"),
    });
    say({ t: "head", id: m.id, status: response.status, headers: [...response.headers] });
    for await (const bytes of response.body!)
      say({ t: "data", id: m.id, data: Buffer.from(bytes).toString("base64") });
    say({ t: "end", id: m.id });
  };
  serve(port, catalog);
  const until = async (id: string, types: string[]) => {
    for (;;) {
      const m = told.find((x) => x.id === id && types.includes(x.t));
      if (m) return m;
      await new Promise((r) => setTimeout(r, 2));
    }
  };
  return { say, told, seen, until };
}

const ask = (id: string, provider: string, settings: object, model: string): ToLibrary => ({
  t: "call",
  id,
  method: "chat",
  args: [provider, settings, { model, messages: [{ role: "user", content: "Salut, ça va ? 😀" }] }],
});

async function* chunks(told: ToApp[], id: string) {
  for (const m of told) if (m.t === "chunk" && m.id === id) yield m.value as ChatChunk;
}

test("bridge: two chats at once, each with its own answer, text whole beyond ASCII", async () => {
  const a = app({ text: ["Ça va très bien ", "😀 et toi ?"] });
  a.say(ask("1", "anthropic", { ANTHROPIC_API_KEY: "KEY" }, "claude-sonnet-5-6"));
  a.say(ask("2", "amazon-bedrock", { AWS_BEARER_TOKEN_BEDROCK: "KEY", AWS_REGION: "eu-west-1" }, "any"));
  await Promise.all([a.until("1", ["done", "error"]), a.until("2", ["done", "error"])]);
  for (const id of ["1", "2"])
    expect((await whole(chunks(a.told, id))).text).toBe("Ça va très bien 😀 et toi ?");
  expect(JSON.stringify(a.seen[0]!.body)).toContain("Salut, ça va ? 😀");
  expect(a.seen[0]!.headers.get("x-api-key")).toBe("KEY");
});

test("bridge: providers and models", async () => {
  const a = app();
  a.say({ t: "call", id: "p", method: "providers", args: [] });
  a.say({ t: "call", id: "m", method: "models", args: ["groq"] });
  const p = await a.until("p", ["value"]);
  expect((p as { value: unknown[] }).value.length).toBeGreaterThan(300);
  expect((await a.until("m", ["value"])) as { value: unknown[] }).toHaveProperty("value.0.id");
});

test("bridge: cancelling aborts the app's fetch; a network failure and a wrong call are told", async () => {
  const a = app();
  const port: Port & { sent: ToApp[] } = {
    sent: [],
    onmessage: null,
    postMessage: (t) => void port.sent.push(JSON.parse(t) as ToApp),
  };
  serve(port, catalog);
  const say = (m: ToLibrary) => port.onmessage?.({ data: JSON.stringify(m) });
  const until = async (find: (m: ToApp) => boolean) => {
    for (let i = 0; i < 300; i++) {
      const m = port.sent.find(find);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("nothing came: " + JSON.stringify(port.sent).slice(0, 500));
  };
  say(ask("1", "groq", { GROQ_API_KEY: "KEY" }, "m"));
  const fetching = await until((m) => m.t === "fetch");
  say({ t: "cancel", id: "1" });
  expect(await until((m) => m.t === "abort")).toMatchObject({ id: fetching.id });
  expect(await until((m) => m.t === "error" && m.id === "1")).toMatchObject({ error: { code: "cancelled" } });

  say(ask("2", "groq", { GROQ_API_KEY: "KEY" }, "m"));
  const second = await until((m) => m.t === "fetch" && m.id !== fetching.id);
  say({ t: "fail", id: second.id, message: "No internet" });
  expect(await until((m) => m.t === "error" && m.id === "2")).toMatchObject({
    error: { code: "network", retryable: true },
  });

  a.say({ t: "call", id: "x", method: "nothing", args: [] });
  expect(await a.until("x", ["error"])).toMatchObject({ error: { code: "failed" } });
});
