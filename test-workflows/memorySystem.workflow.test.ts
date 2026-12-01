import { assert } from "chai";
import {
  buildMemoryPromptText,
  getMemoryDirectory,
  isMemoryFilePath,
  listMemoryHistory,
  memoryFilePath,
  memoryForConversation,
  readMemoryFile,
  reconcileMemoryFiles,
  resetMemoryStateForTests,
  setMemoryEnabled,
  undoMemoryVersion,
  writeMemoryFile,
} from "../src/utils/memoryFiles";
import { migrateSystemPromptToAgentsFile } from "../src/utils/migrations";
import {
  areMemoryFileWriteTargets,
  claudeEditTargets,
  isMemoryFileWriteProposal,
} from "../src/agent/authorization/memoryFiles";
import { authorizeOriginalAction } from "../src/agent/authorization/policy";
import type { ActionProposal } from "../src/agent/authorization/types";
import type { AgentPendingAction } from "../src/agent/types";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";
import {
  areaActivity,
  areaItemCount,
  buildCollectionTree,
  describeLibraryDrift,
  libraryFingerprint,
  normalizeCollectionPath,
  parseBriefingDraft,
  parseLibraryBriefing,
  renderLibraryBriefing,
  validateBriefingPaths,
  type LibraryBriefing,
} from "../src/services/memory/libraryBriefing";
import {
  checkLibraryBriefingDrift,
  refreshLibraryBriefing,
} from "../src/services/memory/libraryBriefingUpdater";
import { libraryIndexService } from "../src/services/libraryIndexService";
import { layoutBriefingMap } from "../src/modules/preferences/memoryMapLayout";
import {
  recordTurnMemoryEdits,
  resolveTurnMemoryChanges,
} from "../src/modules/contextPanel/memoryChangeNote";
import { clearConversationOwnedRuntimeState } from "../src/modules/contextPanel/state";
import { isEphemeralConversationKey } from "../src/shared/conversationKeySpace";

declare const Zotero: any;
declare const IOUtils: {
  remove: (
    path: string,
    options?: { recursive?: boolean; ignoreAbsent?: boolean },
  ) => Promise<void>;
  writeUTF8: (path: string, text: string) => Promise<unknown>;
  setModificationTime?: (path: string, time: number) => Promise<unknown>;
};

const P = "extensions.zotero.llmforzotero.";

async function clearMemoryFolder(): Promise<void> {
  const dir = getMemoryDirectory();
  assert.isString(dir, "the test profile has an agent files root");
  await IOUtils.remove(dir!, { recursive: true, ignoreAbsent: true });
  resetMemoryStateForTests();
}

/** An edit made outside the plugin (the agent's own file tool, an editor). */
async function writeOutside(id: "user" | "agents" | "library", text: string) {
  await IOUtils.writeUTF8(memoryFilePath(id)!, text);
}

