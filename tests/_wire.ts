// Fake providers, one per API the library speaks: each answers a request in its API's own streaming format, with the
// same scripted answer, so a test says what was asked and checks what comes out. The formats follow the providers'
// documentation; nothing here goes to the network.

import { crc32 } from "node:zlib";

export interface Answer {
  thinking?: string;
  /** Pieces, as they stream. */
  text?: string[];
  calls?: { id: string; name: string; args: object }[];
}

export interface Seen {
  url: URL;
  headers: Headers;
  body: any;
}

export type Api = "chat-completions" | "responses" | "messages" | "gemini" | "cohere" | "converse";

export function apiOf(url: URL): Api {
  if (url.pathname.endsWith("/converse-stream")) return "converse";
  if (url.pathname.includes(":streamGenerateContent")) return "gemini";
  if (url.pathname.endsWith("/messages")) return "messages";
  if (url.pathname.endsWith("/responses")) return "responses";
  if (url.pathname.endsWith("/chat/completions")) return "chat-completions";
  if (url.pathname.endsWith("/v2/chat")) return "cohere";
  throw new Error(`No API known at ${url}`);
}

type Frame = [event: string | null, data: unknown];

const WIRE: Record<Exclude<Api, "converse">, (a: Answer) => Frame[]> = {
  "chat-completions": (a) => {
    const chunk = (delta: object, finish: string | null = null): Frame => [
      null,
      {
        id: "c1",
        object: "chat.completion.chunk",
        created: 1,
        model: "m",
        choices: [{ index: 0, delta, finish_reason: finish }],
      },
    ];
    return [
      chunk({ role: "assistant", content: "" }),
      ...(a.thinking ? [chunk({ reasoning_content: a.thinking })] : []),
      ...(a.text ?? []).map((t) => chunk({ content: t })),
      ...(a.calls ?? []).flatMap((c, index) => {
        const json = JSON.stringify(c.args);
        return [
          chunk({
            tool_calls: [
              { index, id: c.id, type: "function", function: { name: c.name, arguments: json.slice(0, 4) } },
            ],
          }),
          chunk({ tool_calls: [{ index, function: { arguments: json.slice(4) } }] }),
        ];
      }),
      chunk({}, a.calls ? "tool_calls" : "stop"),
      [
        null,
        {
          id: "c1",
          object: "chat.completion.chunk",
          created: 1,
          model: "m",
          choices: [],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 5,
            total_tokens: 17,
            prompt_tokens_details: { cached_tokens: 4 },
          },
        },
      ],
    ];
  },
  responses: (a) => {
    const items: object[] = [];
    const frames: Frame[] = [
      ["response.created", { type: "response.created", response: { id: "r1", status: "in_progress" } }],
    ];
    const add = (item: object, between: (index: number) => Frame[]) => {
      const output_index = items.length;
      items.push(item);
      frames.push([
        "response.output_item.added",
        {
          type: "response.output_item.added",
          output_index,
          item: {
            ...item,
            ...("arguments" in item && { arguments: "" }),
            ...("content" in item && { content: [] }),
            ...("summary" in item && { summary: [] }),
          },
        },
      ]);
      frames.push(...between(output_index));
      frames.push(["response.output_item.done", { type: "response.output_item.done", output_index, item }]);
    };
    const frame = (type: string, rest: object): Frame => [type, { type, ...rest }];
    if (a.thinking) {
      const text = a.thinking;
      add(
        {
          id: "rs1",
          type: "reasoning",
          summary: [{ type: "summary_text", text }],
          encrypted_content: "ENCRYPTED",
        },
        (output_index) => [
          frame("response.reasoning_summary_part.added", {
            item_id: "rs1",
            output_index,
            summary_index: 0,
            part: { type: "summary_text", text: "" },
          }),
          frame("response.reasoning_summary_text.delta", {
            item_id: "rs1",
            output_index,
            summary_index: 0,
            delta: text,
          }),
          frame("response.reasoning_summary_text.done", {
            item_id: "rs1",
            output_index,
            summary_index: 0,
            text,
          }),
          frame("response.reasoning_summary_part.done", {
            item_id: "rs1",
            output_index,
            summary_index: 0,
            part: { type: "summary_text", text },
          }),
        ],
      );
    }
    if (a.text) {
      const text = a.text.join("");
      add(
        {
          id: "m1",
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text, annotations: [] }],
        },
        (output_index) => [
          frame("response.content_part.added", {
            item_id: "m1",
            output_index,
            content_index: 0,
            part: { type: "output_text", text: "", annotations: [] },
          }),
          ...a.text!.map((delta) =>
            frame("response.output_text.delta", { item_id: "m1", output_index, content_index: 0, delta }),
          ),
          frame("response.output_text.done", { item_id: "m1", output_index, content_index: 0, text }),
        ],
      );
    }
    for (const c of a.calls ?? []) {
      const args = JSON.stringify(c.args);
      add(
        {
          id: `fc_${c.id}`,
          type: "function_call",
          call_id: c.id,
          name: c.name,
          arguments: args,
          status: "completed",
        },
        (output_index) => [
          frame("response.function_call_arguments.delta", {
            item_id: `fc_${c.id}`,
            output_index,
            delta: args,
          }),
          frame("response.function_call_arguments.done", {
            item_id: `fc_${c.id}`,
            output_index,
            arguments: args,
          }),
        ],
      );
    }
    const usage = {
      input_tokens: 12,
      input_tokens_details: { cached_tokens: 4 },
      output_tokens: 5,
      output_tokens_details: { reasoning_tokens: 2 },
      total_tokens: 17,
    };
    frames.push([
      "response.completed",
      { type: "response.completed", response: { id: "r1", status: "completed", output: items, usage } },
    ]);
    return frames;
  },
  messages: (a) => {
    let index = 0;
    const block = (start: object, deltas: object[]): Frame[] => {
      const i = index++;
      return [
        ["content_block_start", { type: "content_block_start", index: i, content_block: start }],
        ...deltas.map((delta): Frame => [
          "content_block_delta",
          { type: "content_block_delta", index: i, delta },
        ]),
        ["content_block_stop", { type: "content_block_stop", index: i }],
      ];
    };
    return [
      [
        "message_start",
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            model: "m",
            content: [],
            usage: { input_tokens: 8, cache_read_input_tokens: 4, output_tokens: 1 },
          },
        },
      ],
      ...(a.thinking
        ? block({ type: "thinking", thinking: "", signature: "" }, [
            { type: "thinking_delta", thinking: a.thinking },
            { type: "signature_delta", signature: "SIGNED" },
          ])
        : []),
      ...(a.text
        ? block(
            { type: "text", text: "" },
            a.text.map((text) => ({ type: "text_delta", text })),
          )
        : []),
      ...(a.calls ?? []).flatMap((c) =>
        block({ type: "tool_use", id: c.id, name: c.name, input: {} }, [
          { type: "input_json_delta", partial_json: JSON.stringify(c.args) },
        ]),
      ),
      [
        "message_delta",
        {
          type: "message_delta",
          delta: { stop_reason: a.calls ? "tool_use" : "end_turn" },
          usage: { output_tokens: 5 },
        },
      ],
      ["message_stop", { type: "message_stop" }],
    ];
  },
  gemini: (a) => {
    const parts = [
      ...(a.thinking ? [{ text: a.thinking, thought: true }] : []),
      ...(a.text ?? []).map((text) => ({ text })),
      ...(a.calls ?? []).map((c, i) => ({
        functionCall: { id: c.id, name: c.name, args: c.args },
        ...(i === 0 && { thoughtSignature: "THOUGHT" }),
      })),
    ];
    return parts.map((part, i): Frame => [
      null,
      {
        candidates: [
          {
            index: 0,
            content: { role: "model", parts: [part] },
            ...(i === parts.length - 1 && { finishReason: "STOP" }),
          },
        ],
        usageMetadata: {
          promptTokenCount: 12,
          cachedContentTokenCount: 4,
          candidatesTokenCount: 5,
          totalTokenCount: 17,
        },
      },
    ]);
  },
  cohere: (a) => {
    let index = 0;
    const f = (type: string, rest: object = {}): Frame => [type, { type, ...rest }];
    const content = (kind: "text" | "thinking", pieces: string[]): Frame[] => {
      const i = index++;
      return [
        f("content-start", { index: i, delta: { message: { content: { type: kind, [kind]: "" } } } }),
        ...pieces.map((p) =>
          f("content-delta", { index: i, delta: { message: { content: { [kind]: p } } } }),
        ),
        f("content-end", { index: i }),
      ];
    };
    return [
      f("message-start", { id: "m", delta: { message: { role: "assistant", content: [] } } }),
      ...(a.thinking ? content("thinking", [a.thinking]) : []),
      ...(a.text ? content("text", a.text) : []),
      ...(a.calls ?? []).flatMap((c, i) => [
        f("tool-call-start", {
          index: i,
          delta: {
            message: {
              tool_calls: { id: c.id, type: "function", function: { name: c.name, arguments: "" } },
            },
          },
        }),
        f("tool-call-delta", {
          index: i,
          delta: { message: { tool_calls: { function: { arguments: JSON.stringify(c.args) } } } },
        }),
        f("tool-call-end", { index: i }),
      ]),
      f("message-end", {
        delta: {
          finish_reason: a.calls ? "TOOL_CALL" : "COMPLETE",
          usage: { tokens: { input_tokens: 12, output_tokens: 5 } },
        },
      }),
    ];
  },
};

