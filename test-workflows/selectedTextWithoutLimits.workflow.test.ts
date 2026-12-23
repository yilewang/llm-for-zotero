import { assert } from "chai";
import { buildSeededConversationHandover } from "../src/modules/contextPanel/seededConversation";
import { buildSideChatTranscriptContext } from "../src/modules/contextPanel/sideChatContext";
import { normalizeSelectedText } from "../src/modules/contextPanel/textUtils";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import { normalizeSelectedTextUserQuery } from "../src/services/context/normalizers";

const long = (label: string) => `${label} start ${"word ".repeat(20000)}end`;

describe("workflow: selected text has no limits", function () {
  this.timeout(60000);

  it("attaches every selected text whole, however many and however long", async function () {
    const api: WorkflowTestApi = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    const fixture = await api.createPaperWithPdfFixture({
      title: "Long selections",
    });
    try {
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      const texts = [1, 2, 3, 4, 5, 6, 7].map((n) => long(`Selection ${n}`));
      await api.seedPanelTextContexts(panel.panelId, texts);
      const chips = Zotero.getMainWindow().document.querySelectorAll(
        `[data-workflow-panel-id="${panel.panelId}"] .llm-selected-context .llm-selected-context-text`,
      );
      assert.deepEqual(
        Array.from(chips, (chip) => (chip as Element).textContent),
        texts,
      );
    } finally {
      await api.cleanupFixture(fixture);
      await api.reset();
    }
  });

  it("keeps long answer quotes, chat transcripts and questions whole", function () {
    const text = long("Text");
    for (const source of ["model", "note-edit", "sidechat"] as const)
      assert.equal(normalizeSelectedText(text, source), text);
    assert.equal(normalizeSelectedTextUserQuery(text), text);
    const turns = [
      { role: "user" as const, text: "What is this?" },
      { role: "assistant" as const, text },
    ];
    const transcript = `Q: What is this?\n\nA: ${text}`;
    assert.equal(buildSideChatTranscriptContext(turns), transcript);
    const handover = buildSeededConversationHandover({
      origin: "inlineask",
      selectedTextContext: { text, source: "pdf" },
      turns: turns as any,
    });
    assert.equal(handover.text, `Selected passage:\n${text}\n\n${transcript}`);
  });
});
