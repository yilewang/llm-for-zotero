import { assert } from "chai";

describe("workflow: verified built-in action summaries", function () {
  this.timeout(60000);
  it("previews additions per item, disables a no-op and verifies only the approved changes", async function () {
    const { agent, workflowTest } = (Zotero as any).LLMForZotero.api;
    const win = Zotero.getMainWindow();
    const papers: Zotero.Item[] = [];
    const tag = "decoder-review";
    try {
      for (const author of ["Lin", "Rao"]) {
        const paper = new Zotero.Item("journalArticle");
        paper.libraryID = Zotero.Libraries.userLibraryID;
        paper.setField("title", `${author} population decoder study`);
        paper.setField(
          "abstractNote",
          "A fictional paper about neural activity.",
        );
        if (author === "Rao") paper.addTag(tag);
        paper.addTag("retain-this");
        await paper.saveTx();
        papers.push(paper);
      }
      const panel = await workflowTest.renderPanelForItem(papers[0].id);
      let reviewed = 0;
      let reviewFailure: unknown;
      const result = await agent.runAction(
        "auto_tag",
        { itemIds: papers.map((p) => p.id) },
        {
          libraryID: papers[0].libraryID,
          conversationKey: papers[0].id,
          confirmationMode: "native_ui",
          requestContext: { mode: "paper", activeItemId: papers[0].id },
          requestConfirmation: async (requestId: string, action: any) => {
            reviewed++;
            try {
              const decision = workflowTest.renderPendingActionForPanel(
                panel.panelId,
                { requestId, action },
              );
              const card = win.document.querySelector<HTMLElement>(
                `[data-request-id="${requestId}"]`,
              )!;
              const rows = Array.from(
                card.querySelectorAll(
                  ".llm-agent-hitl-tag-assignment-table .llm-agent-hitl-assignment-row",
                ),
              ) as HTMLElement[];
              assert.lengthOf(rows, 2);
              const edit = (row: HTMLElement, text: string) => {
                const inputs = Array.from(
                  row.querySelectorAll("input"),
                ) as HTMLInputElement[];
                if (!inputs.length) {
                  row
                    .querySelector<HTMLButtonElement>(
                      ".llm-agent-hitl-tag-add",
                    )!
                    .click();
                  inputs.push(row.querySelector("input")!);
                }
                for (const [i, input] of inputs.entries()) {
                  input.value = i ? "" : text;
                  input.dispatchEvent(
                    new win.Event("input", { bubbles: true }),
                  );
                }
                return row.querySelector(".llm-tag-assignment-change")
                  ?.textContent;
              };
              const confirm = card.querySelector<HTMLButtonElement>(
                '[data-action-id="confirm"]',
              )!;
              const lin = rows.find((row) => row.textContent?.includes("Lin"))!;
              const rao = rows.find((row) => row.textContent?.includes("Rao"))!;
              assert.equal(edit(rao, tag), "Already tagged");
              assert.equal(edit(lin, ""), "No change");
              assert.isTrue(confirm.disabled);
              assert.equal(edit(lin, "retain-this"), "Already tagged");
              assert.isTrue(confirm.disabled);
              assert.equal(edit(lin, tag), `Add “${tag}”`);
              assert.isFalse(confirm.disabled);
              assert.isFalse(papers[0].hasTag(tag));
              confirm.click();
              return decision;
            } catch (error) {
              reviewFailure = error;
              throw error;
            }
          },
        },
      );
      if (reviewFailure) throw reviewFailure;
      assert.equal(reviewed, 1);
      assert.isTrue(result.ok, JSON.stringify(result));
      for (const paper of papers) {
        await paper.reload(undefined as never, true);
        assert.sameMembers(
          paper.getTags().map(({ tag }) => tag),
          ["retain-this", tag],
        );
      }
      assert.equal(result.output.tagged, 1);
      assert.equal(result.output.skipped, 1);
    } finally {
      await workflowTest.reset();
      for (const paper of papers) await paper.eraseTx();
    }
  });

  it("reports the paper actually tagged by the native slash workflow", async function () {
    const api = (Zotero as any).LLMForZotero.api;
    const paper = new Zotero.Item("journalArticle");
    paper.libraryID = Zotero.Libraries.userLibraryID;
    paper.setField("title", "Population coding and neural drift fixture");
    paper.setField(
      "abstractNote",
      "We studied population coding and neural drift.",
    );
    await paper.saveTx();
    const panel = await api.workflowTest.renderPanelForItem(paper.id);
    let confirmations = 0;
    const events: unknown[] = [];
    try {
      const result = await api.agent.runAction(
        "auto_tag",
        { itemIds: [paper.id] },
        {
          libraryID: paper.libraryID,
          conversationKey: paper.id,
          confirmationMode: "native_ui",
          requestContext: { mode: "paper", activeItemId: paper.id },
          onProgress: (event: unknown) => events.push(event),
          requestConfirmation: async (requestId: string, action: any) => {
            confirmations++;
            await paper.reload(undefined as never, true);
            assert.lengthOf(
              paper.getTags(),
              0,
              "No proposed tag may be applied before review",
            );
            const waiting = api.workflowTest.renderPendingActionForPanel(
              panel.panelId,
              { requestId, action },
            );
            const card = Zotero.getMainWindow().document.querySelector(
              `[data-request-id="${requestId}"]`,
            )!;
            let input = card.querySelector<HTMLInputElement>(
              ".llm-agent-hitl-tag-chip-input",
            );
            if (!input) {
              const add = (
                [...card.querySelectorAll("button")] as HTMLButtonElement[]
              ).find((button) => button.textContent?.trim() === "Add tag")!;
              (add as HTMLButtonElement).click();
              input = card.querySelector<HTMLInputElement>(
                ".llm-agent-hitl-tag-chip-input",
              );
            }
            assert.exists(input, card.textContent || "");
            input!.value = "verified-summary-fixture";
            input!.dispatchEvent(
              new (Zotero.getMainWindow() as any).Event("input", {
                bubbles: true,
              }),
            );
            const confirm = (
              [...card.querySelectorAll("button")] as HTMLButtonElement[]
            ).find(
              (button) => button.textContent?.trim() === "Confirm",
            ) as HTMLButtonElement;
            assert.exists(confirm);
            confirm.click();
            return waiting;
          },
        },
      );
      await paper.reload(undefined as never, true);
      assert.equal(confirmations, 1);
      assert.isAbove(
        paper.getTags().length,
        0,
        JSON.stringify({ result, events }),
      );
      assert.isTrue(result.ok);
      assert.equal(
        result.output.tagged,
        1,
        "The summary must count the verified native change",
      );
      assert.equal(result.output.skipped, 0);
    } finally {
      await api.workflowTest.reset();
      await paper.eraseTx();
    }
  });
});
