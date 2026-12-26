/**
 * Task progress without anything lowering over the chat.
 *
 * A sidebar panel shows the run on its chat box's top edge
 * (`taskProgress/strip.ts`). While the agent works it is one block tucked onto
 * the chat box, a little narrower than it: the running step, the to-do list
 * it opens, and the paper map; the shortcut row gives way to it. At rest it
 * folds into one chip before the shortcuts, which opens the block again. A
 * click on an empty part of the block folds it into the chip at any time;
 * the side pane's header has no Task progress button. A square of the map opens the chat window on
 * the same chat, at that paper.
 *
 * The chat window shows no block above its chat box: the same chip leads its
 * shortcut row in a run too, and it and the window's button open the
 * side panel, which lists To-do, Papers (the map) and the paper rows as
 * three cards.
 */
import { assert } from "chai";
import { executionCheckpointEvent } from "../src/agent/execution/checkpointEvents";
import type { ExecutionCheckpoint } from "../src/agent/types";
import { clickWithRealMouse, pressRealEscape } from "./helpers/realKeys";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

const TITLES = [
  "Representational drift in hippocampal CA1",
  "Stable codes in motor cortex",
  "Drift in olfactory cortex",
  "Place cells across weeks",
  "Synaptic turnover and memory",
  "Engram allocation by excitability",
];

