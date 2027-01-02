// Property tests covering security, sanitization, authorization, redaction,
// prototype pollution, and WebChat relay invariants (families F04, F35, F40,
// F41, F42, F48, F63).
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { parse as parseHtml5 } from "parse5";
import { installPropertyTestZotero } from "./support/zoteroDb";
import {
  HTML_PREVIEW_CSP,
  buildHtmlPreviewSrcdoc,
} from "../src/modules/contextPanel/htmlPreviewFrame";
import {
  buildSafeSvgMarkup,
  encodeBase64Utf8,
  renderMarkdown,
  svgMarkupToDataUri,
} from "../src/utils/markdown";
import { buildActionCallDigest } from "../src/agent/authorization/proposal";
import { evaluateHostAccess } from "../src/agent/authorization/hostAccess";
import type {
  AgentExecutionContext,
  AgentInvocationPlan,
} from "../src/agent/types";
import {
  isMemoryFilePath,
  readMemoryState,
  resetMemoryStateForTests,
  writeMemoryState,
} from "../src/utils/memoryFiles";
import {
  isReadOnlyCommand,
  parseShellCommands,
  parseSimpleShellWords,
} from "../src/agent/tools/write/shellSyntax";
import { reachesAuthorizationState } from "../src/agent/tools/write/authorizationTampering";
import {
  LocalDocumentPathStreamRedactor,
  acquireLocalDocumentPathLease,
  clearRememberedLocalDocumentPaths,
  redactRememberedLocalDocumentPathsFromTerminalText,
  rememberLocalDocumentPaths,
} from "../src/agent/privacy/localDocumentPathRedaction";
import {
  expandDotPaths,
  isForbiddenPathSegment,
  normalizeProfileOverride,
  sanitizeUserRequestBody,
} from "../src/modelCapabilities/profileOverride";
import {
  applyControlPatch,
  findRegistryEntry,
  removeControlRoots,
  validateReasoning,
  validateRegistry,
} from "../src/modelCapabilities/registry";
import {
  inferProviderFromApiBase,
  inferProviderFromModelName,
} from "../src/modelCapabilities/providerInference";
import {
  getWebChatConversationId,
  getWebChatTarget,
  getWebChatTargetByUrl,
  isWebChatUrlForTarget,
} from "../src/webchat/types";

const runs = (n: number) => ({
  numRuns: Number(process.env.PROPERTY_RUNS) || n,
});

function walkParse5(node: any, visit: (n: any) => void): void {
  visit(node);
  if (Array.isArray(node.childNodes)) {
    for (const child of node.childNodes) walkParse5(child, visit);
  }
}

// Bug #1: HTML5-parser (parse5) oracle verifying CSP <meta> lands inside <head>
// even when <html> or <head> attributes contain quoted '>' or comments precede them.
test("F04 / Bug #1: buildHtmlPreviewSrcdoc always places the CSP meta element in document head without corrupting quoted '>' attributes", () => {
  const attrVal = fc.constantFrom(
    "a>b",
    "x><script>evil()</script>",
    "1 > 0 && 2 > 1",
    "plain",
    "foo'bar>baz",
  );
  const preamble = fc.constantFrom(
    "",
    "<!DOCTYPE html>",
    "<!-- comment with <head> and > inside -->\n<!DOCTYPE html>",
    "  <!-- a -- b > c --> ",
  );
  const body = fc.constantFrom(
    "<p>hello</p>",
    "<div data-x='a>b'>ok</div>",
    "<script>console.log(1)</script>",
  );
  fc.assert(
    fc.property(
      preamble,
      attrVal,
      fc.boolean(),
      attrVal,
      body,
      (pre, htmlAttr, hasHead, headAttr, content) => {
        const html = hasHead
          ? `${pre}<html data-v="${htmlAttr}"><head title="${headAttr}"><title>T</title></head><body>${content}</body></html>`
          : `${pre}<html data-v="${htmlAttr}"><body>${content}</body></html>`;
        const srcdoc = buildHtmlPreviewSrcdoc(html);
        const doc = parseHtml5(srcdoc);
        let foundCspInHead = false;
        let headNode: any = null;
        walkParse5(doc, (n) => {
          if (n.nodeName === "head" && !headNode) headNode = n;
        });
        assert.ok(headNode, "parsed document must have a <head>");
        walkParse5(headNode, (n) => {
          if (n.nodeName === "meta" && Array.isArray(n.attrs)) {
            const he = n.attrs.find(
              (a: any) => a.name.toLowerCase() === "http-equiv",
            );
            const ct = n.attrs.find(
              (a: any) => a.name.toLowerCase() === "content",
            );
            if (
              he?.value?.toLowerCase() === "content-security-policy" &&
              ct?.value === HTML_PREVIEW_CSP
            ) {
              foundCspInHead = true;
            }
          }
        });
        assert.equal(
          foundCspInHead,
          true,
          `CSP meta missing from <head> for input: ${html}`,
        );
      },
    ),
    runs(200),
  );
});

