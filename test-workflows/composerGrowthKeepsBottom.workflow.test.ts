import { assert } from "chai";
import type { CodexAppServerModelCatalogEntry } from "../src/codexAppServer/modelCatalog";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";
import { createFakeCodexAppServer } from "../test/helpers/fakeCodexAppServer";
import { sendTurn } from "../test/helpers/panelTurnActions";

const PREFIX = "extensions.zotero.llmforzotero.";
const MODEL: CodexAppServerModelCatalogEntry = {
  id: "gpt-workflow",
  model: "gpt-workflow",
  displayName: "gpt-workflow",
  description: "",
  hidden: false,
  supportedReasoningEfforts: ["high"],
  isDefault: false,
};

const SETTINGS: Record<string, string | boolean> = {
  enableCodexAppServerMode: true,
  conversationSystem: "codex",
  codexAppServerModel: MODEL.model,
  codexAppServerReasoning: "high",
  codexAppServerPath: "/workflow/codex",
  lastUsedRuntimeMode: "chat",
};

const nextFrame = (win: Window) =>
  new Promise<void>((resolve) => win.requestAnimationFrame(() => resolve()));

/**
 * A reader at the end of a chat stays at the end while typing: the composer
 * text box growing a line must not slide over the latest answer.
 */
describe("workflow: a growing composer keeps the latest answer in view", function () {
  this.timeout(240_000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture | null = null;
  const previous = new Map<string, unknown>();

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    api.configurePermissionCatalogs();
    api.configureCodexModelCatalogs([{ models: [MODEL] }]);
    for (const [key, value] of Object.entries(SETTINGS)) {
      previous.set(key, Zotero.Prefs.get(PREFIX + key, true));
      Zotero.Prefs.set(PREFIX + key, value, true);
    }
    const long = Array.from(
      { length: 12 },
      (_, i) => `Paragraph ${i + 1} of a long answer about theta rhythms.`,
    ).join("\n\n");
    const server = createFakeCodexAppServer({
      answers: [1, 2, 3, 4].map((n) => `Answer ${n}.\n\n${long}`),
    });
    await api.useCodexAppServerChildForTests(server.launch);
    fixture = await api.createPaperWithPdfFixture({
      title: "Growing composer",
      pages: ["Theta rhythms."],
      creators: ["Smith"],
      date: "2020",
    });
  });

  const check = async (doc: Document, label: string) => {
    const win = doc.defaultView!;
    const chatBox = doc.querySelector("#llm-chat-box") as HTMLDivElement;
    const input = doc.querySelector(".llm-input") as HTMLTextAreaElement;
    assert.exists(chatBox, `${label}: chat`);
    assert.exists(input, `${label}: composer`);
    const distance = () =>
      chatBox.scrollHeight - chatBox.clientHeight - chatBox.scrollTop;
    chatBox.scrollTop = chatBox.scrollHeight;
    for (let i = 0; i < 5; i++) await nextFrame(win);
    assert.isAtMost(distance(), 2, `${label}: starts at the end`);
    for (const value of ["a\nb", "a\nb\nc\nd", "a"]) {
      input.value = value;
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
      for (let i = 0; i < 8; i++) await nextFrame(win);
      assert.isAtMost(
        distance(),
        2,
        `${label}: still at the end with ${value.split("\n").length} line(s)`,
      );
    }
    input.value = "";
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
  };

  it("in the side panel", async function () {
    const panel = await api.renderPanelForItem(fixture!.parentItemId);
    for (const n of [1, 2, 3, 4])
      await sendTurn(panel.panelId, `Q${n}`, 60_000);
    const root = Zotero.getMainWindow().document.querySelector(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    ) as HTMLElement;
    const doc = root.ownerDocument;
    // Scope the queries to this panel.
    await check(
      {
        defaultView: doc.defaultView,
        querySelector: (s: string) => root.querySelector(s),
      } as unknown as Document,
      "side panel",
    );
  });

  it("in the window", async function () {
    await api.openStandaloneForItem(fixture!.parentItemId);
    const win = (Zotero as any).LLMForZotero.data.standaloneWindow as Window;
    assert.isOk(win, "the window is open");
    for (let i = 0; i < 20; i++) await nextFrame(win);
    await check(win.document, "window");
  });

  after(async function () {
    try {
      ((Zotero as any).LLMForZotero.data.standaloneWindow as Window)?.close();
    } catch {
      /* already closed */
    }
    await api.useCodexAppServerChildForTests();
    await api.reset();
    if (fixture) await api.cleanupFixture(fixture);
    for (const [key, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear(PREFIX + key, true);
      else
        Zotero.Prefs.set(
          PREFIX + key,
          value as string | number | boolean,
          true,
        );
    }
  });
});
