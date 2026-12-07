// One process of the crash test (crashDuringDelete.crash.test.ts).
//
//   run <db file> <runtime> <crash unit>
//     Stores two chats, then deletes the first one the way the panel does
//     (record the delete, then finish it) and ends the process, without any
//     cleanup, just before unit number <crash unit> of that delete. With 0 it
//     never crashes and prints how many units the delete took.
//
//   recover <db file> <runtime> <victim number> <bystander number>
//     A new process over the same file: starts the stores as plugin startup
//     does, finishes leftover deletes, and prints what the database holds.
import process from "node:process";
import { installPropertyTestZotero } from "./zoteroDb";
import { startStores } from "./startStores";
import { startAgentStores } from "./startAgentStores";
import { appendMessage } from "../../src/utils/chatStore";
import { appendClaudeMessage } from "../../src/claudeCode/store";
import { appendCodexMessage } from "../../src/codexAppServer/store";
import { antigravityConversationStore } from "../../src/antigravity/store";
import { conversationRepository } from "../../src/core/conversations/repository";
import type { ConversationSystem } from "../../src/core/conversations/conversationSystems";
import {
  PENDING_DELETIONS_TABLE,
  pendingDeletionStore,
} from "../../src/core/conversations/pendingDeletionStore";
import { configurePendingDeletionSubsystem } from "../../src/modules/contextPanel/pendingDeletionWiring";
import { getConversationKeyLedgerEntry } from "../../src/shared/conversationKeyLedger";
import { createBatchJob } from "../../src/agent/store/batchJobStore";

type Message = { role: "user" | "assistant"; text: string; timestamp: number };

const append: Record<
  ConversationSystem,
  (key: number, message: Message) => Promise<unknown>
> = {
  upstream: (key, message) => appendMessage(key, message),
  claude_code: (key, message) => appendClaudeMessage(key, message),
  codex: (key, message) => appendCodexMessage(key, message),
  antigravity: (key, message) =>
    antigravityConversationStore.appendMessage(key, message),
};
const [phase, path, system, ...rest] = process.argv.slice(2) as [
  "run" | "recover",
  string,
  ConversationSystem,
  ...string[],
];

let crashAt = 0;
let armedFrom = Number.POSITIVE_INFINITY;
const db = installPropertyTestZotero({
  path,
  beforeUnit(unit) {
    // process.exit ends the process at once: an open transaction is never
    // committed, exactly as when Zotero is killed.
    if (crashAt && unit - armedFrom === crashAt) process.exit(9);
  },
});

// CRASH_CHILD_LOG=1 prints what the plugin logs, to explain a failing case.
if (process.env.CRASH_CHILD_LOG) {
  const zotero = (globalThis as { Zotero?: Record<string, unknown> }).Zotero!;
  const print = (...args: unknown[]) =>
    process.stderr.write(`${args.map(String).join(" ").slice(0, 600)}\n`);
  zotero.debug = print;
  zotero.logError = print;
  // Every preference reads as "debug": only the log level is a string pref
  // the stores look at here.
  zotero.Prefs = { get: () => "debug", set: () => undefined };
}

async function start(): Promise<void> {
  await startStores();
  await startAgentStores();
  configurePendingDeletionSubsystem();
  await pendingDeletionStore.loadPersistedFence();
}

if (phase === "run") {
  await start();
  const keys: number[] = [];
  let clock = Date.now() + 86_400_000;
  const entries = [];
  for (let i = 0; i < 2; i++) {
    const entry = await conversationRepository.createCatalogEntry({
      system,
      kind: "global",
      libraryID: 1,
    });
    if (!entry) throw new Error("no conversation");
    for (const role of ["user", "assistant"] as const) {
      await append[system](entry.conversationKey, {
        role,
        text: `${role} ${i}`,
        timestamp: ++clock,
      });
    }
    await createBatchJob({
      jobId: `job-${entry.conversationKey}`,
      conversationKey: entry.conversationKey,
      action: "x",
      input: {},
      now: clock,
    });
    keys.push(entry.conversationKey);
    entries.push(entry);
  }
  // The harness reads the two numbers before the crash, from this line.
  process.stdout.write(`${JSON.stringify({ keys })}\n`);
  crashAt = Number(rest[0]) || 0;
  armedFrom = db.stats.units;
  const victim = entries[0];
  const queued = await pendingDeletionStore.queueConversationDeletion({
    conversationKind: "global",
    instanceID: victim.instanceID,
    catalogCreatedAt: victim.createdAt,
    conversationKey: victim.conversationKey,
    libraryID: 1,
    system,
    title: "",
    wasActive: false,
  });
  if (!queued) throw new Error("the delete was not recorded");
  const finished = await pendingDeletionStore.finalize(
    queued.id,
    "window-passed",
  );
  process.stdout.write(
    `${JSON.stringify({ finished, units: db.stats.units - armedFrom })}\n`,
  );
  process.exit(0);
}

if (phase === "recover") {
  const [victim, bystander] = rest.map(Number);
  await start();
  // Plugin startup runs this a moment later; forceExpired stands for "the
  // six-second undo window has passed since the crash".
  await pendingDeletionStore.sweepAllPersisted("startup-sweep", {
    forceExpired: true,
  });
  const count = (table: string, key: number) =>
    Number(
      db.all(`SELECT COUNT(*) AS n FROM ${table} WHERE conversation_key = ?`, [
        key,
      ])[0].n,
    );
  const state = async (key: number) => ({
    listed: Boolean(
      await conversationRepository.getCatalogEntry({
        system,
        kind: "global",
        conversationKey: key,
      }),
    ),
    messages: (
      await conversationRepository.loadMessages({
        system,
        conversationKey: key,
        limit: 200,
      })
    ).length,
    deleteRecords: count(PENDING_DELETIONS_TABLE, key),
    batchJobs: count("llm_for_zotero_agent_batch_jobs", key),
    retired: Boolean((await getConversationKeyLedgerEntry(key))?.retiredAt),
    frozen: pendingDeletionStore.isConversationPendingDeletion(key),
  });
  process.stdout.write(
    `${JSON.stringify({ victim: await state(victim), bystander: await state(bystander) })}\n`,
  );
  process.exit(0);
}
