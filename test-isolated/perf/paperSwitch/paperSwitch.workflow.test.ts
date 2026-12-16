import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../../../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;
declare const Services: any;

const enabled = Services.env.get("LLM_FOR_ZOTERO_PAPER_SWITCH_BENCH") === "1";
const SWITCHES = Number(
  Services.env.get("LLM_FOR_ZOTERO_PAPER_SWITCH_BENCH_SWITCHES") || "20",
);
const TURNS = Number(
  Services.env.get("LLM_FOR_ZOTERO_PAPER_SWITCH_BENCH_TURNS") || "20",
);
const LABEL =
  Services.env.get("LLM_FOR_ZOTERO_PAPER_SWITCH_BENCH_LABEL") || "unlabelled";

type SwitchSample = {
  index: number;
  target: string;
  /** Time the awaited selectItem call blocked the caller. */
  selectMs: number;
  /** Until the newest answer appears, before older messages finish drawing. */
  latestMs: number;
  /** Until the target paper's newest answer intersects the chat viewport. */
  visibleMs: number;
  /** Messages drawn when the panel settles, before asking for older turns. */
  drawnMessages: number;
  /** Until the panel stopped changing for SETTLE_MS (last change time). */
  settledMs: number;
  /** Times a new panel root (#llm-main) was inserted. */
  panelRebuilds: number;
  /** Times the target's last answer was inserted, including progressive draws. */
  chatDraws: number;
};

const SETTLE_MS = 400;

function assistantText(paper: string, turn: number): string {
  return [
    `**${paper} answer ${turn}.** The method fits a model with loss $L(\\theta) = \\sum_i (y_i - f_\\theta(x_i))^2$ and reports the result below.`,
    "",
    "- First point about the sample size and the effect estimate.",
    "- Second point, with inline maths $\\alpha = 0.05$ and a [link](https://example.org).",
    "- Third point comparing the baseline against the proposed method.",
    "",
    "$$\\hat{\\beta} = (X^\\top X)^{-1} X^\\top y$$",
    "",
    "```python",
    "def fit(x, y):",
    "    return np.linalg.lstsq(x, y, rcond=None)[0]",
    "```",
    "",
    "In short, the effect holds across the reported conditions, although the authors note limits in how the data were collected.",
  ].join("\n");
}

