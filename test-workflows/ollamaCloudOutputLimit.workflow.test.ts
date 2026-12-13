import { assert } from "chai";
import {
  buildOllamaChatPayload,
  resolveOllamaNumPredict,
} from "../src/utils/llmClient";

/**
 * Ollama's cloud models ("gemma4:31b-cloud", "<name>:cloud") are served
 * through the local daemon but reject num_predict: -1 with
 * "400 max_tokens must be positive, got: -1". Local models accept it.
 */
describe("workflow: Ollama cloud models get no negative output limit", function () {
  function options(model: string, tokens?: number) {
    return buildOllamaChatPayload({
      model,
      messages: [{ role: "user", content: "hi" }],
      stream: true,
      numPredict: resolveOllamaNumPredict(
        tokens
          ? { mode: "numeric", tokens, source: "custom" }
          : { mode: "unlimited", source: "auto_provider" },
        model,
      ),
      numCtx: 8192,
    }).options;
  }

  it("omits num_predict for cloud models with no user limit", function () {
    for (const model of ["gemma4:31b-cloud", "glm-4.6:cloud"]) {
      assert.deepEqual(options(model), { num_ctx: 8192 }, model);
    }
  });

  it("keeps -1 for local models and a limit the user set", function () {
    assert.deepEqual(options("qwen3:8b"), { num_predict: -1, num_ctx: 8192 });
    assert.deepEqual(options("gemma4:31b-cloud", 512), {
      num_predict: 512,
      num_ctx: 8192,
    });
  });
});
