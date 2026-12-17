/**
 * The retrieval planner names the one section a question asks about, in any
 * language, next to its search variants; plain chat's section choice reads
 * it before English cue words. The planner's model call is stubbed, so the
 * test checks what the plugin does with each reply, not what a model says.
 */
import { assert } from "chai";
import {
  buildRetrievalPlannerPrompt,
  buildRetrievalQueryPlan,
  buildRetrievalQueryPlanCacheKey,
  generateRetrievalQueryPlanWithModel,
} from "../src/services/retrieval/retrievalQueryPlan";
import { wantedSectionKinds } from "../src/shared/libraryChatEvidencePolicy";
import type { ChatParams } from "../src/utils/llmClient";

function planWithReply(query: string, reply: string) {
  const prompts: string[] = [];
  const plan = generateRetrievalQueryPlanWithModel({
    query,
    hasRetrievalContext: true,
    model: "gpt-4o-mini",
    apiBase: "https://api.openai.com/v1",
    apiKey: "test-key",
    llmCall: async (params: ChatParams) => {
      prompts.push(params.prompt);
      return { text: reply, completion: { status: "complete" } };
    },
  });
  return { plan, prompts };
}

describe("workflow: retrieval planner section", function () {
  it("asks for one section or null in the planner prompt", function () {
    const prompt = buildRetrievalPlannerPrompt({
      query: "这些论文用了什么方法？",
    });
    assert.include(prompt, '{"variants":["..."],"section":null}');
    assert.include(prompt, '"methods", "results", "limitations"');
  });

  it("keeps the section a planner reply names", async function () {
    const { plan, prompts } = planWithReply(
      "这些论文用了什么研究方法？",
      '{"variants":["research methods used"],"section":"methods"}',
    );
    const resolved = await plan;
    assert.lengthOf(prompts, 1);
    assert.deepEqual(resolved.sections, ["methods"]);
    assert.deepEqual(resolved.variants, ["research methods used"]);
  });

  it("drops a section outside the question kinds and keeps the variants", async function () {
    for (const section of [
      null,
      "",
      "abstract",
      "everything",
      3,
      ["results"],
    ]) {
      const resolved = await planWithReply(
        "请概括一下这些论文。",
        JSON.stringify({ variants: ["paper overview"], section }),
      ).plan;
      assert.deepEqual(resolved.sections, [], JSON.stringify(section));
      assert.deepEqual(resolved.variants, ["paper overview"]);
    }
  });

  it("reads a reply without the field as no section", async function () {
    const resolved = await planWithReply(
      "Welche Methoden haben diese Studien verwendet?",
      '{"variants":["study methods"]}',
    ).plan;
    assert.deepEqual(resolved.sections, []);
  });

  it("names no section when the planner is skipped or fails", async function () {
    const failed = await planWithReply("这些研究有哪些局限性？", "not json")
      .plan;
    assert.deepEqual(failed.sections, []);
    const fallback = buildRetrievalQueryPlan({ query: "What methods?" });
    assert.deepEqual(fallback.sections, []);
  });

  it("separates cached plans that differ only in their section", function () {
    const query = "这些论文讲了什么？";
    const none = buildRetrievalQueryPlan({ query });
    const results = buildRetrievalQueryPlan({ query, sections: ["results"] });
    assert.notEqual(
      buildRetrievalQueryPlanCacheKey(none),
      buildRetrievalQueryPlanCacheKey(results),
    );
  });

  it("chooses the planner's section before English cue words", function () {
    const question = "What methods did they use, and what were the results?";
    assert.deepEqual(wantedSectionKinds({ question, sections: ["results"] }), [
      "results",
    ]);
    assert.sameMembers(wantedSectionKinds({ question }), [
      "methods",
      "results",
    ]);
    // A non-English question without a planner section falls back to the cue
    // words of its translated variants.
    assert.deepEqual(
      wantedSectionKinds({
        question: "这些研究有哪些局限性？",
        queryVariants: ["study limitations"],
      }),
      ["limitations"],
    );
  });
});
