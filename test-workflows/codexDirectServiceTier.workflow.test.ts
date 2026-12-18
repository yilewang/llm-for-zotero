import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

/**
 * Codex Direct can run a model at a faster speed its model list offers,
 * such as Fast (id "priority"), as the Codex runtime does. The model card's
 * effort page shows the same speed toggle, the button the same bolt, and
 * every Codex Direct request (plain chat, streaming and Agent mode) names
 * the tier in its body as `service_tier`. A live probe showed the backend
 * checks the field (an unknown tier is a 400) and that priority answered
 * about three times faster. The backend does not apply a model's listed
 * default speed on its own, so the request names it.
 */
const PREFIX = "extensions.zotero.llmforzotero.";
const GROUP_ID = "workflow-codex-direct-speed";
const CODEX_DIRECT_API_BASE = "https://chatgpt.com/backend-api/codex";

function rowId(model: string): string {
  return `workflow-codex-direct-speed-${model}`;
}

async function waitFor(check: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check() && Date.now() < deadline) await Zotero.Promise.delay(25);
  assert.isTrue(check(), message);
}

describe("workflow: Codex Direct speed (service tier)", function () {
  this.timeout(60_000);
  let api: WorkflowTestApi;
  let previous: Map<string, unknown>;
  let codexHome = "";
  const settings: Record<string, string | number | boolean> = {
    conversationSystem: "upstream",
    lastUsedRuntimeMode: "chat",
    modelProviderGroupsMigrationVersion: 3,
    lastUsedModelEntryId: rowId("gpt-6.1-sol"),
    codexDirectServiceTier: "",
    modelProviderGroups: JSON.stringify([
      {
        id: GROUP_ID,
        authMode: "codex_auth",
        providerProtocol: "codex_responses",
        apiBase: `${CODEX_DIRECT_API_BASE}/responses`,
        apiKey: "",
        models: ["gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-astra"].map(
          (model) => ({ id: rowId(model), model }),
        ),
      },
    ]),
  };

  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    previous = new Map(
      [...Object.keys(settings), "codexHome"].map((key) => [
        key,
        Zotero.Prefs.get(PREFIX + key, true),
      ]),
    );
    for (const [key, value] of Object.entries(settings))
      Zotero.Prefs.set(PREFIX + key, value, true);
    // A signed-in Codex home with a token, so no sign-in refresh is needed.
    codexHome = PathUtils.join(
      PathUtils.tempDir,
      `llm-codex-direct-speed-${Date.now()}`,
    );
    await IOUtils.makeDirectory(codexHome, { ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(codexHome, "auth.json"),
      JSON.stringify({
        tokens: {
          access_token: "workflow-token",
          refresh_token: "workflow-refresh",
          account_id: "workflow-account",
        },
      }),
    );
    Zotero.Prefs.set(PREFIX + "codexHome", codexHome, true);
    api.configureCodexDirectCatalog({ cachedClientVersion: "0.200.0" });
  });

  afterEach(async function () {
    await api.reset();
    for (const [key, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear(PREFIX + key, true);
      else
        Zotero.Prefs.set(
          PREFIX + key,
          value as string | number | boolean,
          true,
        );
    }
    if (codexHome) await IOUtils.remove(codexHome, { recursive: true });
  });

  describe("requests", function () {
    type SentRequest = { url: string; body: any };

    /** Answers every Codex Direct request with a streamed "OK". */
    function installFakeCodexDirect(): {
      requests: SentRequest[];
      restore: () => void;
    } {
      const toolkit = (Zotero as any).LLMForZotero.data.ztoolkit;
      const originalGetGlobal = toolkit.getGlobal;
      const requests: SentRequest[] = [];
      const events = [
        { type: "response.output_text.delta", delta: "OK" },
        {
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "OK" }],
              },
            ],
          },
        },
      ];
      const stream = events
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join("");
      toolkit.getGlobal = function (name: string) {
        if (name !== "fetch") return originalGetGlobal.call(this, name);
        return async (url: string, init?: RequestInit) => {
          const target = String(url);
          if (!target.startsWith(`${CODEX_DIRECT_API_BASE}/responses`))
            throw new Error(`Unexpected network destination: ${target}`);
          requests.push({
            url: target,
            body: JSON.parse(String(init?.body || "{}")),
          });
          return new Response(stream, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        };
      };
      return {
        requests,
        restore: () => {
          toolkit.getGlobal = originalGetGlobal;
        },
      };
    }

    /** The `service_tier` of every request one chat, stream and agent run sent. */
    async function sentTiers(
      model: string,
      serviceTier: string,
    ): Promise<unknown[]> {
      await api.loadCodexDirectCatalog();
      const fake = installFakeCodexDirect();
      try {
        const result = await api.checkProviderConversationTransport({
          conversationKey: -59900599,
          model,
          apiBase: CODEX_DIRECT_API_BASE,
          apiKey: "",
          authMode: "codex_auth",
          providerProtocol: "codex_responses",
          serviceTier,
        });
        assert.deepEqual(result, {
          chat: "OK",
          stream: "OK",
          agent: "OK",
          continuation: "OK",
        });
        assert.lengthOf(fake.requests, 4, "chat, stream and two agent steps");
        return fake.requests.map((request) =>
          "service_tier" in request.body ? request.body.service_tier : "(none)",
        );
      } finally {
        fake.restore();
      }
    }

    it("names Fast in every request when Fast is on", async function () {
      assert.deepEqual(await sentTiers("gpt-6.1-sol", "priority"), [
        "priority",
        "priority",
        "priority",
        "priority",
      ]);
    });

    it("names no tier at standard speed", async function () {
      for (const choice of ["", "default"]) {
        assert.deepEqual(
          await sentTiers("gpt-6.1-sol", choice),
          ["(none)", "(none)", "(none)", "(none)"],
          `choice "${choice}"`,
        );
      }
    });

    it("names a model's listed default speed until the user picks", async function () {
      assert.deepEqual(await sentTiers("gpt-6.1-terra", ""), [
        "priority",
        "priority",
        "priority",
        "priority",
      ]);
      assert.deepEqual(
        await sentTiers("gpt-6.1-terra", "default"),
        ["(none)", "(none)", "(none)", "(none)"],
        "standard overrides the listed default",
      );
    });

    it("never sends a tier the model does not offer", async function () {
      assert.deepEqual(await sentTiers("gpt-6.1-sol", "flex"), [
        "(none)",
        "(none)",
        "(none)",
        "(none)",
      ]);
    });
  });

  describe("the effort menu", function () {
    let fixture: WorkflowTestFixture;

    beforeEach(async function () {
      fixture = await api.createPaperWithPdfFixture({
        title: "Codex Direct speed",
        pdfTitle: "Codex Direct speed PDF",
      });
    });

    afterEach(async function () {
      if (fixture) await api.cleanupFixture(fixture);
    });

    async function renderPanel(): Promise<HTMLElement> {
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      return Zotero.getMainWindow().document.querySelector<HTMLElement>(
        `[data-workflow-panel-id="${panel.panelId}"]`,
      )!;
    }

    const modelButton = (root: HTMLElement) =>
      root.querySelector<HTMLButtonElement>("#llm-model-toggle")!;
    const speedRows = (root: HTMLElement) =>
      Array.from(
        root.querySelectorAll<HTMLButtonElement>(
          "#llm-model-menu .llm-model-picker-speed",
        ),
      ) as HTMLButtonElement[];
    const savedTier = () =>
      Zotero.Prefs.get(PREFIX + "codexDirectServiceTier", true);

    /** The bolt on the model button, and the speed named in its hint. */
    async function assertShowsFast(
      root: HTMLElement,
      on: boolean,
    ): Promise<void> {
      const button = modelButton(root);
      // The row redraws the button on its next layout frame.
      await waitFor(
        () => !!button.querySelector(".llm-model-btn-bolt") === on,
        on ? "the bolt appears" : "the bolt goes away",
      ).catch(() => undefined);
      assert.equal(button.dataset.fast, on ? "true" : "");
      const bolt = button.querySelector(".llm-model-btn-bolt");
      const hintLine = (button.dataset.modelHint || "").split("\n")[0];
      if (on) {
        assert.isOk(bolt, "the bolt is drawn");
        assert.match(hintLine, / · Fast$/, "the hint names the speed");
      } else {
        assert.isNull(bolt, "no bolt at the standard speed");
        assert.notInclude(hintLine, "Fast");
      }
    }

    /**
     * Opens the model card (on its effort page) once Codex Direct's model
     * list has loaded.
     */
    async function openEffortMenu(root: HTMLElement): Promise<void> {
      await api.loadCodexDirectCatalog();
      modelButton(root).click();
      await waitFor(
        () => speedRows(root).length > 0,
        "the card's effort page shows the speed rows",
      );
    }

    it("toggles Fast in place and shows the bolt while it is on", async function () {
      const root = await renderPanel();
      await openEffortMenu(root);
      const rows = speedRows(root);
      assert.lengthOf(rows, 1);
      const fast = rows[0]!;
      assert.include(fast.textContent || "", "Fast");
      assert.include(fast.textContent || "", "2x speed, increased usage");
      assert.equal(fast.getAttribute("aria-checked"), "false");
      await assertShowsFast(root, false);

      fast.click();
      assert.equal(savedTier(), "priority");
      assert.equal(fast.getAttribute("aria-checked"), "true");
      assert.isTrue(fast.isConnected, "the row updates in place");
      await assertShowsFast(root, true);

      fast.click();
      assert.equal(savedTier(), "default", "off is an explicit standard speed");
      assert.equal(fast.getAttribute("aria-checked"), "false");
      await assertShowsFast(root, false);
    });

    it("marks Fast on for a model whose listed default is Fast", async function () {
      Zotero.Prefs.set(
        PREFIX + "lastUsedModelEntryId",
        rowId("gpt-6.1-terra"),
        true,
      );
      const root = await renderPanel();
      await openEffortMenu(root);
      const [fast] = speedRows(root);
      assert.include(fast!.textContent || "", "1.5x speed");
      assert.equal(fast!.getAttribute("aria-checked"), "true");
      await assertShowsFast(root, true);
      assert.equal(
        savedTier(),
        "",
        "the listed default is not saved as a pick",
      );
    });
  });
});
