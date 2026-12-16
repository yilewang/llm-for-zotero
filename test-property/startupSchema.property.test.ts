import { test } from "node:test";
import assert from "node:assert/strict";
import {
  installPropertyTestZotero,
  type PropertyTestDb,
} from "./support/zoteroDb";
import { startStores } from "./support/startStores";
import { appendMessage } from "../src/utils/chatStore";
import { appendClaudeMessage } from "../src/claudeCode/store";
import { appendCodexMessage } from "../src/codexAppServer/store";
import { antigravityConversationStore } from "../src/antigravity/store";
import { conversationRepository } from "../src/core/conversations/repository";
import { CONVERSATION_SYSTEMS } from "../src/core/conversations/conversationSystems";

type Message = { role: "user" | "assistant"; text: string; timestamp: number };

function snapshot(db: PropertyTestDb): string {
  const schema = db.all(
    "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name",
  );
  const tables = schema
    .filter(
      (row) => row.type === "table" && !String(row.name).startsWith("sqlite_"),
    )
    .map((row) => String(row.name));
  const counts = tables.map(
    (name) => `${name}=${db.all(`SELECT COUNT(*) AS n FROM "${name}"`)[0].n}`,
  );
  return JSON.stringify({ schema, counts }, null, 1);
}

test("starting the stores twice leaves the same database as starting once", async () => {
  const db = installPropertyTestZotero();
  await startStores();
  const first = snapshot(db);
  await startStores();
  const second = snapshot(db);
  assert.equal(second, first);
  console.log(
    `tables: ${db.all("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'")[0].n}, triggers: ${db.all("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger'")[0].n}`,
  );
});

// The stores set themselves up in two ways. A first launch (or an upgrade)
// runs the whole setup inside one transaction and then records a fingerprint.
// A later launch that finds the fingerprint runs the same setup with no
// transaction, so Zotero's own work is not held up. The two must agree: over
// a database that already holds chats, neither path may change a single row,
// and the later-launch path must not open a transaction at all.
const FINGERPRINTS =
  "SELECT id, description FROM llm_for_zotero_conversation_schema_migrations WHERE id LIKE 'startup-schema-fingerprint:%' ORDER BY id";

/** Rows only in one of two dumps, as short lines. */
function difference(before: string, after: string): string[] {
  const a = JSON.parse(before) as Record<string, string[]>;
  const b = JSON.parse(after) as Record<string, string[]>;
  const out: string[] = [];
  for (const table of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const was = new Set(a[table] || []);
    const now = new Set(b[table] || []);
    for (const row of was) if (!now.has(row)) out.push(`- ${table} ${row}`);
    for (const row of now) if (!was.has(row)) out.push(`+ ${table} ${row}`);
  }
  return out.map((line) => line.slice(0, 600));
}

function contents(db: PropertyTestDb): string {
  const tables = db
    .all(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map((row) => String(row.name));
  const dump: Record<string, unknown> = {};
  for (const table of tables) {
    const rows = db.all(`SELECT * FROM "${table}"`);
    // applied_at is the time a setup step was recorded; the full path records
    // the fingerprint again, so that one time is expected to move.
    dump[table] = rows
      .map((row) => {
        if (String(row.id).startsWith("startup-schema-fingerprint:"))
          return { ...row, applied_at: 0 };
        // Each launch re-saves the number counters with the same next number
        // and a new time (noted 2026-12-05: a small write on every launch).
        if (table === "llm_for_zotero_conversation_key_counters")
          return { ...row, updated_at: 0 };
        // The registry keeps a copy of each chat's title and last-change
        // time that nothing reads. For the three CLI runtimes the copy is
        // brought up to date at launch only (noted 2026-12-05).
        if (table === "llm_for_zotero_conversation_registry")
          return { ...row, updated_at: 0, title: null };
        return row;
      })
      .map((row) => JSON.stringify(row))
      .sort();
  }
  return JSON.stringify(dump, null, 1);
}

test("a later launch and a first launch leave stored chats exactly as they were", async () => {
  const db = installPropertyTestZotero();
  await startStores();
  const stores = {
    upstream: (key: number, message: Message) => appendMessage(key, message),
    claude_code: (key: number, message: Message) =>
      appendClaudeMessage(key, message),
    codex: (key: number, message: Message) => appendCodexMessage(key, message),
    antigravity: (key: number, message: Message) =>
      antigravityConversationStore.appendMessage(key, message),
  };
  let clock = Date.now() + 86_400_000;
  for (const system of CONVERSATION_SYSTEMS) {
    for (const kind of ["global", "paper"] as const) {
      const entry = await conversationRepository.createCatalogEntry({
        system,
        kind,
        libraryID: 1,
        paperItemID: kind === "paper" ? 7 : undefined,
      });
      assert.ok(entry);
      for (const role of ["user", "assistant"] as const) {
        await stores[system](entry.conversationKey, {
          role,
          text: `${system} ${kind} ${role}`,
          timestamp: ++clock,
        });
      }
    }
  }
  const fingerprints = db.all(FINGERPRINTS);
  assert.equal(fingerprints.length, 4, "one fingerprint per runtime store");
  const stored = contents(db);

  // Later launch: fingerprints present.
  const before = { ...db.stats };
  await startStores();
  const warm = {
    statements: db.stats.statements - before.statements,
    transactions: db.stats.transactions - before.transactions,
  };
  assert.deepEqual(
    difference(stored, contents(db)),
    [],
    "the later-launch path changed rows",
  );
  assert.ok(warm.statements > 0, "the later-launch path did not run");
  assert.equal(
    warm.transactions,
    0,
    "the later-launch path opened a transaction on a clean database",
  );

  // First launch or upgrade: fingerprints missing, chats already there.
  db.all(
    "DELETE FROM llm_for_zotero_conversation_schema_migrations WHERE id LIKE 'startup-schema-fingerprint:%'",
  );
  const mid = { ...db.stats };
  await startStores();
  assert.deepEqual(
    difference(stored, contents(db)),
    [],
    "the full path changed rows",
  );
  assert.deepEqual(
    db.all(FINGERPRINTS),
    fingerprints,
    "the full path did not record the same fingerprints",
  );
  console.log(
    `later launch: ${warm.statements} statements, ${warm.transactions} transactions; full path: ${db.stats.statements - mid.statements} statements, ${db.stats.transactions - mid.transactions} transactions`,
  );
});
