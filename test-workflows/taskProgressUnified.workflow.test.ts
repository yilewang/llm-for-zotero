/**
 * One Task progress: a built-in action, Codex's own plan and Claude Code's
 * steps show in the sidebar's Task progress (its chip, and its block with the
 * to-do list and the paper map), with no in-chat "Working" card and no
 * checklist trace row; a stored conversation reopened after a restart gets
 * its paper states and steps back; deleting it clears the record.
 */
import { assert } from "chai";
import { buildQuoteCitation } from "../src/services/quotes/quoteCitations";
import { executionCheckpointEvent } from "../src/agent/execution/checkpointEvents";
import type { ExecutionCheckpoint } from "../src/agent/types";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

const TITLES = [
  "Representational drift in hippocampal CA1",
  "Synaptic turnover predicts place field drift",
  "Drift scales with experience, not time",
  "Homeostatic control of drifting assemblies",
];

describe("workflow: task progress unified", function () {
  this.timeout(120000);
  const prefs: Array<[string, unknown]> = [
    ["extensions.zotero.llmforzotero.enableAgentMode", true],
    ["extensions.zotero.llmforzotero.lastUsedRuntimeMode", "agent"],
  ];
  const saved = new Map<string, unknown>();
  let api: WorkflowTestApi;
  let win: any;
  let libraryID: number;
  let collection: Zotero.Collection;
  const fixtures: WorkflowTestFixture[] = [];
  const shots: string[] = [];

  async function until(check: () => boolean, message: string | (() => string)) {
    const deadline = Date.now() + 15000;
    while (!check() && Date.now() < deadline) await Zotero.Promise.delay(40);
    assert.isTrue(check(), typeof message === "function" ? message() : message);
  }

  function rootOf(panelId: string): HTMLElement {
    return win.document.querySelector(
      `[data-workflow-panel-id="${panelId}"]`,
    ) as HTMLElement;
  }

  /** What the sidebar shows of Task progress: its chip, or its block. */
  function view(panelId: string) {
    const root = rootOf(panelId);
    const strip = root.querySelector("#llm-task-strip") as HTMLElement;
    const chip = () =>
      root.querySelector(
        "#llm-shortcuts > .llm-task-chip",
      ) as HTMLElement | null;
    const seen = (node: HTMLElement | null) =>
      Boolean(node) && !node!.hidden && node!.getClientRects().length > 0;
    const words = (host: Element | null, selectors: string[]) =>
      selectors
        .map((selector) => host?.querySelector(selector)?.textContent || "")
        .filter(Boolean)
        .join(" · ");
    return {
      root,
      strip,
      shown: () => seen(strip) || seen(chip()),
      /** Its words: the open block's first line, or the chip. */
      line: () =>
        seen(strip)
          ? words(strip, [".llm-task-strip-title", ".llm-task-strip-text"])
          : words(chip(), [".llm-task-chip-title", ".llm-task-chip-text"]),
      /** Open the block from its chip, and unroll its to-do list. */
      open: async () => {
        if (!seen(strip)) chip()?.click();
        await until(() => seen(strip), "the chip opens the block");
        const head = strip.querySelector(
          ".llm-task-strip-head",
        ) as HTMLButtonElement;
        if (head.getAttribute("aria-expanded") === "false") head.click();
        api.flushTaskProgress();
      },
      /** The to-do list's steps, as they read. */
      steps: () =>
        (
          Array.from(
            strip.querySelectorAll(".llm-task-todo-step"),
          ) as HTMLElement[]
        )
          .filter(seen)
          .map((step) => ({
            label:
              step.querySelector(".llm-task-todo-label")?.textContent || "",
            detail:
              step.querySelector(".llm-task-todo-detail")?.textContent || "",
            status: step.dataset.status || "",
          })),
      /** The paper map: each square's state, by paper. */
      squares: () =>
        Object.fromEntries(
          (
            Array.from(
              strip.querySelectorAll(".llm-task-map-square"),
            ) as HTMLElement[]
          ).map((square) => [square.dataset.key, square.dataset.state]),
        ) as Record<string, string | undefined>,
      box: root.querySelector("#llm-chat-box") as HTMLElement,
    };
  }

  /** Bring the synthetic panel on screen, as a sidebar-sized column. */
  function showOnScreen(panelId: string): () => void {
    const host = rootOf(panelId).closest(
      "[data-llm-workflow-test]",
    ) as HTMLElement;
    const previous = host.getAttribute("style");
    host.style.left = "0";
    host.style.width = "420px";
    host.style.height = "760px";
    host.style.zIndex = "99999";
    host.style.background = "var(--material-background, #fff)";
    return () => {
      if (previous === null) host.removeAttribute("style");
      else host.setAttribute("style", previous);
    };
  }

  async function capture(panelId: string, filename: string) {
    const rect = rootOf(panelId).getBoundingClientRect();
    const canvas = win.document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas",
    );
    const scale = win.devicePixelRatio || 1;
    const width = Math.ceil(rect.width);
    const height = Math.ceil(rect.height);
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    context.drawWindow(win, rect.left, rect.top, width, height, "#ffffff");
    const binary = win.atob(canvas.toDataURL("image/png").split(",")[1]);
    const path = `${Zotero.DataDirectory.dir}/${filename}`;
    await win.IOUtils.write(
      path,
      Uint8Array.from(binary, (char: any) => char.charCodeAt(0)),
    );
    shots.push(path);
  }

  function key(index: number): string {
    return `${libraryID}:${fixtures[index].parentItemId}`;
  }

  function delta(
    callId: string,
    runId: string,
    entries: Array<[number, "matched" | "skimmed" | "read"]>,
  ) {
    return {
      version: 1 as const,
      callId,
      runId,
      toolName: "library_retrieve",
      papers: entries.map(([index, state]) => ({
        key: key(index),
        libraryID,
        itemId: fixtures[index].parentItemId,
        title: TITLES[index],
        text: "pdf_text" as const,
        state,
      })),
      reads: entries.map(([index, state]) => ({
        key: key(index),
        callId,
        toolName: "library_retrieve",
        granularity:
          state === "read" ? ("passage" as const) : ("metadata" as const),
        method: "bm25",
        ...(state === "read"
          ? { label: "Results", snippet: `${TITLES[index]} — key passage.` }
          : {}),
      })),
    };
  }

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    win = Zotero.getMainWindow();
    for (const [name, value] of prefs) {
      saved.set(name, Zotero.Prefs.get(name, true));
      Zotero.Prefs.set(name, value as never, true);
    }
    libraryID = Zotero.Libraries.userLibraryID;
    collection = new Zotero.Collection();
    (collection as { libraryID: number }).libraryID = libraryID;
    collection.name = `Drift unified ${Date.now()}`;
    await collection.saveTx();
    for (const title of TITLES) {
      const fixture = await api.createPaperWithPdfFixture({
        title,
        pdfTitle: title,
        pages: [`${title} evidence.`],
      });
      fixtures.push(fixture);
      const item = Zotero.Items.get(fixture.parentItemId);
      item.setCollections([collection.id]);
      await item.saveTx();
    }
  });

  after(async function () {
    await api.reset();
    for (const fixture of fixtures) await api.cleanupFixture(fixture);
    await collection?.eraseTx().catch(() => undefined);
    for (const [name, value] of saved) {
      if (value === undefined) Zotero.Prefs.clear(name, true);
      else Zotero.Prefs.set(name, value as never, true);
    }
    Zotero.debug(`TASK_PROGRESS_M5_SCREENSHOTS ${JSON.stringify(shots)}`, 1);
  });

  it("shows a slash action's steps in a one-paper chat's Task progress, with no card", async function () {
    const panel = await api.renderPanelForItem(fixtures[0].parentItemId);
    const restore = showOnScreen(panel.panelId);
    try {
      const tp = () => view(panel.panelId);
      api.flushTaskProgress();
      assert.isFalse(tp().shown(), "a one-paper chat shows nothing at rest");

      const action = await api.startTaskProgressAction({
        panelId: panel.panelId,
        actionName: "auto_tag",
      });
      const snapshot = () =>
        api.getTaskProgressSnapshot(action.conversationKey)!;
      action.step("Reading the paper", 1, 3);
      action.summary("Reading the paper", "Read 1 paper");
      action.step("Proposing tags", 2, 3);
      await until(
        () => {
          api.flushTaskProgress();
          return tp().shown();
        },
        () => `the action shows Task progress: ${JSON.stringify(snapshot())}`,
      );
      await tp().open();
      await until(
        () => {
          api.flushTaskProgress();
          return tp()
            .steps()
            .some(
              (step) =>
                step.label === "Proposing tags" &&
                step.status === "in_progress",
            );
        },
        () =>
          `the to-do list shows the action: ${JSON.stringify(tp().steps())}`,
      );
      assert.equal(snapshot().runState, "working");
      assert.equal(snapshot().checklist?.source, "action");
      // The first line names the running step (then counts the steps done,
      // or the papers read once the chat's paper is listed).
      assert.match(tp().line(), /^Proposing tags · /);
      assert.deepEqual(
        tp()
          .steps()
          .map((step) => [step.label, step.status]),
        [
          ["Reading the paper", "completed"],
          ["Proposing tags", "in_progress"],
        ],
      );
      assert.equal(action.chatCards(), 0, "no Working card in the chat");
      assert.lengthOf(
        win.document.querySelectorAll(".llm-action-progress-card"),
        0,
      );
      await capture(panel.panelId, "tp-m5-slash-action.png");

      await action.finish({ ok: true, output: { tagged: 2 } });
      api.flushTaskProgress();
      assert.equal(snapshot().runState, "completed");
      assert.isTrue(tp().shown(), "Task progress stays after the action");
      assert.match(tp().line(), /^Done · 2 steps/);
      assert.isOk(
        tp().box.querySelector(".llm-action-inline-card-status"),
        "the completion card still reports the result",
      );

      const failing = await api.startTaskProgressAction({
        panelId: panel.panelId,
        actionName: "auto_tag",
      });
      failing.step("Reading the paper", 1, 2);
      await failing.finish({ ok: false, error: "offline" });
      api.flushTaskProgress();
      assert.equal(snapshot().runState, "failed");
      assert.match(tp().line(), /^Stopped · 1 step/);

      const stopped = await api.startTaskProgressAction({
        panelId: panel.panelId,
        actionName: "auto_tag",
      });
      stopped.step("Reading the paper", 1, 2);
      await stopped.stop();
      api.flushTaskProgress();
      assert.equal(snapshot().runState, "cancelled");
      assert.equal(action.chatCards(), 0);
    } finally {
      restore();
    }
  });

  it("shows Codex's own checklist as the to-do list, never as a trace row, and restores it", async function () {
    const panel = await api.renderPanelForItem(fixtures[1].parentItemId);
    const restore = showOnScreen(panel.panelId);
    try {
      const tp = () => view(panel.panelId);
      const codex = await api.startCodexTaskProgressReplay({
        panelId: panel.panelId,
        user: { text: "Compare the methods of the drift papers" },
      });
      codex.planUpdated([
        { content: "Inspect the scope", status: "completed" },
        { content: "Read the methods sections", status: "in_progress" },
        { content: "Compare the results", status: "pending" },
      ]);
      codex.read("mcp-1", delta("mcp-1", codex.runId, [[1, "read"]]));
      await until(() => {
        api.flushTaskProgress();
        return tp().shown();
      }, "a Codex plan shows Task progress");
      await tp().open();
      await until(
        () => {
          api.flushTaskProgress();
          return tp().steps().length === 3;
        },
        () =>
          `the to-do list has Codex's steps: ${JSON.stringify(tp().steps())}`,
      );
      assert.notInclude(
        tp().box.textContent || "",
        "Compare the results",
        "no checklist row in the chat trace",
      );
      assert.deepEqual(
        tp()
          .steps()
          .map((step) => [step.label, step.status]),
        [
          ["Inspect the scope", "completed"],
          ["Read the methods sections", "in_progress"],
          ["Compare the results", "pending"],
        ],
      );
      assert.include(tp().line(), "Read the methods sections");
      assert.equal(tp().squares()[key(1)], "read", "the read paper's square");
      await capture(panel.panelId, "tp-m5-codex-plan-steps.png");
      codex.answer("The methods differ in imaging windows.");
      await codex.finish();
      await until(
        () => {
          api.flushTaskProgress();
          return (
            api.getTaskProgressSnapshot(codex.conversationKey)?.runState ===
              "completed" && /^Done/.test(tp().line())
          );
        },
        () => `the finished Codex plan shows as done: ${tp().line()}`,
      );

      // Reopened after a restart: the steps come back from the stored run,
      // and the trace still renders no checklist row.
      await api.reopenTaskProgressConversation({ panelId: panel.panelId });
      const snapshot = api.getTaskProgressSnapshot(codex.conversationKey)!;
      assert.isTrue(snapshot.hydrated);
      assert.equal(snapshot.checklist?.source, "codex");
      assert.deepEqual(
        snapshot.checklist?.steps.map((step) => step.status),
        ["completed", "in_progress", "pending"],
      );
      assert.equal(snapshot.paperStates[key(1)], "read");
      await until(
        () => (tp().box.textContent || "").includes("imaging windows"),
        "the stored answer renders again",
      );
      assert.notInclude(tp().box.textContent || "", "Compare the results");
      await until(() => {
        api.flushTaskProgress();
        return tp().shown();
      }, "the reopened chat shows Task progress");
      await tp().open();
      assert.deepEqual(
        tp()
          .steps()
          .map((step) => step.status),
        ["completed", "in_progress", "pending"],
        "the stored steps show again",
      );
    } finally {
      restore();
    }
  });

  it("shows Claude Code's steps in the to-do list, from Claude, and restores them", async function () {
    const panel = await api.renderPanelForItem(fixtures[2].parentItemId);
    const restore = showOnScreen(panel.panelId);
    const steps = (statuses: string[]) => ({
      type: "codex_progress" as const,
      itemId: "codex-plan-checklist",
      text: "",
      runtime: "claude" as const,
      steps: ["Screen the papers", "Skim the relevant", "Write the review"].map(
        (content, index) => ({ content, status: statuses[index] }),
      ),
    });
    try {
      const tp = () => view(panel.panelId);
      // Live: Claude Code's step list moves through the agent turn's own
      // event handler, one snapshot per change.
      const handle = await api.startTaskProgressReplay({
        panelId: panel.panelId,
        historyTurns: 0,
        user: {},
      });
      await handle.emit(steps(["in_progress", "pending", "pending"]));
      await handle.emit(steps(["completed", "in_progress", "pending"]));
      await until(() => {
        api.flushTaskProgress();
        return tp().shown();
      }, "Claude Code's steps show Task progress");
      await tp().open();
      await until(
        () => {
          api.flushTaskProgress();
          return tp().steps().length === 3;
        },
        () =>
          `the to-do list has Claude's steps: ${JSON.stringify(tp().steps())}`,
      );
      assert.deepEqual(
        tp()
          .steps()
          .map((step) => [step.label, step.status]),
        [
          ["Screen the papers", "completed"],
          ["Skim the relevant", "in_progress"],
          ["Write the review", "pending"],
        ],
      );
      assert.equal(
        api.getTaskProgressSnapshot(handle.conversationKey)?.checklist?.source,
        "claude",
      );
      assert.notInclude(
        tp().box.textContent || "",
        "Write the review",
        "no checklist row in the chat trace",
      );
      handle.finish();
      await api.clickPanelDelete(panel.panelId).catch(() => undefined);

      // Stored: the same snapshots come back after a restart.
      const second = await api.renderPanelForItem(fixtures[3].parentItemId);
      const runId = `tp-claude-steps-${Date.now()}`;
      const seeded = await api.seedTaskProgressConversation({
        panelId: second.panelId,
        turns: [
          {
            runId,
            user: { text: "Review the drift papers" },
            answer: "Reviewed.",
            events: [
              steps(["in_progress", "pending", "pending"]),
              steps(["completed", "completed", "in_progress"]),
            ],
          },
        ],
      });
      await api.reopenTaskProgressConversation({ panelId: second.panelId });
      await until(() => {
        api.flushTaskProgress();
        return Boolean(
          api.getTaskProgressSnapshot(seeded.conversationKey)?.hydrated,
        );
      }, "the conversation is rebuilt");
      const snapshot = api.getTaskProgressSnapshot(seeded.conversationKey)!;
      assert.equal(snapshot.checklist?.source, "claude");
      assert.deepEqual(
        snapshot.checklist?.steps.map((step) => step.status),
        ["completed", "completed", "in_progress"],
      );
      // Later scenarios render this paper as a fresh chat.
      await api.clickPanelDelete(second.panelId);
    } finally {
      restore();
    }
  });

  it("maps the context bar's papers before any question, and follows what is removed from it", async function () {
    const panel = await api.renderPanelForItem(fixtures[3].parentItemId);
    const restore = showOnScreen(panel.panelId);
    try {
      const tp = () => view(panel.panelId);
      api.flushTaskProgress();
      assert.isFalse(tp().shown(), "one paper: nothing shows");
      const paper = (index: number) => ({
        libraryID,
        itemId: fixtures[index].parentItemId,
        contextItemId: fixtures[index].pdfAttachmentId,
        title: TITLES[index],
      });
      const folder = (excludedItemIds: number[] = []) => ({
        collectionId: collection.id,
        name: collection.name,
        libraryID,
        ...(excludedItemIds.length ? { excludedItemIds } : {}),
      });

      // A folder plus one paper added on its own; nothing sent yet.
      await api.setTaskProgressComposerContexts({
        panelId: panel.panelId,
        paperContexts: [paper(1)],
        collectionContexts: [folder()],
      });
      await until(
        () => {
          api.flushTaskProgress();
          return tp().shown() && tp().line() === "Papers · 4 in scope";
        },
        () =>
          `the chip counts the context bar before a question: ${tp().line()}`,
      );
      await tp().open();
      await until(
        () => {
          api.flushTaskProgress();
          return Object.keys(tp().squares()).length === 4;
        },
        () => `the four papers are squares: ${JSON.stringify(tp().squares())}`,
      );
      assert.sameMembers(Object.keys(tp().squares()), [0, 1, 2, 3].map(key));

      // The paper added on its own is taken out of the folder too.
      await api.setTaskProgressComposerContexts({
        panelId: panel.panelId,
        paperContexts: [],
        collectionContexts: [folder([fixtures[1].parentItemId])],
      });
      await until(
        () => {
          api.flushTaskProgress();
          return Object.keys(tp().squares()).length === 3;
        },
        () =>
          `the removed paper leaves the map: ${JSON.stringify(tp().squares())}`,
      );
      assert.notProperty(tp().squares(), key(1));
      assert.equal(tp().line(), "Papers · 3 in scope");
      await capture(panel.panelId, "tp-context-sync.png");
    } finally {
      await api.setTaskProgressComposerContexts({ panelId: panel.panelId });
      restore();
    }
  });

  it("restores paper states when a stored conversation is reopened, and deletion clears them", async function () {
    const panel = await api.renderPanelForItem(fixtures[2].parentItemId);
    const restore = showOnScreen(panel.panelId);
    try {
      const tp = () => view(panel.panelId);
      const scope = {
        selectedCollectionContexts: [
          { collectionId: collection.id, name: collection.name, libraryID },
        ],
      };
      const cite = buildQuoteCitation({
        quoteText: `${TITLES[1]} — key passage.`,
        citationLabel: "(Mau, 2021)",
        itemId: fixtures[1].parentItemId,
        contextItemId: fixtures[1].pdfAttachmentId,
      })!;
      const first = `tp-stored-1-${Date.now()}`;
      const second = `tp-stored-2-${Date.now()}`;
      const seeded = await api.seedTaskProgressConversation({
        panelId: panel.panelId,
        turns: [
          {
            runId: first,
            user: { text: "Which papers measure drift?", ...scope },
            answer: `Two measure it [[quote:${cite.id}]].`,
            quoteCitations: [cite],
            events: [
              {
                type: "paper_ledger_update",
                callId: "c1",
                delta: delta("c1", first, [
                  [0, "read"],
                  [1, "read"],
                ]),
              },
            ],
          },
          {
            runId: second,
            user: { text: "And how do they explain it?", ...scope },
            answer: "By experience.",
            events: [
              {
                type: "paper_ledger_update",
                callId: "c2",
                delta: delta("c2", second, [
                  [2, "read"],
                  [3, "matched"],
                ]),
              },
            ],
          },
        ],
      });
      await api.reopenTaskProgressConversation({ panelId: panel.panelId });
      await until(() => {
        api.flushTaskProgress();
        const snapshot = api.getTaskProgressSnapshot(seeded.conversationKey);
        return Boolean(snapshot?.hydrated && snapshot.listingLoaded);
      }, "the conversation is rebuilt and its scope listed");
      api.flushTaskProgress();
      const snapshot = api.getTaskProgressSnapshot(seeded.conversationKey)!;
      assert.equal(snapshot.runState, "completed");
      assert.equal(snapshot.turnIndex, 2);
      assert.deepEqual(
        [0, 1, 2, 3].map((index) => snapshot.paperStates[key(index)]),
        ["read", "cited", "read", "matched"],
      );
      assert.isTrue(tp().shown(), "the reopened chat shows Task progress");
      assert.deepEqual(
        snapshot.questions.map((question) => [question.turn, question.text]),
        [
          [1, "Which papers measure drift?"],
          [2, "And how do they explain it?"],
        ],
        "both questions come back with their words",
      );
      // The map shows the latest question: what it read, and the rest of
      // the folder as listed.
      await tp().open();
      await until(
        () => {
          api.flushTaskProgress();
          return Object.keys(tp().squares()).length === 4;
        },
        () =>
          `the folder's papers are squares: ${JSON.stringify(tp().squares())}`,
      );
      // A paper only found, like one not touched, still waits to be read.
      assert.deepEqual(
        [0, 1, 2, 3].map((index) => tp().squares()[key(index)]),
        ["wait", "wait", "read", "wait"],
        "the map shows the latest question's own reads",
      );
      assert.equal(tp().line(), "Done · 1 paper read");
      await capture(panel.panelId, "tp-m5-reopened.png");

      await api.clickPanelDelete(panel.panelId);
      assert.isNull(
        api.getTaskProgressSnapshot(seeded.conversationKey),
        "deleting the conversation clears its record",
      );
      api.flushTaskProgress();
      await Zotero.Promise.delay(200);
      assert.isNull(
        api.getTaskProgressSnapshot(seeded.conversationKey),
        "and a conversation being deleted is never rebuilt",
      );
    } finally {
      restore();
    }
  });

  it("reopens a run's outcome steps and honest end state after a restart", async function () {
    /** One outcome of a stored ledger, as the host recorded it. */
    function outcome(
      runId: string,
      local: string,
      fields: Record<string, unknown>,
    ) {
      return {
        taskId: `${runId}:task:${local}`,
        dependencies: [],
        journalActionIds: [],
        verifiedReceiptIds: [],
        readEvidenceIds: [],
        materialRefs: [],
        createdAt: 1,
        updatedAt: 2,
        effect: "mutation",
        ...fields,
      };
    }
    function ledger(runId: string, tasks: Array<Record<string, unknown>>) {
      return {
        type: "execution_checkpoint",
        checkpoint: {
          version: 1,
          executionId: runId,
          conversationKey: 1,
          conversationGeneration: 0,
          tasks,
          createdAt: 1,
          updatedAt: 2,
          end: { state: "completed_with_exceptions" },
        },
      } as never;
    }
    async function reopened(title: string, runId: string, events: never[]) {
      const fixture = await api.createPaperWithPdfFixture({
        title,
        pdfTitle: title,
        pages: [`${title} evidence.`],
      });
      fixtures.push(fixture);
      const panel = await api.renderPanelForItem(fixture.parentItemId);
      const seeded = await api.seedTaskProgressConversation({
        panelId: panel.panelId,
        turns: [
          {
            runId,
            user: { text: "Tag these papers and save a summary as a note" },
            answer: "Done, with exceptions.",
            events,
          },
        ],
      });
      await api.reopenTaskProgressConversation({ panelId: panel.panelId });
      const tp = () => view(panel.panelId);
      await until(() => {
        api.flushTaskProgress();
        return Boolean(
          api.getTaskProgressSnapshot(seeded.conversationKey)?.hydrated &&
          tp().shown(),
        );
      }, "the conversation is rebuilt, and its outcomes show Task progress in a one-paper chat");
      api.flushTaskProgress();
      return {
        panel,
        tp,
        snapshot: () => api.getTaskProgressSnapshot(seeded.conversationKey)!,
      };
    }

    const rejected = fixtures[1].parentItemId;
    const applied = fixtures[0].parentItemId;
    const first = `tp-outcomes-1-${Date.now()}`;
    const summary = await reopened("Outcome ledger summary paper", first, [
      ledger(first, [
        outcome(first, "save", {
          description: "Save the summary as a note",
          status: "completed",
          origin: "model",
          capability: "zotero.notes",
        }),
        outcome(first, "host-tags", {
          description: "Added tags",
          status: "completed",
          origin: "host",
          capability: "zotero.tags",
          operation: "apply_tags",
          targets: [`item:${applied}`, `item:${rejected}`],
          doneTargets: [`item:${applied}`],
          exceptions: [
            {
              targets: [`item:${rejected}`],
              reason: "In a group library you cannot edit",
            },
          ],
        }),
      ]),
    ]);
    const restore = showOnScreen(summary.panel.panelId);
    try {
      const tp = summary.tp;
      assert.equal(summary.snapshot().checklist?.source, "outcomes");
      assert.equal(
        summary.snapshot().checklist?.end,
        "completed_with_exceptions",
        "the stored run's honest end state comes back",
      );
      await tp().open();
      await until(
        () => tp().steps().length > 0,
        "the to-do list shows the outcomes",
      );
      assert.deepEqual(
        tp()
          .steps()
          .map((step) => [step.label, step.status]),
        [
          ["Save the summary as a note", "completed"],
          ["Added tags · 1 of 2", "completed"],
          ["1 not done", "waiting_for_user"],
        ],
      );
      const why = tp().steps()[2].detail;
      assert.include(why, "In a group library you cannot edit");
      assert.include(why, `(${TITLES[1]}, n.d.)`);
      assert.match(
        tp().line(),
        /^Partly done/,
        "a run that left a paper undone does not read as done",
      );
      await capture(summary.panel.panelId, "tp-outcomes-reopened.png");
      await api.clickPanelDelete(summary.panel.panelId);
    } finally {
      restore();
    }

    const second = `tp-outcomes-2-${Date.now()}`;
    const targets = Array.from(
      { length: 10 },
      (_, index) => `item:${910_000 + index}`,
    );
    const batch = await reopened("Outcome ledger batch paper", second, [
      ledger(second, [
        outcome(second, "host-batch", {
          description: "Updated metadata",
          status: "completed",
          origin: "host",
          capability: "zotero.metadata",
          operation: "update_metadata",
          targets,
          doneTargets: targets.slice(0, 8),
          exceptions: [
            {
              targets: targets.slice(8),
              reason: "In a group library you cannot edit",
            },
          ],
        }),
      ]),
    ]);
    try {
      await batch.tp().open();
      await until(
        () => batch.tp().steps().length > 0,
        "the to-do list shows the batch",
      );
      assert.deepEqual(
        batch
          .tp()
          .steps()
          .map((step) => step.label),
        ["Updated metadata · 8 of 10", "2 not done"],
      );
      assert.match(batch.tp().line(), /^Partly done/);
    } finally {
      await api.clickPanelDelete(batch.panel.panelId);
    }
  });

  it("counts a part over every paper of a folder in the to-do list, and maps the folder's size", async function () {
    const panel = await api.renderPanelForItem(fixtures[0].parentItemId);
    const restore = showOnScreen(panel.panelId);
    const handle = await api.startTaskProgressReplay({
      panelId: panel.panelId,
      historyTurns: 0,
      user: {
        selectedCollectionContexts: [
          { collectionId: collection.id, name: collection.name, libraryID },
        ],
      },
    });
    try {
      const tp = () => view(panel.panelId);
      const targets = fixtures
        .slice(0, TITLES.length)
        .map((fixture) => `item:${fixture.parentItemId}`);
      const readAll = `Read each paper in ${collection.name}`;
      const ledger = (done: number): ExecutionCheckpoint => ({
        version: 1,
        executionId: handle.runId,
        conversationKey: handle.conversationKey,
        conversationGeneration: 0,
        tasks: [
          {
            taskId: `${handle.runId}:task:read-all`,
            description: readAll,
            dependencies: [],
            status: "pending",
            journalActionIds: [],
            verifiedReceiptIds: [],
            readEvidenceIds: [],
            materialRefs: [],
            createdAt: 1,
            updatedAt: 2 + done,
            effect: "read",
            origin: "model",
            scope: true,
            targets,
            doneTargets: targets.slice(0, done),
          },
        ],
        createdAt: 1,
        updatedAt: 2 + done,
      });
      await handle.emit(executionCheckpointEvent(undefined, ledger(2)));
      await until(() => {
        api.flushTaskProgress();
        return tp().shown();
      }, "the part shows Task progress");
      await tp().open();
      await until(
        () => {
          api.flushTaskProgress();
          return Object.keys(tp().squares()).length === 4;
        },
        () =>
          `the map names the folder's size: ${JSON.stringify(tp().squares())}`,
      );
      const partText = () =>
        tp()
          .steps()
          .map((step) => [step.label, step.detail].filter(Boolean).join(" "))
          .join(" | ");
      await until(
        () => partText() === `${readAll} · 2 of 4`,
        () => `the to-do list counts the part: ${partText()}`,
      );
      assert.equal(
        api.getTaskProgressSnapshot(handle.conversationKey)?.runState,
        "working",
      );
      // The runtime publishes each later change as a delta.
      const delta = executionCheckpointEvent(ledger(2), ledger(3));
      assert.equal(delta.type, "execution_checkpoint_delta");
      await handle.emit(delta);
      await until(
        () => {
          api.flushTaskProgress();
          return partText() === `${readAll} · 3 of 4`;
        },
        () => `the delta moves the count: ${partText()}`,
      );
      await capture(panel.panelId, "tp-scope-part-partial.png");
    } finally {
      handle.finish();
      restore();
    }
  });
  it("pages a long job over a folder, with Task progress counting each page's papers", async function () {
    const folder = new Zotero.Collection();
    (folder as { libraryID: number }).libraryID = libraryID;
    folder.name = `Drift long job ${Date.now()}`;
    await folder.saveTx();
    const extra: WorkflowTestFixture[] = [];
    try {
      for (const title of ["Drift in the cortex", "Drift in songbirds"]) {
        const fixture = await api.createPaperWithPdfFixture({
          title,
          pdfTitle: title,
          pages: [`${title} evidence.`],
        });
        extra.push(fixture);
      }
      const papers = [...fixtures.slice(0, TITLES.length), ...extra];
      for (const fixture of papers) {
        const paper = Zotero.Items.get(fixture.parentItemId);
        paper.addToCollection(folder.id);
        await paper.saveTx();
      }
      const panel = await api.renderPanelForItem(papers[0].parentItemId);
      const restore = showOnScreen(panel.panelId);
      try {
        const result = await api.exerciseLongJobReplay({
          panelId: panel.panelId,
          collection: {
            collectionId: folder.id,
            name: folder.name,
            libraryID,
          },
          papers: papers.map((fixture) => ({
            itemId: fixture.parentItemId,
            title: Zotero.Items.get(fixture.parentItemId).getField("title"),
          })),
          inputTokenCap: 40_000,
        });
        assert.equal(result.runStatus, "completed", JSON.stringify(result));
        const pages = result.pages.filter(
          (page) => typeof (page as { page?: unknown }).page === "number",
        );
        assert.isAtLeast(pages.length, 2, JSON.stringify(result.pages));
        assert.include(result.pages[result.pages.length - 1], {
          complete: true,
          papers: 6,
        });
        // The job's step counts its papers as each page is read.
        const counts = result.stepLabels.flatMap((label) => {
          const match = / · (\d+) of 6$/.exec(label);
          return match ? [Number(match[1])] : [];
        });
        assert.equal(counts[counts.length - 1], 6, JSON.stringify(result));
        assert.isAtLeast(new Set(counts).size, 3, JSON.stringify(counts));
        assert.deepEqual(
          counts,
          [...counts].sort((a, b) => a - b),
          "the count only advances",
        );
        // The block's first line counts the folder's papers as they are read.
        assert.include(
          result.rowCounts,
          "6 of 6 read",
          JSON.stringify(result.rowCounts),
        );
        assert.equal(
          result.rowCounts[result.rowCounts.length - 1],
          "1 step · 6 papers read",
        );
        await capture(panel.panelId, "tp-long-job-paged.png");
      } finally {
        restore();
        await api.clickPanelDelete(panel.panelId).catch(() => undefined);
      }
    } finally {
      for (const fixture of extra) await api.cleanupFixture(fixture);
      await folder.eraseTx().catch(() => undefined);
    }
  });
});
