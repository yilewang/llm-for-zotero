import { assert } from "chai";
import {
  getOrCreateZoteroMcpBearerToken,
  ZOTERO_MCP_ENDPOINT_PATH,
} from "../src/agent/mcp/server";
import { forgetLibraryItems, isLibraryRead } from "./helpers/unreadLibrary";

declare const Zotero: any;

/** Calls a tool the way the agent and outside MCP clients do. */
async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; text: string }> {
  const Endpoint = Zotero.Server.Endpoints[ZOTERO_MCP_ENDPOINT_PATH];
  const [status, , body] = await new Endpoint().init({
    method: "POST",
    headers: { Authorization: `Bearer ${getOrCreateZoteroMcpBearerToken()}` },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    },
  });
  assert.equal(status, 200);
  const payload = JSON.parse(body);
  assert.isUndefined(payload.error, body);
  const text = String(payload.result?.content?.[0]?.text ?? "");
  return { ok: payload.result?.isError !== true, text };
}

describe("workflow: library reads in a group Zotero has not read yet", function () {
  this.timeout(60000);

  let group: any;
  let title: string;
  let paperId = 0;

  before(async function () {
    group = new Zotero.Group({
      groupID:
        Number(
          await Zotero.DB.valueQueryAsync("SELECT MAX(groupID) FROM groups"),
        ) + 1,
      name: `Unread group ${Date.now()}`,
      description: "Disposable group for unread-library reads",
      version: 0,
    });
    group.editable = true;
    group.filesEditable = true;
    await group.saveTx();

    const folder = new Zotero.Collection();
    folder.libraryID = group.libraryID;
    folder.name = "Shared reading";
    await folder.saveTx();

    title = `Quokka foraging in unread groups ${Date.now()}`;
    const paper = new Zotero.Item("journalArticle");
    paper.libraryID = group.libraryID;
    paper.setField("title", title);
    paper.setField("date", "2024");
    paper.setCreators([
      { firstName: "Ada", lastName: "Unread", creatorType: "author" },
    ]);
    paper.addTag("unread-group-tag");
    paper.addToCollection(folder.id);
    await paper.saveTx();
    paperId = paper.id;
    const note = new Zotero.Item("note");
    note.libraryID = group.libraryID;
    note.parentID = paper.id;
    note.setNote("<p>A child note in the group.</p>");
    await note.saveTx();
  });

  after(async function () {
    await Zotero.Libraries.get(group.libraryID).waitForDataLoad("item");
    await group.eraseTx();
  });

  it("lists, searches and counts the group's papers", async function () {
    // The state after a restart: Zotero knows the group but has not read it.
    await forgetLibraryItems(group.libraryID);
    assert.isFalse(isLibraryRead(group.libraryID));

    const listed = await callTool("library_search", {
      entity: "items",
      mode: "list",
      libraryID: group.libraryID,
      limit: 10,
    });
    assert.isTrue(listed.ok, listed.text);
    assert.include(listed.text, title);
    assert.isTrue(isLibraryRead(group.libraryID), "the read loaded the group");

    const found = await callTool("library_search", {
      entity: "items",
      mode: "search",
      text: "Quokka foraging",
      libraryID: group.libraryID,
    });
    assert.isTrue(found.ok, found.text);
    assert.include(found.text, title);

    const counted = await callTool("library_search", {
      entity: "statistics",
      mode: "list",
      libraryID: group.libraryID,
    });
    assert.isTrue(counted.ok, counted.text);
    assert.include(counted.text, "unread-group-tag");
  });

  it("reads one paper by its number, with no search before it", async function () {
    // The agent kept the paper's number from before a restart.
    await forgetLibraryItems(group.libraryID);

    const read = await callTool("library_read", {
      itemIds: [paperId],
      sections: ["metadata"],
    });
    assert.isTrue(read.ok, read.text);
    assert.include(read.text, title);
  });

  it("opens the chat window with a pinned paper of the group", async function () {
    const api = Zotero.LLMForZotero.api.workflowTest;
    const PINNED = "extensions.zotero.llmforzotero.standalonePinnedPapers";
    const before = Zotero.Prefs.get(PINNED, true);
    // Pinned in an earlier session; Zotero has since restarted.
    Zotero.Prefs.set(PINNED, JSON.stringify([paperId]), true);
    await forgetLibraryItems(group.libraryID);
    try {
      await api.openStandaloneForLibraryAfterRestart();
      let pinned = await api.listStandalonePinnedPapers();
      for (let i = 0; i < 50 && !pinned.rows.length; i += 1) {
        await Zotero.Promise.delay(100);
        pinned = await api.listStandalonePinnedPapers();
      }
      assert.deepEqual(
        pinned.rows.map((row: { paperItemId: number }) => row.paperItemId),
        [paperId],
      );
    } finally {
      await api.closeStandalone().catch(() => undefined);
      if (before === undefined) Zotero.Prefs.clear(PINNED, true);
      else Zotero.Prefs.set(PINNED, before, true);
    }
  });
});
