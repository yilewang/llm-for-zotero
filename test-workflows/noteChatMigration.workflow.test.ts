import { assert } from "chai";
import { getClaudeAllocatedConversationKeyRange } from "../src/claudeCode/constants";
import { getClaudeProfileSignature } from "../src/claudeCode/projectSkills";
import {
  isConversationKeyForKind,
  UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE,
  UPSTREAM_PAPER_CONVERSATION_KEY_BASE,
} from "../src/shared/conversationKeySpace";
import {
  CONVERSATION_KEY_COLUMNS_NOT_REKEYED,
  CONVERSATION_OWNED_KEY_COLUMNS,
  CONVERSATION_SCHEMA_MIGRATIONS_TABLE,
  runConversationSchemaMigrationOnce,
} from "../src/shared/conversationSchemaMigrations";
import {
  allocateConversationKeyInTransaction,
  CONVERSATION_KEY_LEDGER_TABLE,
  initConversationKeyLedgerStore,
  updateConversationKeyLedgerConversationIDInTransaction,
} from "../src/shared/conversationKeyLedger";
import {
  buildConversationID,
  CONVERSATION_REGISTRY_TABLE,
  registerConversationScope,
} from "../src/shared/conversationRegistry";
import { CONVERSATION_STORE_TABLES_BY_SYSTEM } from "../src/shared/conversationStore/storeTables";
import { findLowestMissingUpstreamPaperSessionVersion } from "../src/shared/conversationStore/paperSessionVersion";
import {
  migrateRuntimeNoteChatsInTransaction,
  migrateUpstreamNoteChatsInTransaction,
  NOTE_CHAT_MIGRATION_DESCRIPTION,
  NOTE_CHAT_RETIREMENT_REASON,
  noteChatMigrationID,
} from "../src/shared/conversationStore/noteChatMigration";

declare const Zotero: any;

/**
 * Note chats removed: the one-time storage migration on a real Zotero
 * database.
 *
 * A note used to own its chat as a paper-kind catalog row whose paper item id
 * was the note.  This suite seeds such rows, with their key-ledger and
 * identity-registry witnesses, in the upstream store and in one runtime store
 * (Claude Code; Codex and Antigravity run the same runtime migration over
 * their own tables), runs each store's ledger-guarded migration, and proves:
 * a child note's chat moves onto its parent paper with the same key, a free
 * session version and a rewritten identity; a standalone note's chat becomes
 * a library chat with a new library-band key, carrying its messages, owned
 * rows, title and provider session, while the old key is retired; a chat of
 * a real paper is untouched; and a second run changes nothing.
 */