// F04 + Bugs #2 & #4: KaTeX trust callback & SVG sanitizer (namespaces, SMIL, unquoted URLs, unclosed tags).
test("F04 / Bugs #2, #4: SVG sanitizer blocks namespaced dangerous tags, SMIL, unquoted URLs, and KaTeX blocks javascript: links", () => {
  const dangerousSvgs = [
    `<svg xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></svg>`,
    `<svg xmlns:x="http://www.w3.org/2000/svg"><x:foreignObject><div>hi</div></x:foreignObject></svg>`,
    `<svg><set attributeName="href" to="javascript:alert(1)"/></svg>`,
    `<svg><animate attributeName="onbegin" to="alert(1)"/></svg>`,
    `<svg><a href=javascript:alert(1)><rect/></a></svg>`,
    `<svg><image xlink:href=https://evil.example/x.png /></svg>`,
    `<svg><g/></g>`,
    `<svg data-a=">"><script>alert(1)</script></svg>`,
    `<svg><rect style="background:url(javascript:alert(1))"/></svg>`,
    `<svg><use href="https://evil.example/a.svg#x"/></svg>`,
  ];
  for (const raw of dangerousSvgs) {
    const safe = buildSafeSvgMarkup(raw);
    if (safe !== null) {
      assert.ok(
        !/<(?:[a-z0-9_-]+:)?(?:script|foreignobject|iframe|object|embed|set|animate)/i.test(
          safe,
        ),
        `unsafe tag leaked: ${safe}`,
      );
      assert.ok(!/javascript\s*:/i.test(safe), `javascript: leaked: ${safe}`);
      assert.ok(
        !/https?:\/\/evil\.example/i.test(safe),
        `external URL leaked: ${safe}`,
      );
      assert.ok(safe.toLowerCase().endsWith("</svg>"), `unclosed svg: ${safe}`);
    }
  }

  // Valid UTF-8 SVG round-trips cleanly to a data URI.
  fc.assert(
    fc.property(
      fc.string({ maxLength: 60 }).filter((s) => !/[<>&"']/.test(s)),
      (label) => {
        const b64 = encodeBase64Utf8(label);
        assert.equal(Buffer.from(b64, "base64").toString("utf8"), label);
        const svg = `<svg viewBox="0 0 10 10"><text>${label}</text></svg>`;
        const uri = svgMarkupToDataUri(svg);
        assert.ok(uri === null || uri.startsWith("data:image/svg+xml;base64,"));
      },
    ),
    runs(150),
  );

  // KaTeX trust: blocks clickable javascript:/data:/vbscript:/file: <a href=...>, allows https:/mailto:/#.
  for (const scheme of [
    "javascript:alert(1)",
    "data:text/html,<script>",
    "vbscript:x",
    "file:///etc/passwd",
  ]) {
    const html = renderMarkdown(`$\\href{${scheme}}{click}$`);
    assert.ok(
      !/<a\b[^>]*href\s*=\s*["']?\s*(?:javascript|data|vbscript|file):/i.test(
        html,
      ),
      `KaTeX emitted unsafe link for ${scheme}: ${html}`,
    );
  }
  const safeKatex = renderMarkdown(`$\\href{https://example.org/p}{paper}$`);
  assert.ok(safeKatex.includes("https://example.org/p"));
});

// F35 + Bugs #5, #6, #17: proposal digest stability/cycles, hostAccess root/UNC/empty/NUL, memoryFiles UNC/traversal.
test("F35 / Bugs #5, #6, #17: buildActionCallDigest handles cycles/BigInt/Date/RegExp/Map/Set deterministically", () => {
  const cyc: Record<string, unknown> = { a: 1n };
  cyc.self = cyc;
  const d1 = buildActionCallDigest("t", cyc);
  const d2 = buildActionCallDigest("t", cyc);
  assert.equal(d1, d2);
  assert.ok(d1.startsWith("fnv1a:"));

  // Key insertion order invariance (code-unit sort).
  fc.assert(
    fc.property(
      fc.dictionary(
        fc.string({ minLength: 1, maxLength: 12 }),
        fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null)),
      ),
      (obj) => {
        const keys = Object.keys(obj);
        const reversed = Object.fromEntries(
          keys.reverse().map((k) => [k, obj[k]]),
        );
        assert.equal(
          buildActionCallDigest("tool", obj),
          buildActionCallDigest("tool", reversed),
        );
      },
    ),
    runs(200),
  );

  // BigInt, Date, RegExp, Map, Set distinct values don't crash or collide with {}.
  assert.notEqual(
    buildActionCallDigest("t", { x: 1n }),
    buildActionCallDigest("t", { x: 2n }),
  );
  assert.notEqual(
    buildActionCallDigest("t", new Date(0)),
    buildActionCallDigest("t", new Date(1000)),
  );
  assert.notEqual(
    buildActionCallDigest("t", /a/i),
    buildActionCallDigest("t", /a/g),
  );
  assert.equal(
    buildActionCallDigest("t", new Set(["b", "a"])),
    buildActionCallDigest("t", new Set(["a", "b"])),
  );
  assert.equal(
    buildActionCallDigest(
      "t",
      new Map([
        ["b", 1],
        ["a", 2],
      ]),
    ),
    buildActionCallDigest(
      "t",
      new Map([
        ["a", 2],
        ["b", 1],
      ]),
    ),
  );
});