describe("workflow: task progress above the chat box", function () {
  this.timeout(180000);
  const prefs: Array<[string, unknown]> = [
    ["extensions.zotero.llmforzotero.enableAgentMode", true],
    ["extensions.zotero.llmforzotero.lastUsedRuntimeMode", "agent"],
    ["extensions.zotero.llmforzotero.libraryShortcutsHidden", false],
  ];
  const saved = new Map<string, unknown>();
  let api: WorkflowTestApi;
  let win: any;
  let libraryID: number;
  const fixtures: WorkflowTestFixture[] = [];
  const shots: string[] = [];

  async function until(
    check: () => boolean,
    message: string | (() => string),
    timeout = 15000,
  ) {
    const deadline = Date.now() + timeout;
    while (!check() && Date.now() < deadline) await Zotero.Promise.delay(25);
    assert.isTrue(check(), typeof message === "function" ? message() : message);
  }

  const keyOf = (index: number) =>
    `${libraryID}:${fixtures[index].parentItemId}`;

  const paperRef = (index: number) => ({
    libraryID,
    itemId: fixtures[index].parentItemId,
    contextItemId: fixtures[index].pdfAttachmentId,
    title: TITLES[index],
  });

  function steps(handle: {
    runId: string;
    conversationKey: number;
  }): ExecutionCheckpoint {
    const task = (
      id: string,
      description: string,
      status: "completed" | "in_progress" | "pending",
    ) => ({
      taskId: `${handle.runId}:task:${id}`,
      description,
      dependencies: [],
      status,
      journalActionIds: [],
      verifiedReceiptIds: [],
      readEvidenceIds: [],
      materialRefs: [],
      createdAt: 1,
      updatedAt: 2,
      effect: "read" as const,
      origin: "model" as const,
    });
    return {
      version: 1,
      executionId: handle.runId,
      conversationKey: handle.conversationKey,
      conversationGeneration: 0,
      tasks: [
        task("find", "Find the papers on drift", "completed"),
        task("read", "Read each paper", "in_progress"),
        task("compare", "Compare the methods", "pending"),
      ],
      createdAt: 1,
      updatedAt: 2,
    } as ExecutionCheckpoint;
  }

  function readEvent(runId: string, indexes: number[]) {
    const callId = `read-${indexes.join("-")}`;
    return {
      type: "paper_ledger_update" as const,
      callId,
      delta: {
        version: 1 as const,
        callId,
        runId,
        toolName: "library_retrieve",
        papers: indexes.map((index) => ({
          key: keyOf(index),
          libraryID,
          itemId: fixtures[index].parentItemId,
          contextItemId: fixtures[index].pdfAttachmentId,
          title: TITLES[index],
          text: "pdf_text" as const,
          state: "read" as const,
        })),
        reads: indexes.map((index) => ({
          key: keyOf(index),
          callId,
          toolName: "library_retrieve",
          granularity: "passage" as const,
          method: "bm25",
          label: "Results",
          snippet: `${TITLES[index]} measures drift over days.`,
        })),
      },
    };
  }

  const shown = (node: unknown) =>
    Boolean(node) && (node as HTMLElement).getBoundingClientRect().height > 0;

  /** What a person sees of a paper map inside `host`. */
  function mapOf(host: Element) {
    const all = (selector: string) =>
      Array.from(host.querySelectorAll(selector)) as HTMLElement[];
    return {
      grid: () => host.querySelector(".llm-task-map-grid") as HTMLElement,
      squares: () => all(".llm-task-map-square") as HTMLButtonElement[],
      states: () => all(".llm-task-map-square").map((n) => n.dataset.state),
      keyItems: () => all(".llm-task-map-key-item").map((n) => n.textContent),
      tip: () => host.querySelector(".llm-task-map-tip") as HTMLElement,
      note: () => host.querySelector(".llm-task-map-note") as HTMLElement,
      find: () =>
        host.querySelector("button.llm-task-map-icon") as HTMLButtonElement,
      findInput: () =>
        host.querySelector(".llm-task-map-find-input") as HTMLInputElement,
      findCount: () =>
        host.querySelector(".llm-task-map-find-count")?.textContent || "",
    };
  }

  /** What a person sees of the strip in `root`. */
  function stripOf(root: Element) {
    const host = root.querySelector("#llm-task-strip") as HTMLElement;
    return {
      host,
      shown: () => shown(host),
      head: host.querySelector(".llm-task-strip-head") as HTMLButtonElement,
      title: () =>
        host.querySelector(".llm-task-strip-title")?.textContent || "",
      text: () => host.querySelector(".llm-task-strip-text")?.textContent || "",
      stepRows: () =>
        (
          Array.from(
            host.querySelectorAll(".llm-task-todo-step"),
          ) as HTMLElement[]
        ).filter(shown),
      ...mapOf(host),
    };
  }

  /** Nothing of the strip reaches past its box, and the box fits its pane. */
  function assertFits(root: Element, pane: Element, label: string) {
    const strip = stripOf(root);
    const box = strip.host.getBoundingClientRect();
    const outer = pane.getBoundingClientRect();
    assert.isAtLeast(box.left, outer.left - 0.5, `${label}: left edge`);
    assert.isAtMost(box.right, outer.right + 0.5, `${label}: right edge`);
    for (const node of Array.from(
      strip.host.querySelectorAll(
        ".llm-task-strip-head, .llm-task-map-square, .llm-task-map-key-item, .llm-task-todo-step",
      ),
    ) as HTMLElement[]) {
      const rect = node.getBoundingClientRect();
      if (!rect.height) continue;
      assert.isAtLeast(
        rect.left,
        box.left - 0.5,
        `${label}: ${node.className}`,
      );
      assert.isAtMost(
        rect.right,
        box.right + 0.5,
        `${label}: ${node.className}`,
      );
    }
  }

  async function shoot(target: any, node: Element, name: string) {
    const rect = node.getBoundingClientRect();
    const canvas = target.document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas",
    );
    const scale = 2;
    const width = Math.ceil(rect.width);
    const height = Math.ceil(rect.height);
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    context.drawWindow(target, rect.left, rect.top, width, height, "#ffffff");
    const binary = target.atob(canvas.toDataURL("image/png").split(",")[1]);
    const path = `${Zotero.DataDirectory.dir}/${name}.png`;
    await target.IOUtils.write(
      path,
      Uint8Array.from(binary, (char: any) => char.charCodeAt(0)),
    );
    shots.push(path);
  }

  /** A run in the panel: steps declared, two papers read, one being read. */
  async function run(where: { panelId?: string; surface?: "standalone" }) {
    const handle = await api.startTaskProgressReplay({
      ...where,
      historyTurns: 1,
      question: "Compare how these papers measure drift.",
      user: { paperContexts: fixtures.map((_, index) => paperRef(index)) },
    });
    await handle.emit(executionCheckpointEvent(undefined, steps(handle)));
    await handle.emit(readEvent(handle.runId, [0, 1]) as any);
    await handle.emit({
      type: "tool_progress",
      callId: "digest-1",
      work: "summarize_papers",
      completed: 2,
      total: 6,
      failed: 0,
      reading: [fixtures[2].parentItemId, fixtures[3].parentItemId],
    });
    api.flushTaskProgress();
    return handle;
  }

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    win = Zotero.getMainWindow();
    await api.reset();
    for (const [name, value] of prefs) {
      saved.set(name, Zotero.Prefs.get(name, true));
      Zotero.Prefs.set(name, value as never, true);
    }
    libraryID = Zotero.Libraries.userLibraryID;
    for (const title of TITLES)
      fixtures.push(
        await api.createPaperWithPdfFixture({
          title,
          pdfTitle: title,
          pages: [`${title}. Abstract. Drift over days.`],
        }),
      );
  });

  after(async function () {
    await api.closeStandalone().catch(() => undefined);
    await api.reset();
    for (const fixture of fixtures) await api.cleanupFixture(fixture);
    for (const [name, value] of saved) {
      if (value === undefined) Zotero.Prefs.clear(name, true);
      else Zotero.Prefs.set(name, value as never, true);
    }
    Zotero.debug(`TASK_PROGRESS_STRIP_SCREENSHOTS ${JSON.stringify(shots)}`, 1);
  });

  const chatWindow = () => (Zotero as any).LLMForZotero.data.standaloneWindow;
  const progressTab = () =>
    chatWindow()?.document.querySelector(
      ".llm-standalone-side-panel-task-progress",
    ) as HTMLElement | null;
  const progressTabShown = () =>
    Boolean(progressTab()) && progressTab()!.getBoundingClientRect().width > 0;

  it("shows the run in one block above the sidebar's chat box, folded into its chip, and opens a paper in the chat window", async function () {
    await api.closeStandalone().catch(() => undefined);
    const panel = await api.renderPanelForItem(fixtures[0].parentItemId);
    const root = win.document.querySelector(
      `[data-workflow-panel-id="${panel.panelId}"]`,
    ) as HTMLElement;
    const host = root.closest("[data-llm-workflow-test]") as HTMLElement;
    const previous = host.getAttribute("style");
    host.style.left = "0";
    host.style.width = "340px";
    host.style.height = "720px";
    host.style.zIndex = "99999";
    host.style.background = "var(--material-sidepane, #f2f2f2)";
    const main = root.querySelector("#llm-main") as HTMLElement;
    if (main.dataset.conversationKind === "paper") {
      // A paper chat: its own paper alone has no chip; one added paper does.
      const paperChip = () =>
        root.querySelector("#llm-shortcuts > .llm-task-chip") as HTMLElement;
      await api.setTaskProgressComposerContexts({
        panelId: panel.panelId,
        paperContexts: [paperRef(0)],
      });
      api.flushTaskProgress();
      assert.isNotOk(paperChip(), "the chat's own paper alone shows no chip");
      await api.setTaskProgressComposerContexts({
        panelId: panel.panelId,
        paperContexts: [paperRef(0), paperRef(1)],
      });
      await until(
        () => {
          api.flushTaskProgress();
          return /Papers\s*2 in scope/.test(paperChip()?.textContent || "");
        },
        () =>
          `a paper added to a paper chat shows the chip: ${paperChip()?.outerHTML}`,
      );
      await shoot(win, root, "strip-paper-chat-chip");
      await api.setTaskProgressComposerContexts({
        panelId: panel.panelId,
        paperContexts: [],
      });
    }
    if (main.dataset.conversationKind !== "global")
      await api.togglePanelConversationMode(panel.panelId);
    await until(
      () => main.dataset.conversationKind === "global",
      "the panel shows Library chat",
    );
    await api.startNewPanelConversation(panel.panelId, {
      allowReusedDraft: true,
    });
    // A folder with no papers of its own still gets its chip, with the count.
    const folder = new Zotero.Collection();
    (folder as any).libraryID = libraryID;
    folder.name = "Only subfolders";
    await folder.saveTx();
    const lead = () =>
      root.querySelector("#llm-shortcuts > .llm-task-chip") as HTMLElement;
    const block = root.querySelector(".llm-task-strip") as HTMLElement;
    await api.setTaskProgressComposerContexts({
      panelId: panel.panelId,
      collectionContexts: [
        { collectionId: folder.id, name: folder.name, libraryID },
      ],
    });
    await until(
      () => {
        api.flushTaskProgress();
        return /0 in scope/.test(lead()?.textContent || "");
      },
      () => `an empty folder shows its chip: ${lead()?.outerHTML}`,
    );
    lead().click();
    assert.isTrue(block.hidden, "with no papers there is no block to open");
    await shoot(win, root, "strip-side-empty-folder");

    // Papers in the context bar: the chip is there before any question, and
    // the block grows out of it.
    await api.setTaskProgressComposerContexts({
      panelId: panel.panelId,
      paperContexts: fixtures.map((_, index) => paperRef(index)),
    });
    await until(
      () => {
        api.flushTaskProgress();
        return /Papers\s*6 in scope/.test(lead()?.textContent || "");
      },
      () => `the papers show their chip: ${lead()?.outerHTML}`,
    );
    {
      // The lit edge always answers. With the chip in the row it hides and
      // shows the shortcuts; with the block in the row's place it folds the
      // block and the shortcuts are back.
      const rowEl = root.querySelector("#llm-shortcuts") as HTMLElement;
      const edgeEl = root.querySelector(
        ".llm-shortcut-edge",
      ) as HTMLButtonElement;
      const shortcutsShown = () =>
        main.dataset.shortcutsHidden === "false" &&
        (
          Array.from(
            rowEl.querySelectorAll(".llm-shortcut-btn:not(.llm-shortcut-lead)"),
          ) as HTMLElement[]
        ).some((node) => node.getBoundingClientRect().width > 0);
      const edgeOnTop = () => {
        const box = edgeEl.getBoundingClientRect();
        return (
          box.width > 0 &&
          win.document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          ) === edgeEl
        );
      };
      assert.isTrue(shortcutsShown(), "shortcuts beside the chip");
      assert.isTrue(edgeOnTop());
      edgeEl.click();
      await Zotero.Promise.delay(300);
      assert.isFalse(shortcutsShown(), "the edge hides the shortcuts");
      assert.isTrue(shown(lead()), "the chip stays");
      edgeEl.click();
      await Zotero.Promise.delay(300);
      assert.isTrue(shortcutsShown(), "the edge shows them again");
      lead().click();
      await Zotero.Promise.delay(500);
      assert.isFalse(block.hidden);
      assert.isTrue(edgeOnTop(), "the edge is there while the block is open");
      assert.equal(edgeEl.getAttribute("aria-label"), "Show shortcuts");
      edgeEl.click();
      await Zotero.Promise.delay(500);
      assert.isTrue(block.hidden, "the edge folds the block");
      assert.isTrue(shortcutsShown(), "and the shortcuts are back");
      // Shortcuts hidden, block opened and folded by the edge: back too.
      edgeEl.click();
      await Zotero.Promise.delay(300);
      assert.isFalse(shortcutsShown());
      lead().click();
      await Zotero.Promise.delay(500);
      edgeEl.click();
      await Zotero.Promise.delay(500);
      assert.isTrue(block.hidden);
      assert.isTrue(shortcutsShown(), "the edge brings hidden shortcuts back");
    }
    lead().click();
    assert.isFalse(block.hidden, "the chip opens the block");
    if (!win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      assert.lengthOf(block.getAnimations(), 1, "it grows out of the chip");
      await Zotero.Promise.delay(150);
      await shoot(win, root, "strip-side-opening");
    }
    await Zotero.Promise.delay(460);
    assert.lengthOf(block.getAnimations(), 0);
    (block.querySelector(".llm-task-strip-head") as HTMLElement).click();
    assert.isFalse(block.hidden, "it shrinks back before it goes");
    await Zotero.Promise.delay(460);
    assert.isTrue(block.hidden, "and folds into the chip");
    assert.isOk(lead());
    await folder.eraseTx();

    const handle = await run({ panelId: panel.panelId });
    let finished = false;
    try {
      const strip = stripOf(root);
      await until(
        () => {
          api.flushTaskProgress();
          return strip.shown() && strip.squares().length === TITLES.length;
        },
        () =>
          `the block shows one square per paper: ${strip.host.outerHTML.slice(0, 600)}`,
      );
      {
        // While the agent works a ring spins by the step name, level with it.
        const ring = strip.host.querySelector(
          ".llm-task-strip-ring",
        ) as HTMLElement;
        const name = strip.host.querySelector(
          ".llm-task-strip-title",
        ) as HTMLElement;
        assert.isTrue(shown(ring), "the ring shows in a run");
        const ringBox = ring.getBoundingClientRect();
        const nameBox = name.getClientRects()[0];
        assert.closeTo(
          ringBox.top + ringBox.height / 2,
          nameBox.top + nameBox.height / 2,
          2,
          "level with the step name",
        );
        assert.isBelow(ringBox.right, nameBox.left, "before the step name");
      }
      const composer = root.querySelector(".llm-input-section") as HTMLElement;
      const box = strip.host.getBoundingClientRect();
      const composerBox = composer.getBoundingClientRect();
      // Tucked in: flush on the chat box's top edge, 14px in on each side.
      assert.closeTo(box.bottom, composerBox.top, 0.6, "on the top edge");
      assert.closeTo(box.left, composerBox.left + 14, 0.6, "left inset");
      assert.closeTo(box.right, composerBox.right - 14, 0.6, "right inset");
      // The chat keeps its last message clear of the block.
      await until(
        () =>
          parseFloat(main.style.getPropertyValue("--llm-composer-overlay")) >=
          composerBox.height + box.height - 1,
        "the chat makes room for the block",
      );
      // Nothing lowers over the chat.
      assert.isTrue(
        (root.querySelector("#llm-task-progress") as HTMLElement).hidden,
        "the old row stays out of the chat",
      );

      // The block stands in the shortcut row's place; the edge stays, to
      // bring the shortcuts back.
      const shortcuts = root.querySelector("#llm-shortcuts") as HTMLElement;
      const edge = root.querySelector(".llm-shortcut-edge") as HTMLElement;
      const chip = () =>
        shortcuts.querySelector(":scope > .llm-task-chip") as HTMLElement;
      assert.equal(main.dataset.shortcutsHidden, "true", "the row gives way");
      assert.isNotOk(chip(), "no chip while the block is open");
      assert.isFalse(edge.hidden, "the edge stays");

      // One line: the running step and the papers read.
      assert.equal(strip.title(), "Read each paper");
      assert.equal(strip.text(), "2 of 6 read");
      assert.equal(strip.states().join(), "read,read,now,now,wait,wait");
      assert.deepEqual(strip.keyItems(), [
        "Waiting 2",
        "Reading now 2",
        "Read 2",
      ]);
      assert.lengthOf(strip.stepRows(), 0, "the to-do list starts closed");
      assertFits(root, root, "running");
      await shoot(win, root, "strip-side");

      // The line opens the to-do list in place.
      strip.head.click();
      assert.lengthOf(strip.stepRows(), 3);
      assert.isAtMost(
        strip.stepRows()[2].getBoundingClientRect().bottom,
        strip.grid().getBoundingClientRect().top + 0.5,
        "the steps sit between the line and the map",
      );
      assertFits(root, root, "open to-do");
      await shoot(win, root, "strip-side-todo");
      strip.head.click();
      assert.lengthOf(strip.stepRows(), 0);

      // A square's pop-up card: the paper, its state, and everything read
      // of it, right above its own square with a tail pointing at it.
      const card = () => strip.tip();
      const tail = () =>
        root.querySelector(".llm-task-map-tail") as HTMLElement;
      const over = (node: Element) =>
        node.dispatchEvent(new win.MouseEvent("mouseover", { bubbles: true }));
      // A second passage of the first paper: the card lists both.
      await handle.emit({
        type: "paper_ledger_update",
        callId: "read-more",
        delta: {
          version: 1,
          callId: "read-more",
          runId: handle.runId,
          toolName: "library_retrieve",
          papers: [],
          reads: [
            {
              key: keyOf(0),
              callId: "read-more",
              toolName: "library_retrieve",
              granularity: "passage",
              method: "bm25",
              label: "Discussion",
              snippet: `A second passage about remapping across weeks. ${"The population code keeps its geometry while single cells change their tuning from one session to the next. ".repeat(4)}`,
            },
          ],
        },
      } as any);
      api.flushTaskProgress();
      over(strip.squares()[0]);
      assert.isFalse(card().hidden, "the card shows on hover");
      assert.include(card().textContent || "", TITLES[0]);
      const entryTexts = () =>
        (
          Array.from(
            card().querySelectorAll(".llm-task-map-card-text"),
          ) as HTMLElement[]
        ).map((node) => node.textContent || "");
      assert.lengthOf(entryTexts(), 2, `every passage: ${card().textContent}`);
      assert.include(entryTexts().join(" "), "A second passage");
      assert.lengthOf(
        card().querySelectorAll(".llm-task-map-card-link"),
        2,
        "each passage has its Source",
      );
      {
        const cardBox = card().getBoundingClientRect();
        const squareBox = strip.squares()[0].getBoundingClientRect();
        const paneBox = root.getBoundingClientRect();
        assert.closeTo(
          cardBox.bottom,
          squareBox.top - 11,
          1.5,
          "by its square",
        );
        assert.isAtLeast(cardBox.left, paneBox.left, "inside the pane");
        assert.isAtMost(cardBox.right, paneBox.right, "inside the pane");
        assert.isAtLeast(cardBox.top, paneBox.top, "inside the pane");
        assert.isBelow(cardBox.width, paneBox.width - 20, "not the full width");
        assert.closeTo(
          cardBox.width,
          strip.host.getBoundingClientRect().width * 0.9,
          1.5,
          "nine tenths of the block",
        );
        const tailBox = tail().getBoundingClientRect();
        assert.isFalse(tail().hidden, "the tail shows");
        assert.closeTo(
          tailBox.left + tailBox.width / 2,
          squareBox.left + squareBox.width / 2,
          1.5,
          "the tail points at the square",
        );
        // One surface with the block: the same colour, not a white panel.
        const style = win.getComputedStyle(card());
        const block = win.getComputedStyle(strip.host);
        assert.equal(style.backgroundImage, block.backgroundImage);
        assert.equal(style.backgroundColor, block.backgroundColor);
        assert.equal(strip.squares()[0].dataset.card, "true", "ringed");
      }
      await shoot(win, root, "strip-side-hover");
      {
        // A long passage shows three lines; a click shows all of it, and
        // another click folds it again.
        const texts = Array.from(
          card().querySelectorAll(".llm-task-map-card-text"),
        ) as HTMLElement[];
        const long = texts[1];
        const line = parseFloat(win.getComputedStyle(long).lineHeight);
        assert.equal(texts[0].dataset.long, "false", "a short one is whole");
        assert.equal(long.dataset.long, "true");
        assert.closeTo(long.clientHeight, 3 * line, 2, "three lines of it");
        long.click();
        assert.equal(long.dataset.open, "true");
        assert.isAbove(long.clientHeight, 5 * line, "a click shows all of it");
        assert.isFalse(card().hidden);
        await shoot(win, root, "strip-pop-passage-open");
        long.click();
        assert.closeTo(long.clientHeight, 3 * line, 2, "and folds it again");
      }
      {
        // The card opens short and scrolls; its top handle drags it taller
        // or shorter, and a double-click goes back.
        const body = card().querySelector(
          ".llm-task-map-card-body",
        ) as HTMLElement;
        const grip = card().querySelector(
          ".llm-task-map-card-grip",
        ) as HTMLElement;
        const font = parseFloat(win.getComputedStyle(card()).fontSize);
        const height = () => card().getBoundingClientRect().height;
        const bottom = () => card().getBoundingClientRect().bottom;
        const opened = height();
        const rest = bottom();
        assert.isAtMost(
          opened,
          root.getBoundingClientRect().height * 0.6 + 1,
          "no taller than its default",
        );
        assert.closeTo(
          body.scrollHeight,
          body.clientHeight,
          1.5,
          "both passages show without scrolling",
        );
        {
          // The chat's "latest" arrow never shows through the card.
          const latest = root.querySelector("#llm-chat-latest") as HTMLElement;
          const was = latest.hidden;
          latest.hidden = false;
          const box = latest.getBoundingClientRect();
          const cardBox = card().getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = Math.min(box.top + box.height / 2, cardBox.bottom - 4);
          const covered =
            x > cardBox.left && x < cardBox.right && y > cardBox.top;
          const hit = win.document.elementFromPoint(x, y) as Element | null;
          latest.hidden = was;
          assert.isTrue(
            covered,
            `the arrow is behind the card: ${box.top} ${box.height} ${cardBox.top} ${cardBox.bottom}`,
          );
          assert.isTrue(
            card().contains(hit),
            `the card is on top: ${hit?.className}`,
          );
        }
        const drag = (by: number) => {
          const box = grip.getBoundingClientRect();
          const at = { clientX: box.left + 20, clientY: box.top + 4 };
          grip.dispatchEvent(
            new win.MouseEvent("mousedown", {
              bubbles: true,
              button: 0,
              ...at,
            }),
          );
          win.document.dispatchEvent(
            new win.MouseEvent("mousemove", {
              bubbles: true,
              ...at,
              clientY: at.clientY - by,
            }),
          );
          // Mid-drag the pointer is off the card: it must stay.
          strip.grid().dispatchEvent(new win.MouseEvent("mouseleave"));
          win.document.dispatchEvent(
            new win.MouseEvent("mouseup", { bubbles: true }),
          );
        };
        drag(-60);
        assert.closeTo(height(), opened - 60, 1.5, "dragged shorter");
        assert.isAbove(body.scrollHeight, body.clientHeight, "it scrolls");
        assert.closeTo(bottom(), rest, 1, "its lower edge stays by the square");
        assert.isFalse(card().hidden, "the card stays through a drag");
        await shoot(win, root, "strip-pop-short");
        drag(400);
        assert.closeTo(
          body.scrollHeight,
          body.clientHeight,
          1.5,
          "dragged up it shows everything, and no more",
        );
        assert.isAtLeast(
          card().getBoundingClientRect().top,
          root.getBoundingClientRect().top,
        );
        grip.dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true }));
        assert.closeTo(height(), opened, 1, "a double-click resets it");

        // The side edges drag its width; the edge follows the pointer.
        const side = (name: string) =>
          card().querySelector(
            `.llm-task-map-card-side[data-side="${name}"]`,
          ) as HTMLElement;
        const pull = (name: string, toX: number) => {
          const box = side(name).getBoundingClientRect();
          const at = { clientX: box.left + 3, clientY: box.top + 10 };
          side(name).dispatchEvent(
            new win.MouseEvent("mousedown", {
              bubbles: true,
              button: 0,
              ...at,
            }),
          );
          win.document.dispatchEvent(
            new win.MouseEvent("mousemove", {
              bubbles: true,
              ...at,
              clientX: toX,
            }),
          );
          win.document.dispatchEvent(
            new win.MouseEvent("mouseup", { bubbles: true }),
          );
        };
        const wide = card().getBoundingClientRect().width;
        const blockBox = strip.host.getBoundingClientRect();
        const target = card().getBoundingClientRect().right + 30;
        pull("right", target);
        assert.closeTo(
          card().getBoundingClientRect().right,
          Math.min(target, blockBox.right),
          1.5,
          "the right edge follows the pointer",
        );
        assert.isAbove(card().getBoundingClientRect().width, wide + 10);
        assert.isAtMost(
          card().getBoundingClientRect().right,
          blockBox.right + 0.5,
        );
        assert.isAtLeast(
          card().getBoundingClientRect().left,
          blockBox.left - 0.5,
        );
        {
          const sq = strip.squares()[0].getBoundingClientRect();
          const tb = tail().getBoundingClientRect();
          assert.closeTo(
            tb.left + tb.width / 2,
            sq.left + sq.width / 2,
            1.5,
            "the tail stays on the square",
          );
        }
        await shoot(win, root, "strip-pop-wider");
        pull("right", blockBox.left + 100);
        assert.closeTo(
          card().getBoundingClientRect().width,
          260,
          1.5,
          "no narrower than its smallest width",
        );
        side("right").dispatchEvent(
          new win.MouseEvent("dblclick", { bubbles: true }),
        );
        assert.closeTo(
          card().getBoundingClientRect().width,
          wide,
          1,
          "a double-click resets the width",
        );
        // The first square's outline has its room inside the scrolling map,
        // which would cut it.
        {
          const map = strip.grid().getBoundingClientRect();
          const first = strip.squares()[0].getBoundingClientRect();
          assert.isAtLeast(first.left - map.left, 3, "room at the left");
          assert.isAtLeast(first.top - map.top, 3, "room above");
        }
        // The left edge follows the pointer step by step, also where the card
        // rests against the block's left side; the right edge stays.
        strip.squares()[4].click();
        pull("right", blockBox.right + 20);
        const start = card().getBoundingClientRect();
        assert.closeTo(start.left, blockBox.left, 1.5, "as wide as the block");
        const edge = side("left").getBoundingClientRect();
        const move = (type: string, clientX: number, target: EventTarget) =>
          target.dispatchEvent(
            new win.MouseEvent(type, {
              bubbles: true,
              button: 0,
              clientX,
              clientY: edge.top + 10,
            }),
          );
        move("mousedown", edge.left + 3, side("left"));
        for (const step of [2, 6, 12, 16, 9]) {
          move("mousemove", edge.left + 3 + step, win.document);
          const now = card().getBoundingClientRect();
          assert.closeTo(now.left, start.left + step, 1.5, `left at ${step}`);
          assert.closeTo(now.right, start.right, 1.5, `right at ${step}`);
        }
        move("mouseup", edge.left + 12, win.document);
        assert.closeTo(
          card().getBoundingClientRect().left,
          start.left + 9,
          1.5,
          "the card stays where the drag left it",
        );
        side("left").dispatchEvent(
          new win.MouseEvent("dblclick", { bubbles: true }),
        );
        assert.closeTo(card().getBoundingClientRect().width, wide, 1);
        strip.squares()[4].click();
        strip
          .squares()[0]
          .dispatchEvent(new win.MouseEvent("mouseover", { bubbles: true }));
      }
      // The pointer moves up into the card: it stays, so its links work.
      strip.grid().dispatchEvent(new win.MouseEvent("mouseleave"));
      card().dispatchEvent(new win.MouseEvent("mouseenter"));
      await Zotero.Promise.delay(400);
      assert.isFalse(card().hidden, "the card stays under the pointer");
      let opened: any = null;
      const onOpen = (event: Event) => {
        opened = (event as CustomEvent).detail;
        event.stopImmediatePropagation();
      };
      win.addEventListener("llm-task-progress-open-passage", onOpen, true);
      (card().querySelector(".llm-task-map-card-link") as HTMLElement).click();
      win.removeEventListener("llm-task-progress-open-passage", onOpen, true);
      assert.equal(opened?.itemId, fixtures[0].parentItemId, "Source opens it");
      assert.isTrue(strip.shown(), "a click in the card folds nothing");
      // Away from both, it goes after a moment.
      card().dispatchEvent(new win.MouseEvent("mouseleave"));
      await Zotero.Promise.delay(400);
      assert.isTrue(card().hidden, "the card goes when the pointer leaves");
      assert.isTrue(tail().hidden);
      // A click on the square keeps it open; ✕ closes it.
      over(strip.squares()[1]);
      strip.squares()[1].click();
      strip.grid().dispatchEvent(new win.MouseEvent("mouseleave"));
      await Zotero.Promise.delay(400);
      assert.isFalse(card().hidden, "a clicked square keeps its card");
      assert.include(card().textContent || "", TITLES[1]);
      assert.isNotOk(chatWindow(), "nothing opens outside the side pane");
      (card().querySelector(".llm-task-map-card-close") as HTMLElement).click();
      assert.isTrue(card().hidden, "✕ closes it");
      // A reader's summary is plain text, and one that failed is one grey
      // line: only words taken from the paper carry the quote bar.
      await handle.emit({
        type: "paper_ledger_update",
        callId: "digest-parts",
        delta: {
          version: 1,
          callId: "digest-parts",
          runId: handle.runId,
          toolName: "summarize_papers",
          papers: [],
          reads: [
            {
              key: keyOf(1),
              callId: "digest-parts",
              toolName: "summarize_papers",
              granularity: "digest",
              partId: "a",
              label: "How drift is measured",
              snippet: "It tracks the same cells over days.",
            },
            {
              key: keyOf(1),
              callId: "digest-parts",
              toolName: "summarize_papers",
              granularity: "digest",
              partId: "b",
              label: "For each of the five papers in the selected set",
            },
          ],
        },
      } as any);
      api.flushTaskProgress();
      over(strip.squares()[1]);
      {
        const kinds = (
          Array.from(
            card().querySelectorAll(".llm-task-map-card-entry"),
          ) as HTMLElement[]
        ).map((node) => [
          node.dataset.kind,
          win.getComputedStyle(node).borderLeftWidth,
        ]);
        assert.deepInclude(kinds, ["summary", "0px"], JSON.stringify(kinds));
        assert.deepInclude(kinds, ["read", "2px"], JSON.stringify(kinds));
        const text = card().textContent || "";
        assert.include(text, "It tracks the same cells over days.");
        assert.include(text, "Summary failed");
        assert.notInclude(text, "For each of the five papers");
        assert.lengthOf(
          card().querySelectorAll(".llm-task-map-card-entry"),
          2,
          "a failure is not an entry",
        );
        await shoot(win, root, "strip-pop-summary");
      }
      strip.grid().dispatchEvent(new win.MouseEvent("mouseleave"));
      await Zotero.Promise.delay(400);

      // A paper not read yet says so in the same card.
      over(strip.squares()[5]);
      assert.include(card().textContent || "", "Not read yet");
      assert.lengthOf(card().querySelectorAll(".llm-task-map-card-link"), 0);
      strip.grid().dispatchEvent(new win.MouseEvent("mouseleave"));
      await Zotero.Promise.delay(400);

      // A click with the mouse leaves the keyboard on the panel, not on the
      // square: Escape still closes the card, and typing in the chat box is
      // not interrupted by it.
      win.focus();
      clickWithRealMouse(strip.squares()[1]);
      await until(() => shown(card()), "a click opens the card");
      pressRealEscape();
      await until(() => !shown(card()), "Escape closes it", 1000);
      clickWithRealMouse(strip.squares()[1]);
      await until(() => shown(card()), "the card opens again");
      const input = root.querySelector("#llm-input") as HTMLTextAreaElement;
      input.focus();
      pressRealEscape();
      await until(() => !shown(card()), "Escape closes it from the box", 1000);
      assert.equal(win.document.activeElement, input, "the keyboard stays");

      // An open card is fitted again when its pane gets narrower.
      clickWithRealMouse(strip.squares()[1]);
      await until(() => shown(card()), "the card opens for the resize");
      strip.host.style.maxWidth = "290px";
      await until(
        () =>
          card().getBoundingClientRect().right <=
            strip.host.getBoundingClientRect().right + 0.5 &&
          card().getBoundingClientRect().left >=
            strip.host.getBoundingClientRect().left - 0.5,
        "the card stays inside the narrower block",
        2000,
      );
      strip.host.style.maxWidth = "";
      pressRealEscape();
      await until(() => !shown(card()), "Escape closes the fitted card", 1000);

      // The search takes the line's place and fades what does not match.
      strip.find().click();
      assert.isFalse(shown(strip.head), "the search replaces the line");
      strip.findInput().value = "cortex";
      strip
        .findInput()
        .dispatchEvent(new win.Event("input", { bubbles: true }));
      assert.equal(strip.findCount(), "2 found");
      assert.deepEqual(
        strip.squares().map((node) => node.dataset.dim === "true"),
        [true, false, false, true, true, true],
      );
      await shoot(win, root, "strip-side-search");
      strip
        .findInput()
        .dispatchEvent(
          new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      assert.isTrue(strip.squares().every((node) => !node.dataset.dim));
      assert.isTrue(shown(strip.head));

      // The header's Task progress button takes the block away and brings
      // it back; taken away, the button is a ring of the run.
      const PRESENT = "extensions.zotero.llmforzotero.taskProgressStripShown";
      const button = root.querySelector(
        "#llm-task-progress-toggle",
      ) as HTMLButtonElement;
      assert.isTrue(shown(button));
      assert.equal(button.getAttribute("aria-pressed"), "true");
      assert.isUndefined(button.dataset.ring, "no ring while progress shows");
      button.click();
      assert.isFalse(strip.shown(), "the button takes the block away");
      assert.isNotOk(chip(), "and leaves no chip");
      assert.equal(button.getAttribute("aria-pressed"), "false");
      assert.equal(button.dataset.ring, "0.333");
      assert.isFalse(Zotero.Prefs.get(PRESENT, true) as boolean, "remembered");
      assert.equal(main.dataset.shortcutsHidden, "false", "the row is back");
      button.click();
      assert.isTrue(strip.shown(), "the button brings the block back");
      assert.equal(button.getAttribute("aria-pressed"), "true");
      assert.isTrue(Zotero.Prefs.get(PRESENT, true) as boolean);
      // A click on an empty part of the block folds it into the chip.
      strip.host.click();
      await Zotero.Promise.delay(460); // the block folds or opens in motion
      assert.isFalse(strip.shown(), "an empty click folds the block");
      assert.isTrue(shown(chip()), "into the chip");
      assert.equal(
        chip().querySelector(".llm-task-chip-title")?.textContent,
        "Read each paper",
      );
      assert.equal(
        chip().querySelector(".llm-task-chip-text")?.textContent,
        "2 of 6 read",
      );
      assert.equal(
        (chip().querySelector(".llm-task-chip-icon") as HTMLElement).dataset
          .icon,
        "ring",
      );
      assert.equal(main.dataset.shortcutsHidden, "false", "the row is back");
      await Zotero.Promise.delay(300);
      await shoot(win, root, "strip-side-hidden");
      // The chip's x is closed at rest and grows out at its very left on
      // hover; a click on it takes the chip away, and the button restores it.
      {
        const x = chip().querySelector(".llm-task-chip-x") as HTMLElement;
        assert.strictEqual(chip().firstElementChild, x, "the x leads the chip");
        assert.isBelow(x.getBoundingClientRect().width, 1, "closed at rest");
        const utils = win.windowUtils;
        const box = chip().getBoundingClientRect();
        utils.sendMouseEvent(
          "mousemove",
          box.left + box.width / 2,
          box.top + box.height / 2,
          0,
          0,
          0,
        );
        await Zotero.Promise.delay(350);
        if (chip().matches(":hover")) {
          assert.isAbove(x.getBoundingClientRect().width, 8, "open on hover");
          assert.isAtMost(
            chip().getBoundingClientRect().right,
            root.getBoundingClientRect().right,
          );
          await shoot(win, root, "strip-chip-x");
        }
        x.click();
        assert.isNotOk(chip(), "the x takes the chip away");
        assert.isFalse(strip.shown(), "and opens nothing");
        assert.isFalse(Zotero.Prefs.get(PRESENT, true) as boolean);
        assert.equal(button.getAttribute("aria-pressed"), "false");
        button.click();
        assert.isTrue(shown(chip()), "the button restores the chip");
      }
      // The chip opens the block again.
      chip().click();
      assert.isTrue(strip.shown(), "the chip opens the block");
      await Zotero.Promise.delay(460); // the block folds or opens in motion

      // The answer is in: the block folds into a chip before the shortcuts.
      handle.finish();
      finished = true;
      await until(
        () => {
          api.flushTaskProgress();
          return shown(chip());
        },
        () =>
          `the block folds into a chip: ${shortcuts.outerHTML.slice(0, 600)}`,
      );
      const chipTitle = () =>
        chip().querySelector(".llm-task-chip-title")?.textContent || "";
      const chipText = () =>
        chip().querySelector(".llm-task-chip-text")?.textContent || "";
      assert.match(chipTitle(), /^(Done|Stopped)$/);
      assert.match(chipText(), /^\d papers read$/);
      assert.isFalse(strip.shown(), "no block at rest");
      assert.equal(main.dataset.shortcutsHidden, "false", "the row is back");
      assert.isFalse(edge.hidden, "the edge works again");
      assert.strictEqual(
        shortcuts.firstElementChild,
        chip(),
        "it leads the row",
      );
      const paneBox = root.getBoundingClientRect();
      assert.isAtLeast(chip().getBoundingClientRect().left, paneBox.left - 0.5);
      assert.isAtMost(
        chip().getBoundingClientRect().right,
        paneBox.right + 0.5,
      );
      const firstShortcut = shortcuts.querySelector(
        ".llm-shortcut-line .llm-shortcut-btn",
      ) as HTMLElement;
      assert.isOk(firstShortcut, "library chat has shortcuts");
      assert.closeTo(
        chip().getBoundingClientRect().top,
        firstShortcut.getBoundingClientRect().top,
        0.6,
        "level with the shortcuts",
      );
      assert.closeTo(
        chip().getBoundingClientRect().height,
        firstShortcut.getBoundingClientRect().height,
        0.6,
        "as tall as a shortcut",
      );
      assert.isAtLeast(
        firstShortcut.getBoundingClientRect().left,
        chip().getBoundingClientRect().right,
        "the shortcuts follow it",
      );
      // The row fades in as it comes back.
      await Zotero.Promise.delay(300);
      await shoot(win, root, "strip-side-done");

      // Hiding the shortcuts leaves the chip alone in the row.
      edge.click();
      assert.equal(shortcuts.dataset.onlyLead, "true");
      assert.equal(main.dataset.shortcutsHidden, "false", "the row stays");
      assert.isTrue(shown(chip()), "the chip stays");
      assert.isTrue(
        (
          Array.from(
            shortcuts.querySelectorAll(".llm-shortcut-line .llm-shortcut-btn"),
          ) as HTMLElement[]
        ).every((node) => !shown(node)),
        "the shortcuts are hidden",
      );
      await Zotero.Promise.delay(300);
      await shoot(win, root, "strip-side-done-chip-only");
      edge.click();
      assert.isUndefined(shortcuts.dataset.onlyLead);

      // A click on an empty part of the block folds it into the chip.
      chip().click();
      await Zotero.Promise.delay(460);
      assert.isTrue(strip.shown());
      assert.isTrue(
        (strip.host.querySelector(".llm-task-strip-ring") as HTMLElement)
          .hidden,
        "no ring once the agent has finished",
      );
      strip.host.click();
      await Zotero.Promise.delay(460);
      assert.isFalse(strip.shown(), "an empty click folds the block");
      assert.isTrue(shown(chip()), "into the chip");

      // The chip opens the block in the row's place; its line folds it back.
      chip().click();
      assert.isTrue(strip.shown(), "the chip opens the block");
      assert.match(strip.title(), /^(Done|Stopped)$/);
      assert.match(strip.text(), /^3 steps · \d papers read$/);
      assert.isTrue(shown(strip.grid()), "with the map");
      assert.lengthOf(strip.stepRows(), 3);
      const checkMarks = (when: string) => {
        // A finished step: a tick that stands out, centred on its first line.
        const step = root.querySelector(
          '.llm-task-strip .llm-task-todo-step[data-status="completed"]',
        ) as HTMLElement;
        const mark = step.querySelector(".llm-task-todo-mark") as HTMLElement;
        const label = step.querySelector(".llm-task-todo-label") as HTMLElement;
        assert.isOk(mark.querySelector("svg path"), "the tick is drawn");
        const style = win.getComputedStyle(mark);
        assert.notEqual(style.color, style.backgroundColor, "and stands out");
        const line = label.getClientRects()[0] || label.getBoundingClientRect();
        const firstLine = Math.min(
          line.height,
          parseFloat(win.getComputedStyle(label).lineHeight) || line.height,
        );
        const box = mark.getBoundingClientRect();
        assert.closeTo(
          box.top + box.height / 2,
          line.top + firstLine / 2,
          1.5,
          `the mark is centred on the first line of its step (${when})`,
        );
      };
      checkMarks("large text");
      {
        // Normal text size in a pane narrow enough to wrap the steps.
        const scale = main.style.getPropertyValue("--llm-font-scale");
        main.style.setProperty("--llm-font-scale", "1");
        host.style.width = "250px";
        await Zotero.Promise.delay(460);
        checkMarks("normal text, wrapped");
        assertFits(root, root, "done, opened, normal text");
        await shoot(win, root, "strip-side-done-open-100");
        main.style.setProperty("--llm-font-scale", scale);
        host.style.width = "340px";
        await Zotero.Promise.delay(200);
      }
      assert.isAtLeast(
        strip.squares()[0].getBoundingClientRect().top -
          (
            root.querySelector(".llm-task-strip .llm-task-todo") as HTMLElement
          ).getBoundingClientRect().bottom,
        8,
        "the to-do list is clear of the paper map",
      );
      assert.isNotOk(chip(), "the chip is gone while the block is open");
      assert.equal(main.dataset.shortcutsHidden, "true");
      assertFits(root, root, "done, opened");
      await Zotero.Promise.delay(460); // the opening motion ends
      await shoot(win, root, "strip-side-done-open");
      {
        // The chat follows the block down, and nothing jumps when it ends.
        const chatBox = root.querySelector("#llm-chat-box") as HTMLElement;
        const last = () =>
          chatBox.lastElementChild!.getBoundingClientRect().bottom;
        chatBox.scrollTop = chatBox.scrollHeight;
        await Zotero.Promise.delay(60);
        const open = last();
        strip.head.click();
        const started = last();
        // What the block holds is gone early in the fold: only its plain
        // shape shrinks into the chip.
        await Zotero.Promise.delay(90);
        if (!win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          for (const child of Array.from(strip.host.children) as HTMLElement[])
            assert.isBelow(
              Number(win.getComputedStyle(child).opacity),
              0.05,
              `no text shows while the block shrinks: ${child.className}`,
            );
          await shoot(win, root, "strip-side-folding");
        }
        const moving = chatBox.getAnimations().length;
        await Zotero.Promise.delay(60);
        const midway = last();
        await Zotero.Promise.delay(310);
        const settled = last();
        const report = `open ${open} started ${started} midway ${midway} settled ${settled} animations ${moving}`;
        if (!win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          assert.isAbove(settled, open + 4, `the chat moved down: ${report}`);
          assert.equal(moving, 1, `in motion: ${report}`);
          assert.closeTo(started, open, 2, `it starts where it was: ${report}`);
          assert.isAbove(midway, open + 1, `it is on its way: ${report}`);
          assert.isBelow(
            midway,
            settled + 0.5,
            `not past its place: ${report}`,
          );
        }
      }
      assert.isFalse(strip.shown(), "the line folds the block");
      assert.isTrue(shown(chip()), "into the chip again");

      // In a wide pane the chip and the shortcuts are centred as one group.
      host.style.width = "720px";
      await Zotero.Promise.delay(300);
      {
        const buttons = (
          Array.from(
            shortcuts.querySelectorAll(".llm-shortcut-btn"),
          ) as HTMLElement[]
        ).filter(shown);
        const left = buttons[0].getBoundingClientRect().left;
        const right = buttons[buttons.length - 1].getBoundingClientRect().right;
        const rowBox = shortcuts.getBoundingClientRect();
        assert.strictEqual(buttons[0], chip(), "the chip leads");
        assert.closeTo(
          (left + right) / 2,
          rowBox.left + rowBox.width / 2,
          4,
          "the group is centred",
        );
        assert.closeTo(
          buttons[1].getBoundingClientRect().left -
            chip().getBoundingClientRect().right,
          buttons[2].getBoundingClientRect().left -
            buttons[1].getBoundingClientRect().right,
          0.6,
          "the chip is spaced like a shortcut",
        );
        const title = chip()
          .querySelector(".llm-task-chip-title")!
          .getBoundingClientRect();
        const text = chip()
          .querySelector(".llm-task-chip-text")!
          .getBoundingClientRect();
        assert.closeTo(text.left - title.right, 5, 1, "a space in the chip");
        assert.isFalse(
          shortcuts
            .querySelector(".llm-shortcut-line")!
            .classList.contains("has-more-after"),
          "a line that fits does not fade out",
        );
        await shoot(win, root, "strip-side-wide-chip");
      }
      {
        // The pop-up card as most people see it: a wide pane, normal text
        // size, light and dark, at the first, a middle and the last square.
        const scale = main.style.getPropertyValue("--llm-font-scale");
        main.style.setProperty("--llm-font-scale", "1");
        const DARK = "ui.systemUsesDarkTheme";
        const hadDark = Services.prefs.prefHasUserValue(DARK)
          ? Services.prefs.getIntPref(DARK)
          : null;
        try {
          chip().click();
          await Zotero.Promise.delay(460);
          assert.isTrue(strip.shown(), "the chip opens the block when wide");
          const card = () => strip.tip();
          const tail = () =>
            root.querySelector(".llm-task-map-tail") as HTMLElement;
          for (const dark of [false, true]) {
            Services.prefs.setIntPref(DARK, dark ? 1 : 0);
            await Zotero.Promise.delay(500);
            for (const index of [0, 1, 5]) {
              const square = strip.squares()[index];
              square.dispatchEvent(
                new win.MouseEvent("mouseover", { bubbles: true }),
              );
              const when = `${dark ? "dark" : "light"}, square ${index}`;
              assert.isFalse(card().hidden, `the card shows (${when})`);
              const cardBox = card().getBoundingClientRect();
              const squareBox = square.getBoundingClientRect();
              const paneBox = root.getBoundingClientRect();
              const blockBox = strip.host.getBoundingClientRect();
              assert.closeTo(cardBox.bottom, squareBox.top - 11, 1.5, when);
              assert.isAtLeast(cardBox.left, blockBox.left - 0.5, when);
              assert.isAtMost(cardBox.right, blockBox.right + 0.5, when);
              assert.isAtLeast(cardBox.top, paneBox.top, when);
              // Wider in a wide pane, and still not the block's full width.
              assert.closeTo(
                cardBox.width,
                Math.min(560, blockBox.width * 0.9),
                1.5,
                `the card's width follows the pane (${when})`,
              );
              assert.isAbove(cardBox.width, 300, when);
              const tailBox = tail().getBoundingClientRect();
              assert.closeTo(
                tailBox.left + tailBox.width / 2,
                squareBox.left + squareBox.width / 2,
                1.5,
                `the tail points at the square (${when})`,
              );
              assert.isAtLeast(tailBox.left, cardBox.left + 6, when);
              assert.isAtMost(tailBox.right, cardBox.right - 6, when);
              const style = win.getComputedStyle(card());
              const block = win.getComputedStyle(strip.host);
              assert.equal(style.backgroundImage, block.backgroundImage, when);
              assert.equal(style.backgroundColor, block.backgroundColor, when);
              assert.equal(
                win.getComputedStyle(tail()).backgroundColor,
                block.backgroundColor,
                when,
              );
              if (index === 1)
                await shoot(
                  win,
                  root,
                  `strip-pop-wide-${dark ? "dark" : "light"}`,
                );
              if (index === 0 && !dark)
                await shoot(win, root, "strip-pop-wide-light-first");
            }
            strip.grid().dispatchEvent(new win.MouseEvent("mouseleave"));
            await Zotero.Promise.delay(400);
            assert.isTrue(card().hidden);
          }
          strip.head.click();
          await Zotero.Promise.delay(460);
        } finally {
          if (hadDark === null) Services.prefs.clearUserPref(DARK);
          else Services.prefs.setIntPref(DARK, hadDark);
          main.style.setProperty("--llm-font-scale", scale);
          await Zotero.Promise.delay(300);
        }
      }
      host.style.width = "340px";
      await Zotero.Promise.delay(200);
    } finally {
      if (!finished) handle.finish();
      Zotero.Prefs.clear(
        "extensions.zotero.llmforzotero.taskProgressStripShown",
        true,
      );
      await api.closeStandalone().catch(() => undefined);
      if (previous === null) host.removeAttribute("style");
      else host.setAttribute("style", previous);
    }
  });

  it("keeps the chat window's chat box clear and lists To-do, Papers and the rows in its side panel", async function () {
    await api.openStandaloneForItem(fixtures[0].parentItemId);
    const doc = chatWindow().document as Document;
    await api.clickStandaloneTab("open");
    const root = () =>
      doc.querySelector(".llm-standalone-content #llm-main") as HTMLElement;
    await until(
      () => root()?.dataset.conversationKind === "global",
      "the chat window shows Library chat",
    );
    await api.setTaskProgressComposerContexts({
      surface: "standalone",
      paperContexts: fixtures.map((_, index) => paperRef(index)),
    });
    const handle = await run({ surface: "standalone" });
    try {
      const content = doc.querySelector(".llm-standalone-content") as Element;
      const button = doc.querySelector(
        ".llm-standalone-content-title-actions .llm-standalone-icon-task-progress",
      ) as HTMLButtonElement;
      // The ring on the button is the only sign above the chat box.
      await until(
        () => {
          api.flushTaskProgress();
          return button.dataset.ring === "0.333";
        },
        () => `the button is a ring of the run: ${button.dataset.ring}`,
      );
      assert.isFalse(
        stripOf(content).shown(),
        "nothing sits above the chat box",
      );
      if (progressTabShown()) {
        button.click();
        await until(() => !progressTabShown(), "the button closes the panel");
      }
      assert.equal(button.getAttribute("aria-pressed"), "false");

      // A chip before the shortcuts names the step, and opens the panel.
      const chip = () =>
        content.querySelector(
          "#llm-shortcuts > .llm-task-chip",
        ) as HTMLButtonElement;
      // Its x takes it away; the button then restores it and opens nothing.
      await until(() => Boolean(chip()), "the window's chip");
      (chip().querySelector(".llm-task-chip-x") as HTMLElement).click();
      assert.isNotOk(chip(), "the x takes the window's chip away");
      assert.isFalse(progressTabShown(), "and opens nothing");
      button.click();
      assert.isTrue(shown(chip()), "the button restores the chip");
      assert.isFalse(progressTabShown(), "without opening the panel");
      await until(() => shown(chip()), "the shortcut row leads with the chip");
      assert.equal(
        chip().querySelector(".llm-task-chip-title")?.textContent,
        "Read each paper",
      );
      assert.equal(
        chip().querySelector(".llm-task-chip-text")?.textContent,
        "2 of 6 read",
      );
      assert.equal(
        (chip().querySelector(".llm-task-chip-icon") as HTMLElement).dataset
          .icon,
        "ring",
      );
      assert.equal(root().dataset.shortcutsHidden, "false", "the row stays");
      await Zotero.Promise.delay(300);
      shots.push(
        await api.captureStandaloneScreenshot(
          `${Zotero.DataDirectory.dir}/strip-window-closed.png`,
        ),
      );
      chip().click();
      await until(() => progressTabShown(), "the chip opens the panel");
      assert.isFalse(stripOf(content).shown(), "and no block above the box");
      chip().click();
      await until(() => !progressTabShown(), "the chip closes the panel");

      // The button opens the panel: three cards of one kind, in order.
      button.click();
      await until(
        () =>
          progressTabShown() &&
          Boolean(progressTab()!.querySelector(".llm-task-map-square")),
        () =>
          `the button opens the panel with the map: ${(progressTab()?.textContent || "").slice(0, 600)}`,
      );
      assert.equal(button.getAttribute("aria-pressed"), "true");
      const tab = progressTab()!;
      const cards = (
        Array.from(tab.querySelectorAll(".llm-task-card")) as HTMLElement[]
      ).filter(shown);
      assert.deepEqual(
        cards.map((card) => [
          card.querySelector(".llm-task-card-title")?.textContent,
          card.querySelector(".llm-task-card-counts")?.textContent,
        ]),
        [
          ["To-do", "1 of 3 done"],
          ["Papers", "2 of 6 read"],
          [
            "In your library",
            cards[2]?.querySelector(".llm-task-card-counts")?.textContent,
          ],
        ],
      );
      assert.lengthOf(
        Array.from(cards[0].querySelectorAll(".llm-task-todo-step")),
        3,
      );
      const map = mapOf(cards[1]);
      assert.equal(map.states().join(), "read,read,now,now,wait,wait");
      // Nothing of the map reaches past the panel.
      const tabBox = tab.getBoundingClientRect();
      for (const node of [
        ...map.squares(),
        ...(Array.from(
          tab.querySelectorAll(".llm-task-map-key-item, .llm-task-todo-step"),
        ) as HTMLElement[]),
        map.find(),
      ]) {
        const rect = node.getBoundingClientRect();
        assert.isAtLeast(rect.left, tabBox.left - 0.5, node.className);
        assert.isAtMost(rect.right, tabBox.right + 0.5, node.className);
      }
      await Zotero.Promise.delay(400);
      shots.push(
        await api.captureStandaloneScreenshot(
          `${Zotero.DataDirectory.dir}/strip-window-panel.png`,
        ),
      );

      // A square opens that paper's row in the third card.
      map.squares()[0].click();
      await until(
        () => Boolean(cards[2].querySelector(".llm-task-paper-revealed")),
        "a square opens its row",
      );
      assert.include(
        cards[2].querySelector(".llm-task-paper-revealed")!.textContent || "",
        TITLES[0],
      );
      assert.isTrue(map.tip().hidden, "no card covers the opened row");
      const opened = cards[2].querySelector(
        ".llm-task-paper-revealed",
      ) as HTMLElement;
      assert.isTrue(
        shown(opened.querySelector(".llm-task-paper-details")),
        "the row is open, with what was read",
      );
      // The row is in view, under the map that stays at the top.
      assert.isAtLeast(
        opened.getBoundingClientRect().top,
        cards[1].getBoundingClientRect().bottom - 0.5,
        "the opened row is clear of the Papers card",
      );
      await Zotero.Promise.delay(400);
      shots.push(
        await api.captureStandaloneScreenshot(
          `${Zotero.DataDirectory.dir}/strip-window-picked.png`,
        ),
      );

      // A card folds by its title.
      (cards[1].querySelector(".llm-task-card-head") as HTMLElement).click();
      assert.isFalse(shown(map.grid()), "the Papers card folds");
      (cards[1].querySelector(".llm-task-card-head") as HTMLElement).click();
      assert.isTrue(shown(mapOf(cards[1]).grid()));

      button.click();
      await until(() => !progressTabShown(), "the button closes the panel");
      assert.equal(button.getAttribute("aria-pressed"), "false");
    } finally {
      handle.finish();
    }
  });
});
