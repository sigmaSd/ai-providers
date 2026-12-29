// Every provider of the catalog, through each API its models are on: the request goes to its address with the key,
// and the answer comes back whole.

import { expect, test } from "vite-plus/test";
import { createProviders } from "../src/index.ts";
import { catalog, settingsFor, whole } from "./_catalog.ts";
import { wire } from "./_wire.ts";

const answer = { text: ["Hel", "lo"], calls: [{ id: "t1", name: "weather", args: { city: "Paris" } }] };

test("providers: each answers through every API its models are on", async () => {
  const failures: string[] = [];
  let routes = 0;
  const infos = new Map(
    createProviders({ catalog })
      .providers()
      .map((p) => [p.id, p]),
  );
  for (const provider of catalog.providers) {
    const info = infos.get(provider.id);
    if (!info) continue;
    // one model of each kind: the API and the address may differ within a provider
    const kinds = new Map(provider.models.map((m) => [`${m.npm ?? ""} ${m.api ?? ""}`, m]));
    for (const model of kinds.values()) {
      const { fetch, seen } = wire(answer);
      const ai = createProviders({ catalog, fetch });
      if (!(await ai.models(provider.id)).some((m) => m.id === model.id)) continue;
      routes++;
      const where = `${provider.id} ${model.id} (${model.npm ?? provider.npm})`;
      try {
        const got = await whole(
          ai.chat(provider.id, settingsFor(info), {
            model: model.id,
            messages: [{ role: "user", content: "Hi" }],
          }),
        );
        const { url, headers } = seen[0]!;
        const sent = [...headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n") + url.search;
        if (
          got.text !== "Hello" ||
          got.calls[0]?.function.arguments !== '{"city":"Paris"}' ||
          got.finish !== "tool_calls"
        )
          failures.push(`${where}: got ${JSON.stringify(got)}`);
        else if (!sent.includes("KEY")) failures.push(`${where}: no key sent to ${url}`);
        else if (url.protocol !== "https:" && !/localhost|127\.0\.0\.1/.test(url.hostname))
          failures.push(`${where}: ${url}`);
        else if (/undefined|\$\{|\/\//.test(url.pathname)) failures.push(`${where}: ${url}`);
      } catch (e) {
        failures.push(`${where}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  console.log(`${infos.size} of ${catalog.providers.length} providers, ${routes} routes`);
  console.log(
    "left out: " +
      catalog.providers
        .filter((p) => !infos.has(p.id))
        .map((p) => p.id)
        .join(", "),
  );
  expect(failures).toEqual([]);
}, 60_000);