/** One frame of AWS's binary event stream: lengths, headers, JSON, checksums. */
function eventStream(type: string, data: object): Buffer {
  const headers = Buffer.concat(
    Object.entries({
      ":event-type": type,
      ":content-type": "application/json",
      ":message-type": "event",
    }).map(([k, v]) => {
      const size = Buffer.alloc(2);
      size.writeUInt16BE(v.length);
      return Buffer.concat([Buffer.from([k.length]), Buffer.from(k), Buffer.from([7]), size, Buffer.from(v)]);
    }),
  );
  const payload = Buffer.from(JSON.stringify(data));
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0);
    return b;
  };
  const lengths = Buffer.concat([u32(16 + headers.length + payload.length), u32(headers.length)]);
  const body = Buffer.concat([lengths, u32(crc32(lengths)), headers, payload]);
  return Buffer.concat([body, u32(crc32(body))]);
}

function converse(a: Answer): Buffer {
  let index = 0;
  const block = (start: object | null, deltas: object[]) => {
    const contentBlockIndex = index++;
    return [
      ...(start ? [eventStream("contentBlockStart", { contentBlockIndex, start })] : []),
      ...deltas.map((delta) => eventStream("contentBlockDelta", { contentBlockIndex, delta })),
      eventStream("contentBlockStop", { contentBlockIndex }),
    ];
  };
  return Buffer.concat([
    eventStream("messageStart", { role: "assistant" }),
    ...(a.thinking
      ? block(null, [
          { reasoningContent: { text: a.thinking } },
          { reasoningContent: { signature: "SIGNED" } },
        ])
      : []),
    ...(a.text
      ? block(
          null,
          a.text.map((text) => ({ text })),
        )
      : []),
    ...(a.calls ?? []).flatMap((c) =>
      block({ toolUse: { toolUseId: c.id, name: c.name } }, [{ toolUse: { input: JSON.stringify(c.args) } }]),
    ),
    eventStream("messageStop", { stopReason: a.calls ? "tool_use" : "end_turn" }),
    eventStream("metadata", {
      usage: { inputTokens: 8, cacheReadInputTokens: 4, outputTokens: 5, totalTokens: 17 },
    }),
  ]);
}

/** A Response streaming [answer] the way [api] does, cut into small pieces as a network would. */
export function respond(api: Api, answer: Answer): Response {
  const bytes =
    api === "converse"
      ? converse(answer)
      : Buffer.from(
          WIRE[api](answer)
            .map(([event, data]) => `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`)
            .join("") + (api === "chat-completions" ? "data: [DONE]\n\n" : ""),
        );
  const pieces = Array.from(
    { length: Math.ceil(bytes.length / 50) },
    (_, i) => new Uint8Array(bytes.subarray(i * 50, i * 50 + 50)),
  );
  const stream = new ReadableStream({
    pull(c) {
      const next = pieces.shift();
      if (next) c.enqueue(next);
      else c.close();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": api === "converse" ? "application/vnd.amazon.eventstream" : "text/event-stream",
    },
  });
}

/** A fetch answering with [answers] in turn (the last one again after that), and what it was sent. */
export function wire(...answers: Answer[]): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      seen.push({ url, headers: request.headers, body: JSON.parse(await request.text()) });
      return respond(apiOf(url), answers[Math.min(seen.length, answers.length) - 1]!);
    },
  };
}
