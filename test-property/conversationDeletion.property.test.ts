// Random sequences of delete / undo / let-the-undo-window-pass against the
// plugin's real deletion code, for all four runtimes. Timers are held, so the
// test decides when the undo window ends.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { installPropertyTestZotero } from "./support/zoteroDb";
import { startStores } from "./support/startStores";
import { startAgentStores } from "./support/startAgentStores";
import { appendMessage } from "../src/utils/chatStore";
import { appendClaudeMessage } from "../src/claudeCode/store";
import { appendCodexMessage } from "../src/codexAppServer/store";
import { antigravityConversationStore } from "../src/antigravity/store";
import { conversationRepository } from "../src/core/conversations/repository";
import {
  PENDING_DELETIONS_TABLE,
  pendingDeletionStore,
} from "../src/core/conversations/pendingDeletionStore";
import { configurePendingDeletionSubsystem } from "../src/modules/contextPanel/pendingDeletionWiring";
import { getConversationKeyLedgerEntry } from "../src/shared/conversationKeyLedger";
import {
  CONVERSATION_SYSTEMS,
  type ConversationSystem,
} from "../src/core/conversations/conversationSystems";

type Kind = "global" | "paper";
type Message = { role: "user" | "assistant"; text: string; timestamp: number };
type Live = {
  system: ConversationSystem;
  kind: Kind;
  instanceID: string;
  createdAt: number;
  messages: Message[];
  pendingID?: string;
};
type Command =
  | { type: "create"; system: number; kind: Kind }
  | { type: "append"; pick: number; text: string }
  | { type: "delete"; pick: number }
  | { type: "undo"; pick: number }
  | { type: "expire"; pick: number };

const append: Record<
  ConversationSystem,
  (key: number, message: Message) => Promise<void>
> = {
  upstream: (key, message) => appendMessage(key, message),
  claude_code: (key, message) => appendClaudeMessage(key, message),
  codex: (key, message) => appendCodexMessage(key, message),
  antigravity: (key, message) =>
    antigravityConversationStore.appendMessage(key, message),
};

const command: fc.Arbitrary<Command> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      type: fc.constant("create" as const),
      system: fc.nat(CONVERSATION_SYSTEMS.length - 1),
      kind: fc.constantFrom("global" as const, "paper" as const),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      type: fc.constant("append" as const),
      pick: fc.nat(),
      text: fc.string(),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      type: fc.constant("delete" as const),
      pick: fc.nat(),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      type: fc.constant("undo" as const),
      pick: fc.nat(),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      type: fc.constant("expire" as const),
      pick: fc.nat(),
    }),
  },
);

const strip = (message: Message) => ({
  role: message.role,
  text: message.text,
  timestamp: message.timestamp,
});

