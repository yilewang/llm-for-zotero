import { assert } from "chai";
import {
  getOrCreateZoteroMcpBearerToken,
  ZOTERO_MCP_ENDPOINT_PATH,
  ZOTERO_MCP_SCOPE_HEADER,
} from "../src/agent/mcp/server";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;

/** A 4x4 red PNG, written where a figure crop would be. */
async function writePng(
  dir: string,
): Promise<{ path: string; base64: string }> {
  const doc = Zotero.getMainWindow().document;
  const canvas = doc.createElement("canvas");
  canvas.width = canvas.height = 4;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "rgb(200, 30, 30)";
  context.fillRect(0, 0, 4, 4);
  const base64 = canvas.toDataURL("image/png").split(",")[1];
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const path = PathUtils.join(dir, "figure-2.png");
  await IOUtils.write(path, bytes);
  return { path, base64 };
}

/**
 * What an external runtime's model gets from a paper_read figures call: the
 * JSON text (with the crop's path, which the trace's figure strip reads) and,
 * when the runtime's model reads images, the crop itself as an MCP image
 * part. A model without image input gets the plugin Agent's note instead,
 * and a standalone client (no scope) keeps the JSON alone. Called through
 * the installed plugin's MCP endpoint, with paper_read's execution replaced
 * by one that returns a real crop file.
 */
describe("workflow: MCP image artifacts", function () {
  this.timeout(60000);
  const addonApi = () => (Zotero as any).LLMForZotero.api;
  let dir = "";
  let crop = { path: "", base64: "" };
  let original: any;

  async function callPaperRead(scopeToken?: string): Promise<any> {
    const Endpoint = Zotero.Server.Endpoints[ZOTERO_MCP_ENDPOINT_PATH];
    const [status, , body] = await new Endpoint().init({
      method: "POST",
      headers: {
        Authorization: `Bearer ${getOrCreateZoteroMcpBearerToken()}`,
        ...(scopeToken ? { [ZOTERO_MCP_SCOPE_HEADER]: scopeToken } : {}),
      },
      data: {
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: {
          name: "paper_read",
          arguments: { mode: "figures", figureLabels: ["Figure 2"] },
        },
      },
    });
    assert.equal(status, 200);
    const payload = JSON.parse(body);
    assert.isUndefined(payload.error, body.slice(0, 1000));
    assert.isNotTrue(payload.result.isError, body.slice(0, 1000));
    return payload.result;
  }

  function registerScope(
    contentInputs?: Record<"images" | "pdfDocuments" | "nativeFiles", boolean>,
  ): string {
    const api = addonApi().workflowTest as WorkflowTestApi;
    return api.registerScopedMcpScope({
      libraryID: Zotero.Libraries.userLibraryID,
      kind: "global",
      runId: `mcp-image-artifacts:${Date.now()}:${Math.random()}`,
      runtimeAuthority: "claude",
      model: "workflow-model",
      ...(contentInputs ? { contentInputs } : {}),
    }).token;
  }

  function assertJsonNamesCrop(result: any) {
    assert.equal(result.content[0].type, "text");
    const json = JSON.parse(result.content[0].text);
    assert.deepEqual(
      json.artifacts.map((artifact: any) => artifact.storedPath),
      [crop.path],
    );
  }

  before(async function () {
    dir = PathUtils.join(
      Zotero.getTempDirectory().path,
      `llm-mcp-image-artifacts-${Date.now()}`,
    );
    await IOUtils.makeDirectory(dir);
    crop = await writePng(dir);
    const agent = addonApi().agent;
    original = agent.getToolDefinition("paper_read");
    assert.exists(original);
    agent.registerTool({
      ...original,
      validate: (args: unknown) => ({ ok: true, value: args }),
      execute: async () => ({
        content: { mode: "figures", status: "ok", figures: [] },
        artifacts: [
          {
            kind: "image",
            mimeType: "image/png",
            storedPath: crop.path,
            title: "Figure 2",
            pageIndex: 3,
            pageLabel: "4",
          },
        ],
      }),
    });
  });

  after(async function () {
    if (original) addonApi().agent.registerTool(original);
    const api = addonApi().workflowTest as WorkflowTestApi;
    await api.reset();
    if (dir) await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
  });

  it("sends the crop as an image part to a runtime whose model reads images", async function () {
    const api = addonApi().workflowTest as WorkflowTestApi;
    const token = registerScope({
      images: true,
      pdfDocuments: true,
      nativeFiles: true,
    });
    try {
      for (const call of ["first", "repeated"]) {
        const result = await callPaperRead(token);
        assertJsonNamesCrop(result);
        const images = result.content.filter(
          (part: any) => part.type === "image",
        );
        assert.deepEqual(
          images,
          [{ type: "image", data: crop.base64, mimeType: "image/png" }],
          `${call} call`,
        );
        assert.isTrue(
          result.content.some(
            (part: any) =>
              part.type === "text" &&
              /p4\) for visual inspection/.test(part.text),
          ),
          `${call} call names the attached page`,
        );
      }
    } finally {
      api.clearScopedMcpScope(token);
    }
  });

  it("tells a runtime whose model has no image input that the crop was not attached", async function () {
    const api = addonApi().workflowTest as WorkflowTestApi;
    const token = registerScope({
      images: false,
      pdfDocuments: false,
      nativeFiles: false,
    });
    try {
      const result = await callPaperRead(token);
      assertJsonNamesCrop(result);
      assert.isFalse(
        result.content.some((part: any) => part.type === "image"),
        "no image part",
      );
      assert.isTrue(
        result.content.some(
          (part: any) =>
            part.type === "text" &&
            /1 image input .*not attached because workflow-model does not support image input/.test(
              part.text,
            ),
        ),
        JSON.stringify(result.content.slice(1)),
      );
    } finally {
      api.clearScopedMcpScope(token);
    }
  });

  it("keeps the JSON alone for a client that declares no content inputs", async function () {
    const api = addonApi().workflowTest as WorkflowTestApi;
    const token = registerScope();
    try {
      const scoped = await callPaperRead(token);
      assertJsonNamesCrop(scoped);
      assert.lengthOf(scoped.content, 1);
    } finally {
      api.clearScopedMcpScope(token);
    }
    const standalone = await callPaperRead();
    assertJsonNamesCrop(standalone);
    assert.lengthOf(standalone.content, 1);
  });
});
