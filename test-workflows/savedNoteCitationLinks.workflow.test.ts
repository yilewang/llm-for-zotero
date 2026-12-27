import "./hostSurfaceBootstrap";
import { assert } from "chai";
import { createNoteFromAssistantText } from "../src/modules/contextPanel/notes";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

describe("workflow: citation links in saved answers", function () {
  this.timeout(60000);

  it("preserves existing links and links other citations in the same paragraph", async function () {
    assert.isTrue(Zotero.DataDirectory.dir.endsWith("/.scaffold/test/data"));
    const api = (Zotero as any).LLMForZotero.api
      .workflowTest as WorkflowTestApi;
    await api.reset();
    const paper = await api.createPaperWithPdfFixture({
      title: "Saved answer citation",
      pages: ["This paper supplies a reference for a saved answer."],
    });
    try {
      const parent = Zotero.Items.get(paper.parentItemId);
      const pdf = Zotero.Items.get(paper.pdfAttachmentId);
      const url = "https://example.org/article";
      const result = await createNoteFromAssistantText(
        parent,
        [
          `[原文](${url}) 引用了 (Kim, 2024)。`,
          `See [(Kim, 2024)](${url}) and (Kim, 2024)[原文](${url}).`,
        ].join("\n\n"),
        "workflow-model",
        [
          {
            itemId: parent.id,
            contextItemId: pdf.id,
            title: parent.getField("title"),
            firstCreator: "Kim",
            year: "2024",
          },
        ],
      );
      const html = Zotero.Items.get(result.noteId!).getNote();
      const uri = `zotero://open-pdf/library/items/${pdf.key}`;
      const win = Zotero.getMainWindow();
      const doc: Document = new win.DOMParser().parseFromString(
        html,
        "text/html",
      );
      const anchors = Array.from(
        doc.querySelectorAll("a"),
      ) as HTMLAnchorElement[];
      const links = anchors.map((link) => [
        link.textContent,
        link.getAttribute("href"),
      ]);
      assert.deepEqual(links, [
        ["原文", url],
        ["(Kim, 2024)", uri],
        ["(Kim, 2024)", url],
        ["(Kim, 2024)", uri],
        ["原文", url],
      ]);
    } finally {
      await api.reset();
      await api.cleanupFixture(paper);
    }
  });
});
