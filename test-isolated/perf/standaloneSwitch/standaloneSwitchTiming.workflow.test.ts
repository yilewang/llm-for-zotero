import { assert } from "chai";
import type { WorkflowTestApi } from "../../../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;
declare const Services: any;

const enabled =
  Services.env.get("LLM_FOR_ZOTERO_STANDALONE_SWITCH_BENCH") === "1";

/**
 * Times a conversation switch in the pop-out window with long, rich chats.
 * Measurements go to <data dir>/standalone-switch-timing.json.
 * Opt-in: skipped unless LLM_FOR_ZOTERO_STANDALONE_SWITCH_BENCH=1.
 */
describe("workflow: pop-out window chat switch timing", function () {
  this.timeout(300000);
  let api: WorkflowTestApi;
  const fixtures: Awaited<
    ReturnType<WorkflowTestApi["createPaperWithPdfFixture"]>
  >[] = [];
  const results: unknown[] = [];

  before(async function () {
    if (!enabled) this.skip();
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
  });

  after(async function () {
    if (!enabled) return;
    await api.closeStandalone();
    await api.reset();
    for (const fixture of fixtures) await api.cleanupFixture(fixture);
    await Zotero.File.putContentsAsync(
      `${Zotero.DataDirectory.dir}/standalone-switch-timing.json`,
      JSON.stringify(results, null, 2),
    );
  });

  const richAnswer = (marker: string, index: number) =>
    [
      `## ${marker} answer ${index}`,
      `The model is $E = mc^2$ and $\\int_0^1 x^2\\,dx = \\tfrac13$.`,
      "",
      "$$\\mathcal{L}(\\theta) = \\sum_{i=1}^{n} \\log p(x_i \\mid \\theta)$$",
      "",
      "- point one with **bold** and `code`",
      "- point two with a [link](https://example.org)",
      "",
      "| a | b |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "```python",
      "def f(x):\n    return x * 2",
      "```",
      "Body text. ".repeat(60),
    ].join("\n");

  for (const turns of [40, 120]) {
    it(`switches between two ${turns}-turn chats`, async function () {
      const fixture = await api.createPaperWithPdfFixture({
        title: `Switch timing ${turns}`,
        pdfTitle: `Switch timing ${turns} PDF`,
      });
      fixtures.push(fixture);
      await api.openStandaloneForItem(fixture.parentItemId);
      const win = (Zotero as any).LLMForZotero.data.standaloneWindow as Window;
      const doc = win.document;
      const content = () =>
        doc.querySelector(".llm-standalone-content") as HTMLElement;
      const panelRoot = () =>
        content().querySelector("#llm-main") as HTMLElement | null;
      const chatText = () =>
        content().querySelector("#llm-chat-box")?.textContent || "";
      const mountedKey = () => Number(panelRoot()?.dataset.itemId || 0);
      const now = () => win.performance!.now();
      const nextFrame = () =>
        new Promise<void>((resolve) =>
          win.requestAnimationFrame(() => resolve()),
        );
      const waitUntil = async (check: () => boolean, label: string) => {
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
          if (check()) return;
          await Zotero.Promise.delay(10);
        }
        assert.fail(`Timed out waiting for ${label}`);
      };
      const seed = (marker: string) =>
        Array.from({ length: turns }, (_, index) => [
          { role: "user" as const, text: `${marker} question ${index}` },
          { role: "assistant" as const, text: richAnswer(marker, index) },
        ]).flat();

      for (const tab of ["open", "paper"] as const) {
        await api.clickStandaloneTab(tab);
        const markerA = `${tab}-${turns} A`;
        const markerB = `${tab}-${turns} B`;
        await api.seedStandaloneConversation(seed(markerA));
        const keyA = mountedKey();
        doc
          .querySelector<HTMLButtonElement>('[data-sidebar-action="new-chat"]')!
          .click();
        await waitUntil(
          () => mountedKey() > 0 && mountedKey() !== keyA,
          "new chat mounts",
        );
        await api.seedStandaloneConversation(seed(markerB));
        const keyB = mountedKey();
        const rowFor = (key: number) =>
          doc.querySelector<HTMLElement>(
            `.llm-standalone-conv-item[data-conversation-key="${key}"]`,
          );
        await waitUntil(() => Boolean(rowFor(keyA) && rowFor(keyB)), "rows");

        const messageCount = () =>
          content().querySelectorAll("#llm-chat-box .llm-message-wrapper")
            .length;
        const samples: Array<Record<string, number | string>> = [];
        for (let round = 0; round < 6; round += 1) {
          const toA = round % 2 === 0;
          const key = toA ? keyA : keyB;
          const marker = toA ? markerA : markerB;
          // A switch immediately after seeding can interrupt a progressive draw.
          const messagesBeforeClick = messageCount();
          let lastMutation = now();
          const observer = new win.MutationObserver(() => {
            lastMutation = now();
          });
          observer.observe(doc.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
          });
          // Frame gaps include scheduling delays as well as main-thread work.
          let longestFrame = 0;
          let lastFrame = now();
          const frameLoop = () => {
            const t = now();
            longestFrame = Math.max(longestFrame, t - lastFrame);
            lastFrame = t;
            frame = win.requestAnimationFrame(frameLoop);
          };
          let frame = win.requestAnimationFrame(frameLoop);
          try {
            const started = now();
            rowFor(key)!.click();
            const clicked = now();
            while (
              !(
                mountedKey() === key &&
                chatText().includes(`${marker} answer ${turns - 1}`)
              )
            ) {
              if (now() - started > 30000)
                assert.fail(`timed out on ${marker}`);
              await nextFrame();
            }
            const shown = now();
            // Older turns wait for a scroll. Time the view the reader opens.
            await waitUntil(
              () => now() - lastMutation >= 300,
              `settled chat ${marker}`,
            );
            assert.equal(mountedKey(), key);
            assert.include(chatText(), `${marker} answer ${turns - 1}`);
            const markers = content().querySelectorAll(
              ".llm-turn-navigator-marker",
            );
            assert.lengthOf(markers, turns);
            assert.include(
              markers[0].getAttribute("aria-label"),
              `${marker} question 0`,
            );
            samples.push({
              tab,
              round,
              messagesBeforeClick,
              drawnMessages: messageCount(),
              to: toA ? "A" : "B",
              clickMs: Math.round(clicked - started),
              shownMs: Math.round(shown - started),
              settledMs: Math.round(Math.max(lastMutation, shown) - started),
              longestFrameMs: Math.round(longestFrame),
            });
          } finally {
            win.cancelAnimationFrame(frame);
            observer.disconnect();
          }
        }
        // Only now request the first turn. The resize workload still has
        // the entire rich conversation in the DOM.
        content()
          .querySelector<HTMLButtonElement>(
            '.llm-turn-navigator-marker[data-turn-index="0"]',
          )!
          .click();
        assert.equal(messageCount(), turns * 2);
        assert.include(chatText(), `${markerB} answer 0`);
        const box = content().querySelector<HTMLElement>("#llm-chat-box")!;
        await waitUntil(() => box.scrollTop <= 16, "the first turn is in view");
        box.scrollTop = box.scrollHeight;
        await nextFrame();
        await nextFrame();
        const resizes = [];
        if (turns === 120 && tab === "paper") {
          const input =
            content().querySelector<HTMLTextAreaElement>("#llm-input")!;
          const change = (value: string) => {
            input.value = value;
            input.dispatchEvent(new win.Event("input", { bubbles: true }));
          };
          const short = "What is the finding?";
          const long = Array(6).fill(short).join("\n");
          change(short);
          await nextFrame();
          await nextFrame();
          const shortHeight = input.getBoundingClientRect().height;
          for (let i = 0; i < 16; i++) {
            const growing = i % 2 === 0;
            const value = growing ? long : short;
            const start = now();
            change(value);
            const handlerMs = now() - start;
            // Include both the resize observer and the ensuing layout.
            const frameMs: number[] = [];
            let previous = start;
            for (let frame = 0; frame < 4; frame++) {
              await nextFrame();
              const time = now();
              frameMs.push(time - previous);
              previous = time;
            }
            const height = input.getBoundingClientRect().height;
            assert.isTrue(input.isConnected);
            assert.equal(input.value, value);
            assert.equal(height > shortHeight, growing, "the composer resized");
            resizes.push({ growing, height, handlerMs, frameMs });
          }
          change("");
        }
        results.push({ turns, tab, samples, resizes });
      }
    });
  }
});
