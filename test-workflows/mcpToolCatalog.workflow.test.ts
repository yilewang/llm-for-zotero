import "./hostSurfaceBootstrap";
import { assert } from "chai";
import {
  getOrCreateZoteroMcpBearerToken,
  ZOTERO_MCP_ENDPOINT_PATH,
  ZOTERO_MCP_SCOPE_HEADER,
} from "../src/agent/mcp/server";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;

/**
 * The Zotero tool list an MCP client reads states each rule once. The
 * scope and routing guidance (how to omit libraryID and the active item,
 * which tool reads what) is the server's instructions, which a client reads
 * once per connection, and library_search's description, the discovery tool
 * every client lists; every tool's schema says how to omit the scope
 * arguments. No other description repeats it, and submit_document's
 * description does not repeat its schema. The list a runtime's turn reads
 * stays within a budget. Real installed plugin, called through its MCP
 * endpoint.
 */
const CATALOG_BUDGET_CHARS = 60_000;
const SCOPE_MARK = "Zotero MCP scope";

describe("workflow: MCP tool list states each rule once", function () {
  this.timeout(120000);
  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture;

  async function rpc(
    method: string,
    params: Record<string, unknown>,
    scopeToken?: string,
  ): Promise<any> {
    const EndpointClass = Zotero.Server.Endpoints[ZOTERO_MCP_ENDPOINT_PATH];
    const [status, , body] = await new EndpointClass().init({
      method: "POST",
      headers: {
        Authorization: `Bearer ${getOrCreateZoteroMcpBearerToken()}`,
        ...(scopeToken ? { [ZOTERO_MCP_SCOPE_HEADER]: scopeToken } : {}),
      },
      data: { jsonrpc: "2.0", id: 1, method, params },
    });
    assert.equal(status, 200);
    return JSON.parse(body).result;
  }

  /** Each runtime's turn listing, and a standalone client's. */
  async function listings(): Promise<Record<string, any[]>> {
    const paper = Zotero.Items.get(fixture.parentItemId);
    const out: Record<string, any[]> = {
      standalone: (await rpc("tools/list", {})).tools,
    };
    for (const authority of ["claude", "codex", "antigravity"] as const) {
      const scope = api.registerScopedMcpScope({
        conversationKey: paper.id,
        libraryID: paper.libraryID,
        kind: "paper",
        runId: `catalog-${authority}:${Date.now()}`,
        runtimeAuthority: authority,
      } as never);
      try {
        out[authority] = (await rpc("tools/list", {}, scope.token)).tools;
      } finally {
        api.clearScopedMcpScope(scope.token);
      }
    }
    return out;
  }

  before(async function () {
    api = Zotero.LLMForZotero.api.workflowTest;
    await api.reset();
    fixture = await api.createPaperWithPdfFixture({ title: "Tool catalog" });
  });

  after(async function () {
    if (fixture) await api.cleanupFixture(fixture);
    await api.reset();
  });

  it("repeats no paragraph across tool descriptions, and fits the budget", async function () {
    for (const [who, tools] of Object.entries(await listings())) {
      const owners = new Map<string, string[]>();
      for (const tool of tools)
        for (const paragraph of String(tool.description || "").split("\n\n")) {
          if (paragraph.trim().length < 200) continue;
          owners.set(paragraph, [...(owners.get(paragraph) || []), tool.name]);
        }
      for (const [paragraph, names] of owners)
        assert.lengthOf(
          names,
          1,
          `${who}: "${paragraph.slice(0, 60)}…" is on ${names.join(", ")}`,
        );
      const chars = tools.reduce(
        (sum, tool) => sum + JSON.stringify(tool).length,
        0,
      );
      assert.isAtMost(chars, CATALOG_BUDGET_CHARS, `${who}: ${chars} chars`);
    }
  });

  it("gives the scope guidance once: in the server instructions and on library_search", async function () {
    const init = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "workflow", version: "1" },
    });
    assert.include(String(init.instructions || ""), SCOPE_MARK);
    for (const [who, tools] of Object.entries(await listings())) {
      const carrying = tools
        .filter((tool) => String(tool.description).includes(SCOPE_MARK))
        .map((tool) => tool.name);
      assert.deepEqual(carrying, ["library_search"], who);
      // Every schema still says how to omit the scope arguments.
      for (const tool of tools)
        assert.include(
          String(tool.inputSchema?.properties?.libraryID?.description || ""),
          "Omit",
          `${who}: ${tool.name}`,
        );
    }
  });

  it("describes submit_document without repeating its schema, which stays whole", async function () {
    const tools = (await listings()).claude;
    const submit = tools.find((tool) => tool.name === "submit_document");
    assert.isOk(submit, "submit_document is listed");
    assert.notInclude(submit.description, "Complete input JSON Schema");
    for (const field of ["assets", "citations"])
      assert.property(submit.inputSchema.properties, field);
  });
});