describe("workflow: memory files", function () {
  this.timeout(60000);

  beforeEach(clearMemoryFolder);
  after(async function () {
    setMemoryEnabled(true);
    await clearMemoryFolder();
  });

  it("saves a file, records who changed it, and undoes the change", async function () {
    assert.equal(await readMemoryFile("user"), "");
    const first = await writeMemoryFile("user", "- Plant biologist\n", "user");
    assert.isOk(first);
    assert.equal(await readMemoryFile("user"), "- Plant biologist\n");
    const second = await writeMemoryFile(
      "user",
      "- Plant biologist\n- Studies drought\n",
      "user",
    );
    assert.equal(second?.before, "- Plant biologist\n");
    assert.isNull(
      await writeMemoryFile(
        "user",
        "- Plant biologist\n- Studies drought\n",
        "user",
      ),
      "saving the same text records nothing",
    );
    assert.equal(await undoMemoryVersion(second!.id), "undone");
    assert.equal(await readMemoryFile("user"), "- Plant biologist\n");
    const history = await listMemoryHistory("user");
    assert.equal(history[0].source, "undo", "the undo is itself a step");
  });

  it("records an edit made outside the plugin as the agent's after a reply", async function () {
    await writeMemoryFile("agents", "- APA citations\n", "user");
    await writeOutside("agents", "- APA citations\n- Short paragraphs\n");
    const recorded = await reconcileMemoryFiles("agent");
    assert.lengthOf(recorded, 1);
    assert.equal(recorded[0].file, "agents");
    assert.equal(recorded[0].source, "agent");
    assert.equal(recorded[0].before, "- APA citations\n");
    assert.lengthOf(await reconcileMemoryFiles("agent"), 0, "only once");
  });

  it("refuses to undo a change that was edited again since", async function () {
    const version = await writeMemoryFile("user", "one\n", "user");
    await writeMemoryFile("user", "two\n", "user");
    // `version` turned "" into "one"; the file now says "two".
    assert.equal(await undoMemoryVersion(version!.id), "changed_since");
    assert.equal(await readMemoryFile("user"), "two\n");
  });

  it("keeps a conversation's memory fixed and gives the next chat the new text", async function () {
    await writeMemoryFile("user", "- Studies drought\n", "user");
    const first = await memoryForConversation(424242);
    assert.include(first.memory, "Studies drought");
    await writeMemoryFile("user", "- Studies heat stress\n", "user");
    const again = await memoryForConversation(424242);
    assert.equal(again.memory, first.memory, "same conversation, same text");
    const next = await memoryForConversation(424243);
    assert.include(next.memory, "Studies heat stress");
    // Flipping the switch mid-chat does not change a running chat's text
    // either (the prompt cache would miss); the next chat follows it.
    setMemoryEnabled(false);
    assert.equal((await memoryForConversation(424242)).memory, first.memory);
    assert.equal((await memoryForConversation(424244)).memory, "");
    setMemoryEnabled(true);
    // Plain chat reads the same snapshot without the editing rules.
    const plain = await memoryForConversation(424242, { canEditFiles: false });
    assert.include(plain.memory, "Studies drought");
    assert.notInclude(plain.memory, "Keeping memory up to date");
  });

  it("gives a deleted conversation's key a fresh copy of the memory", async function () {
    await writeMemoryFile("user", "- Studies drought\n", "user");
    const first = await memoryForConversation(525252);
    assert.include(first.memory, "Studies drought");
    await writeMemoryFile("user", "- Studies heat stress\n", "user");
    // Deleting the conversation clears what that instance owned; a newer
    // conversation that reuses the number starts from the memory as it is.
    clearConversationOwnedRuntimeState(525252);
    const reused = await memoryForConversation(525252);
    assert.include(reused.memory, "Studies heat stress");
    assert.notInclude(reused.memory, "Studies drought");
  });

  it("sends AGENTS.md always, and user and library memory only while Memory is on", function () {
    const files = {
      user: "- Plant biologist",
      agents: "- Answer in English",
      library: "### Summary\nDrought papers.",
    };
    const on = buildMemoryPromptText(files, { enabled: true, directory: "/m" });
    assert.equal(on.instructions, "- Answer in English");
    assert.include(on.memory, "Plant biologist");
    assert.include(on.memory, "Drought papers.");
    assert.include(on.memory, "/m", "the agent is told where the files are");
    const readOnly = buildMemoryPromptText(files, {
      enabled: true,
      directory: null,
    });
    assert.include(readOnly.memory, "Plant biologist");
    assert.notInclude(
      readOnly.memory,
      "Keeping memory up to date",
      "plain chat and side chats are not told to edit files",
    );
    const off = buildMemoryPromptText(files, {
      enabled: false,
      directory: "/m",
    });
    assert.equal(off.instructions, "- Answer in English");
    assert.equal(off.memory, "");
  });

  it("names only the three memory files as memory, never a path that climbs out", function () {
    const dir = getMemoryDirectory()!;
    assert.isTrue(isMemoryFilePath(memoryFilePath("library")));
    assert.isFalse(isMemoryFilePath(`${dir}/notes.md`));
    assert.isFalse(isMemoryFilePath(`${dir}/.history/history.json`));
    assert.isFalse(isMemoryFilePath(`${dir}/../Memory/user.md`));
  });

  it("moves the old custom system prompt into AGENTS.md once, only when AGENTS.md is empty", async function () {
    const marker = `${P}migrationSystemPromptToAgentsFileDone`;
    const legacy = Zotero.Prefs.get(`${P}systemPrompt`, true);
    try {
      Zotero.Prefs.set(`${P}systemPrompt`, "Always answer briefly.", true);
      Zotero.Prefs.clear(marker, true);
      await migrateSystemPromptToAgentsFile();
      assert.equal(await readMemoryFile("agents"), "Always answer briefly.\n");
      assert.isTrue(Zotero.Prefs.get(marker, true));

      await writeMemoryFile("agents", "- My own rules\n", "user");
      Zotero.Prefs.clear(marker, true);
      await migrateSystemPromptToAgentsFile();
      assert.equal(
        await readMemoryFile("agents"),
        "- My own rules\n",
        "an AGENTS.md with text is never overwritten",
      );
    } finally {
      Zotero.Prefs.set(`${P}systemPrompt`, legacy || "", true);
      Zotero.Prefs.set(marker, true, true);
    }
  });
});

