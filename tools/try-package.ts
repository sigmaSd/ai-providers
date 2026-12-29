// The package as npm would give it, used as an app would: `node tools/try-package.ts package.tgz`. Unpacked in an empty
// project (with the dependencies this one has), each entry is imported, a chat goes through it, its types are checked,
// and webview.js is run as a page would. Nothing goes to the network.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const tgz = process.argv[2];
if (!tgz) throw new Error("Which package?");
const root = resolve(import.meta.dirname, "..");
// (not under node_modules, where Node runs no TypeScript)
const app = mkdtempSync(join(root, "dist/try-package-"));
const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, { cwd: app, stdio: "inherit", timeout: 60_000 });

try {
  const modules = join(app, "node_modules");
  const own = join(modules, "@sigmasd/ai-providers");
  mkdirSync(own, { recursive: true });
  run("tar", "-xzf", resolve(tgz), "--strip-components=1", "-C", own);
  for (const name of ["@opencode", "@types", "typescript"])
    symlinkSync(join(root, "node_modules", name), join(modules, name));
  for (const file of ["LICENSE", "README.md", "src/catalog.LICENSE.txt", "dist/webview.LICENSES.txt"])
    if (!existsSync(join(own, file))) throw new Error(`${file} isn't in the package`);
  if (readdirSync(own).includes("tests")) throw new Error("the tests are in the package");

  writeFileSync(join(app, "package.json"), '{ "type": "module" }');
  writeFileSync(
    join(app, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "nodenext",
        target: "esnext",
        lib: ["esnext", "dom", "dom.iterable"],
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: ["node"],
      },
      files: ["app.ts"],
    }),
  );
  writeFileSync(
    join(app, "app.ts"),
    `import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import { createProviders } from "@sigmasd/ai-providers";
import { type Port, serve } from "@sigmasd/ai-providers/bridge";
import catalog from "@sigmasd/ai-providers/catalog.json" with { type: "json" };

const stream = 'data: {"id":"c","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":"stop"}]}\\n\\n';
const body = { model: "kilo-auto/free", messages: [{ role: "user" as const, content: "Hi" }] };

const ai = createProviders({
  catalog,
  fetch: async () => new Response(stream, { headers: { "content-type": "text/event-stream" } }),
});
let text = "";
for await (const chunk of ai.chat("kilo", {}, body)) text += chunk.choices[0]?.delta.content ?? "";
if (text !== "Hello") throw new Error("the library answered " + text);

/** A chat over a channel, the app's side played here. */
const over = (port: Port & { close?(): void }) =>
  new Promise<string>((done, fail) => {
    let said = "";
    port.onmessage = ({ data }) => {
      const m = JSON.parse(String(data));
      const say = (more: object) => port.postMessage(JSON.stringify({ id: m.id, ...more }));
      if (m.t === "fetch") {
        say({ t: "head", status: 200, headers: [["content-type", "text/event-stream"]] });
        say({ t: "data", data: btoa(stream) });
        say({ t: "end" });
      } else if (m.t === "chunk") said += m.value.choices[0].delta.content ?? "";
      else if (m.t === "error") fail(new Error(m.error.message));
      else if (m.t === "done") {
        port.close?.();
        done(said);
      }
    };
    port.postMessage(JSON.stringify({ t: "call", id: "1", method: "chat", args: ["kilo", {}, body] }));
  });

const direct = new MessageChannel();
serve(direct.port2 as Port, catalog);
if ((await over(direct.port1 as Port)) !== "Hello") throw new Error("the bridge didn't answer");

// the page: Chrome 110 had none of these
for (const [on, name] of [[URL, "parse"], [AbortSignal, "any"], [String.prototype, "isWellFormed"]] as const)
  Reflect.deleteProperty(on, name);
let hear: ((event: { ports: MessagePort[] }) => void) | undefined;
Object.assign(globalThis, { addEventListener: (_: string, f: typeof hear) => void (hear = f) });
const script = createRequire(import.meta.url).resolve("@sigmasd/ai-providers/webview.js");
vm.runInThisContext(readFileSync(script, "utf8"));
const page = new MessageChannel();
hear!({ ports: [page.port2] });
page.port1.postMessage(JSON.stringify(catalog));
if ((await over(page.port1 as Port)) !== "Hello") throw new Error("webview.js didn't answer");
console.log("The package works: the library, its bridge and webview.js");
process.exit(0);
`,
  );
  run(process.execPath, join(root, "node_modules/typescript/bin/tsc"), "-p", app);
  run(process.execPath, "app.ts");
} finally {
  rmSync(app, { recursive: true, force: true });
}