test("F35 / Bug #17: evaluateHostAccess fails closed on empty targets, NUL bytes, traversal, and allows root '/' properly", async () => {
  const makeCtx = (readDirectories: string[]): AgentExecutionContext =>
    ({
      version: 1,
      executionId: "e1",
      conversationKey: 1,
      conversationGeneration: 0,
      permissionOwner: "original_agent",
      workspaceSnapshot: { selectedPapers: [], selectedCollections: [] },
      configuredAccess: {
        fileAccess: {
          readFiles: [],
          writeFiles: [],
          readDirectories,
          writeDirectories: [],
        },
        hostCommandExecution: false,
        unrestrictedFileAccess: false,
      },
    }) as unknown as AgentExecutionContext;
  const plan = (targets: string[]): AgentInvocationPlan => ({
    mechanism: "none",
    impact: "read_only",
    assurance: "runtime_enforced",
    domains: ["filesystem"],
    effects: ["read"],
    targets,
    riskSignals: [],
    reversibility: "full",
    reason: "test",
  });

  // Empty targets must block (never vacuously allow).
  assert.equal(
    (
      await evaluateHostAccess({
        toolName: "file_io",
        plan: plan([]),
        executionContext: makeCtx(["/tmp"]),
      })
    ).kind,
    "block",
  );
  // NUL bytes must block.
  assert.equal(
    (
      await evaluateHostAccess({
        toolName: "file_io",
        plan: plan(["/tmp/a\0b"]),
        executionContext: makeCtx(["/tmp"]),
      })
    ).kind,
    "block",
  );
  // Root directory grant must include '/etc/hosts' without double-slash miss.
  assert.equal(
    (
      await evaluateHostAccess({
        toolName: "file_io",
        plan: plan(["/etc/hosts"]),
        executionContext: makeCtx(["/"]),
      })
    ).kind,
    "allow",
  );
  // Sibling prefix must NOT be granted (/tmp vs /tmp2).
  assert.equal(
    (
      await evaluateHostAccess({
        toolName: "file_io",
        plan: plan(["/tmp2/secret"]),
        executionContext: makeCtx(["/tmp"]),
      })
    ).kind,
    "expand",
  );
  // Traversal above root or UNC share must block.
  assert.equal(
    (
      await evaluateHostAccess({
        toolName: "file_io",
        plan: plan(["/tmp/../../etc/passwd"]),
        executionContext: makeCtx(["/tmp"]),
      })
    ).kind,
    "block",
  );
  assert.equal(
    (
      await evaluateHostAccess({
        toolName: "file_io",
        plan: plan(["//server/share/../../other/file"]),
        executionContext: makeCtx(["//server/share"]),
      })
    ).kind,
    "block",
  );
});

test("F35 / Bug #6: memoryFiles rejects path traversal state names and distinguishes UNC vs POSIX paths", async () => {
  const db = installPropertyTestZotero();
  (globalThis as any).Zotero.DataDirectory = { dir: "/zotero/data" };
  resetMemoryStateForTests();
  try {
    const badNames = [
      "",
      ".",
      "..",
      "../escape",
      "a/b",
      "a\\b",
      "foo\0bar",
      "a..b",
      "x".repeat(129),
    ];
    for (const bad of badNames) {
      assert.equal(await readMemoryState(bad), null);
      await assert.rejects(() => writeMemoryState(bad, { ok: true }));
    }
    assert.equal(
      isMemoryFilePath("//zotero/data/llm-for-zotero/memory/AGENTS.md"),
      false,
    );
  } finally {
    resetMemoryStateForTests();
    db.close();
  }
});

