// A temporary side chat gets a conversation number from a reserved band, and
// the rule is that no store ever writes that number. Each run takes a random
// number from one of the two bands, calls the stores' write functions with
// it, and searches every column of every table for the number.
//
// A refused call may throw or return quietly; both are fine. The control test
// proves the same calls do write for an ordinary conversation, so a pass here
// is not just a list of calls that never write anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  installPropertyTestZotero,
  type PropertyTestDb,
} from "./support/zoteroDb";
import { startStores } from "./support/startStores";
import { startAgentStores } from "./support/startAgentStores";
import {
  appendMessage,
  createGlobalConversation,
  ensureGlobalConversationExists,
  setGlobalConversationTitle,
} from "../src/utils/chatStore";
import { appendClaudeMessage } from "../src/claudeCode/store";
import { appendCodexMessage } from "../src/codexAppServer/store";
import { antigravityConversationStore } from "../src/antigravity/store";
import { conversationRepository } from "../src/core/conversations/repository";
import { registerConversationScope } from "../src/shared/conversationRegistry";
import { recordConversationForkLink } from "../src/shared/conversationForkLinks";
import { refreshConversationSearchIndexForConversation } from "../src/shared/conversationSearchIndex";
import { recordUsageEvent } from "../src/utils/usageStore";
import { replaceOwnerAttachmentRefs } from "../src/utils/attachmentRefStore";
import { createAgentRun } from "../src/agent/store/traceStore";
import { recordAgentTurn } from "../src/agent/store/conversationMemory";
import { addPlanDocumentOwner } from "../src/agent/documents/store";
import { createBatchJob } from "../src/agent/store/batchJobStore";
import {
  EPHEMERAL_GLOBAL_CONVERSATION_KEY_BASE,
  EPHEMERAL_PAPER_CONVERSATION_KEY_BASE,
  UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE,
  UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
  getEphemeralConversationKeyBand,
  isEphemeralConversationKey,
} from "../src/shared/conversationKeySpace";
import {
  RUNTIME_CONVERSATION_SYSTEMS,
  type ConversationSystem,
} from "../src/core/conversations/conversationSystems";

const RUNS = Number(process.env.PROPERTY_RUNS) || 150;

const ready = (async () => {
  const db = installPropertyTestZotero();
  await startStores();
  await startAgentStores();
  return db;
})();

/** Every store write that takes a conversation number, by name. */
function writes(
  key: number,
  kind: "global" | "paper",
  other: number,
  system: ConversationSystem = "upstream",
): Record<string, () => Promise<unknown>> {
  const message = { role: "user" as const, text: "hello", timestamp: 5 };
  const scope = { conversationKey: key, kind, libraryID: 1 };
  return {
    appendMessage: () => appendMessage(key, message),
    appendClaudeMessage: () => appendClaudeMessage(key, message),
    appendCodexMessage: () => appendCodexMessage(key, message),
    appendAntigravityMessage: () =>
      antigravityConversationStore.appendMessage(key, message),
    createGlobalConversation: () =>
      createGlobalConversation(1, { conversationKey: key }),
    ensureGlobalConversationExists: () =>
      ensureGlobalConversationExists(1, key),
    setGlobalConversationTitle: () => setGlobalConversationTitle(key, "title"),
    registerConversationScope: () =>
      registerConversationScope({ ...scope, system }),
    forkLinkAsTarget: () =>
      recordConversationForkLink({
        targetConversationKey: key,
        targetSystem: system,
        targetKind: kind,
        sourceConversationKey: other,
        sourceSystem: "upstream",
        sourceKind: "global",
        sourceLibraryID: 1,
        sourceAssistantTimestamp: 5,
        targetAnchorAssistantTimestamp: 5,
      } as never),
    forkLinkAsSource: () =>
      recordConversationForkLink({
        targetConversationKey: other,
        targetSystem: "upstream",
        targetKind: "global",
        sourceConversationKey: key,
        sourceSystem: system,
        sourceKind: kind,
        sourceLibraryID: 1,
        sourceAssistantTimestamp: 5,
        targetAnchorAssistantTimestamp: 5,
      } as never),
    refreshSearchIndex: () =>
      refreshConversationSearchIndexForConversation({
        system,
        conversationKey: key,
      }),
    recordUsageEvent: () =>
      recordUsageEvent({
        mode: "library",
        conversationKey: key,
        libraryID: 1,
        model: "m",
        provider: "p",
        promptTokens: 1,
        completionTokens: 1,
        totalTokens: 2,
      }),
    replaceOwnerAttachmentRefs: () =>
      replaceOwnerAttachmentRefs("conversation", key, ["a".repeat(64)]),
    createAgentRun: () =>
      createAgentRun({
        runId: `run-${key}`,
        conversationKey: key,
        mode: "agent",
        modelName: "m",
        status: "running",
        createdAt: 5,
      } as never),
    recordAgentTurn: () => recordAgentTurn(key, "q", ["tool"], "a"),
    addPlanDocumentOwner: () =>
      addPlanDocumentOwner({
        documentId: `doc-${key}`,
        conversationKey: key,
        sourceMessageTimestamp: 5,
      }),
    createBatchJob: () =>
      createBatchJob({
        jobId: `job-${key}`,
        conversationKey: key,
        action: "x",
        input: {},
        now: 5,
      }),
  };
}

