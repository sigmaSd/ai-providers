// The toolchain, through Vite+ (`vp`):
//   vp check   format (Oxfmt), lint (Oxlint) and type-check (TypeScript 7) — at commit (.vite-hooks/pre-commit)
//   vp lint    lint and type-check, no formatting: while editing
//   vp test    the tests (Vitest), tests/*.test.ts
//   vp pack    dist/: index.mjs and bridge.mjs with their types, and webview.js, everything in one script

import { defineConfig } from "vite-plus";
import { notices } from "./tools/notices.ts";

const stub = new URL("./src/stub.ts", import.meta.url).pathname;

export default defineConfig({
  fmt: { printWidth: 110, ignorePatterns: ["dist/**", "src/catalog.json", "pnpm-lock.yaml", "*.md"] },
  lint: {
    ignorePatterns: ["dist/**"],
    options: { typeAware: true, typeCheck: true },
    overrides: [{ files: ["tests/**"], rules: { "typescript/require-array-sort-compare": "off" } }],
  },
  staged: { "*": "vp check --fix" },
  test: { root: new URL(".", import.meta.url).pathname, include: ["tests/*.test.ts"] },
  pack: [
    // what Node and bundlers import, with its types (Node doesn't strip types inside node_modules)
    {
      entry: { index: "src/index.ts", bridge: "src/bridge.ts" },
      outDir: "dist",
      format: "esm",
      platform: "node",
      target: "node24",
      clean: ["dist/*.mjs", "dist/*.d.mts"],
      dts: true,
    },
    // the same in one script, for a page or an Android WebView
    {
      entry: { webview: "src/webview.ts" },
      outDir: "dist",
      format: "iife",
      platform: "browser",
      target: "chrome110",
      minify: true,
      clean: ["dist/webview.*"],
      plugins: [notices()],
      dts: false,
      outputOptions: { entryFileNames: "[name].js" },
      // what the library only reaches for in Node: files, and logins kept on a computer (AWS profiles, gcloud)
      alias: {
        "node:buffer": "buffer/",
        "node:fs": stub,
        "node:fs/promises": stub,
        "node:os": stub,
        "node:path": stub,
        "google-auth-library": stub,
        "@aws-sdk/credential-providers": stub,
      },
      define: { "import.meta": "{}" },
      deps: { alwaysBundle: [/.*/], onlyBundle: false },
    },
  ],
});