describe("workflow: note chat migration", function () {
  this.timeout(120000);

  const UPSTREAM = CONVERSATION_STORE_TABLES_BY_SYSTEM.upstream;
  const CLAUDE = CONVERSATION_STORE_TABLES_BY_SYSTEM.claude_code;
  const UPSTREAM_ID = noteChatMigrationID("upstream");
  const CLAUDE_ID = noteChatMigrationID("claude-code");
  const ATTACHMENT_REFS_TABLE = "llm_for_zotero_attachment_refs";
  const createdItems: number[] = [];
  const createdKeys = { upstream: [] as number[], claude: [] as number[] };

  let libraryID = 0;
  let parentID = 0;
  let childNoteID = 0;
  let standaloneNoteID = 0;
  let controlPaperID = 0;

  async function rows(sql: string, params: unknown[] = []): Promise<any[]> {
    return (await Zotero.DB.queryAsync(sql, params)) || [];
  }

  /** Zotero rows are proxies; copy the named columns into a plain object. */
  function plain(
    row: any,
    columns: readonly string[],
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const column of columns) out[column] = row?.[column] ?? null;
    return out;
  }

  const UPSTREAM_PAPER_COLUMNS = [
    "conversation_key",
    "conversation_id",
    "conversation_instance_id",
    "library_id",
    "paper_item_id",
    "session_version",
    "created_at",
    "last_activity_at",
    "user_turn_count",
    "first_user_title",
    "title",
  ] as const;
  const UPSTREAM_GLOBAL_COLUMNS = UPSTREAM_PAPER_COLUMNS.filter(
    (column) => column !== "paper_item_id" && column !== "session_version",
  );
  const RUNTIME_COLUMNS = [
    "conversation_key",
    "conversation_id",
    "conversation_instance_id",
    "library_id",
    "kind",
    "paper_item_id",
    "created_at",
    "updated_at",
    "last_activity_at",
    "user_turn_count",
    "title",
    "provider_session_id",
    "scoped_conversation_key",
    "scope_type",
    "scope_id",
    "scope_label",
    "model_name",
  ] as const;

  async function makeItem(
    type: string,
    init: (item: any) => void,
  ): Promise<number> {
    const item = new Zotero.Item(type);
    item.libraryID = libraryID;
    init(item);
    await item.saveTx();
    createdItems.push(item.id);
    return item.id;
  }

  /**
   * An upstream paper chat as createPaperConversation writes it: a ledger key
   * from the paper band, the catalog row at the paper's free session version,
   * its registry row, and one user/assistant exchange.
   */
  async function seedUpstreamPaperChat(
    paperItemID: number,
    title: string,
  ): Promise<number> {
    const createdAt = Date.now();
    const key = await Zotero.DB.executeTransaction(async () => {
      const allocated = await allocateConversationKeyInTransaction({
        range: {
          system: "upstream",
          kind: "paper",
          start: UPSTREAM_PAPER_CONVERSATION_KEY_BASE,
          endExclusive: UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE,
        },
        libraryID,
        paperItemID,
        issuedAt: createdAt,
      });
      const conversationID = buildConversationID({
        conversationKey: allocated.conversationKey,
        system: "upstream",
        kind: "paper",
        libraryID,
        paperItemID,
      });
      await updateConversationKeyLedgerConversationIDInTransaction({
        conversationKey: allocated.conversationKey,
        instanceID: allocated.instanceID,
        conversationID,
      });
      await Zotero.DB.queryAsync(
        `INSERT INTO ${UPSTREAM.catalogTables.paper}
          (conversation_id, conversation_instance_id, conversation_key, library_id, paper_item_id, session_version, created_at, last_activity_at, user_turn_count, first_user_title, title, webchat_session)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0)`,
        [
          conversationID,
          allocated.instanceID,
          allocated.conversationKey,
          libraryID,
          paperItemID,
          await findLowestMissingUpstreamPaperSessionVersion(paperItemID),
          createdAt,
          createdAt + 1,
          `${title} question`,
          title,
        ],
      );
      await registerConversationScope(
        {
          conversationID,
          instanceID: allocated.instanceID,
          conversationKey: allocated.conversationKey,
          system: "upstream",
          kind: "paper",
          libraryID,
          paperItemID,
          createdAt,
          updatedAt: createdAt,
        },
        { inTransaction: true },
      );
      for (const [role, text, offset] of [
        ["user", `${title} question`, 0],
        ["assistant", `${title} answer`, 1],
      ] as const) {
        await Zotero.DB.queryAsync(
          `INSERT INTO ${UPSTREAM.messageTable}
            (conversation_id, conversation_instance_id, conversation_key, role, text, timestamp)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            conversationID,
            allocated.instanceID,
            allocated.conversationKey,
            role,
            text,
            createdAt + offset,
          ],
        );
      }
      return allocated.conversationKey;
    });
    createdKeys.upstream.push(key);
    return key;
  }

  /**
   * A Claude Code paper chat that already ran a provider turn: it carries a
   * provider session and a paper scope bound to its paper item.
   */
  async function seedClaudePaperChat(
    paperItemID: number,
    title: string,
  ): Promise<number> {
    const createdAt = Date.now();
    const profile = getClaudeProfileSignature();
    const range = getClaudeAllocatedConversationKeyRange("paper");
    const key = await Zotero.DB.executeTransaction(async () => {
      const allocated = await allocateConversationKeyInTransaction({
        range: {
          system: "claude_code",
          kind: "paper",
          start: range.start,
          endExclusive: range.endExclusive,
          profileSignature: profile,
        },
        libraryID,
        paperItemID,
        issuedAt: createdAt,
      });
      const key = allocated.conversationKey;
      const conversationID = buildConversationID({
        conversationKey: key,
        system: "claude_code",
        kind: "paper",
        libraryID,
        paperItemID,
      });
      await updateConversationKeyLedgerConversationIDInTransaction({
        conversationKey: key,
        instanceID: allocated.instanceID,
        conversationID,
      });
      await Zotero.DB.queryAsync(
        `INSERT INTO ${CLAUDE.catalogTables.paper}
          (conversation_id, conversation_instance_id, conversation_key, library_id, kind, paper_item_id, created_at, updated_at, last_activity_at, user_turn_count, title, provider_session_id, scoped_conversation_key, scope_type, scope_id, scope_label, model_name)
         VALUES (?, ?, ?, ?, 'paper', ?, ?, ?, ?, 1, ?, ?, ?, 'paper', ?, 'Note', 'test-model')`,
        [
          conversationID,
          allocated.instanceID,
          key,
          libraryID,
          paperItemID,
          createdAt,
          createdAt + 1,
          createdAt + 1,
          title,
          `session-${key}`,
          `${key}::paper:${profile}:${libraryID}:${paperItemID}`,
          `${profile}:${libraryID}:${paperItemID}`,
        ],
      );
      await registerConversationScope(
        {
          conversationID,
          instanceID: allocated.instanceID,
          conversationKey: key,
          system: "claude_code",
          kind: "paper",
          libraryID,
          paperItemID,
          createdAt,
          updatedAt: createdAt,
        },
        { inTransaction: true },
      );
      for (const [role, text, offset] of [
        ["user", `${title} question`, 0],
        ["assistant", `${title} answer`, 1],
      ] as const) {
        await Zotero.DB.queryAsync(
          `INSERT INTO ${CLAUDE.messageTable}
            (conversation_id, conversation_instance_id, conversation_key, role, text, timestamp)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            conversationID,
            allocated.instanceID,
            key,
            role,
            text,
            createdAt + offset,
          ],
        );
      }
      return key;
    });
    createdKeys.claude.push(key);
    return key;
  }

  function runClaudeMigration(): Promise<unknown> {
    return migrateRuntimeNoteChatsInTransaction({
      system: "claude_code",
      storeLabel: "Claude",
      tables: {
        catalog: CLAUDE.catalogTables.paper,
        messages: CLAUDE.messageTable,
      },
      activityTimestampSqlForAliasC:
        "COALESCE(c.last_activity_at, c.updated_at, c.created_at)",
      globalKeyRange: getClaudeAllocatedConversationKeyRange("global"),
      profileSignature: getClaudeProfileSignature(),
    });
  }

  async function forgetMigration(id: string): Promise<void> {
    await Zotero.DB.queryAsync(
      `DELETE FROM ${CONVERSATION_SCHEMA_MIGRATIONS_TABLE} WHERE id = ?`,
      [id],
    );
  }

  /** The store's startup call, inside a transaction as the startup pass is. */
  function runMigrationOnce(
    id: string,
    body: () => Promise<unknown>,
  ): Promise<boolean> {
    return Zotero.DB.executeTransaction(() =>
      runConversationSchemaMigrationOnce(
        id,
        NOTE_CHAT_MIGRATION_DESCRIPTION,
        body as () => Promise<void>,
      ),
    );
  }

  async function ledger(key: number): Promise<any> {
    return (
      await rows(
        `SELECT * FROM ${CONVERSATION_KEY_LEDGER_TABLE} WHERE conversation_key = ?`,
        [key],
      )
    )[0];
  }

  async function registry(key: number): Promise<any[]> {
    return rows(
      `SELECT * FROM ${CONVERSATION_REGISTRY_TABLE} WHERE legacy_conversation_key = ?`,
      [key],
    );
  }

  async function messages(table: string, key: number): Promise<any[]> {
    return rows(
      `SELECT conversation_id AS cid, conversation_instance_id AS instance,
              role, text
       FROM ${table} WHERE conversation_key = ? ORDER BY id`,
      [key],
    );
  }

  async function catalogRow(table: string, key: number): Promise<any> {
    return (
      await rows(`SELECT * FROM ${table} WHERE conversation_key = ?`, [key])
    )[0];
  }

  async function storeSnapshot(): Promise<string> {
    const parts: unknown[] = [];
    for (const [table, columns] of [
      [UPSTREAM.catalogTables.global, UPSTREAM_GLOBAL_COLUMNS],
      [UPSTREAM.catalogTables.paper, UPSTREAM_PAPER_COLUMNS],
      [CLAUDE.catalogTables.paper, RUNTIME_COLUMNS],
    ] as const) {
      parts.push(
        (await rows(`SELECT * FROM ${table} ORDER BY conversation_key`)).map(
          (row) => plain(row, columns),
        ),
      );
    }
    for (const table of [UPSTREAM.messageTable, CLAUDE.messageTable]) {
      parts.push(
        (
          await rows(
            `SELECT id, conversation_key, conversation_id, conversation_instance_id
             FROM ${table} ORDER BY id`,
          )
        ).map((row) =>
          plain(row, [
            "id",
            "conversation_key",
            "conversation_id",
            "conversation_instance_id",
          ]),
        ),
      );
    }
    parts.push(
      (
        await rows(
          `SELECT conversation_key, conversation_id, retired_at
           FROM ${CONVERSATION_KEY_LEDGER_TABLE} ORDER BY conversation_key`,
        )
      ).map((row) =>
        plain(row, ["conversation_key", "conversation_id", "retired_at"]),
      ),
    );
    return JSON.stringify(parts);
  }

  // Seeded keys and the state the assertions compare against.
  let upstreamParentKey = 0;
  let upstreamChildKey = 0;
  let upstreamStandaloneKey = 0;
  let upstreamControlKey = 0;
  let upstreamStandaloneBefore: Record<string, unknown> = {};
  let upstreamControlBefore: Record<string, unknown> = {};
  let claudeChildKey = 0;
  let claudeStandaloneKey = 0;
  let claudeControlKey = 0;
  let claudeStandaloneBefore: Record<string, unknown> = {};
  let claudeControlBefore: Record<string, unknown> = {};
  let upstreamStandaloneNextKey = 0;
  let expectedChildSessionVersion = 0;
  let claudeStandaloneNextKey = 0;
  const suffix = Date.now();
  const profile = getClaudeProfileSignature();

  before(async function () {
    libraryID = Zotero.Libraries.userLibraryID;
    await initConversationKeyLedgerStore();
    parentID = await makeItem("journalArticle", (item) =>
      item.setField("title", "Note chat migration parent"),
    );
    childNoteID = await makeItem("note", (item) => {
      item.parentID = parentID;
      item.setNote("<p>child note with a chat</p>");
    });
    standaloneNoteID = await makeItem("note", (item) =>
      item.setNote("<p>standalone note with a chat</p>"),
    );
    controlPaperID = await makeItem("journalArticle", (item) =>
      item.setField("title", "Note chat migration control"),
    );

    // Upstream.  The parent already has a chat at session version 1, so the
    // re-homed child-note chat must take a free version.
    upstreamParentKey = await seedUpstreamPaperChat(
      parentID,
      `parent ${suffix}`,
    );
    upstreamChildKey = await seedUpstreamPaperChat(
      childNoteID,
      `child ${suffix}`,
    );
    upstreamStandaloneKey = await seedUpstreamPaperChat(
      standaloneNoteID,
      `standalone ${suffix}`,
    );
    upstreamControlKey = await seedUpstreamPaperChat(
      controlPaperID,
      `control ${suffix}`,
    );
    // A row the conversation key owns outside the store's own tables.
    await Zotero.DB.queryAsync(
      `INSERT INTO ${ATTACHMENT_REFS_TABLE}
        (owner_type, owner_id, blob_hash, updated_at)
       VALUES ('conversation', ?, ?, ?)`,
      [upstreamStandaloneKey, `note-chat-migration-${suffix}`, suffix],
    );
    upstreamStandaloneBefore = plain(
      await catalogRow(UPSTREAM.catalogTables.paper, upstreamStandaloneKey),
      UPSTREAM_PAPER_COLUMNS,
    );
    upstreamControlBefore = plain(
      await catalogRow(UPSTREAM.catalogTables.paper, upstreamControlKey),
      UPSTREAM_PAPER_COLUMNS,
    );

    // Claude Code.
    claudeChildKey = await seedClaudePaperChat(
      childNoteID,
      `claude child ${suffix}`,
    );
    claudeStandaloneKey = await seedClaudePaperChat(
      standaloneNoteID,
      `claude standalone ${suffix}`,
    );
    claudeControlKey = await seedClaudePaperChat(
      controlPaperID,
      `claude control ${suffix}`,
    );
    claudeStandaloneBefore = plain(
      await catalogRow(CLAUDE.catalogTables.paper, claudeStandaloneKey),
      RUNTIME_COLUMNS,
    );
    claudeControlBefore = plain(
      await catalogRow(CLAUDE.catalogTables.paper, claudeControlKey),
      RUNTIME_COLUMNS,
    );

    // The parent's chats hold versions 1.. already (the panel may have opened
    // one of its own for the new item), so the child-note chat must take the
    // parent's lowest free version.
    expectedChildSessionVersion =
      await findLowestMissingUpstreamPaperSessionVersion(parentID);
    assert.isAbove(expectedChildSessionVersion, 1);

    // The plugin's own startup already recorded both migrations; forget them
    // so this suite runs them the way an upgrade does.
    await forgetMigration(UPSTREAM_ID);
    await forgetMigration(CLAUDE_ID);
    assert.isTrue(
      await runMigrationOnce(
        UPSTREAM_ID,
        migrateUpstreamNoteChatsInTransaction,
      ),
      "the upstream migration runs once",
    );
    assert.isTrue(
      await runMigrationOnce(CLAUDE_ID, runClaudeMigration),
      "the Claude Code migration runs once",
    );
  });

  after(async function () {
    const cleanup: Array<[string, string, number[]]> = [
      [
        UPSTREAM.catalogTables.paper,
        UPSTREAM.messageTable,
        createdKeys.upstream,
      ],
      [
        UPSTREAM.catalogTables.global,
        UPSTREAM.messageTable,
        createdKeys.upstream,
      ],
      [CLAUDE.catalogTables.paper, CLAUDE.messageTable, createdKeys.claude],
    ];
    for (const [catalog, messageTable, keys] of cleanup) {
      for (const key of keys) {
        for (const sql of [
          `DELETE FROM ${messageTable} WHERE conversation_key = ?`,
          `DELETE FROM ${catalog} WHERE conversation_key = ?`,
          `DELETE FROM ${CONVERSATION_REGISTRY_TABLE} WHERE legacy_conversation_key = ?`,
          `DELETE FROM llm_for_zotero_conversation_search_index WHERE legacy_conversation_key = ?`,
          `DELETE FROM ${ATTACHMENT_REFS_TABLE} WHERE owner_type = 'conversation' AND owner_id = ?`,
        ]) {
          try {
            await Zotero.DB.queryAsync(sql, [key]);
          } catch {
            // Best effort: an optional table may not exist.
          }
        }
      }
    }
    for (const id of createdItems.reverse()) {
      try {
        const item = Zotero.Items.get(id);
        if (item) await item.eraseTx();
      } catch {
        // Best effort: the item may already be gone.
      }
    }
  });

  it("re-homes an upstream child-note chat onto its parent paper", async function () {
    const row = await catalogRow(
      UPSTREAM.catalogTables.paper,
      upstreamChildKey,
    );
    assert.exists(row, "the chat keeps its key");
    assert.equal(Number(row.paper_item_id), parentID);
    assert.equal(
      Number(row.session_version),
      expectedChildSessionVersion,
      "takes the parent's free session version",
    );
    assert.match(
      String(row.conversation_id),
      new RegExp(
        `:upstream:paper:lib-${libraryID}:paper-${parentID}:legacy-${upstreamChildKey}$`,
      ),
    );
    const moved = await messages(UPSTREAM.messageTable, upstreamChildKey);
    assert.lengthOf(moved, 2);
    for (const message of moved) {
      assert.equal(message.cid, row.conversation_id);
      assert.equal(message.instance, row.conversation_instance_id);
    }
    const witness = await ledger(upstreamChildKey);
    assert.equal(Number(witness.paper_item_id), parentID);
    assert.equal(witness.conversation_id, row.conversation_id);
    assert.equal(witness.instance_id, row.conversation_instance_id);
    assert.isNull(witness.retired_at);
    const registered = await registry(upstreamChildKey);
    assert.lengthOf(registered, 1);
    assert.equal(Number(registered[0].paper_item_id), parentID);
    assert.equal(registered[0].conversation_id, row.conversation_id);
    assert.equal(registered[0].instance_id, row.conversation_instance_id);
    const parentChats = await rows(
      `SELECT conversation_key FROM ${UPSTREAM.catalogTables.paper}
       WHERE paper_item_id = ?`,
      [parentID],
    );
    assert.includeMembers(
      parentChats.map((chat) => Number(chat.conversation_key)),
      [upstreamParentKey, upstreamChildKey],
      "the parent's chats include the re-homed chat",
    );
  });

  it("turns an upstream standalone-note chat into a library chat", async function () {
    assert.notExists(
      await catalogRow(UPSTREAM.catalogTables.paper, upstreamStandaloneKey),
      "the paper row is gone",
    );
    assert.lengthOf(
      await messages(UPSTREAM.messageTable, upstreamStandaloneKey),
      0,
    );
    const retired = await ledger(upstreamStandaloneKey);
    assert.isNotNull(retired.retired_at, "the old key is retired");
    assert.equal(retired.retirement_reason, NOTE_CHAT_RETIREMENT_REASON);

    const globalRows = await rows(
      `SELECT * FROM ${UPSTREAM.catalogTables.global} WHERE title = ?`,
      [upstreamStandaloneBefore.title],
    );
    assert.lengthOf(globalRows, 1);
    const row = globalRows[0];
    upstreamStandaloneNextKey = Number(row.conversation_key);
    createdKeys.upstream.push(upstreamStandaloneNextKey);
    assert.isTrue(
      isConversationKeyForKind("upstream", "global", upstreamStandaloneNextKey),
      "the new key is in the upstream library band",
    );
    assert.equal(Number(row.library_id), libraryID);
    for (const column of [
      "created_at",
      "last_activity_at",
      "user_turn_count",
      "first_user_title",
      "title",
    ]) {
      assert.equal(
        row[column],
        upstreamStandaloneBefore[column],
        `${column} is carried`,
      );
    }
    assert.match(
      String(row.conversation_id),
      new RegExp(
        `:upstream:global:lib-${libraryID}:paper-0:legacy-${upstreamStandaloneNextKey}$`,
      ),
    );
    assert.notEqual(
      row.conversation_instance_id,
      upstreamStandaloneBefore.conversation_instance_id,
      "a new key is a new instance",
    );
    const moved = await messages(
      UPSTREAM.messageTable,
      upstreamStandaloneNextKey,
    );
    assert.deepEqual(
      moved.map((message) => message.text),
      [`standalone ${suffix} question`, `standalone ${suffix} answer`],
    );
    for (const message of moved) {
      assert.equal(message.cid, row.conversation_id);
      assert.equal(message.instance, row.conversation_instance_id);
    }
    const witness = await ledger(upstreamStandaloneNextKey);
    assert.equal(witness.kind, "global");
    assert.equal(witness.instance_id, row.conversation_instance_id);
    assert.equal(witness.conversation_id, row.conversation_id);
    assert.isNull(witness.retired_at);
    const registered = await registry(upstreamStandaloneNextKey);
    assert.lengthOf(registered, 1);
    assert.equal(registered[0].kind, "global");
    assert.isNull(registered[0].paper_item_id);
    assert.equal(registered[0].conversation_id, row.conversation_id);
    assert.equal(registered[0].instance_id, row.conversation_instance_id);
    assert.lengthOf(await registry(upstreamStandaloneKey), 0);
    const refs = await rows(
      `SELECT owner_id FROM ${ATTACHMENT_REFS_TABLE}
       WHERE owner_type = 'conversation' AND owner_id IN (?, ?)`,
      [upstreamStandaloneKey, upstreamStandaloneNextKey],
    );
    assert.deepEqual(
      refs.map((ref) => Number(ref.owner_id)),
      [upstreamStandaloneNextKey],
      "owned rows follow the new key",
    );
  });

  it("re-homes a Claude Code child-note chat and its provider scope", async function () {
    const row = await catalogRow(CLAUDE.catalogTables.paper, claudeChildKey);
    assert.equal(row.kind, "paper");
    assert.equal(Number(row.paper_item_id), parentID);
    assert.equal(
      row.scoped_conversation_key,
      `${claudeChildKey}::paper:${profile}:${libraryID}:${parentID}`,
    );
    assert.equal(row.scope_id, `${profile}:${libraryID}:${parentID}`);
    assert.equal(row.scope_label, "Note chat migration parent");
    assert.equal(row.provider_session_id, `session-${claudeChildKey}`);
    assert.match(
      String(row.conversation_id),
      new RegExp(
        `:claude_code:paper:lib-${libraryID}:paper-${parentID}:legacy-${claudeChildKey}$`,
      ),
    );
    const moved = await messages(CLAUDE.messageTable, claudeChildKey);
    assert.lengthOf(moved, 2);
    for (const message of moved) assert.equal(message.cid, row.conversation_id);
    const witness = await ledger(claudeChildKey);
    assert.equal(Number(witness.paper_item_id), parentID);
    assert.equal(witness.conversation_id, row.conversation_id);
    const registered = await registry(claudeChildKey);
    assert.lengthOf(registered, 1);
    assert.equal(Number(registered[0].paper_item_id), parentID);
  });

  it("turns a Claude Code standalone-note chat into a library chat", async function () {
    assert.notExists(
      await catalogRow(CLAUDE.catalogTables.paper, claudeStandaloneKey),
    );
    assert.isNotNull((await ledger(claudeStandaloneKey)).retired_at);
    const found = await rows(
      `SELECT * FROM ${CLAUDE.catalogTables.paper} WHERE provider_session_id = ?`,
      [`session-${claudeStandaloneKey}`],
    );
    assert.lengthOf(found, 1, "the provider session is carried");
    const row = found[0];
    claudeStandaloneNextKey = Number(row.conversation_key);
    createdKeys.claude.push(claudeStandaloneNextKey);
    assert.isTrue(
      isConversationKeyForKind(
        "claude_code",
        "global",
        claudeStandaloneNextKey,
      ),
      "the new key is in the Claude Code library band",
    );
    assert.equal(row.kind, "global");
    assert.isNull(row.paper_item_id);
    assert.equal(row.scope_type, "open");
    assert.equal(row.scope_id, `${profile}:${libraryID}`);
    assert.equal(
      row.scoped_conversation_key,
      `${claudeStandaloneNextKey}::open:${profile}:${libraryID}`,
    );
    for (const column of [
      "created_at",
      "updated_at",
      "last_activity_at",
      "user_turn_count",
      "title",
      "model_name",
    ]) {
      assert.equal(
        row[column],
        claudeStandaloneBefore[column],
        `${column} is carried`,
      );
    }
    const moved = await messages(CLAUDE.messageTable, claudeStandaloneNextKey);
    assert.lengthOf(moved, 2);
    for (const message of moved) {
      assert.equal(message.cid, row.conversation_id);
      assert.equal(message.instance, row.conversation_instance_id);
    }
    assert.lengthOf(
      await messages(CLAUDE.messageTable, claudeStandaloneKey),
      0,
    );
    const witness = await ledger(claudeStandaloneNextKey);
    assert.equal(witness.kind, "global");
    assert.equal(witness.instance_id, row.conversation_instance_id);
    const registered = await registry(claudeStandaloneNextKey);
    assert.lengthOf(registered, 1);
    assert.equal(registered[0].kind, "global");
    assert.equal(registered[0].conversation_id, row.conversation_id);
  });

  it("leaves chats of real papers untouched", async function () {
    assert.deepEqual(
      plain(
        await catalogRow(UPSTREAM.catalogTables.paper, upstreamControlKey),
        UPSTREAM_PAPER_COLUMNS,
      ),
      upstreamControlBefore,
    );
    assert.deepEqual(
      plain(
        await catalogRow(CLAUDE.catalogTables.paper, claudeControlKey),
        RUNTIME_COLUMNS,
      ),
      claudeControlBefore,
    );
  });

  it("does nothing on a second run", async function () {
    const before = await storeSnapshot();
    assert.isFalse(
      await runMigrationOnce(
        UPSTREAM_ID,
        migrateUpstreamNoteChatsInTransaction,
      ),
      "the ledger skips the upstream migration",
    );
    assert.isFalse(
      await runMigrationOnce(CLAUDE_ID, runClaudeMigration),
      "the ledger skips the Claude Code migration",
    );
    // Even past the ledger, the bodies find no note-owned rows left.
    await Zotero.DB.executeTransaction(async () => {
      await migrateUpstreamNoteChatsInTransaction();
      await runClaudeMigration();
    });
    assert.equal(await storeSnapshot(), before);
  });

  it("waits for a queued turn deletion, then migrates the chat on a later start", async function () {
    const noteID = await makeItem("note", (item) =>
      item.setNote("<p>standalone note with a turn being deleted</p>"),
    );
    const title = `deferred ${suffix}`;
    const key = await seedUpstreamPaperChat(noteID, title);
    const pendingID = `note-chat-migration-test-${suffix}`;
    await Zotero.DB.queryAsync(
      `INSERT INTO llm_for_zotero_pending_deletions
         (id, kind, conversation_key, system, payload, queued_at, expires_at)
       VALUES (?, 'turn', ?, 'upstream', '{}', ?, ?)`,
      [pendingID, key, Date.now(), Date.now() + 60_000],
    );
    const recorded = async () =>
      (
        await rows(
          `SELECT id FROM ${CONVERSATION_SCHEMA_MIGRATIONS_TABLE} WHERE id = ?`,
          [UPSTREAM_ID],
        )
      ).length > 0;
    try {
      await forgetMigration(UPSTREAM_ID);
      assert.isFalse(
        await runMigrationOnce(
          UPSTREAM_ID,
          migrateUpstreamNoteChatsInTransaction,
        ),
        "a chat with a queued deletion defers the migration",
      );
      assert.isFalse(await recorded(), "the migration is not recorded");
      assert.exists(
        await catalogRow(UPSTREAM.catalogTables.paper, key),
        "the chat waits under its note",
      );
    } finally {
      await Zotero.DB.queryAsync(
        `DELETE FROM llm_for_zotero_pending_deletions WHERE id = ?`,
        [pendingID],
      );
    }

    // The startup sweep has handled the deletion: the next start migrates.
    assert.isTrue(
      await runMigrationOnce(
        UPSTREAM_ID,
        migrateUpstreamNoteChatsInTransaction,
      ),
    );
    assert.isTrue(await recorded());
    assert.notExists(await catalogRow(UPSTREAM.catalogTables.paper, key));
    const moved = await rows(
      `SELECT conversation_key FROM ${UPSTREAM.catalogTables.global} WHERE title = ?`,
      [title],
    );
    assert.lengthOf(moved, 1, "it is a library chat now");
    createdKeys.upstream.push(Number(moved[0].conversation_key));
  });

  it("moves every table that holds a chat's key when the key changes", async function () {
    const owned = new Set(
      CONVERSATION_OWNED_KEY_COLUMNS.map(([table, column]) =>
        [table, column].join("."),
      ),
    );
    const skipped = new Set(CONVERSATION_KEY_COLUMNS_NOT_REKEYED);
    const tables = await rows(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ?`,
      ["llm_for_zotero_%"],
    );
    const missing: string[] = [];
    for (const { name } of tables) {
      if (skipped.has(name)) continue;
      const columns = await rows(`SELECT name FROM pragma_table_info(?)`, [
        name,
      ]);
      for (const { name: column } of columns) {
        if (!/conversation_key$/.test(String(column))) continue;
        if (!owned.has(`${name}.${column}`)) missing.push(`${name}.${column}`);
      }
    }
    assert.deepEqual(missing, [], "every key column is rekeyed or listed");
  });
});