describe("measurement: switching papers in the library side panel", function () {
  this.timeout(900000);

  it("times repeated switches between two papers with seeded chats", async function () {
    if (!enabled) {
      this.skip();
      return;
    }
    assert.include(
      Zotero.DataDirectory.dir,
      ".scaffold/test/data",
      "disposable profile only",
    );
    const api = (Zotero as any).LLMForZotero.api
      .workflowTest as WorkflowTestApi;
    const win = Zotero.getMainWindow() as any;
    const layoutPref = "extensions.zotero.llmforzotero.sidebarLayout";
    const previousLayout = Zotero.Prefs.get(layoutPref, true);
    const fixtures: WorkflowTestFixture[] = [];
    const report = {
      schema: 2,
      label: LABEL,
      zoteroVersion: Zotero.version,
      workload: {
        switches: SWITCHES,
        turnsPerPaper: TURNS,
        settleMs: SETTLE_MS,
      },
      warmup: [] as SwitchSample[],
      samples: [] as SwitchSample[],
    };
    const save = () =>
      Zotero.File.putContentsAsync(
        `${Zotero.DataDirectory.dir}/paper-switch-bench.json`,
        JSON.stringify(report, null, 2),
      );

    const until = async (check: () => boolean, message: string) => {
      const deadline = Date.now() + 20000;
      while (!check() && Date.now() < deadline) await Zotero.Promise.delay(20);
      assert.isTrue(check(), `${message}; panel=${describePanel()}`);
    };
    const details = () => win.document.getElementById("zotero-item-details");
    const section = () =>
      details()?.querySelector(".llm-dedicated-chat-pane") as Element | null;
    const panel = () =>
      section()?.querySelector("#llm-main") as HTMLElement | null;

    const openChatPane = async () => {
      const d = details();
      if (
        win.document.documentElement.getAttribute("data-llm-pane-view") !==
          "chat" ||
        d.sidenav._collapsed
      ) {
        const paneID =
          section()?.getAttribute("data-pane") ||
          (section() as any)?.dataset?.pane;
        const button = Array.from(
          d.sidenav.querySelectorAll("[data-pane]"),
        ).find((node: any) => node.getAttribute("data-pane") === paneID) as
          | Element
          | undefined;
        assert.isOk(button, "chat rail icon exists");
        button!.dispatchEvent(
          new win.MouseEvent("click", { bubbles: true, detail: 1, button: 0 }),
        );
      }
      await until(
        () =>
          !d.sidenav._collapsed &&
          (panel()?.getBoundingClientRect().height || 0) > 0 &&
          Boolean(panel()?.dataset.handlersInitialized),
        "chat pane is open",
      );
    };

    const describePanel = () => {
      const root = panel();
      if (!root) return "none";
      const wrappers = root.querySelectorAll(
        "#llm-chat-box .llm-message-wrapper",
      );
      return JSON.stringify({
        itemId: root.dataset.itemId,
        basePaperItemId: root.dataset.basePaperItemId,
        conversationKind: root.dataset.conversationKind,
        conversationSystem: root.dataset.conversationSystem,
        ownershipBlocked: root.dataset.ownershipBlocked,
        wrappers: wrappers.length,
        last: (wrappers[wrappers.length - 1]?.textContent || "").slice(0, 80),
      });
    };
    // Waits until the panel is on the paper's chat.
    const onPaperChat = async (fixture: WorkflowTestFixture) => {
      await until(
        () =>
          panel()?.dataset.basePaperItemId === `${fixture.parentItemId}` &&
          Number(panel()?.dataset.itemId) > 0 &&
          !panel()?.dataset.ownershipBlocked,
        `panel is on paper ${fixture.parentItemId}`,
      );
    };

    const expectedWrappers = TURNS * 2;
    const latestSelector = `.llm-message-wrapper[data-message-index="${expectedWrappers - 1}"]`;
    const showsPaper = (fixture: WorkflowTestFixture, marker: string) => {
      const root = panel();
      if (!root || root.dataset.ownershipBlocked) return false;
      if (root.dataset.basePaperItemId !== `${fixture.parentItemId}`)
        return false;
      const chatBox = root.querySelector("#llm-chat-box");
      if (!chatBox) return false;
      const latest = chatBox.querySelector(latestSelector);
      if (!latest?.textContent?.includes(marker)) return false;
      const answer = latest.getBoundingClientRect();
      const viewport = chatBox.getBoundingClientRect();
      return answer.bottom > viewport.top && answer.top < viewport.bottom;
    };

    const measureSwitch = async (
      index: number,
      fixture: WorkflowTestFixture,
      marker: string,
    ): Promise<SwitchSample> => {
      const host = section()!;
      let panelRebuilds = 0;
      let chatDraws = 0;
      let lastMutationAt = 0;
      let latestAt = 0;
      const observer = new win.MutationObserver((records: MutationRecord[]) => {
        lastMutationAt = performance.now();
        for (const record of records) {
          for (const node of Array.from(record.addedNodes)) {
            if (node?.nodeType !== 1) continue;
            const element = node as Element;
            if (element.id === "llm-main") panelRebuilds++;
            // A progressive draw inserts the latest answer first, then older
            // batches. No one batch needs to contain half of the messages.
            const latest = element.matches(latestSelector)
              ? element
              : element.querySelector(latestSelector);
            if (latest?.textContent?.includes(marker)) {
              chatDraws++;
              latestAt ||= lastMutationAt;
            }
          }
        }
      });
      observer.observe(host, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      const startedAt = performance.now();
      lastMutationAt = startedAt;
      let selectMs: number;
      let visibleMs: number;
      try {
        await win.ZoteroPane.selectItem(fixture.parentItemId);
        selectMs = performance.now() - startedAt;
        await until(
          () => showsPaper(fixture, marker),
          `panel shows ${marker} (switch ${index})`,
        );
        visibleMs = performance.now() - startedAt;
        // Settled: no change to the panel for SETTLE_MS.
        while (performance.now() - lastMutationAt < SETTLE_MS) {
          await Zotero.Promise.delay(25);
        }
      } finally {
        observer.disconnect();
      }
      assert.isTrue(showsPaper(fixture, marker), "still on the target paper");
      assert.isAtLeast(chatDraws, 1, "observed the newest answer arrive");
      assert.lengthOf(
        panel()!.querySelectorAll(".llm-turn-navigator-marker"),
        TURNS,
        "the navigator lists all questions, including deferred turns",
      );
      return {
        index,
        target: marker,
        selectMs: Math.round(selectMs * 10) / 10,
        latestMs: Math.round((latestAt - startedAt) * 10) / 10,
        visibleMs: Math.round(visibleMs * 10) / 10,
        drawnMessages: panel()!.querySelectorAll(
          "#llm-chat-box .llm-message-wrapper",
        ).length,
        settledMs: Math.round((lastMutationAt - startedAt) * 10) / 10,
        panelRebuilds,
        chatDraws,
      };
    };

    try {
      await api.reset();
      Zotero.Prefs.set(layoutPref, "independent", true);
      const papers = ["Switch bench A", "Switch bench B"];
      for (const title of papers) {
        fixtures.push(
          await api.createPaperWithPdfFixture({ title, pdfTitle: title }),
        );
      }
      // Each paper's chat is opened once, then seeded under the key the
      // panel itself resolved for it, once the panel has registered it.
      for (const [index, fixture] of fixtures.entries()) {
        await win.ZoteroPane.selectItem(fixture.parentItemId);
        await openChatPane();
        await onPaperChat(fixture);
        const base = Date.now() - TURNS * 10000;
        const turns = [];
        for (let turn = 1; turn <= TURNS; turn++) {
          turns.push(
            {
              role: "user" as const,
              text: `${papers[index]} question ${turn}: what does the paper find?`,
              timestamp: base + turn * 1000,
            },
            {
              role: "assistant" as const,
              text: assistantText(papers[index], turn),
              timestamp: base + turn * 1000 + 1,
            },
          );
        }
        await api.seedMountedPanelConversationTurns(
          panel()!.parentElement!,
          turns,
        );
      }
      const markers = papers.map((title) => `${title} answer ${TURNS}.`);

      await win.ZoteroPane.selectItem(fixtures[0].parentItemId);
      await until(
        () => showsPaper(fixtures[0], markers[0]),
        "first paper's chat is shown",
      );
      // Warm both conversations and the rendering modules.
      for (let n = 0; n < 4; n++) {
        const target = (n + 1) % 2;
        report.warmup.push(
          await measureSwitch(n, fixtures[target], markers[target]),
        );
      }
      for (let n = 0; n < SWITCHES; n++) {
        const target = (n + 1) % 2;
        report.samples.push(
          await measureSwitch(n, fixtures[target], markers[target]),
        );
        await save();
      }
      // Exercise the on-demand draw only after the last timed switch.
      const target = SWITCHES % 2;
      panel()!
        .querySelector<HTMLButtonElement>(
          '.llm-turn-navigator-marker[data-turn-index="0"]',
        )!
        .click();
      const messages = panel()!.querySelectorAll(
        "#llm-chat-box .llm-message-wrapper",
      );
      assert.lengthOf(messages, expectedWrappers);
      assert.include(messages[0].textContent, `${papers[target]} question 1:`);
      assert.include(
        messages[expectedWrappers - 1].textContent,
        markers[target],
      );
    } finally {
      await save();
      await api.reset();
      for (const fixture of fixtures) await api.cleanupFixture(fixture);
      if (previousLayout === undefined) Zotero.Prefs.clear(layoutPref, true);
      else Zotero.Prefs.set(layoutPref, previousLayout, true);
    }
  });
});
