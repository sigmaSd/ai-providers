# ai-providers

AI providers through one chat format, for any app. Pick a provider, list its models, chat: the request and the
answer are the usual Chat Completions ones, whichever API the provider speaks. It runs in Node, in a browser page and in
an Android WebView, on [opencode's AI library](https://github.com/anomalyco/opencode/tree/dev/packages/ai) and the
[models.dev](https://models.dev) list.

- More than 300 providers, each with the settings it needs (usually one key), and which models are free. Each kind of
  API is tested against a stand-in; real answers were tried with Kilo only, so please say when one misbehaves
- Streaming, tools, pictures, thinking, usage, stopping, and errors an app can act on
- Kilo's free models with no key
- The list of models refreshes itself when asked; a key only ever goes to an address that came with the library, never
  after a redirect, and never into an error
- `webview.js`: everything in one script behind a message channel, the app doing the networking

```ts
import { createProviders } from "@sigmasd/ai-providers";
import catalog from "@sigmasd/ai-providers/catalog.json" with { type: "json" };

const ai = createProviders({ catalog });
ai.providers(); // who there is, and what each needs
const answer = ai.chat("kilo", {}, { model: "kilo-auto/free", messages: [{ role: "user", content: "Hello" }] });
for await (const chunk of answer) console.log(chunk.choices[0]?.delta.content ?? "");
```

Good to know, as in the usual format: a tool call's arguments are what the model wrote, so parse them, and run the call
only when `finish_reason` is `tool_calls`. Send `provider_state` back with the answer it came with (it is ignored once the
text, the model or the provider changed). System messages after the first ones reach most providers as marked user text.

## Get it

```bash
npm install @sigmasd/ai-providers
```

For a page or a WebView without a build step, take `dist/webview.js` out of the package (or off a
[release](https://github.com/sigmaSd/ai-providers/releases)): [src/bridge.ts](src/bridge.ts) says how to talk to it.

## Build

```bash
vp install
vp test
vp pack
```

`npm run catalog` takes the providers and models from models.dev again. A weekly job tries opencode's newest version, and
opens a pull request, or an issue when something breaks.

## License

MIT. opencode's library and the models.dev list are MIT too; `webview.LICENSES.txt` has the licenses of the code inside
`webview.js`.