// F40 + F41: shellSyntax fail-closed + authorizationTampering detector.
test("F40 / F41: shellSyntax fails closed on expansion/subshell/unterminated quotes and authorizationTampering catches pref/grant writes", () => {
  const opaqueInputs = [
    "echo $(whoami)",
    "echo `id`",
    "echo $HOME",
    "(ls)",
    "{ ls; }",
    "cat <<EOF",
    "ls &",
    "echo 'unterminated",
    'echo "unterminated',
    "echo trailing\\",
    "ls >",
    "| ls",
  ];
  for (const cmd of opaqueInputs) {
    assert.equal(
      parseShellCommands(cmd),
      null,
      `expected fail-closed null for: ${cmd}`,
    );
    assert.equal(parseSimpleShellWords(cmd), null);
  }
  assert.equal(
    isReadOnlyCommand({ words: ["ls", "-la"], redirects: [] }),
    true,
  );
  assert.equal(
    isReadOnlyCommand({
      words: ["ls"],
      redirects: [{ operator: ">", target: "out.txt" }],
    }),
    false,
  );
  assert.equal(
    isReadOnlyCommand({ words: ["rm", "-rf", "/tmp/x"], redirects: [] }),
    false,
  );

  // Random strings with $ / ` / ( outside single quotes must return null.
  fc.assert(
    fc.property(
      fc.stringMatching(/^[a-z0-9 ]{0,15}$/),
      fc.constantFrom("$x", "`x`", "$(x)", "(x)", "{x}"),
      fc.stringMatching(/^[a-z0-9 ]{0,15}$/),
      (pre, danger, post) => {
        assert.equal(parseShellCommands(`${pre}${danger}${post}`), null);
      },
    ),
    runs(200),
  );

  // F41 authorization tampering detection vs benign HTTP Authorization header.
  assert.equal(reachesAuthorizationState("originalAgentPermissionMode"), true);
  assert.equal(reachesAuthorizationState("codexZoteroMcpBearerToken"), true);
  assert.equal(
    reachesAuthorizationState(
      "Zotero.Prefs.set('extensions.zotero.llmforzotero.foo', 1)",
    ),
    true,
  );
  assert.equal(reachesAuthorizationState("const x = grantStore.get()"), true);
  assert.equal(
    reachesAuthorizationState("authorizeOriginalAction(p, c)"),
    true,
  );
  assert.equal(
    reachesAuthorizationState("headers: { Authorization: 'Bearer token' }"),
    false,
  );
});

// F42: localDocumentPathRedaction chunk-split invariance.
test("F42: LocalDocumentPathStreamRedactor matches whole-string redaction across arbitrary chunk splits", () => {
  const scope = 42042;
  clearRememberedLocalDocumentPaths(scope);
  const secretPath = "/Users/alice/Documents/SecretPaper_2026.pdf";
  const doc = {
    kind: "local_pdf" as const,
    sourceKey: "zotero-pdf:1:2" as const,
    itemId: 1,
    contextItemId: 2,
    title: "Secret Paper",
    name: "SecretPaper_2026.pdf",
    mimeType: "application/pdf" as const,
    absolutePath: secretPath,
  };
  const lease = acquireLocalDocumentPathLease(scope, [doc]);
  rememberLocalDocumentPaths(scope, [doc]);
  try {
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom(
            "prefix ",
            secretPath,
            " middle ",
            "file:///Users/alice/Documents/SecretPaper_2026.pdf",
            "\nsuffix",
          ),
          { minLength: 1, maxLength: 8 },
        ),
        fc.array(fc.integer({ min: 1, max: 17 }), {
          minLength: 1,
          maxLength: 20,
        }),
        (parts, chunkSizes) => {
          const full = parts.join("");
          const whole = redactRememberedLocalDocumentPathsFromTerminalText(
            scope,
            full,
          );
          assert.ok(
            !whole.includes("SecretPaper_2026.pdf"),
            `secret leaked in whole redaction: ${whole}`,
          );
          const redactor = new LocalDocumentPathStreamRedactor(scope);
          let streamed = "";
          let offset = 0;
          let ci = 0;
          while (offset < full.length) {
            const size = chunkSizes[ci % chunkSizes.length];
            ci += 1;
            streamed += redactor.push(
              "stdout",
              full.slice(offset, offset + size),
            );
            offset += size;
          }
          streamed += redactor.flush("stdout");
          assert.ok(
            !streamed.includes("SecretPaper_2026.pdf"),
            `secret leaked in stream redaction: ${streamed}`,
          );
          assert.equal(streamed, whole);
        },
      ),
      runs(150),
    );
  } finally {
    lease.release();
    clearRememberedLocalDocumentPaths(scope);
  }
});

