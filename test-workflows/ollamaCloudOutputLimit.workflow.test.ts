import { assert } from "chai";
import {
  buildOllamaChatPayload,
  resolveOllamaNumPredict,
} from "../src/utils/llmClient";

/**
 * Ollama's cloud models reject num_predict: -1 with
 * "400 max_tokens must be positive, got: -1". -1 is already Ollama's default,
 * so no model needs it in the request.
 */
describe("workflow: Ollama requests carry num_predict only for a set limit", function () {
  function options(model: string, tokens?: number) {
    return buildOllamaChatPayload({
      model,
      messages: [{ role: "user", content: "hi" }],
      stream: true,
      numPredict: resolveOllamaNumPredict(
        tokens
          ? { mode: "numeric", tokens, source: "custom" }
          : { mode: "unlimited", source: "auto_provider" },
      ),
      numCtx: 8192,
    }).options;
  }

  it("omits num_predict for every model with no user limit", function () {
    for (const model of ["gemma4:31b-cloud", "gemma4:31b", "qwen3:8b"]) {
      assert.deepEqual(options(model), { num_ctx: 8192 }, model);
    }
  });

  it("sends a limit the user set unchanged", function () {
    for (const model of ["gemma4:31b-cloud", "qwen3:8b"]) {
      assert.deepEqual(
        options(model, 512),
        { num_predict: 512, num_ctx: 8192 },
        model,
      );
    }
  });
});
