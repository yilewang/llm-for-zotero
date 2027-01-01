import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import fc from "fast-check";
import {
  configureModelCapabilityRuntime,
  getModelCatalogStatus,
  getModelCapabilities,
  refreshModelCatalog,
  resetModelCapabilityStateForTests,
} from "../src/modelCapabilities/service";
import { resolveProviderCapabilities } from "../src/providers/registry";
import {
  buildProviderCatalogIdentity,
  createProviderGroup,
  listProviderModels,
  refreshProviderModelCatalog,
  resolveModelProtocol,
} from "../src/utils/modelProviders";
import {
  detectProviderPreset,
  getProviderPreset,
  providerSupportsFileUploads,
} from "../src/utils/providerPresets";
import { resolveProviderTransportEndpoint } from "../src/utils/providerTransport";

afterEach(resetModelCapabilityStateForTests);

test("an empty discovery refresh keeps the last successful chat catalog", async () => {
  const identity = {
    apiBase: "https://api.siliconflow.cn/v1",
    apiKey: "test",
    model: "",
  };
  let data = [{ id: "Qwen/chat" }];
  configureModelCapabilityRuntime({
    fetch: async () => Response.json({ data }),
  });
  const initial = await refreshModelCatalog(identity);
  assert.deepEqual(
    initial.map(({ id }) => id),
    ["Qwen/chat"],
  );
  const fetchedAt = getModelCatalogStatus(identity)?.fetchedAt;

  data = [{ id: "text-embedding-3-small" }];
  const refreshed = await refreshModelCatalog(identity, { force: true });
  const status = getModelCatalogStatus(identity);
  assert.equal(status?.errorCode, "empty_list");
  assert.equal(status?.stale, true);
  assert.deepEqual(refreshed, initial);
  assert.deepEqual(status?.models, initial);
  assert.equal(status?.fetchedAt, fetchedAt);
});

test("Xindu defaults to Responses without opting in to native PDF uploads", () => {
  const group = createProviderGroup("xindu");
  assert.equal(group.authMode, "api_key");
  assert.equal(group.apiBase, "https://xindu.xyz/v1");
  assert.equal(getProviderPreset("xindu").apiKeyUrl, "https://xindu.xyz");
  assert.equal(resolveModelProtocol(group, {}), "responses_api");
  for (const [protocol, path] of [
    ["responses_api", "responses"],
    ["openai_chat_compat", "chat/completions"],
  ] as const) {
    group.protocolOverride = protocol;
    assert.equal(resolveModelProtocol(group, {}), protocol);
    const endpoint = resolveProviderTransportEndpoint({
      apiBase: group.apiBase,
      protocol,
    });
    assert.equal(endpoint, `https://xindu.xyz/v1/${path}`);
    assert.equal(detectProviderPreset(endpoint), "xindu");
    assert.equal(providerSupportsFileUploads(endpoint), false);
    assert.equal(
      resolveProviderCapabilities({
        apiBase: group.apiBase,
        protocol,
        model: "gpt-6.3-astra",
      }).pdf,
      "none",
    );
  }
});

test("Xindu lists only the current key's chat models and prefers Astra when present", async () => {
  const group = createProviderGroup("xindu");
  assert.equal(group.authMode, "api_key");
  const calls: Array<[string, string, string | null]> = [];
  let data: Array<{ id: string; created?: number }> = [];
  configureModelCapabilityRuntime({
    fetch: async (url, init) => {
      calls.push([
        String(url),
        init?.method ?? "GET",
        new Headers(init?.headers).get("Authorization"),
      ]);
      return Response.json({ data });
    },
  });
  for (const empty of ["", "   "]) {
    group.apiKey = empty;
    await refreshProviderModelCatalog(group);
  }
  assert.deepEqual(calls, []);
  const ids = ["gpt-6.3-astra", "claude-opus-5-6", "gemini-4-argon"];
  await fc.assert(
    fc.asyncProperty(
      fc.shuffledSubarray(ids, { minLength: 1 }),
      async (order) => {
        group.apiKey = `test-${calls.length}`;
        data = order.map((id, index) => ({ id, created: index + 1 }));
        data.push({ id: order[0] }, { id: "text-embedding-3-small" });
        const before = calls.length;
        await refreshProviderModelCatalog(group);
        await refreshProviderModelCatalog(group);
        assert.equal(calls.length, before + 1);
        assert.deepEqual(calls.at(-1), [
          "https://xindu.xyz/v1/models",
          "GET",
          `Bearer ${group.apiKey}`,
        ]);
        const listed = listProviderModels(group).map(({ id }) => id);
        assert.deepEqual([...listed].sort(), [...order].sort());
        if (order.includes(ids[0])) assert.equal(listed[0], ids[0]);
        const identity = buildProviderCatalogIdentity(group);
        const capabilities = getModelCapabilities({
          ...identity,
          model: order[0],
        });
        assert.equal(capabilities.source, "live");
        assert.notEqual(capabilities.provider, "xindu");
      },
    ),
    { numRuns: 20, seed: 507 },
  );
});