/** `table.column` of every cell that holds `value`. */
function cellsHolding(db: PropertyTestDb, value: number): string[] {
  const found: string[] = [];
  for (const row of db.all(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  )) {
    const table = String(row.name);
    let columns: { name: unknown }[];
    try {
      columns = db.all(`PRAGMA table_info("${table}")`) as { name: unknown }[];
    } catch {
      continue; // a virtual table without a readable layout
    }
    for (const { name } of columns) {
      const hits = db.all(
        `SELECT COUNT(*) AS n FROM "${table}" WHERE "${String(name)}" = ? OR "${String(name)}" = ?`,
        [value, String(value)],
      );
      if (Number(hits[0].n)) found.push(`${table}.${String(name)}`);
    }
  }
  return found;
}

async function run(calls: Record<string, () => Promise<unknown>>) {
  for (const call of Object.values(calls)) {
    try {
      await call();
    } catch {
      // a refusal by throwing is a refusal
    }
  }
}

test("control: the same writes do store rows for an ordinary conversation", async () => {
  const db = await ready;
  const base = { system: "upstream" as const, kind: "global" as const };
  const entry = await conversationRepository.createCatalogEntry({
    ...base,
    libraryID: 1,
  });
  const other = await conversationRepository.createCatalogEntry({
    ...base,
    libraryID: 1,
  });
  assert.ok(entry && other);
  const before = new Set(cellsHolding(db, entry.conversationKey));
  await run(writes(entry.conversationKey, "global", other.conversationKey));
  const written = cellsHolding(db, entry.conversationKey).filter(
    (cell) => !before.has(cell),
  );
  console.log(
    `control wrote to ${written.length} columns:\n  ${written.join("\n  ")}`,
  );
  assert.ok(written.length >= 6, "the write calls are not reaching the stores");
});

test("a temporary side-chat number is never stored", async () => {
  const db = await ready;
  const other = await conversationRepository.createCatalogEntry({
    system: "upstream",
    kind: "global",
    libraryID: 1,
  });
  assert.ok(other);
  const paperBand = fc.integer({
    min: EPHEMERAL_PAPER_CONVERSATION_KEY_BASE,
    max: UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE - 1,
  });
  const globalBand = fc.integer({
    min: EPHEMERAL_GLOBAL_CONVERSATION_KEY_BASE,
    max: UPSTREAM_RUNTIME_CONVERSATION_KEY_END - 1,
  });
  // A runtime's band, in the window of any profile.
  const runtimeBands = RUNTIME_CONVERSATION_SYSTEMS.flatMap((system) =>
    (["paper", "global"] as const).map((kind) =>
      fc
        .tuple(
          fc.integer({ min: 0, max: 0xffffffff }),
          fc.integer({ min: 0, max: 99_999_999 }),
        )
        .map(([profile, offset]) => ({
          key:
            getEphemeralConversationKeyBand(
              system,
              kind,
              `profile-${profile.toString(16)}`,
            ).start + offset,
          kind,
          system: system as ConversationSystem,
        })),
    ),
  );
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(
        paperBand.map((key) => ({
          key,
          kind: "paper" as const,
          system: "upstream" as ConversationSystem,
        })),
        globalBand.map((key) => ({
          key,
          kind: "global" as const,
          system: "upstream" as ConversationSystem,
        })),
        ...runtimeBands,
      ),
      async ({ key, kind, system }) => {
        assert.ok(isEphemeralConversationKey(key));
        const calls = writes(key, kind, other.conversationKey, system);
        for (const [name, call] of Object.entries(calls)) {
          try {
            await call();
          } catch {
            // a refusal by throwing is a refusal
          }
          assert.deepEqual(
            cellsHolding(db, key),
            [],
            `${name} stored temporary number ${key}`,
          );
        }
      },
    ),
    { numRuns: RUNS },
  );
});