describe("workflow: memory edits skip the permission prompt", function () {
  this.timeout(30000);
  after(function () {
    setMemoryEnabled(true);
  });

  function writeProposal(targets: string[]): ActionProposal {
    return {
      version: 2,
      runtime: "original",
      toolName: "file_io",
      operation: "write_file",
      capabilities: [],
      domains: ["filesystem"],
      effects: ["modify"],
      targets,
      summary: "Write a file",
      reversibility: "full",
      riskSignals: [],
      invocationPlan: {
        mechanism: "host_tool",
        impact: "state_change",
        assurance: "runtime_enforced",
        domains: ["filesystem"],
        effects: ["modify"],
        targets,
        riskSignals: [],
        reversibility: "full",
        reason: "test",
      } as any,
      intentBinding: {},
      payloadDigest: "test",
    };
  }

  it("the built-in agent writes a memory file without asking, even in Safe mode", function () {
    setMemoryEnabled(true);
    const memory = writeProposal([memoryFilePath("user")!]);
    assert.isTrue(isMemoryFileWriteProposal(memory));
    assert.deepEqual(authorizeOriginalAction(memory, { mode: "safe" }), {
      kind: "execute",
      authority: "auto_policy",
    });
    const elsewhere = writeProposal([
      memoryFilePath("user")!,
      "/tmp/not-memory.md",
    ]);
    assert.equal(
      authorizeOriginalAction(elsewhere, { mode: "safe" }).kind,
      "confirm",
      "a write that also touches another file still asks",
    );
  });

  it("asks again once Memory is turned off", function () {
    setMemoryEnabled(false);
    assert.isFalse(areMemoryFileWriteTargets([memoryFilePath("user")!]));
    assert.equal(
      authorizeOriginalAction(writeProposal([memoryFilePath("user")!]), {
        mode: "safe",
      }).kind,
      "confirm",
    );
    setMemoryEnabled(true);
  });

  it("Claude Code, Codex and Antigravity approve memory edits without a card", async function () {
    setMemoryEnabled(true);
    const path = memoryFilePath("library")!;
    const claudeAction = {
      toolName: "Edit",
      title: "Approve Edit",
      mode: "approval",
      fields: [
        {
          type: "textarea",
          id: "input",
          label: "Tool input",
          value: JSON.stringify({
            file_path: path,
            old_string: "a",
            new_string: "b",
          }),
        },
      ],
    } as unknown as AgentPendingAction;
    assert.deepEqual(claudeEditTargets(claudeAction), [path]);
    const claudeBash = {
      ...claudeAction,
      toolName: "Bash",
    } as unknown as AgentPendingAction;
    assert.deepEqual(claudeEditTargets(claudeBash), []);

    const api = (Zotero as any).LLMForZotero.api
      .workflowTest as WorkflowTestApi;
    const memory = await api.memoryEditApprovals([path]);
    assert.deepEqual(memory.codex, { approved: true, reason: "memory_files" });
    assert.isTrue(memory.antigravity);
    const other = await api.memoryEditApprovals([path, "/tmp/other.md"]);
    assert.isNull(other.codex, "another file still goes to Codex's card");
    assert.isFalse(other.antigravity, "and to agy's card");
  });
});