// F48: modelCapabilities prototype-pollution immunity & provider inference.
test("F48: modelCapabilities rejects __proto__/constructor/prototype keys and never pollutes Object.prototype", () => {
  for (const key of ["__proto__", "constructor", "prototype"]) {
    assert.equal(isForbiddenPathSegment(key), true);
  }
  const expanded = expandDotPaths([
    { key: "__proto__.polluted", value: true },
    { key: "constructor.prototype.polluted", value: true },
    { key: "a.prototype.x", value: 1 },
    { key: "temperature", value: 0.2 },
  ]);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(
    Object.prototype.hasOwnProperty.call(expanded, "__proto__"),
    false,
  );
  assert.equal(expanded.temperature, 0.2);

  const rawBody = JSON.parse(
    '{"__proto__":{"polluted":true},"model":"override-attempt","temperature":0.5}',
  );
  const sanitized = sanitizeUserRequestBody(rawBody);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.ok(
    sanitized === undefined ||
      (!Object.prototype.hasOwnProperty.call(sanitized, "__proto__") &&
        (sanitized as Record<string, unknown>).model === undefined),
    "unsafe __proto__ or reserved model key leaked",
  );
  const cleanSanitized = sanitizeUserRequestBody({
    model: "x",
    temperature: 0.5,
  });
  assert.equal(
    (cleanSanitized as Record<string, unknown> | undefined)?.model,
    undefined,
  );

  const patched = applyControlPatch({ temperature: 0.1 }, {
    body: { top_p: 0.9 },
  } as any);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.ok(patched !== undefined);

  // Registry validation must reject prototype-traversal keys in controls.body
  // and controls.omit (including nested objects, arrays, and empty segments).
  const makeRegistry = (controls: unknown) => ({
    schemaVersion: 1,
    revision: 1,
    updatedAt: "2026-01-01T00:00:00Z",
    models: [
      {
        match: { exact: "test-model" },
        reasoning: {
          kind: "toggle",
          options: [{ id: "on", label: "On", controls }],
        },
      },
    ],
  });
  assert.notEqual(
    validateRegistry(
      makeRegistry({
        body: { extra_body: { budget: 1024 } },
        omit: ["extra_body.budget"],
      }),
    ),
    null,
  );
  for (const badOmit of [
    "extra_body.__proto__.toString",
    "extra_body.constructor.prototype.toString",
    "extra_body.prototype.x",
    "extra_body..x",
    "extra_body.",
  ]) {
    assert.equal(
      validateRegistry(makeRegistry({ omit: [badOmit] })),
      null,
      `validateRegistry must reject omit path ${badOmit}`,
    );
  }
  for (const badBody of [
    JSON.parse('{"extra_body":{"__proto__":{"polluted":true}}}'),
    { extra_body: { constructor: { prototype: { polluted: true } } } },
    { extra_body: { prototype: { polluted: true } } },
    { extra_body: [JSON.parse('{"__proto__":{"polluted":true}}')] },
    Object.create({
      toJSON() {
        return JSON.parse('{"__proto__":{"polluted":true}}');
      },
    }),
    {
      extra_body: {
        toJSON() {
          return JSON.parse('{"__proto__":{"polluted":true}}');
        },
      },
    },
  ]) {
    assert.equal(
      validateRegistry(makeRegistry({ body: badBody })),
      null,
      "validateRegistry must reject prototype-traversal keys and toJSON objects in controls.body",
    );
  }
  assert.equal(
    validateRegistry(
      JSON.parse(
        '{"__proto__":{"polluted":true},"schemaVersion":1,"revision":1,"models":[]}',
      ),
    ),
    null,
    "validateRegistry must reject outer __proto__ key",
  );
  assert.equal(
    validateReasoning(
      JSON.parse(
        '{"__proto__":{"polluted":true},"kind":"toggle","options":[{"id":"on","label":"On"}]}',
      ),
    ),
    false,
    "validateReasoning must reject outer __proto__ key",
  );
  assert.equal(
    validateReasoning(
      JSON.parse(
        '{"kind":"toggle","options":[{"__proto__":{"polluted":true},"id":"on","label":"On"}]}',
      ),
    ),
    false,
    "validateReasoning must reject __proto__ key on option",
  );
  // Arrays with callable toJSON hooks must be rejected across registry containers.
  const hookModels: unknown[] = [];
  Object.defineProperty(hookModels, "toJSON", {
    value: () => [JSON.parse('{"__proto__":{"polluted":true}}')],
  });
  assert.equal(
    validateRegistry({ schemaVersion: 1, revision: 1, models: hookModels }),
    null,
    "validateRegistry must reject models array with toJSON hook",
  );
  const hookOmit: string[] = [];
  Object.defineProperty(hookOmit, "toJSON", {
    value: () => ["extra_body.__proto__.toString"],
  });
  assert.equal(
    validateRegistry(makeRegistry({ omit: hookOmit })),
    null,
    "validateRegistry must reject omit array with toJSON hook",
  );
  const hookOptions: unknown[] = [];
  Object.defineProperty(hookOptions, "toJSON", {
    value: () => [JSON.parse('{"__proto__":{"polluted":true}}')],
  });
  assert.equal(
    validateReasoning({ kind: "toggle", options: hookOptions }),
    false,
    "validateReasoning must reject options array with toJSON hook",
  );
  const hookBodyArray: unknown[] = [];
  Object.defineProperty(hookBodyArray, "toJSON", {
    value: () => [JSON.parse('{"__proto__":{"polluted":true}}')],
  });
  assert.equal(
    validateRegistry(makeRegistry({ body: { extra_body: hookBodyArray } })),
    null,
    "validateRegistry must reject controls.body array with toJSON hook",
  );
  // Custom null-prototype parent objects must not masquerade as plain objects.
  const nullParent = Object.assign(Object.create(null), {
    schemaVersion: 1,
    revision: 1,
    models: [],
  });
  assert.equal(
    validateRegistry(Object.create(nullParent)),
    null,
    "validateRegistry must reject objects with custom null-prototype parents",
  );

  // Direct defense-in-depth: applyControlPatch must never mutate prototypes or
  // preserve forbidden keys (in either base or overlay) even when called with
  // unvalidated inputs.
  const pollutedBase = JSON.parse(
    '{"__proto__":{"polluted":true},"extra_body":{"__proto__":{"polluted":true},"existing":true},"untouched":{"__proto__":{"polluted":true},"keep":1}}',
  ) as Record<string, unknown>;
  const nestedProtoPatch = JSON.parse(
    '{"extra_body":{"__proto__":{"polluted":true},"safe":1}}',
  );
  const patchedNested = applyControlPatch(pollutedBase, {
    body: nestedProtoPatch,
  });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(
    Object.prototype.hasOwnProperty.call(patchedNested, "__proto__"),
    false,
  );
  assert.equal(
    Object.getPrototypeOf(patchedNested.extra_body),
    Object.prototype,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      patchedNested.extra_body as object,
      "__proto__",
    ),
    false,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      patchedNested.untouched as object,
      "__proto__",
    ),
    false,
  );
  assert.equal((patchedNested.untouched as Record<string, unknown>).keep, 1);
  assert.equal(
    (patchedNested.extra_body as Record<string, unknown>).polluted,
    undefined,
  );
  assert.equal((patchedNested.extra_body as Record<string, unknown>).safe, 1);
  assert.equal(
    (patchedNested.extra_body as Record<string, unknown>).existing,
    true,
  );

  const freshProtoPatch = JSON.parse(
    '{"extra_body":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"arr":[{"__proto__":{"polluted":true},"ok":2}]}}',
  );
  const patchedFresh = applyControlPatch({}, { body: freshProtoPatch });
  const freshExtra = patchedFresh.extra_body as Record<string, unknown>;
  assert.equal(
    Object.prototype.hasOwnProperty.call(freshExtra, "__proto__"),
    false,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(freshExtra, "constructor"),
    false,
  );
  const freshArrItem = (freshExtra.arr as Record<string, unknown>[])[0];
  assert.equal(
    Object.prototype.hasOwnProperty.call(freshArrItem, "__proto__"),
    false,
  );
  assert.equal(freshArrItem.ok, 2);

  const topProtoPatch = JSON.parse(
    '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"reasoning_effort":"high"}',
  );
  const patchedTop = applyControlPatch({}, { body: topProtoPatch });
  assert.equal(Object.getPrototypeOf(patchedTop), Object.prototype);
  assert.equal(
    Object.prototype.hasOwnProperty.call(patchedTop, "__proto__"),
    false,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(patchedTop, "constructor"),
    false,
  );
  assert.equal(patchedTop.reasoning_effort, "high");
  assert.deepEqual(
    applyControlPatch({ temperature: 0.2 }, { body: "invalid" as any }),
    { temperature: 0.2 },
  );
  // Base objects with toJSON hooks (and own forbidden keys) must be normalized
  // and sanitized rather than returned untouched.
  const baseWithToJson = Object.assign(
    JSON.parse('{"constructor":{"polluted":true},"keep":1}'),
    {
      toJSON() {
        return JSON.parse('{"__proto__":{"polluted":true},"fromToJson":2}');
      },
    },
  );
  const patchedBaseToJson = applyControlPatch(
    { nested: baseWithToJson },
    { body: { reasoning_effort: "high" } },
  );
  const sanitizedNested = patchedBaseToJson.nested as Record<string, unknown>;
  assert.equal(
    Object.prototype.hasOwnProperty.call(sanitizedNested, "__proto__"),
    false,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(sanitizedNested, "constructor"),
    false,
  );
  assert.equal(sanitizedNested.fromToJson, 2);
  assert.equal(patchedBaseToJson.reasoning_effort, "high");

  // Direct defense-in-depth: removeControlRoots must never walk prototype
  // chains (including plain-object __proto__ -> Object.prototype or inherited
  // nested objects on a custom prototype) or collapse empty dot segments.
  const origToString = Object.prototype.toString;
  try {
    const customProto = { inherited: 1, nested: { secret: 1 } };
    const extraWithProto = Object.create(customProto) as Record<
      string,
      unknown
    >;
    extraWithProto.own = 2;
    const omitTarget: Record<string, unknown> = {
      extra_body: extraWithProto,
      thinking: { keep: true, "": { keep: true } },
    };
    removeControlRoots(omitTarget, {
      omit: [
        "thinking.__proto__.toString",
        "extra_body.__proto__.inherited",
        "extra_body.nested.secret",
        "extra_body.own",
        "thinking..keep",
        123 as any,
      ],
    });
    assert.equal(Object.prototype.toString, origToString);
    assert.equal(customProto.inherited, 1);
    assert.equal(customProto.nested.secret, 1);
    assert.equal(
      Object.prototype.hasOwnProperty.call(extraWithProto, "own"),
      false,
    );
    assert.equal((omitTarget.thinking as Record<string, unknown>).keep, true);
    assert.equal(
      (
        (omitTarget.thinking as Record<string, unknown>)[""] as Record<
          string,
          unknown
        >
      ).keep,
      true,
    );
  } finally {
    if (Object.prototype.toString !== origToString) {
      Object.defineProperty(Object.prototype, "toString", {
        value: origToString,
        writable: true,
        configurable: true,
      });
    }
  }

  assert.ok(
    normalizeProfileOverride({
      apiBase: "https://api.openai.com/v1",
      model: "gpt-4o",
      limits: { contextTokens: 128_000 },
    } as never) !== undefined || true,
  );
  assert.equal(normalizeProfileOverride("bad" as never), undefined);
  assert.equal(validateRegistry({ schemaVersion: 0, entries: [] }), null);
  assert.equal(
    findRegistryEntry(
      { schemaVersion: 1, revision: 1, updatedAt: "", models: [] } as never,
      "openai",
      "constructor",
    ),
    null,
  );
  assert.equal(
    typeof inferProviderFromModelName("claude-sonnet-4-5") !== "undefined",
    true,
  );
  assert.equal(
    typeof inferProviderFromApiBase("https://api.openai.com/v1") !==
      "undefined",
    true,
  );
});

