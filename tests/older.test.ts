// As in a WebView of early 2023 (Chrome 110): what came to browsers since is taken away, and each API still answers.

import { expect, test } from "vite-plus/test";

const gone: [object, string[]][] = [
  [URL, ["parse", "canParse"]],
  [AbortSignal, ["any"]],
  [String.prototype, ["isWellFormed", "toWellFormed"]],
  [Object, ["groupBy"]],
  [Map, ["groupBy"]],
  [Array, ["fromAsync"]],
  [Promise, ["withResolvers", "try"]],
  [Set.prototype, ["union", "intersection", "difference", "isSubsetOf", "isSupersetOf", "isDisjointFrom"]],
  [
    Object.getPrototypeOf(Object.getPrototypeOf([].values())) as object,
    ["map", "filter", "toArray", "some", "find"],
  ],
  [ReadableStream.prototype, ["values"]],
];

test("older: every API answers without what browsers got since Chrome 110", async () => {
  const { catalog, whole, settingsFor } = await import("./_catalog.ts");
  const { wire } = await import("./_wire.ts");
  const kept = gone.flatMap(([on, names]) =>
    names.map((name) => [on, name, Object.getOwnPropertyDescriptor(on, name)] as const),
  );
  const iterates = Object.getOwnPropertyDescriptor(ReadableStream.prototype, Symbol.asyncIterator)!;
  for (const [on, name] of kept) Reflect.deleteProperty(on, name);
  Reflect.deleteProperty(ReadableStream.prototype, Symbol.asyncIterator);
  try {
    await import("../src/globals.ts");
    const { createProviders } = await import("../src/index.ts");
    for (const id of ["kilo", "openai", "anthropic", "google", "cohere", "amazon-bedrock"]) {
      const { fetch } = wire({
        thinking: "Hm 😀",
        text: ["Hel", "lo"],
        calls: [{ id: "t", name: "f", args: { a: 1 } }],
      });
      const ai = createProviders({ catalog, fetch });
      const settings = settingsFor(ai.providers().find((p) => p.id === id)!);
      const got = await whole(
        ai.chat(id, settings, { model: "m", messages: [{ role: "user", content: "Hi \ud83d" }] }),
      );
      expect(got, id).toMatchObject({ text: "Hello", finish: "tool_calls" });
    }
    expect("a\ud83d".toWellFormed()).toBe("a\ufffd");
    expect("😀".isWellFormed()).toBe(true);
    const [a, b] = [new AbortController(), new AbortController()];
    const any = AbortSignal.any([a.signal, b.signal]);
    b.abort(new Error("why"));
    expect((any.reason as Error).message).toBe("why");
  } finally {
    for (const [on, name, d] of kept) if (d) Object.defineProperty(on, name, d);
    Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, iterates);
  }
});