describe("workflow: the memory note under a reply", function () {
  this.timeout(60000);
  beforeEach(clearMemoryFolder);
  after(clearMemoryFolder);

  it("lists the agent's edits made during the turn", async function () {
    await writeMemoryFile("user", "- Plant biologist\n", "user");
    const start = Date.now() - 1000;
    await writeOutside("user", "- Plant biologist\n- New to nanoparticles\n");
    const changes = await resolveTurnMemoryChanges({
      conversationKey: 515151,
      window: { start, end: Date.now() + 60000 },
      assistantTimestamp: Date.now(),
    });
    assert.lengthOf(changes, 1);
    assert.equal(changes[0].source, "agent");
    assert.include(changes[0].after, "New to nanoparticles");
  });

  it("does not take a hand edit as the agent's when an old reply is shown again", async function () {
    await writeMemoryFile("user", "- Plant biologist\n", "user");
    await writeOutside("user", "- Edited by hand later\n");
    assert.lengthOf(
      await resolveTurnMemoryChanges({
        conversationKey: 515152,
        window: { start: 0, end: Date.now() + 60000 },
        assistantTimestamp: Date.now() - 60 * 60 * 1000,
      }),
      0,
    );
    // The next turn records it as the user's.
    const recorded = await reconcileMemoryFiles("user");
    assert.equal(recorded[0]?.source, "user");
  });

  it("records the agent's edit when its turn ends, even if the reply is never shown", async function () {
    await writeMemoryFile("agents", "- APA citations\n", "user");
    const start = Date.now() - 1000;
    await writeOutside("agents", "- APA citations\n- Short bullet lists\n");
    await recordTurnMemoryEdits(616161);
    // The next turn's check finds nothing left to call the user's.
    assert.lengthOf(await reconcileMemoryFiles("user"), 0);
    // Opening the chat long after still shows the turn's note.
    const changes = await resolveTurnMemoryChanges({
      conversationKey: 616161,
      window: { start, end: Date.now() + 60000 },
      assistantTimestamp: Date.now() - 60 * 60 * 1000,
    });
    assert.lengthOf(changes, 1);
    assert.equal(changes[0].source, "agent");
    assert.include(changes[0].after, "Short bullet lists");
  });

  it("shows nothing in a side chat", async function () {
    const sideKey = 1_900_000_123;
    assert.isTrue(isEphemeralConversationKey(sideKey));
    await writeOutside("user", "- Something\n");
    assert.lengthOf(
      await resolveTurnMemoryChanges({
        conversationKey: sideKey,
        window: { start: 0, end: Date.now() + 60000 },
        assistantTimestamp: Date.now(),
      }),
      0,
    );
  });
});