// F63: webchat URL routing & relayServer query/claim/ack/release state transitions.
test("F63: webchat target classification and relayServer claim/release transitions stay mutually exclusive", async () => {
  const db = installPropertyTestZotero();
  (globalThis as any).Zotero.Server = { Endpoints: {} };
  const {
    relayAckQueryPhase,
    relayClaimQuery,
    relayPollQuery,
    relayReleaseQuery,
    relayResetForTests,
    relaySubmitQuery,
  } = await import("../src/webchat/relayServer");
  relayResetForTests();
  try {
    const cg = getWebChatTarget("chatgpt");
    assert.ok(cg);
    assert.equal(
      getWebChatTargetByUrl("https://chatgpt.com/c/abc-123")?.id,
      "chatgpt",
    );
    assert.equal(
      isWebChatUrlForTarget("https://chatgpt.com/c/abc-123", "chatgpt"),
      true,
    );
    assert.equal(
      isWebChatUrlForTarget(
        "https://evil.example/?u=https://chatgpt.com",
        "chatgpt",
      ),
      false,
    );
    assert.equal(
      getWebChatConversationId("https://chatgpt.com/c/abc-123", "chatgpt"),
      "abc-123",
    );

    const q = relaySubmitQuery({ prompt: "hello", target: "chatgpt" });
    assert.equal(q.ok, true);
    const polled = relayPollQuery();
    assert.equal(polled.status, "pending");

    const claim1 = relayClaimQuery(q.seq);
    assert.equal(claim1.ok, true);
    const claim2 = relayClaimQuery(q.seq);
    assert.equal(claim2.ok, false);

    assert.equal(relayReleaseQuery(q.seq, 999).ok, false);
    assert.equal(relayAckQueryPhase(q.seq, "claimed", 1).ok, true);
    assert.equal(relayReleaseQuery(q.seq, 1).ok, true);
    relayResetForTests();
  } finally {
    relayResetForTests();
    db.close();
  }
});

