import { assert } from "chai";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import { readRecapLink } from "../src/modules/yearlyRecap/recapLink";
import { seedRecapYear, type RecapYear } from "./helpers/recapYear";

const DISMISSED_PREF = "extensions.zotero.llmforzotero.yearlyRecapDismissed";
const CARD = ".llm-recap-card";

/**
 * The yearly recap, from its card on the new-chat page to its last page, in
 * the real chat window, over a made-up year written into the test profile.
 */
describe("workflow: yearly recap", function () {
  this.timeout(120000);

  let api: WorkflowTestApi;
  let year: RecapYear;
  let previousDismissed: unknown;

  const delay = (ms: number) => Zotero.Promise.delay(ms);
  async function until<T>(
    read: () => T,
    what: string,
  ): Promise<NonNullable<T>> {
    for (let i = 0; i < 200; i++) {
      const value = read();
      if (value) return value as NonNullable<T>;
      await delay(50);
    }
    throw new Error(`timed out waiting for ${what}`);
  }
  const chatWindow = () =>
    (Zotero as any).LLMForZotero.data.standaloneWindow as Window | undefined;
  const find = (selector: string, win = chatWindow()) =>
    win && !win.closed
      ? (win.document.querySelector(selector) as HTMLElement | null)
      : null;
  const stage = () => find(".llm-recap-stage");
  const pageCount = () => find(".llm-recap-count")!.textContent;
  const press = (key: string) => {
    const win = chatWindow() as any;
    win.document.activeElement.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  async function openStartPage(): Promise<void> {
    await api.openStandaloneForItem(year.paperIDs[0]);
    await until(
      () => find(".llm-start-page, .llm-standalone-start-page"),
      "the start page",
    );
  }

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;
    previousDismissed = Zotero.Prefs.get(DISMISSED_PREF, true);
    year = await seedRecapYear({
      year: 2025,
      questions: 300,
      added: 12,
      highlights: 40,
      agentWork: { apply_tags: 20, create_note: 5 },
    });
  });

  beforeEach(function () {
    Zotero.Prefs.set(DISMISSED_PREF, "", true);
    api.setYearlyRecapDate("2025-12-01T10:00:00");
  });

  afterEach(async function () {
    await api.closeStandalone();
  });

  after(async function () {
    api.setYearlyRecapDate(null);
    if (previousDismissed === undefined)
      Zotero.Prefs.clear(DISMISSED_PREF, true);
    else Zotero.Prefs.set(DISMISSED_PREF, previousDismissed as string, true);
    await year.cleanup();
    await api.reset();
  });

  it("speaks Chinese on the card and on every page", async function () {
    const host = Zotero as unknown as { locale: string };
    const previousLocale = host.locale;
    host.locale = "zh-CN";
    try {
      await openStartPage();
      const card = await until(() => find(CARD), "the card");
      assert.include(card.textContent || "", "你的 2025 回顾来了");
      (card.querySelector(".llm-recap-card-watch") as HTMLElement).click();
      await until(stage, "the recap");
      const total = Number(pageCount()!.match(/(\d+)\D*$/)![1]);
      for (let i = 0; i < total; i++) {
        const page = stage()!.dataset.page;
        for (const part of ["h2", ".llm-recap-foot"])
          assert.match(
            find(`.llm-recap-stage ${part}`)!.textContent || "",
            /\p{Script=Han}/u,
            `${part} on the page "${page}"`,
          );
        // A headline does not break inside a word or after a number.
        assert.notMatch(
          find(".llm-recap-stage h2")!.textContent || "",
          /\d \p{Script=Han}/u,
        );
        press("ArrowRight");
      }
    } finally {
      host.locale = previousLocale;
    }
  });

  it("switches language on the page it shows, and remembers the choice", async function () {
    const headline = () => find(".llm-recap-stage h2")!.textContent || "";
    const option = (lang: string) =>
      find(`.llm-recap-language-option[lang="${lang}"]`)!;
    const watch = async () => {
      await openStartPage();
      const card = await until(() => find(CARD), "the card");
      (card.querySelector(".llm-recap-card-watch") as HTMLElement).click();
      await until(stage, "the recap");
    };
    await watch();
    try {
      press("ArrowRight");
      press("ArrowRight");
      const page = stage()!.dataset.page;
      const english = headline();
      assert.notMatch(english, /\p{Script=Han}/u);
      assert.equal(option("en").getAttribute("aria-pressed"), "true");

      option("zh-CN").click();
      assert.equal(stage()!.dataset.page, page, "the page stays");
      assert.match(headline(), /\p{Script=Han}/u);
      assert.equal(option("zh-CN").getAttribute("aria-pressed"), "true");
      assert.equal(option("en").getAttribute("aria-pressed"), "false");
      press("ArrowRight");
      assert.match(headline(), /\p{Script=Han}/u, "the next page too");

      press("Escape");
      (find(`${CARD} .llm-recap-card-watch`) as HTMLElement).click();
      await until(stage, "the recap again");
      assert.match(headline(), /\p{Script=Han}/u, "it opens in Chinese");
    } finally {
      option("en").click();
    }
    assert.notMatch(headline(), /\p{Script=Han}/u);
  });

  it("offers the year in December, and plays every page", async function () {
    await openStartPage();
    const card = await until(() => find(CARD), "the card");
    assert.include(card.textContent || "", "300");
    // A start page too tall to fit opens at its title, not at its last tip.
    await delay(500);
    assert.equal(find("#llm-chat-box")!.scrollTop, 0);
    (card.querySelector(".llm-recap-card-watch") as HTMLElement).click();
    await until(stage, "the recap");

    const seen = [stage()!.dataset.page];
    const total = Number(pageCount()!.match(/(\d+)\D*$/)![1]);
    for (let i = 1; i < total; i++) {
      press("ArrowRight");
      seen.push(stage()!.dataset.page);
    }
    assert.deepEqual(seen, [
      "cover",
      "first",
      "year",
      "hours",
      "paper",
      "topics",
      "models",
      "months",
      "tokens",
      "runtimes",
      "bigchat",
      "library",
      "marks",
      "agent",
      "share",
    ]);
    press("ArrowLeft");
    assert.equal(stage()!.dataset.page, "agent");

    // The dots really arrive: the canvas is not one flat colour.
    await delay(1900);
    const canvas = find(".llm-recap-stage canvas") as HTMLCanvasElement;
    const { data } = canvas
      .getContext("2d")!
      .getImageData(0, 0, canvas.width, canvas.height);
    const colours = new Set<number>();
    for (let i = 0; i < data.length; i += 4)
      colours.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    assert.isAbove(colours.size, 10);

    press("Escape");
    assert.isNull(find(".llm-recap"), "Escape closes the recap");
    assert.isFalse(chatWindow()!.closed, "and leaves the chat window open");

    // Watching does not use the card up: the next start page has it too.
    assert.isNotNull(find(CARD), "the card is still there");
    await api.closeStandalone();
    await openStartPage();
    await until(() => find(CARD), "the card after watching");
  });

  it("draws three different shapes, and new ones every time", async function () {
    const note = () => find(".llm-recap-foot")!.textContent || "";
    const body = () => find(".llm-recap-head p")!.textContent || "";
    const part = (text: string) =>
      text.match(/(?:orange|yellow) (.+?)(?: is |\.$)/)?.[1];
    const go = (page: string, key: string) => {
      while (stage()!.dataset.page !== page) press(key);
    };
    /** The coloured part each page names, which tells its shape. */
    const parts = () => {
      go("cover", "ArrowLeft");
      go("paper", "ArrowRight");
      const paper = part(note());
      go("tokens", "ArrowRight");
      const tokens = part(body());
      go("bigchat", "ArrowRight");
      return [paper, tokens, part(note())];
    };
    await openStartPage();
    let last: Array<string | undefined> = [];
    for (let play = 0; play < 6; play++) {
      const card = await until(() => find(CARD), "the card");
      (card.querySelector(".llm-recap-card-watch") as HTMLElement).click();
      await until(stage, "the recap");
      const seen = parts();
      for (const name of seen) assert.isString(name);
      assert.deepEqual(parts(), seen, "going back shows the same shapes");
      // A flower's and a jellyfish's part have the same name.
      const named = seen.filter((name) => name !== "heart");
      assert.equal(new Set(named).size, named.length, seen.join());
      seen.forEach((name, i) => {
        if (name !== "heart") assert.notEqual(name, last[i], `play ${play}`);
      });
      last = seen;
      press("Escape");
    }
  });

  it("stays away once it was closed, outside December and January, and in a quiet year", async function () {
    await openStartPage();
    const card = await until(() => find(CARD), "the card");
    (card.querySelector(".llm-recap-card-hide") as HTMLElement).click();
    assert.isNull(find(CARD));
    for (const [date, dismissed] of [
      ["2026-01-20T10:00:00", "2025"],
      ["2026-02-01T10:00:00", ""],
      ["2025-11-30T10:00:00", ""],
      ["2024-01-12T10:00:00", ""],
    ]) {
      if (!dismissed) Zotero.Prefs.set(DISMISSED_PREF, "", true);
      assert.equal(Zotero.Prefs.get(DISMISSED_PREF, true), dismissed);
      await api.closeStandalone();
      api.setYearlyRecapDate(date);
      await openStartPage();
      await delay(800);
      assert.isNull(find(CARD), date);
    }
  });

  it("still offers the year in January when nobody watched it", async function () {
    api.setYearlyRecapDate("2026-01-31T10:00:00");
    await openStartPage();
    const card = await until(() => find(CARD), "the card");
    assert.include(card.textContent || "", "2025");
  });

  it("counts again when startup adds missed questions while the page is showing", async function () {
    const db = (Zotero as any).DB;
    const model = "workflow-late-question";
    const addQuestions = (from: number, count: number) =>
      db.executeTransaction(async () => {
        for (let i = 0; i < count; i++)
          await db.queryAsync(
            `INSERT INTO llm_for_zotero_usage_events
              (timestamp, local_date, mode, conversation_key, model, runtime)
             VALUES (?, ?, 'library', 1, ?, 'claude-code')`,
            [new Date(from, 5, 1, 12, i).getTime(), `${from}-06-01`, model],
          );
      });
    try {
      await openStartPage();
      const card = await until(() => find(CARD), "the card");
      assert.include(card.textContent || "", "300");
      await addQuestions(2025, 25);
      api.refreshYearlyRecapCards();
      await until(
        () => find(CARD)?.textContent?.includes("325"),
        "the new number",
      );
      assert.lengthOf(chatWindow()!.document.querySelectorAll(CARD), 1);

      // Too few questions for a card, until the missed ones are added.
      await api.closeStandalone();
      api.setYearlyRecapDate("2024-12-01T10:00:00");
      await addQuestions(2024, 10);
      await openStartPage();
      await delay(800);
      assert.isNull(find(CARD));
      await addQuestions(2024, 45);
      api.refreshYearlyRecapCards();
      const late = await until(() => find(CARD), "the late card");
      assert.include(late.textContent || "", "55");
    } finally {
      await db.queryAsync(
        "DELETE FROM llm_for_zotero_usage_events WHERE model = ?",
        [model],
      );
    }
  });

  it("names the people behind the plugin, and how to support it", async function () {
    await openStartPage();
    (await until(() => find(".llm-recap-card-watch"), "the card")).click();
    await until(stage, "the recap");
    while (stage()!.dataset.page !== "share") press("ArrowRight");

    const text = (selector: string) => find(selector)?.textContent || "";
    assert.include(text(".llm-recap-head > p"), "2025");
    assert.include(text(".llm-recap-maker"), "Yile Wang");
    assert.include(text(".llm-recap-thanks"), "Qiyuan Liang");

    // Every picture is in the plugin; none is asked of the network.
    const pictures = Array.from(
      stage()!.querySelectorAll(
        ".llm-recap-credits img, .llm-recap-alipay img",
      ),
    ) as HTMLImageElement[];
    assert.isAbove(pictures.length, 30);
    for (const picture of pictures) {
      assert.match(picture.src, /^chrome:/);
      await until(() => picture.complete, `${picture.src} to load`);
      assert.isAbove(picture.naturalWidth, 0, picture.src);
    }

    const opened: string[] = [];
    const launch = Zotero.launchURL;
    (Zotero as any).launchURL = (url: string) => opened.push(url);
    try {
      (find("a.llm-recap-give") as HTMLElement).click();
      (find(".llm-recap-people a") as HTMLElement).click();
    } finally {
      (Zotero as any).launchURL = launch;
    }
    assert.equal(opened[0], "https://buymeacoffee.com/yat.lok");
    assert.match(opened[1], /^https:\/\/github\.com\/./);

    const alipay = find("button.llm-recap-give") as HTMLElement;
    const code = find(".llm-recap-alipay .llm-recap-hint") as HTMLElement;
    const shown = () =>
      chatWindow()!.getComputedStyle(code).visibility === "visible";
    assert.isFalse(shown());
    alipay.focus();
    await until(shown, "the Alipay code");
    const inside = stage()!.getBoundingClientRect();
    const box = code.getBoundingClientRect();
    assert.isAtLeast(box.left, inside.left);
    assert.isAtMost(box.right, inside.right);
    alipay.click();
    assert.equal(stage()!.dataset.page, "share", "a click turns no page");
  });

  it("copies and saves the picture from the last page", async function () {
    await openStartPage();
    (await until(() => find(".llm-recap-card-watch"), "the card")).click();
    await until(stage, "the recap");
    while (stage()!.dataset.page !== "share") press("ArrowRight");
    const [copy, save] = Array.from(
      stage()!.querySelectorAll(".llm-recap-pill"),
    ) as HTMLElement[];
    const toast = () => find(".llm-recap-toast")?.textContent || "";
    copy.click();
    await until(toast, "the copy message");
    // A hidden Zotero's clipboard does not list its flavours, so what the
    // recap wrote is read back.
    const [item] = await chatWindow()!.navigator.clipboard.read();
    assert.include(Array.from(item.types), "image/png", toast());

    const path = PathUtils.join(PathUtils.tempDir, `recap-${Date.now()}.png`);
    const picker = (Zotero as any).FilePicker;
    (Zotero as any).FilePicker = class {
      modeSave = 1;
      returnOK = 0;
      returnReplace = 2;
      returnCancel = 1;
      file = path;
      init() {}
      appendFilter() {}
      appendFilters() {}
      async show() {
        return 0;
      }
    };
    try {
      save.click();
      for (let i = 0; i < 100 && !(await IOUtils.exists(path)); i++)
        await delay(50);
      const bytes = await IOUtils.read(path);
      assert.deepEqual(Array.from(bytes.slice(1, 4)), [80, 78, 71]);
      assert.isAbove(bytes.length, 20000);
    } finally {
      (Zotero as any).FilePicker = picker;
      await IOUtils.remove(path, { ignoreAbsent: true });
    }
  });

  it("copies a link that holds the numbers and none of the titles", async function () {
    await openStartPage();
    (await until(() => find(".llm-recap-card-watch"), "the card")).click();
    await until(stage, "the recap");
    while (stage()!.dataset.page !== "share") press("ArrowRight");
    (find(".llm-recap-link button") as HTMLElement).click();
    await until(() => find(".llm-recap-toast")?.textContent, "the message");
    const link = await chatWindow()!.navigator.clipboard.readText();
    const [page, numbers] = link.split("#");
    assert.equal(page, "https://yilewang.github.io/llm-for-zotero/recap/");
    assert.match(numbers, /^[\w.-]+$/);
    assert.isBelow(link.length, 2000);

    const full = await api.loadYearlyRecap(2025);
    const read = readRecapLink(`#${numbers}`)!;
    for (const key of [
      "year",
      "questions",
      "days",
      "activeDays",
      "longestRun",
      "busiestDay",
      "hours",
      "modelCount",
      "papersAsked",
      "highlights",
      "agent",
    ] as const)
      assert.deepEqual(read[key], full[key], key);
    assert.deepEqual(
      read.months.map((month) => month.byModel),
      full.months.map((month) => month.byModel),
    );
    assert.closeTo(read.tokens / full.tokens, 1, 0.001);
    assert.equal(read.topPaper!.questions, full.topPaper!.questions);
    assert.equal(read.library.added, full.library.added);

    // What the owner did not choose to show is not in it.
    const inside = new TextDecoder().decode(
      Uint8Array.from(
        atob(numbers.split(".")[0].replace(/-/g, "+").replace(/_/g, "/")),
        (letter) => letter.charCodeAt(0),
      ),
    );
    for (const secret of [
      full.topPaper!.title,
      full.topPaper!.byline,
      full.first!.text,
      full.biggestChat!.title,
      ...full.topics.map((topic) => topic.name),
      ...full.library.picks.map((paper) => paper.title),
    ])
      if (secret) assert.notInclude(inside, secret);

    // A cut or changed link plays nothing.
    assert.isNull(readRecapLink(""));
    assert.isNull(readRecapLink(`#${numbers.slice(0, -40)}`));
    const greedy = JSON.parse(inside);
    greedy[6][0] = 1e6;
    const days = numbers.split(".")[1];
    assert.isNull(readRecapLink(`#${btoa(JSON.stringify(greedy))}.${days}`));
  });

  it("opens the chat window when it is watched from beside a PDF", async function () {
    await api.renderPanelForItem(year.paperIDs[0]);
    const main = Zotero.getMainWindow() as Window;
    const watch = await until(
      () => find(".llm-recap-card-watch", main),
      "the card beside the PDF",
    );
    watch.click();
    await until(stage, "the recap in the chat window");
    assert.isNull(find(".llm-recap", main));
  });

  it("can be watched again from Settings > Usage", async function () {
    Zotero.Prefs.set(DISMISSED_PREF, "2025", true);
    api.setYearlyRecapDate("2026-07-01T10:00:00");
    const prefs = (Zotero.Utilities.Internal as any).openPreferences(
      "llmforzotero-preferences",
    ) as Window;
    try {
      (
        await until(() => find('[data-pref-tab="models"]', prefs), "the tab")
      ).click();
      const row = await until(
        () => find('[data-usage-recap="2025"]', prefs),
        "the recap row",
      );
      (row.querySelector("button") as HTMLElement).click();
      await until(stage, "the recap in the chat window");
    } finally {
      prefs.close();
    }
  });
});