describe("workflow: library briefing", function () {
  this.timeout(120000);
  const createdCollections: number[] = [];
  const createdItems: number[] = [];
  const libraryID = () => Zotero.Libraries.userLibraryID;

  async function collection(name: string, parentID?: number) {
    const col = new Zotero.Collection();
    col.libraryID = libraryID();
    col.name = name;
    if (parentID) col.parentID = parentID;
    await col.saveTx();
    createdCollections.push(col.id);
    return col;
  }

  async function paper(title: string, collectionIDs: number[]) {
    const item = new Zotero.Item("journalArticle");
    item.libraryID = libraryID();
    item.setField("title", title);
    item.setCollections(collectionIDs);
    await item.saveTx();
    createdItems.push(item.id);
    return item;
  }

  async function freshTree() {
    libraryIndexService.invalidate(libraryID());
    return buildCollectionTree(
      await libraryIndexService.getSnapshot(libraryID()),
    );
  }

  before(clearMemoryFolder);
  after(async function () {
    for (const id of createdItems.reverse()) {
      try {
        await Zotero.Items.get(id)?.eraseTx();
      } catch {
        /* already gone */
      }
    }
    for (const id of createdCollections.reverse()) {
      try {
        await Zotero.Collections.get(id)?.eraseTx();
      } catch {
        /* already gone */
      }
    }
    await clearMemoryFolder();
  });

  it("writes and reads back the fixed shape", function () {
    const briefing: LibraryBriefing = {
      summary: "A drought lab library.",
      areas: [
        {
          name: "Drought & water stress",
          description: "Field and lab studies.",
          where: ["Drought", "Thesis › Ch.2"],
        },
        { name: "Teaching", description: "", where: [] },
      ],
      rules: ["Old imports is an unsorted dump; ignore it."],
    };
    const text = renderLibraryBriefing(briefing);
    assert.include(text, "### Research areas");
    assert.deepEqual(parseLibraryBriefing(text), briefing);
    assert.equal(normalizeCollectionPath("Thesis / Ch.2"), "Thesis › Ch.2");
    assert.equal(normalizeCollectionPath("Thesis>Ch.2"), "Thesis › Ch.2");
  });

  it("reads the model's answer even inside a code fence", function () {
    const parsed = parseBriefingDraft(
      'Here it is:\n```json\n{"summary":"S","areas":[{"name":"A","description":"d","collections":["X › Y"]}],"rules":["r"]}\n```',
    );
    assert.deepEqual(parsed, {
      summary: "S",
      areas: [{ name: "A", description: "d", where: ["X › Y"] }],
      rules: ["r"],
    });
    assert.isNull(parseBriefingDraft("no json here"));
  });

  it("counts live from the library and keeps only collections that exist", async function () {
    const drought = await collection("Memtest Drought");
    const trials = await collection("Field trials", drought.id);
    const thesis = await collection("Memtest Thesis");
    const shared = await paper("Stomatal closure under drought", [
      trials.id,
      thesis.id,
    ]);
    await paper("ABA in maize", [drought.id]);
    assert.isOk(shared);
    const tree = await freshTree();
    const trialsNode = tree.byPath.get("Memtest Drought › Field trials");
    assert.isOk(trialsNode, "subcollections are named by their path");
    assert.equal(tree.byPath.get("Memtest Drought")!.itemIds.size, 2);
    const area = {
      name: "Drought",
      description: "",
      where: ["Memtest Drought", "Memtest Thesis"],
    };
    assert.equal(
      areaItemCount(area, tree),
      2,
      "a paper in two of an area's collections counts once",
    );
    libraryIndexService.invalidate(libraryID());
    const snapshot = await libraryIndexService.getSnapshot(libraryID());
    const activity = areaActivity(area, tree, snapshot);
    assert.equal(
      activity.addedThisMonth,
      2,
      "both papers were added this month",
    );
    assert.isAtLeast(activity.lastAddedAt || 0, Date.now() - 10 * 60 * 1000);
    const nextYear = Date.now() + 400 * 24 * 60 * 60 * 1000;
    assert.equal(
      areaActivity(area, tree, snapshot, nextYear).addedThisMonth,
      0,
      "nothing counts as this month a year later",
    );
    const { briefing, dropped } = validateBriefingPaths(
      {
        summary: "S",
        areas: [
          {
            name: "Drought",
            description: "",
            where: ["Memtest Drought / Field trials", "Nowhere"],
          },
        ],
        rules: [],
      },
      tree,
    );
    assert.deepEqual(briefing.areas[0].where, [
      "Memtest Drought › Field trials",
    ]);
    assert.deepEqual(dropped, ["Nowhere"]);
  });

  it("notices new or removed collections and large batches, not a few new items", function () {
    const before = { collections: ["A", "B"], itemCount: 100 };
    assert.deepEqual(
      describeLibraryDrift(before, { collections: ["A", "B"], itemCount: 105 }),
      [],
    );
    assert.deepEqual(
      describeLibraryDrift(before, { collections: ["A", "C"], itemCount: 130 }),
      ["New collection: C", "Collection gone: B", "30 items added"],
    );
  });

  it("drafts library.md from the library, then updates it when the library changes", async function () {
    const prompts: string[] = [];
    const answer = (areas: unknown[]) => async (params: any) => {
      prompts.push(JSON.stringify(params));
      return {
        text: JSON.stringify({
          summary: "A drought lab library.",
          areas,
          rules: ["Field trials hold field studies."],
        }),
        completion: { status: "complete" as const },
      };
    };
    libraryIndexService.invalidate(libraryID());
    const first = await refreshLibraryBriefing({
      llmCall: answer([
        {
          name: "Drought",
          description: "Water deficit.",
          collections: ["Memtest Drought › Field trials", "Made up"],
        },
      ]),
    });
    assert.deepInclude(first, { ok: true, changed: true });
    assert.include(prompts[0], "Memtest Drought › Field trials");
    assert.include(prompts[0], "Stomatal closure under drought");
    const written = await readMemoryFile("library");
    assert.include(written, "Where: Memtest Drought › Field trials");
    assert.notInclude(written, "Made up");
    const history = await listMemoryHistory("library");
    assert.equal(history[0].source, "refresh");

    // Nothing changed: no update.
    libraryIndexService.invalidate(libraryID());
    assert.equal(
      await checkLibraryBriefingDrift({ llmCall: answer([]) }),
      "unchanged",
    );

    await collection("Memtest Heat stress");
    libraryIndexService.invalidate(libraryID());
    const result = await checkLibraryBriefingDrift({
      llmCall: answer([
        {
          name: "Drought",
          description: "Water deficit and heat.",
          collections: ["Memtest Drought", "Memtest Heat stress"],
        },
      ]),
    });
    assert.equal(result, "updated");
    assert.include(
      prompts[prompts.length - 1],
      "New collection: Memtest Heat stress",
    );
    assert.include(await readMemoryFile("library"), "Memtest Heat stress");
  });

  it("lays out the map with top-level collections first and opens a parent on request", async function () {
    const tree = await freshTree();
    const areas = [
      {
        name: "Drought",
        description: "",
        where: ["Memtest Drought › Field trials", "Memtest Thesis"],
      },
    ];
    const closed = layoutBriefingMap({ areas, tree, expanded: new Set() });
    const linkedPaths = (layout: typeof closed) =>
      layout.links.map(
        (link) => layout.rows.find((row) => row.key === link.rowKey)!.path,
      );
    const paths = closed.rows.map((row) => row.path);
    assert.include(paths, "Memtest Drought");
    assert.notInclude(paths, "Memtest Drought › Field trials");
    assert.include(
      linkedPaths(closed),
      "Memtest Drought",
      "a closed parent takes its subcollection's line",
    );
    assert.include(closed.unlinked, "Memtest Heat stress");
    const drought = closed.rows.find((row) => row.path === "Memtest Drought")!;
    const open = layoutBriefingMap({
      areas,
      tree,
      expanded: new Set([drought.key]),
    });
    assert.include(
      linkedPaths(open),
      "Memtest Drought › Field trials",
      "an open parent moves the line to the subcollection",
    );
    assert.isAbove(open.height, closed.height);
    assert.deepEqual(libraryFingerprint(tree).itemCount, tree.itemCount);
  });

  it("keeps sibling collections that share a name, in the counts and on the map", async function () {
    const parent = await collection("Memtest Twins");
    const first = await collection("Data", parent.id);
    const second = await collection("Data", parent.id);
    await paper("Twin one", [first.id]);
    await paper("Twin two", [second.id]);
    const tree = await freshTree();
    const place = tree.byPath.get("Memtest Twins › Data")!;
    assert.sameMembers(
      [...place.collectionIds],
      [first.id, second.id],
      "one path names both collections",
    );
    assert.equal(place.itemIds.size, 2, "neither collection's items are lost");
    assert.equal(
      tree.collections.filter((node) => node.path === "Memtest Twins › Data")
        .length,
      2,
      "both are counted as collections",
    );
    const area = {
      name: "Twins",
      description: "",
      where: ["Memtest Twins › Data"],
    };
    assert.equal(areaItemCount(area, tree), 2);
    const closed = layoutBriefingMap({
      areas: [area],
      tree,
      expanded: new Set(),
    });
    const twins = closed.rows.find((row) => row.path === "Memtest Twins")!;
    const open = layoutBriefingMap({
      areas: [area],
      tree,
      expanded: new Set([twins.key]),
    });
    const dataRows = open.rows.filter(
      (row) => row.path === "Memtest Twins › Data",
    );
    assert.lengthOf(dataRows, 2, "each shows as its own folder");
    assert.notEqual(dataRows[0].key, dataRows[1].key);
    assert.sameMembers(
      open.links.map((link) => link.rowKey),
      dataRows.map((row) => row.key),
      "the area has a line to each",
    );
    assert.deepEqual(
      open.links.map((link) => link.items),
      [1, 1],
      "each line carries only its own folder's items",
    );
  });
});
