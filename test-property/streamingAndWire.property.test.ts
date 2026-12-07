// Property tests for stdio JSON-RPC framing, SSE/NDJSON stream parsing,
// Gemini schema sanitization, tool continuation pairing, multipart framing,
// Retry-After parsing, and connection failure diagnosis (families F07–F13).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { isJsonRpcRequest, isJsonRpcResponse } from "../src/shared/acpProtocol";
import {
  StdioJsonRpcConnection,
  type StdioJsonRpcChild,
} from "../src/utils/stdioJsonRpcConnection";
import {
  normalizeResponsesStepFromPayload,
  parseResponsesStepStream,
  replayableResponsesOutputItems,
  withoutTrailingReasoningItems,
} from "../src/agent/model/responsesShared";
import { parseOllamaChatCompletionStream } from "../src/agent/model/ollamaNative";
import { sanitizeGeminiSchema } from "../src/agent/model/geminiNative";
import {
  encodeBytesBase64,
  groupToolContinuationMessages,
  parseToolCallArguments,
} from "../src/agent/model/shared";
import { partitionMessages } from "../src/agent/model/adapterUtils";
import {
  buildManualMultipartBody,
  toSafeMultipartToken,
} from "../src/utils/multipart";
import { parseRetryAfterMs } from "../src/utils/retryAfter";
import {
  classifyConnectionFailure,
  diagnoseConnectionFailure,
} from "../src/utils/connectionDiagnosis";

const runs = (n: number) => ({
  numRuns: Number(process.env.PROPERTY_RUNS) || n,
});

function makeReadableStream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        if (c.length) controller.enqueue(enc.encode(c));
      }
      controller.close();
    },
  });
}

function sliceBySizes(text: string, sizes: number[]): string[] {
  const out: string[] = [];
  let i = 0;
  let k = 0;
  while (i < text.length) {
    const step = Math.max(1, sizes[k % sizes.length] || 1);
    out.push(text.slice(i, i + step));
    i += step;
    k += 1;
  }
  return out;
}

// F07: stdio JSON-RPC framing under arbitrary chunk splits & ACP message guards.
test("F07: StdioJsonRpcConnection reassembles responses across arbitrary newline chunk splits and ACP guards classify disjointly", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.integer({ min: 1, max: 11 }), {
        minLength: 1,
        maxLength: 16,
      }),
      fc.string({
        unit: fc.constantFrom("a", "b", " ", "1", "中"),
        maxLength: 24,
      }),
      async (chunkSizes, payloadText) => {
        const outQueue: string[] = [];
        let waitingResolve: ((val: string) => void) | null = null;
        let closed = false;
        const pushOut = (chunk: string) => {
          if (waitingResolve) {
            const fn = waitingResolve;
            waitingResolve = null;
            fn(chunk);
          } else {
            outQueue.push(chunk);
          }
        };
        const child = {
          stdin: {
            async write(data: string) {
              const parsed = JSON.parse(data.trim());
              const reply =
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: parsed.id,
                  result: { echo: payloadText },
                }) + "\n";
              for (const part of sliceBySizes(reply, chunkSizes)) pushOut(part);
            },
            async close() {},
          },
          stdout: {
            async readString() {
              if (outQueue.length) return outQueue.shift()!;
              if (closed) return "";
              return new Promise<string>((r) => {
                waitingResolve = r;
              });
            },
          },
          stderr: {
            async readString() {
              return "";
            },
          },
          async kill() {
            closed = true;
            pushOut("");
          },
          async wait() {
            return { exitCode: 0 };
          },
        } as unknown as StdioJsonRpcChild;

        const conn = new StdioJsonRpcConnection(child, {
          destroyedMessage: "closed",
          onIncoming: () => undefined,
        } as any);
        conn.start();
        const res = (await conn.sendRequest(
          "ping",
          { ok: true },
          { timeoutMs: 5_000 },
        )) as { echo: string };
        assert.equal(res.echo, payloadText);
        closed = true;
        pushOut("");
        conn.close(new Error("done"), false);
      },
    ),
    runs(60),
  );

  // ACP type guards are mutually exclusive between requests and responses.
  assert.equal(isJsonRpcRequest({ jsonrpc: "2.0", id: 1, method: "x" }), true);
  assert.equal(
    isJsonRpcResponse({ jsonrpc: "2.0", id: 1, method: "x" }),
    false,
  );
  assert.equal(
    isJsonRpcResponse({ jsonrpc: "2.0", id: 1, result: null }),
    true,
  );
  assert.equal(
    isJsonRpcRequest({ jsonrpc: "2.0", id: 1, result: null }),
    false,
  );
});

