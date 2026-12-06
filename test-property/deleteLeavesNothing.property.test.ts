// For every table that has a conversation-number column, plant a row for a
// conversation, delete the conversation, and list what survives. A table
// added later without a matching purge step shows up here.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  installPropertyTestZotero,
  type PropertyTestDb,
} from "./support/zoteroDb";
import { startStores } from "./support/startStores";
import { startAgentStores } from "./support/startAgentStores";
import { conversationRepository } from "../src/core/conversations/repository";
import { CONVERSATION_SYSTEMS } from "../src/core/conversations/conversationSystems";
import { createBatchJob } from "../src/agent/store/batchJobStore";
import { createBatchItems } from "../src/agent/store/batchItemStore";

type Column = {
  name: string;
  type: string;
  notnull: number;
  dflt_value: unknown;
  pk: number;
};

function conversationColumns(
  db: PropertyTestDb,
): { table: string; column: string }[] {
  const out: { table: string; column: string }[] = [];
  for (const row of db.all(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  )) {
    const table = String(row.name);
    for (const column of db.all(`PRAGMA table_info("${table}")`) as Column[]) {
      if (/conversation_key/i.test(column.name))
        out.push({ table, column: column.name });
    }
  }
  return out;
}

let serial = 0;
/** Insert one row naming `key`, with placeholder values for required columns. */
function plant(
  db: PropertyTestDb,
  table: string,
  keyColumn: string,
  key: number,
): string | null {
  const columns = db.all(`PRAGMA table_info("${table}")`) as Column[];
  const tableSql = String(
    db.all("SELECT sql FROM sqlite_master WHERE name = ?", [table])[0].sql,
  );
  const names: string[] = [];
  const values: unknown[] = [];
  for (const column of columns) {
    if (column.name === keyColumn) {
      names.push(column.name);
      values.push(key);
    } else if (column.pk || (column.notnull && column.dflt_value === null)) {
      if (
        column.pk &&
        /INT/i.test(column.type) &&
        columns.filter((c) => c.pk).length === 1
      )
        continue;
      names.push(column.name);
      const allowed = tableSql.match(
        new RegExp(`${column.name}\\s+IN\\s*\\(\\s*'([^']*)'`, "i"),
      );
      values.push(
        allowed
          ? allowed[1]
          : column.name === "document_id"
            ? // Documents are owned through the owners table, so every
              // planted document row shares one id with its owner row.
              `planted-document-${key}`
            : /INT|REAL|NUM/i.test(column.type)
              ? 900_000 + ++serial
              : `planted-${++serial}`,
      );
    }
  }
  try {
    db.all(
      `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
      values,
    );
    return null;
  } catch (error) {
    return String((error as Error).message);
  }
}

// Kept on purpose after a delete: the permanent number ledger, the records
// that drive or remember the deletion itself, and the queues of files to
// remove once the delete has committed.
const KEPT_BY_DESIGN =
  /key_ledger|key_identity_quarantine|tombstone|pending_deletions|cleanup/;
// A conversation list or message table holds rows of its own runtime only,
// written by its store; a planted row there would belong to the wrong
// runtime. conversationStores.property.test.ts covers these tables.
const CONVERSATION_LIST = /_(conversations|messages)$/;
// Empty since the batch job fix (2026-12-05): a name here is a table that
// keeps a deleted conversation's rows.
const KNOWN_LEFTOVERS: string[] = [];

// The stores remember that they have started, so the file uses one database.
const ready = (async () => {
  const db = installPropertyTestZotero();
  await startStores();
  await startAgentStores();
  return db;
})();

test("deleting a conversation removes its rows from every table", async () => {
  const db = await ready;
  const targets = conversationColumns(db).filter(
    ({ table }) => !KEPT_BY_DESIGN.test(table),
  );
  const leftovers: string[] = [];
  const notPlanted: string[] = [];
  let planted = 0;
  for (const system of CONVERSATION_SYSTEMS) {
    for (const kind of ["global", "paper"] as const) {
      const base = {
        system,
        kind,
        libraryID: 1,
        paperItemID: kind === "paper" ? 7 : undefined,
      };
      const entry = await conversationRepository.createCatalogEntry(base);
      assert.ok(entry);
      const key = entry.conversationKey;
      for (const { table, column } of targets) {
        const before = Number(
          db.all(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${column}" = ?`, [
            key,
          ])[0].n,
        );
        if (before) continue; // the store wrote its own row here
        if (CONVERSATION_LIST.test(table)) continue;
        const refused = plant(db, table, column, key);
        if (refused)
          notPlanted.push(`${system}/${kind} ${table}.${column}: ${refused}`);
        else planted++;
      }
      await conversationRepository.deleteLocalConversationRows({
        ...base,
        conversationKey: key,
        instanceID: entry.instanceID,
      });
      for (const { table, column } of targets) {
        const after = Number(
          db.all(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${column}" = ?`, [
            key,
          ])[0].n,
        );
        if (after) leftovers.push(`${table}.${column}`);
      }
    }
  }
  console.log(
    `tables with a conversation-number column: ${targets.length}; rows planted: ${planted}`,
  );
  if (notPlanted.length)
    console.log(
      `could not plant:\n  ${[...new Set(notPlanted.map((line) => line.replace(/^\S+ /, "")))].join("\n  ")}`,
    );
  assert.deepEqual([...new Set(leftovers)], KNOWN_LEFTOVERS);
});

// Batch items carry no conversation number, so the test above cannot see
// them: they are found through the job that owns them.
test("deleting a conversation removes its batch jobs and items, and only its own", async () => {
  const db = await ready;
  const count = (table: string, where: string, value: unknown) =>
    Number(
      db.all(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where} = ?`, [
        value,
      ])[0].n,
    );
  for (const system of CONVERSATION_SYSTEMS) {
    const base = { system, kind: "global" as const, libraryID: 1 };
    const deleted = await conversationRepository.createCatalogEntry(base);
    const kept = await conversationRepository.createCatalogEntry(base);
    assert.ok(deleted && kept);
    for (const entry of [deleted, kept]) {
      const jobId = `job-${entry.conversationKey}`;
      await createBatchJob({
        jobId,
        conversationKey: entry.conversationKey,
        action: "note_write_batch",
        input: {},
        now: 1,
      });
      await createBatchItems(jobId, [
        { itemKey: "a", position: 0 },
        { itemKey: "b", position: 1 },
      ]);
    }
    await conversationRepository.deleteLocalConversationRows({
      ...base,
      conversationKey: deleted.conversationKey,
      instanceID: deleted.instanceID,
    });
    const jobs = "llm_for_zotero_agent_batch_jobs";
    const items = "llm_for_zotero_agent_batch_items";
    assert.equal(count(jobs, "conversation_key", deleted.conversationKey), 0);
    assert.equal(count(items, "batch_id", `job-${deleted.conversationKey}`), 0);
    assert.equal(count(jobs, "conversation_key", kept.conversationKey), 1);
    assert.equal(count(items, "batch_id", `job-${kept.conversationKey}`), 2);
  }
});
