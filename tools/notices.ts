// A build plugin: writes dist/webview.LICENSES.txt, the license and copyright of every package whose code is in
// webview.js, as those licenses ask of a copy. Fails when a package has none to give, so none is left out unseen.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface Bundle {
  [file: string]: { type: string; moduleIds?: string[] };
}
interface Context {
  emitFile(file: { type: "asset"; fileName: string; source: string }): string;
}

/** opencode's packages come without the text of their license: it's in its repository. */
const OPENCODE = readFileSync(new URL("./opencode.LICENSE.txt", import.meta.url), "utf8").trim();

/** The folder of the package [file] is in, and its package.json. */
function packageOf(file: string): { dir: string; name: string; version: string; license: string } | null {
  for (let dir = dirname(file); dir.includes("node_modules"); dir = dirname(dir)) {
    const path = join(dir, "package.json");
    if (!existsSync(path)) continue;
    const p = JSON.parse(readFileSync(path, "utf8")) as { name?: string; version?: string; license?: string };
    // (some keep a bare package.json inside, only to say which kind of module follows)
    if (p.name && p.version) return { dir, name: p.name, version: p.version, license: p.license ?? "" };
  }
  return null;
}

export function notices() {
  return {
    name: "notices",
    generateBundle(this: Context, _options: unknown, bundle: Bundle) {
      const texts = new Map<string, string>();
      for (const id of Object.values(bundle).flatMap((f) => f.moduleIds ?? [])) {
        const p = packageOf(id.replace(/^\0/, "").replace(/\?.*$/, ""));
        if (!p || texts.has(`${p.name} ${p.version}`)) continue;
        const files = readdirSync(p.dir).filter((f) => /^(licen[cs]e|notice|copying)/i.test(f));
        const said = files.map((f) => readFileSync(join(p.dir, f), "utf8").trim());
        if (said.length === 0 && p.name.startsWith("@opencode/")) said.push(OPENCODE);
        if (said.length === 0) throw new Error(`${p.name} ${p.version} comes without its license's text`);
        texts.set(
          `${p.name} ${p.version}`,
          [`${p.name} ${p.version} (${p.license || "see below"})`, ...said].join("\n\n"),
        );
      }
      const all = [...texts].sort(([a], [b]) => a.localeCompare(b, "en")).map(([, text]) => text);
      this.emitFile({
        type: "asset",
        fileName: "webview.LICENSES.txt",
        source: ["webview.js holds code of these packages.", ...all].join(`\n\n${"-".repeat(80)}\n\n`) + "\n",
      });
    },
  };
}