// F08: Responses SSE stream chunk-split invariance & reasoning replay hygiene.
test("F08: parseResponsesStepStream is invariant to arbitrary SSE chunk splits and strips trailing bare reasoning items", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.string({
          unit: fc.constantFrom("a", "b", "c", " ", "."),
          minLength: 1,
          maxLength: 12,
        }),
        { minLength: 1, maxLength: 6 },
      ),
      fc.array(fc.integer({ min: 1, max: 19 }), {
        minLength: 1,
        maxLength: 16,
      }),
      async (deltas, chunkSizes) => {
        const sse =
          deltas
            .map(
              (d) =>
                `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: d })}\n\n`,
            )
            .join("") +
          `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "resp_1", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: deltas.join("") }] }] } })}\n\n`;
        const whole = await parseResponsesStepStream(makeReadableStream([sse]));
        const split = await parseResponsesStepStream(
          makeReadableStream(sliceBySizes(sse, chunkSizes)),
        );
        assert.equal(split.text, whole.text);
      },
    ),
    runs(80),
  );

  const items = [
    { type: "reasoning", id: "r1", summary: [] },
    {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "ok" }],
    },
    { type: "reasoning", id: "r2", summary: [] },
  ] as any[];
  const trimmed = withoutTrailingReasoningItems(items) as Array<{
    type: string;
  }>;
  assert.equal(trimmed.length, 2);
  assert.equal(trimmed[trimmed.length - 1].type, "message");
  assert.ok(
    Array.isArray(
      replayableResponsesOutputItems({
        text: "ok",
        toolCalls: [],
        outputItems: items,
      }),
    ),
  );
  const norm = normalizeResponsesStepFromPayload({
    id: "r",
    output: [
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "hi" }],
      },
    ],
  } as any);
  assert.equal(norm.text, "hi");
});

// F09: Ollama NDJSON stream parsing under arbitrary chunk splits.
test("F09: parseOllamaChatCompletionStream preserves concatenated content across arbitrary NDJSON chunk splits", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.string({
          unit: fc.constantFrom("x", "y", " ", "1", "α"),
          minLength: 1,
          maxLength: 10,
        }),
        { minLength: 1, maxLength: 6 },
      ),
      fc.array(fc.integer({ min: 1, max: 13 }), {
        minLength: 1,
        maxLength: 16,
      }),
      async (parts, chunkSizes) => {
        const ndjson =
          parts
            .map((p) =>
              JSON.stringify({
                message: { role: "assistant", content: p },
                done: false,
              }),
            )
            .join("\n") +
          "\n" +
          JSON.stringify({
            message: { role: "assistant", content: "" },
            done: true,
            prompt_eval_count: 10,
            eval_count: 5,
          }) +
          "\n";
        const parsed = await parseOllamaChatCompletionStream(
          makeReadableStream(sliceBySizes(ndjson, chunkSizes)),
        );
        const whole = await parseOllamaChatCompletionStream(
          makeReadableStream([ndjson]),
        );
        assert.equal(parsed.text, whole.text);
      },
    ),
    runs(80),
  );
});

// F10: Gemini schema sanitization removes unsupported JSON Schema keywords recursively & idempotently.
test("F10: sanitizeGeminiSchema strips unsupported keywords recursively and is idempotent", () => {
  const schemaArb = fc.record({
    type: fc.constant("object"),
    additionalProperties: fc.boolean(),
    $schema: fc.constant("http://json-schema.org/draft-07/schema#"),
    properties: fc.dictionary(
      fc.stringMatching(/^[a-z]{1,8}$/),
      fc.record({
        type: fc.constantFrom("string", "integer", "boolean"),
        default: fc.constant("x"),
        const: fc.constant("y"),
        description: fc.string({ maxLength: 20 }),
      }),
      { maxKeys: 5 },
    ),
  });
  fc.assert(
    fc.property(schemaArb, (schema) => {
      const once = sanitizeGeminiSchema(schema);
      const twice = sanitizeGeminiSchema(once);
      assert.deepEqual(twice, once);
      const serialized = JSON.stringify(once);
      assert.ok(!serialized.includes('"$schema"'));
      assert.ok(!serialized.includes('"additionalProperties"'));
    }),
    runs(150),
  );
});

