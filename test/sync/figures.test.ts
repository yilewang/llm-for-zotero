import { strict as assert } from "node:assert";
import { scenario } from "./harness/scenario";

const SOURCE = `sha256:${"a".repeat(64)}`;
const CROP = `sha256:${"b".repeat(64)}`;

describe("sync answer figures", function () {
  // Each scenario starts several computers.
  this.timeout(120_000);

  scenario(
    "F1. an answer's figure recipe reaches every computer, naming the paper by that computer's own item",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      const paper = await A.call<{ id: number; key: string }>("addPaper", {
        title: "A paper with figures",
      });
      const key = await A.call<number>("createGlobalChat");
      const recipe = {
        figureId: "F_0abc123",
        label: "Figure 3",
        pageIndex: 5,
        pageLabel: "6",
        paper: {
          itemId: paper.id,
          contextItemId: paper.id,
          title: "A paper with figures",
        },
        sourceHash: SOURCE,
        cropHash: CROP,
        crop: {
          rect: { left: 40, top: 60, width: 300, height: 200 },
          pageSize: { width: 612, height: 792 },
          dpi: 220,
        },
      };
      await A.call("sendFigureAnswer", {
        key,
        question: "show the main figure",
        answer: "Here it is.\n\n[[figure:F_0abc123]]",
        at: await world.later(),
        recipe,
      });
      await world.settle();
      await world.assertConverged();
      for (const computer of [A, B, C]) {
        const here = await computer.call<number>("paperId", {
          key: paper.key,
        });
        assert.ok(here > 0, `${computer.name} has no copy of the paper`);
        const recipes =
          await computer.call<Record<string, unknown[]>>("figureRecipes");
        assert.deepEqual(
          recipes["Here it is.\n\n[[figure:F_0abc123]]"],
          [
            {
              ...recipe,
              paper: { ...recipe.paper, itemId: here, contextItemId: here },
            },
          ],
          `${computer.name} holds a different recipe`,
        );
      }
    },
  );

  scenario(
    "F2. a fork keeps its answers' figure recipes",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await A.call<number>("createGlobalChat");
      const recipe = {
        figureId: "F_0def456",
        label: "Figure 1",
        pageIndex: 0,
        sourceHash: SOURCE,
        cropHash: CROP,
      };
      await A.call("sendFigureAnswer", {
        key,
        question: "first figure?",
        answer: "[[figure:F_0def456]]",
        at: await world.later(),
        recipe,
      });
      await world.settle();
      await B.call("forkAt", {
        key: await world.keyOf(B, "first figure?"),
        answer: "[[figure:F_0def456]]",
      });
      await world.settle();
      await world.assertConverged();
      for (const computer of [A, B]) {
        const chats = await computer.chats();
        assert.equal(chats.length, 2);
        const recipes =
          await computer.call<Record<string, unknown[]>>("figureRecipes");
        // The original's answer and the fork's copy.
        assert.deepEqual(recipes["[[figure:F_0def456]]"], [recipe, recipe]);
      }
    },
  );

  type World = Parameters<Parameters<typeof scenario>[2]>[0];

  /** A paper with its PDF on A. */
  async function paperWithPdfOnA(world: World) {
    const { A } = world.computers;
    const paper = await A.call<{ id: number; key: string }>("addPaper", {
      title: "A paper with figures",
    });
    const pdf = await A.call<{ id: number; key: string; hash: string }>(
      "addPdf",
      { parentItemID: paper.id, seed: "the paper's pdf" },
    );
    return { paper, pdf };
  }

  /** Answers on A that place Figure 3 of that paper. */
  async function figureAnswersOnA(
    world: World,
    source: Awaited<ReturnType<typeof paperWithPdfOnA>>,
    options: {
      cropHash: string;
      answers?: string[];
      sourceHash?: string;
      /** Each answer's region's left edge (all 40 when not given). */
      lefts?: number[];
    },
  ) {
    const { A } = world.computers;
    const key = await A.call<number>("createGlobalChat");
    const answers = options.answers || ["[[figure:F_0fig3]]"];
    for (const [index, answer] of answers.entries()) {
      await A.call("sendFigureAnswer", {
        key,
        question: `question ${index}`,
        answer,
        at: await world.later(),
        recipe: {
          figureId: "F_0fig3",
          label: "Figure 3",
          pageIndex: 5,
          pageLabel: "6",
          paper: { itemId: source.paper.id, contextItemId: source.pdf.id },
          sourceHash: options.sourceHash || source.pdf.hash,
          ...(options.cropHash ? { cropHash: options.cropHash } : {}),
          crop: {
            rect: {
              left: options.lefts?.[index] ?? 40,
              top: 60,
              width: 300,
              height: 200,
            },
            pageSize: { width: 612, height: 792 },
            dpi: 220,
          },
        },
      });
    }
  }

  async function figureAnswerOnA(
    world: World,
    options: { cropHash: string; answers?: string[]; sourceHash?: string },
  ) {
    await figureAnswersOnA(world, await paperWithPdfOnA(world), options);
  }

  scenario(
    "F3. a crop already on the other computer with the same content shows at once, nothing cut",
    { computers: ["A", "B"] },
    async (world) => {
      const { B } = world.computers;
      const source = await paperWithPdfOnA(world);
      await world.settle();
      // B's own extraction cut the same figure: the same bytes.
      const hash = await B.call<string>("addLocalCrop", {
        attachmentId: await B.call<number>("paperId", { key: source.pdf.key }),
        label: "Figure 3",
        pageNumber: 6,
        seed: "figure three crop",
      });
      await figureAnswersOnA(world, source, { cropHash: hash });
      await world.settle();
      const shown = await B.call("showFigures", {
        text: "[[figure:F_0fig3]]",
        reset: true,
      });
      assert.deepEqual(shown, [{ state: "ready", hash, cuts: 0 }]);
    },
  );

  scenario(
    "F3b. a crop a later extraction wrote over is not shown for the old answer; the figure is cut from the PDF",
    { computers: ["A", "B"] },
    async (world) => {
      const { B } = world.computers;
      const source = await paperWithPdfOnA(world);
      await world.settle();
      const attachmentId = await B.call<number>("paperId", {
        key: source.pdf.key,
      });
      const hash = await B.call<string>("addLocalCrop", {
        attachmentId,
        label: "Figure 3",
        pageNumber: 6,
        seed: "figure three crop",
      });
      await figureAnswersOnA(world, source, { cropHash: hash });
      await world.settle();
      assert.deepEqual(
        await B.call("showFigures", {
          text: "[[figure:F_0fig3]]",
          reset: true,
        }),
        [{ state: "ready", hash, cuts: 0 }],
      );
      // A new extraction of the paper writes another picture over the file.
      const other = await B.call<string>("overwriteLocalCrop", {
        attachmentId,
        seed: "figure three crop",
        newSeed: "another figure",
      });
      const [shown] = await B.call<
        { state: string; hash: string; cuts: number }[]
      >("showFigures", { text: "[[figure:F_0fig3]]", settled: true });
      assert.equal(shown.state, "ready");
      assert.notEqual(shown.hash, other, "shows the picture written over it");
      assert.equal(shown.cuts, 1, "cut from the PDF instead");
    },
  );

  scenario(
    "F4. with the same PDF, the region is cut once for every answer that places it",
    { computers: ["A", "B"] },
    async (world) => {
      const { B } = world.computers;
      await figureAnswerOnA(world, {
        cropHash: CROP,
        answers: ["first: [[figure:F_0fig3]]", "again: [[figure:F_0fig3]]"],
      });
      await world.settle();
      const first = await B.call<
        { state: string; hash: string; cuts: number }[]
      >("showFigures", { text: "first: [[figure:F_0fig3]]", reset: true });
      assert.equal(first[0].state, "ready");
      assert.ok(first[0].hash);
      assert.equal(first[0].cuts, 1);
      const again = await B.call<
        { state: string; hash: string; cuts: number }[]
      >("showFigures", { text: "again: [[figure:F_0fig3]]" });
      assert.deepEqual(again, first);
    },
  );

  scenario(
    "F4a. an answer saved to a note before it was ever shown gets its figure's image",
    { computers: ["A", "B"] },
    async (world) => {
      const { B } = world.computers;
      await figureAnswerOnA(world, {
        cropHash: CROP,
        answers: ["saved: [[figure:F_0fig3]]"],
      });
      await world.settle();
      const saved = await B.call<
        { state: string; hash: string; cuts: number }[]
      >("noteFigures", { text: "saved: [[figure:F_0fig3]]", reset: true });
      assert.equal(saved.length, 1);
      assert.equal(saved[0].state, "ready");
      assert.ok(saved[0].hash);
      assert.equal(saved[0].cuts, 1);
    },
  );

  scenario(
    "F4a2. an answer copied or saved from figures taken while still being found gets them once found",
    { computers: ["A", "B"] },
    async (world) => {
      const { B } = world.computers;
      await figureAnswerOnA(world, {
        cropHash: CROP,
        answers: ["taken early: [[figure:F_0fig3]]"],
      });
      await world.settle();
      const states = await B.call<{ before: string[]; after: string[] }>(
        "saveFromEarlierFigures",
        { text: "taken early: [[figure:F_0fig3]]" },
      );
      assert.deepEqual(states, { before: ["finding"], after: ["ready"] });
    },
  );

  scenario(
    "F4b. two answers that place one figure with different regions get each its own cut",
    { computers: ["A", "B"] },
    async (world) => {
      const { B } = world.computers;
      // Recipes without a crop hash (an extraction that could not read its
      // crop): only the region tells them apart.
      await figureAnswerOnA(world, {
        cropHash: "",
        answers: ["left: [[figure:F_0fig3]]", "right: [[figure:F_0fig3]]"],
        lefts: [40, 300],
      });
      await world.settle();
      const left = await B.call<
        { state: string; hash: string; cuts: number }[]
      >("showFigures", { text: "left: [[figure:F_0fig3]]", reset: true });
      const right = await B.call<
        { state: string; hash: string; cuts: number }[]
      >("showFigures", { text: "right: [[figure:F_0fig3]]" });
      assert.equal(left[0].state, "ready");
      assert.equal(right[0].state, "ready");
      assert.equal(right[0].cuts, 2);
      assert.notEqual(left[0].hash, right[0].hash);
    },
  );

  scenario(
    "F4b2. without a crop hash, this computer's own crop of the figure stands in only for the same region",
    { computers: ["A", "B"] },
    async (world) => {
      const { B } = world.computers;
      await figureAnswerOnA(world, {
        cropHash: "",
        answers: ["left: [[figure:F_0fig3]]", "right: [[figure:F_0fig3]]"],
        lefts: [40, 300],
      });
      await world.settle();
      // B's own run cut the figure at the left region.
      const same = await B.call<
        { state: string; hash: string; cuts: number }[]
      >("noteFigures", {
        text: "left: [[figure:F_0fig3]]",
        reset: true,
        localLeft: 40,
      });
      assert.equal(same[0].state, "ready");
      assert.equal(same[0].cuts, 0, "the same region uses B's own crop");
      const other = await B.call<
        { state: string; hash: string; cuts: number }[]
      >("noteFigures", {
        text: "right: [[figure:F_0fig3]]",
        localLeft: 40,
      });
      assert.equal(other[0].state, "ready");
      assert.equal(other[0].cuts, 1, "another region is cut from the PDF");
      assert.notEqual(other[0].hash, same[0].hash);
    },
  );

  scenario(
    "F4c. a new cut stays when every older cut is still shown and the cuts are over their limit",
    { computers: ["A"] },
    async (world) => {
      const { A } = world.computers;
      // The resolver keeps 300 cut files; each answer here is its own cut.
      const count = 301;
      const answers = Array.from(
        { length: count },
        (_, index) => `cut ${index}: [[figure:F_0fig3]]`,
      );
      await figureAnswersOnA(world, await paperWithPdfOnA(world), {
        cropHash: "",
        answers,
        lefts: answers.map((_, index) => index),
      });
      for (const [index, text] of answers.entries()) {
        const [shown] = await A.call<
          { state: string; hash: string; cuts: number }[]
        >("showFigures", { text, reset: index === 0 });
        assert.equal(shown.state, "ready", `cut ${index}`);
        assert.ok(shown.hash, `cut ${index} has no file`);
        assert.equal(shown.cuts, index + 1);
      }
    },
  );

  scenario(
    "F5. while the PDF is not on this computer, the figure waits for it",
    { computers: ["A", "B"], onDemand: ["B"] },
    async (world) => {
      const { B } = world.computers;
      await figureAnswerOnA(world, {
        cropHash: CROP,
        answers: ["[[figure:F_0fig3]]"],
      });
      await world.settle();
      assert.deepEqual(
        await B.call("showFigures", {
          text: "[[figure:F_0fig3]]",
          reset: true,
        }),
        [{ state: "needsPdf", hash: "", cuts: 0 }],
      );
    },
  );

  scenario(
    "F6. a PDF with different content is never cut from",
    { computers: ["A", "B"] },
    async (world) => {
      const { B } = world.computers;
      await figureAnswerOnA(world, {
        cropHash: CROP,
        sourceHash: SOURCE,
      });
      await world.settle();
      assert.deepEqual(
        await B.call("showFigures", {
          text: "[[figure:F_0fig3]]",
          reset: true,
        }),
        [{ state: "notFound", hash: "", cuts: 0 }],
      );
    },
  );
});
