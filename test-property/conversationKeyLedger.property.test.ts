import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { installPropertyTestZotero } from "./support/zoteroDb";
import {
  ConversationRetiredError,
  allocateConversationKeyInTransaction,
  ensureConversationKeyLedgerEntryInTransaction,
  getConversationKeyLedgerEntry,
  initConversationKeyLedgerStore,
  refreshConversationKeyLedgerStore,
  retireConversationKeyInTransaction,
  type ConversationKeyLedgerEntry,
} from "../src/shared/conversationKeyLedger";
import { CONVERSATION_SYSTEMS } from "../src/core/conversations/conversationSystems";
import {
  getConversationKeyRange,
  getRuntimeAllocatedConversationKeyRange,
  isEphemeralConversationKey,
  UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
  UPSTREAM_PAPER_CONVERSATION_KEY_BASE,
  UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE,
  UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
} from "../src/shared/conversationKeySpace";

const kinds = ["global", "paper"] as const;
const profiles = ["profile-1a2b", "profile-ffff0001", "profile-default"];

function allocationRange(
  system: (typeof CONVERSATION_SYSTEMS)[number],
  kind: (typeof kinds)[number],
  profile: string,
) {
  if (system === "upstream") {
    return kind === "global"
      ? {
          system,
          kind,
          start: UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
          endExclusive: UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
        }
      : {
          system,
          kind,
          start: UPSTREAM_PAPER_CONVERSATION_KEY_BASE,
          endExclusive: UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE,
        };
  }
  return {
    system,
    kind,
    profileSignature: profile,
    ...getRuntimeAllocatedConversationKeyRange(system, kind, profile),
  };
}

type Command =
  | { type: "allocate"; system: number; kind: number; profile: number }
  | { type: "retire"; pick: number }
  | { type: "reuse"; pick: number }
  | { type: "restart" };

const command: fc.Arbitrary<Command> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      type: fc.constant("allocate" as const),
      system: fc.nat(CONVERSATION_SYSTEMS.length - 1),
      kind: fc.nat(1),
      profile: fc.nat(profiles.length - 1),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      type: fc.constant("retire" as const),
      pick: fc.nat(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      type: fc.constant("reuse" as const),
      pick: fc.nat(),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ type: "restart" as const }) },
);

test("a conversation number is issued once, stays in its range, and stays retired", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(command, { maxLength: 60 }), async (commands) => {
      const db = installPropertyTestZotero();
      try {
        await refreshConversationKeyLedgerStore();
        const issued: ConversationKeyLedgerEntry[] = [];
        const retired = new Set<number>();
        for (const step of commands) {
          if (step.type === "restart") {
            await refreshConversationKeyLedgerStore();
            continue;
          }
          if (step.type === "allocate") {
            const system = CONVERSATION_SYSTEMS[step.system];
            const kind = kinds[step.kind];
            const range = allocationRange(system, kind, profiles[step.profile]);
            const entry = await db.executeTransaction(() =>
              allocateConversationKeyInTransaction({
                range,
                libraryID: 1,
                paperItemID: kind === "paper" ? 7 : undefined,
              }),
            );
            assert.ok(
              !issued.some((e) => e.conversationKey === entry.conversationKey),
              `key ${entry.conversationKey} issued twice`,
            );
            assert.ok(
              !issued.some((e) => e.instanceID === entry.instanceID),
              "instance id issued twice",
            );
            assert.ok(
              entry.conversationKey >= range.start &&
                entry.conversationKey < range.endExclusive,
              "key outside its range",
            );
            const full = getConversationKeyRange(system, kind);
            assert.ok(
              entry.conversationKey >= full.start &&
                entry.conversationKey < full.endExclusive,
              "key outside its runtime band",
            );
            assert.ok(!isEphemeralConversationKey(entry.conversationKey));
            issued.push(entry);
            continue;
          }
          if (!issued.length) continue;
          const target = issued[step.pick % issued.length];
          if (step.type === "retire") {
            await db.executeTransaction(() =>
              retireConversationKeyInTransaction({
                conversationKey: target.conversationKey,
                instanceID: target.instanceID,
              }),
            );
            retired.add(target.conversationKey);
            continue;
          }
          // reuse: the same identity asks for its key again.
          const attempt = db.executeTransaction(() =>
            ensureConversationKeyLedgerEntryInTransaction({ ...target }),
          );
          if (retired.has(target.conversationKey)) {
            await assert.rejects(attempt, ConversationRetiredError);
          } else {
            assert.equal(
              (await attempt).conversationKey,
              target.conversationKey,
            );
          }
        }
        for (const key of retired) {
          const entry = await getConversationKeyLedgerEntry(key);
          assert.ok(entry?.retiredAt, `retired key ${key} came back to life`);
        }
        await initConversationKeyLedgerStore();
      } finally {
        db.close();
      }
    }),
    { numRuns: 300 },
  );
});