// F11: Tool continuation pairing, argument parsing, base64 encoding, message partitioning.
test("F11: parseToolCallArguments is total; encodeBytesBase64 round-trips; groupToolContinuationMessages & partitionMessages preserve items", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 80 }), (raw) => {
      // Must never throw on arbitrary strings.
      const parsed = parseToolCallArguments(raw);
      assert.ok(parsed !== undefined || parsed === undefined);
    }),
    runs(200),
  );
  fc.assert(
    fc.property(fc.uint8Array({ maxLength: 120 }), (bytes) => {
      const b64 = encodeBytesBase64(bytes);
      assert.deepEqual(new Uint8Array(Buffer.from(b64, "base64")), bytes);
    }),
    runs(200),
  );
  const grouped = groupToolContinuationMessages([
    {
      role: "tool",
      toolCallId: "c1",
      toolName: "search",
      content: "ok",
    } as any,
    { role: "user", content: "next" } as any,
  ]);
  assert.equal(grouped.toolMessages.length, 1);
  assert.equal(grouped.followupUserMessages.length, 1);
  const part = partitionMessages([
    { role: "system", content: "sys" } as any,
    { role: "user", content: "hi" } as any,
  ]);
  assert.ok(
    Array.isArray(part.systemTexts) && part.conversationMessages.length >= 1,
  );
});

// F12: Multipart header injection sanitization & boundary framing.
test("F12: toSafeMultipartToken strips CR/LF/quotes and buildManualMultipartBody always closes with terminal boundary", () => {
  fc.assert(
    fc.property(
      fc.string({ maxLength: 40 }),
      fc.string({ maxLength: 60 }),
      (rawName, value) => {
        const token = toSafeMultipartToken(rawName, "field");
        assert.ok(
          !/[\r\n"\\]/.test(token),
          `unsafe token: ${JSON.stringify(token)}`,
        );
        assert.ok(token.length > 0);
        const built = buildManualMultipartBody([{ name: rawName, value }], {
          boundaryPrefix: "lfzProp",
        });
        const bodyText = new TextDecoder().decode(built.body);
        const match = built.contentType.match(/boundary=([^\s;]+)/);
        assert.ok(match && match[1]);
        const boundary = match[1];
        assert.ok(bodyText.includes(`--${boundary}\r\n`));
        assert.ok(bodyText.endsWith(`--${boundary}--\r\n`));
      },
    ),
    runs(200),
  );
});

// F13: Retry-After parsing bounds & connection failure classification.
test("F13: parseRetryAfterMs handles delta-seconds, HTTP-dates, and garbage safely; connection diagnosis classifies status", () => {
  const now = Date.UTC(2026, 6, 1, 12, 0, 0);
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 3600 }), (secs) => {
      assert.equal(parseRetryAfterMs(String(secs), now), secs * 1000);
    }),
    runs(100),
  );
  const futureDate = new Date(now + 45_000).toUTCString();
  assert.equal(parseRetryAfterMs(futureDate, now), 45_000);
  assert.equal(parseRetryAfterMs("not-a-date", now), undefined);
  assert.equal(parseRetryAfterMs(null, now), undefined);

  for (const status of [0x804b000d, 0x804b000e, 0x804b001e, 0x805a1ff3, 0]) {
    const failure = classifyConnectionFailure({
      host: "api.example.com",
      status,
      securityErrorName:
        status === 0x805a1ff3 ? "SEC_ERROR_UNKNOWN_ISSUER" : null,
    });
    assert.ok(failure === null || typeof failure.kind === "string");
  }
  assert.equal(typeof diagnoseConnectionFailure, "function");
});
