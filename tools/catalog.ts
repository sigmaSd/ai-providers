// Writes src/catalog.json from models.dev (src/models-dev.ts). Run with `npm run catalog`; the file is kept in the
// repository, so a build needs no network. The weekly job runs it too (.github/workflows/update.yml).

import { writeFileSync } from "node:fs";
import { fromModelsDev, MODELS_DEV } from "../src/models-dev.ts";

const response = await fetch(MODELS_DEV);
if (!response.ok) throw new Error(`models.dev answered ${response.status}`);
const catalog = fromModelsDev(await response.json());
const text = JSON.stringify(catalog);
writeFileSync(new URL("../src/catalog.json", import.meta.url), text + "\n");
console.log(
  `${catalog.providers.length} providers, ${catalog.providers.reduce((n, p) => n + p.models.length, 0)} models, ${text.length} bytes`,
);
