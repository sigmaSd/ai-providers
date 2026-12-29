// Where keys would go, what changed between two lists: `node tools/addresses.ts before.json after.json`. The list is one
// line of 1.7 MB, where nobody would see an address change: the weekly pull request says so in words
// (.github/workflows/update.yml).

import { readFileSync } from "node:fs";
import type { Catalog, CatalogProvider } from "../src/catalog.ts";

const [before, after] = process.argv
  .slice(2)
  .map(
    (path) => new Map((JSON.parse(readFileSync(path, "utf8")) as Catalog).providers.map((p) => [p.id, p])),
  );

/** Everything of a provider that decides where a key goes, one line each. */
const places = (p: CatalogProvider | undefined) =>
  new Set(
    p?.models.map(
      (m) => `${m.npm ?? p.npm} ${m.api ?? p.api ?? "(its own address)"}, asks for ${p.env.join(", ")}`,
    ),
  );

const lines: string[] = [];
for (const id of [...new Set([...before!.keys(), ...after!.keys()])].sort()) {
  const [old, now] = [places(before!.get(id)), places(after!.get(id))];
  for (const p of now) if (!old.has(p)) lines.push(`- \`${id}\`: new: ${p}`);
  for (const p of old) if (!now.has(p)) lines.push(`- \`${id}\`: gone: ${p}`);
}
console.log(
  lines.length > 0
    ? `Addresses that changed, to look at before merging:\n\n${lines.join("\n")}`
    : "No address changed: only models, prices and names.",
);