test("an undone delete restores the conversation exactly; a finished delete leaves no intent behind", async () => {
  const db = installPropertyTestZotero();
  await startStores();
  await startAgentStores();
  configurePendingDeletionSubsystem();
  await pendingDeletionStore.loadPersistedFence();
  let clock = Date.now() + 86_400_000;
  const exercised = { deletes: 0, undone: 0, finished: 0, refusedWrites: 0 };
  const pendingRow = (id: string) =>
    db.all(`SELECT state FROM ${PENDING_DELETIONS_TABLE} WHERE id = ?`, [id]);
  const load = async (key: number, entry: Live) =>
    (
      await conversationRepository.loadMessages({
        system: entry.system,
        conversationKey: key,
        limit: 200,
      })
    ).map(strip);

  await fc.assert(
    fc.asyncProperty(
      fc.array(command, { minLength: 6, maxLength: 30 }),
      async (commands) => {
        const live = new Map<number, Live>();
        const pick = (
          index: number,
          pending: boolean,
        ): [number, Live] | null => {
          const keys = [...live.keys()].filter(
            (key) => Boolean(live.get(key)!.pendingID) === pending,
          );
          if (!keys.length) return null;
          const key = keys[index % keys.length];
          return [key, live.get(key)!];
        };
        for (const step of commands) {
          if (step.type === "create") {
            const system = CONVERSATION_SYSTEMS[step.system];
            const created = await conversationRepository.createCatalogEntry({
              system,
              kind: step.kind,
              libraryID: 1,
              paperItemID: step.kind === "paper" ? 7 : undefined,
            });
            assert.ok(created?.instanceID, "created without an identity");
            live.set(created.conversationKey, {
              system,
              kind: step.kind,
              instanceID: created.instanceID,
              createdAt: created.createdAt,
              messages: [],
            });
            continue;
          }
          if (step.type === "append") {
            // Half the appends aim at a conversation waiting to be deleted.
            const target =
              pick(step.pick, step.pick % 2 === 1) || pick(step.pick, false);
            if (!target) continue;
            const [key, entry] = target;
            const message = {
              role: (entry.messages.length % 2
                ? "assistant"
                : "user") as Message["role"],
              text: step.text.replaceAll("\u0000", " ").toWellFormed(),
              timestamp: ++clock,
            };
            if (entry.pendingID) {
              await assert.rejects(
                append[entry.system](key, message),
                "a write reached a conversation that is waiting to be deleted",
              );
              exercised.refusedWrites++;
            } else {
              await append[entry.system](key, message);
              entry.messages.push(message);
            }
            continue;
          }
          if (step.type === "delete") {
            const target = pick(step.pick, false);
            if (!target) continue;
            const [key, entry] = target;
            const queued = await pendingDeletionStore.queueConversationDeletion(
              {
                conversationKind: entry.kind,
                instanceID: entry.instanceID,
                catalogCreatedAt: entry.createdAt,
                conversationKey: key,
                libraryID: 1,
                system: entry.system,
                paperItemID: entry.kind === "paper" ? 7 : undefined,
                title: "",
                wasActive: false,
              },
            );
            assert.ok(queued, "the delete was not recorded");
            assert.equal(
              pendingRow(queued.id).length,
              1,
              "no durable record of the delete",
            );
            assert.ok(pendingDeletionStore.isConversationPendingDeletion(key));
            entry.pendingID = queued.id;
            exercised.deletes++;
            continue;
          }
          const target = pick(step.pick, true);
          if (!target) continue;
          const [key, entry] = target;
          const id = entry.pendingID!;
          if (step.type === "undo") {
            const undone = await pendingDeletionStore.undo(id);
            assert.ok(undone, "undo inside the window was refused");
            assert.equal(
              pendingRow(id).length,
              0,
              "undo left the delete record behind",
            );
            assert.ok(!pendingDeletionStore.isConversationPendingDeletion(key));
            assert.deepEqual(await load(key, entry), entry.messages.map(strip));
            entry.pendingID = undefined;
            exercised.undone++;
          } else {
            const finished = await pendingDeletionStore.finalize(
              id,
              "window-passed",
            );
            assert.equal(finished, true, "the delete did not finish");
            assert.equal(
              pendingRow(id).length,
              0,
              "the delete was reported finished while its record survives",
            );
            assert.deepEqual(await load(key, entry), []);
            assert.equal(
              await conversationRepository.getCatalogEntry({
                system: entry.system,
                kind: entry.kind,
                conversationKey: key,
              }),
              null,
            );
            assert.ok(
              (await getConversationKeyLedgerEntry(key))?.retiredAt,
              "the deleted conversation's number was not retired",
            );
            assert.equal(await pendingDeletionStore.undo(id), null);
            live.delete(key);
            exercised.finished++;
          }
        }
        // Whatever is still waiting is undone, and must come back whole.
        for (const [key, entry] of live) {
          if (entry.pendingID) await pendingDeletionStore.undo(entry.pendingID);
          assert.deepEqual(await load(key, entry), entry.messages.map(strip));
        }
      },
    ),
    { numRuns: Number(process.env.PROPERTY_RUNS) || 150 },
  );
  console.log(`exercised: ${JSON.stringify(exercised)}`);
});
