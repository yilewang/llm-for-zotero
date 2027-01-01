import { assert } from "chai";
import bundledRegistry from "../registry/model-capabilities.v1.json";
import {
  configureModelCapabilityRuntime,
  ensureModelCapabilities,
  getModelCapabilities,
  initializeModelCapabilityRegistry,
  MODEL_CAPABILITY_REGISTRY_URL,
  refreshModelCapabilityRegistry,
  resetModelCapabilityStateForTests,
} from "../src/modelCapabilities";
import { getModelCapabilityRegistryCachePath } from "../src/modelCapabilities/registryCache";

describe("workflow: model capability registry disk cache", function () {
  it("keeps registry freshness and retry intervals for custom models after migrating Zotero preferences", async function () {
    const path = getModelCapabilityRegistryCachePath();
    const keys = [
      "extensions.zotero.llmforzotero.modelCapabilitiesRegistry",
      "extensions.zotero.llmforzotero.modelCapabilitiesRegistryFetchedAt",
    ];
    const originalPrefs = keys.map((key) => Zotero.Prefs.get(key, true));
    const originalFile = (await IOUtils.exists(path))
      ? await IOUtils.read(path)
      : null;
    const registry = {
      ...bundledRegistry,
      revision: bundledRegistry.revision + 1,
      models: [
        ...bundledRegistry.models,
        {
          match: { provider: "kimi", exact: "workflow-cache-model" },
          limits: { inputTokens: 2_000_000 },
        },
      ],
    };
    let now = Date.now();
    let registryText = Promise.resolve(JSON.stringify(registry));
    let fetches = 0;
    let catalogs = 0;
    const custom = {
      model: "workflow-private-model",
      apiBase: "http://127.0.0.1:1234/v1",
      authMode: "api_key",
      protocol: "openai_chat_compat",
    };
    const localModels = ["small", "large"].map((model) => ({
      ...custom,
      model,
      protocol: "ollama_native",
      apiBase: "http://127.0.0.1:11434",
    }));
    let descriptions = 0;
    const configure = () =>
      configureModelCapabilityRuntime({
        environment: "production",
        now: () => now,
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) === `${localModels[0].apiBase}/api/tags`) {
            return {
              ok: true,
              json: async () => ({
                models: localModels.map(({ model }) => ({ name: model })),
              }),
            } as Response;
          }
          if (String(input) === `${localModels[0].apiBase}/api/show`) {
            descriptions += 1;
            const { model } = JSON.parse(String(init?.body));
            return {
              ok: true,
              json: async () => ({
                model_info: {
                  "local.context_length": model === "small" ? 8192 : 32768,
                },
              }),
            } as Response;
          }
          if (String(input) === `${custom.apiBase}/models`) {
            catalogs += 1;
            return {
              ok: true,
              json: async () => ({
                data: [{ id: custom.model, context_length: 65_536 }],
              }),
            } as Response;
          }
          assert.equal(String(input), MODEL_CAPABILITY_REGISTRY_URL);
          fetches += 1;
          return {
            ok: true,
            text: () => registryText,
          } as Response;
        }) as typeof fetch,
      });

    resetModelCapabilityStateForTests();
    configure();
    try {
      await IOUtils.remove(path, { ignoreAbsent: true });
      keys.forEach((key) => Zotero.Prefs.clear(key, true));
      // Reproduce the old write using the actual Gecko preference service.
      Zotero.Prefs.set(keys[0], JSON.stringify(registry), true);
      Zotero.Prefs.set(keys[1], now, true);
      assert.notEqual(Zotero.Prefs.get(keys[1], true), now);

      await initializeModelCapabilityRegistry();
      assert.equal(fetches, 0, "startup cache loading is local only");
      for (const key of keys) assert.isUndefined(Zotero.Prefs.get(key, true));
      assert.isTrue(await IOUtils.exists(path));
      assert.equal(
        getModelCapabilities({
          provider: "kimi",
          model: "workflow-cache-model",
        }).limits.inputTokens,
        2_000_000,
      );

      await refreshModelCapabilityRegistry();
      const saved = JSON.parse(await IOUtils.readUTF8(path));
      assert.equal(saved.fetchedAt, now);
      assert.equal(saved.registry.revision, registry.revision);
      assert.equal(fetches, 1);
      assert.isFalse(await IOUtils.exists(`${path}.tmp`));

      resetModelCapabilityStateForTests();
      configure();
      await refreshModelCapabilityRegistry();
      assert.equal(fetches, 1, "reload honors the cached 24-hour interval");
      for (const key of keys) assert.isUndefined(Zotero.Prefs.get(key, true));

      // Agent infers a family, while Chat supplies the local host preset.
      const chat = { ...custom, provider: "local_openai" };
      await Promise.all([
        ensureModelCapabilities(custom),
        ensureModelCapabilities(chat),
      ]);
      await ensureModelCapabilities(custom);
      assert.equal(fetches, 1, "a custom name keeps the fresh disk registry");
      assert.equal(catalogs, 1, "both send paths reuse the same model list");
      assert.equal(getModelCapabilities(custom).limits.inputTokens, 65_536);

      // A second Ollama model must neither cancel nor evict the first one.
      await Promise.all(
        localModels.map((model) => ensureModelCapabilities(model)),
      );
      assert.deepEqual(
        localModels.map(
          (model) => getModelCapabilities(model).limits.inputTokens,
        ),
        [8192, 32768],
      );
      for (const model of localModels) await ensureModelCapabilities(model);
      assert.equal(
        descriptions,
        2,
        "switching back reuses each model's details",
      );
      await ensureModelCapabilities({ ...localModels[0], apiKey: "fixture" });
      await ensureModelCapabilities(localModels[1]);
      assert.equal(descriptions, 4, "a key change invalidates both variants");

      // After expiry a send can use the disk snapshot during a slow refresh.
      now += 24 * 60 * 60 * 1000;
      let respond!: (text: string) => void;
      registryText = new Promise((resolve) => {
        respond = resolve;
      });
      const refresh = refreshModelCapabilityRegistry();
      const ready = await Promise.race([
        ensureModelCapabilities(custom).then(() => true),
        Zotero.Promise.delay(1000).then(() => false),
      ]);
      respond("{}");
      await refresh;
      assert.isTrue(ready, "sending did not wait for the registry");
      assert.equal(catalogs, 2, "provider discovery still ran after expiry");

      // The malformed response must leave the last valid file in place.
      await ensureModelCapabilities(custom);
      assert.equal(fetches, 2, "a send respects the failed refresh interval");
      assert.deepEqual(JSON.parse(await IOUtils.readUTF8(path)), saved);

      await ensureModelCapabilities({ ...chat, scope: "other-group" });
      await ensureModelCapabilities({
        ...chat,
        scope: "other-group",
        apiKey: "fixture",
      });
      assert.equal(catalogs, 4, "different scopes and keys stay isolated");

      now += 60_000;
      registryText = Promise.resolve(JSON.stringify(registry));
      await refreshModelCapabilityRegistry();
      assert.equal(fetches, 3, "the next refresh retries after one minute");
      assert.equal(JSON.parse(await IOUtils.readUTF8(path)).fetchedAt, now);
    } finally {
      resetModelCapabilityStateForTests();
      if (originalFile) await IOUtils.write(path, originalFile);
      else await IOUtils.remove(path, { ignoreAbsent: true });
      await IOUtils.remove(`${path}.tmp`, { ignoreAbsent: true });
      keys.forEach((key, index) => {
        Zotero.Prefs.clear(key, true);
        if (originalPrefs[index] !== undefined) {
          Zotero.Prefs.set(key, originalPrefs[index], true);
        }
      });
    }
  });
});