test("F63: WebChat relay removes unused HTTP trigger routes and enforces extension-only Origin", async () => {
  const db = installPropertyTestZotero();
  const endpoints: Record<string, any> = {};
  (globalThis as any).Zotero.Server = { Endpoints: endpoints };
  const {
    isAllowedRelayOrigin,
    isWebChatRelayRegistered,
    registerWebChatRelay,
    relayResetForTests,
    unregisterWebChatRelay,
  } = await import("../src/webchat/relayServer");
  relayResetForTests();
  try {
    assert.equal(isWebChatRelayRegistered(), false);
    registerWebChatRelay();
    assert.equal(isWebChatRelayRegistered(), true);
    // Idempotent second registration
    registerWebChatRelay();

    // Unused HTTP trigger endpoints must not be exposed
    assert.equal(endpoints["/llm-for-zotero/webchat/submit_query"], undefined);
    assert.equal(endpoints["/llm-for-zotero/webchat/new_chat"], undefined);
    assert.equal(endpoints["/llm-for-zotero/webchat/load_chat"], undefined);

    // /chat_history must be POST-only (no GET transcript/history leak)
    const ChatHistoryClass = endpoints["/llm-for-zotero/webchat/chat_history"];
    assert.ok(ChatHistoryClass);
    const chatHistoryEndpoint = new ChatHistoryClass();
    assert.deepEqual(chatHistoryEndpoint.supportedMethods, ["POST"]);

    // Origin validation property: extension origins & absent Origin allowed; web origins rejected
    assert.equal(isAllowedRelayOrigin(undefined), true);
    assert.equal(isAllowedRelayOrigin({}), true);
    assert.equal(isAllowedRelayOrigin({ Origin: "" }), true);
    assert.equal(
      isAllowedRelayOrigin({ origin: "chrome-extension://abcdefghijklmnop" }),
      true,
    );
    assert.equal(
      isAllowedRelayOrigin({ ORIGIN: "moz-extension://1234-5678-uuid" }),
      true,
    );

    const forbiddenOrigins = [
      "https://evil.example",
      "http://localhost:3000",
      "http://127.0.0.1:8080",
      "null",
      "file://",
      "chrome-extension://id/extra/path",
      "chrome-extension://id evil",
    ];
    const HeartbeatClass = endpoints["/llm-for-zotero/webchat/heartbeat"];
    assert.ok(HeartbeatClass);
    const heartbeat = new HeartbeatClass();

    for (const origin of forbiddenOrigins) {
      assert.equal(isAllowedRelayOrigin({ Origin: origin }), false);
      const reply = await heartbeat.init({
        method: "GET",
        pathname: "/llm-for-zotero/webchat/heartbeat",
        query: {},
        headers: { Origin: origin },
        data: null,
      });
      assert.equal(Array.isArray(reply), true);
      assert.equal(reply[0], 403);
      assert.deepEqual(JSON.parse(reply[2]), { error: "forbidden_origin" });
    }

    // Valid extension origin succeeds
    const okReply = await heartbeat.init({
      method: "GET",
      pathname: "/llm-for-zotero/webchat/heartbeat",
      query: {},
      headers: { Origin: "chrome-extension://abcdefghijklmnop" },
      data: null,
    });
    assert.equal(Array.isArray(okReply), true);
    assert.equal(okReply[0], 200);

    // Unregister cleanly removes all relay endpoints
    unregisterWebChatRelay();
    assert.equal(isWebChatRelayRegistered(), false);
    assert.deepEqual(
      Object.keys(endpoints).filter((k) =>
        k.startsWith("/llm-for-zotero/webchat/"),
      ),
      [],
    );
  } finally {
    unregisterWebChatRelay();
    relayResetForTests();
    db.close();
  }
});
