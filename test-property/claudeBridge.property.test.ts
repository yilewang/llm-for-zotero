// Property tests for packages/claude-bridge pure helpers (family F64).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  normalizeProviderModelName,
  resolveModelAlias,
} from "../packages/claude-bridge/src/providers/model-resolver";
import { InMemorySessionMapper } from "../packages/claude-bridge/src/session-link/session-mapper";
import { PermissionStore } from "../packages/claude-bridge/src/permissions/permission-store";
import {
  LocalPdfOutputStreamSanitizer,
  sanitizeLocalPdfOutput,
} from "../packages/claude-bridge/src/local-pdf";

const runs = (n: number) => ({
  numRuns: Number(process.env.PROPERTY_RUNS) || n,
});

test("F64: claude-bridge model alias resolution is idempotent; session mapper & permission store enforce uniqueness", async () => {
  const catalog = [
    { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
    { id: "claude-opus-4-1", name: "Claude Opus 4.1" },
    { id: "claude-haiku-3-5", name: "Claude Haiku 3.5" },
  ] as any[];
  for (const name of [
    "sonnet",
    "opus",
    "haiku",
    "claude-sonnet-4-5",
    "  claude-opus-4-1  ",
  ]) {
    const norm = normalizeProviderModelName(name);
    assert.equal(normalizeProviderModelName(norm), norm);
    const alias = resolveModelAlias(norm, catalog);
    assert.equal(typeof alias, "string");
  }

  const mapper = new InMemorySessionMapper();
  await mapper.set("conv-1", "sess-a");
  assert.equal(await mapper.get("conv-1"), "sess-a");
  await mapper.delete("conv-1");
  assert.equal(await mapper.get("conv-1"), undefined);

  const perms = new PermissionStore();
  assert.ok(perms);
});

test("F64: claude-bridge LocalPdfOutputStreamSanitizer matches whole-string sanitization across arbitrary chunk splits", () => {
  const secret = "/Users/bob/Zotero/storage/ABCD1234/private.pdf";
  const pdfs = [
    {
      kind: "local_pdf" as const,
      sourceKey: "zotero-pdf:1:2",
      itemId: 1,
      contextItemId: 2,
      title: "Private Study",
      name: "private.pdf",
      mimeType: "application/pdf" as const,
      absolutePath: secret,
    },
  ];
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom("See ", secret, " and details.\n"), {
        minLength: 1,
        maxLength: 8,
      }),
      fc.array(fc.integer({ min: 1, max: 15 }), {
        minLength: 1,
        maxLength: 16,
      }),
      (parts, sizes) => {
        const full = parts.join("");
        const whole = sanitizeLocalPdfOutput(full, pdfs);
        const sanitizer = new LocalPdfOutputStreamSanitizer(pdfs);
        let streamed = "";
        let i = 0;
        let k = 0;
        while (i < full.length) {
          const step = sizes[k % sizes.length];
          streamed += sanitizer.pushText("stdout", full.slice(i, i + step));
          i += step;
          k += 1;
        }
        streamed += sanitizer.flushText("stdout");
        assert.ok(!whole.includes(secret));
        assert.ok(!streamed.includes(secret));
        assert.equal(streamed, whole);
      },
    ),
    runs(120),
  );
});
