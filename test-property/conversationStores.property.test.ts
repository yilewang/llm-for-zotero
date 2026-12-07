// Random sequences of create / append / fork / delete / restart against the
// four conversation stores, through the shared repository, checked against a
// plain in-memory model.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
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
import {
  CONVERSATION_SYSTEMS,
  type ConversationSystem,
} from "../src/core/conversations/conversationSystems";
import {
  classifyConversationKey,
  isEphemeralConversationKey,
} from "../src/shared/conversationKeySpace";

type Kind = "global" | "paper";
type Message = { role: "user" | "assistant"; text: string; timestamp: number };
type Live = {
  system: ConversationSystem;
  kind: Kind;
  libraryID: number;
  paperItemID?: number;
  instanceID?: string;
  messages: Message[];
};
type Command =
  | {
      type: "create";
      system: number;
      kind: Kind;
      library: number;
      paper: number;
    }
  | { type: "append"; pick: number; role: Message["role"]; text: string }
  | { type: "fork"; pick: number }
  | { type: "delete"; pick: number }
  | { type: "restart" };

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

// Not generated here: U+0000 and unpaired surrogates. SQLite hands text back
// only up to the first U+0000 under Node, and UTF-8 storage cannot hold an
// unpaired surrogate, so both need the real-Zotero run to judge.
const text = fc
  .oneof(fc.string({ unit: "binary" }), fc.string(), fc.constant(""))
  .map((value) => value.replaceAll("\u0000", " ").toWellFormed());

const command: fc.Arbitrary<Command> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      type: fc.constant("create" as const),
      system: fc.nat(CONVERSATION_SYSTEMS.length - 1),
      kind: fc.constantFrom("global" as const, "paper" as const),
      library: fc.integer({ min: 1, max: 3 }),
      paper: fc.integer({ min: 1, max: 5 }),
    }),
  },
  {
    weight: 8,
    arbitrary: fc.record({
      type: fc.constant("append" as const),
      pick: fc.nat(),
      role: fc.constantFrom("user" as const, "assistant" as const),
      text,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      type: fc.constant("fork" as const),
      pick: fc.nat(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      type: fc.constant("delete" as const),
      pick: fc.nat(),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ type: "restart" as const }) },
);

/** Every row, in any table, that still names this conversation number. */
function rowsNaming(db: PropertyTestDb, key: number): string[] {
  const found: string[] = [];
  const tables = db
    .all("SELECT name FROM sqlite_master WHERE type = 'table'")
    .map((row) => String(row.name));
  for (const table of tables) {
    const columns = db
      .all(`PRAGMA table_info("${table}")`)
      .map((row) => String(row.name))
      .filter((name) => /conversation_key/i.test(name));
    for (const column of columns) {
      const count = Number(
        db.all(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${column}" = ?`, [
          key,
        ])[0].n,
      );
      if (count) found.push(`${table}.${column} x${count}`);
    }
  }
  return found;
}

const strip = (message: Message) => ({
  role: message.role,
  text: message.text,
  timestamp: message.timestamp,
});

test("conversations load back as saved, forks and deletes touch nothing else, numbers are never reused", async () => {
  // One database for the whole file: the stores remember, per process, which
  // tables they have created, exactly as they do inside one Zotero session.
  const db = installPropertyTestZotero();
  await startStores();
  const everIssued = new Set<number>();
  // A fork stamps its copied messages with the real time, and messages are
  // shown in time order, so the test's clock runs ahead of the real one.
  let clock = Date.now() + 86_400_000;
  const exercised = {
    creates: 0,
    appends: 0,
    forks: 0,
    forksRefused: 0,
    deletes: 0,
    restarts: 0,
  };
  await fc.assert(
    fc.asyncProperty(
      fc.array(command, { minLength: 8, maxLength: 40 }),
      async (commands) => {
        const live = new Map<number, Live>();
        const deleted = new Set<number>();
        const adopt = (
          entry: { conversationKey: number; instanceID?: string } | null,
          base: Omit<Live, "messages" | "instanceID">,
          messages: Message[],
        ): number => {
          const key = entry?.conversationKey || 0;
          assert.ok(key > 0, "no conversation was created");
          assert.ok(
            !everIssued.has(key),
            `conversation number ${key} was reused`,
          );
          assert.deepEqual(classifyConversationKey(key), {
            system: base.system,
            kind: base.kind,
          });
          assert.ok(!isEphemeralConversationKey(key));
          everIssued.add(key);
          live.set(key, { ...base, instanceID: entry?.instanceID, messages });
          return key;
        };
        const pick = (index: number): [number, Live] | null => {
          const keys = [...live.keys()];
          if (!keys.length) return null;
          const key = keys[index % keys.length];
          return [key, live.get(key)!];
        };
        for (const step of commands) {
          if (step.type === "restart") {
            await startStores();
            exercised.restarts++;
            continue;
          }
          if (step.type === "create") {
            const base = {
              system: CONVERSATION_SYSTEMS[step.system],
              kind: step.kind,
              libraryID: step.library,
              paperItemID: step.kind === "paper" ? step.paper : undefined,
            };
            adopt(
              await conversationRepository.createCatalogEntry(base),
              base,
              [],
            );
            exercised.creates++;
            continue;
          }
          const picked = pick(step.pick);
          if (!picked) continue;
          const [key, entry] = picked;
          if (step.type === "append") {
            const message = {
              role: step.role,
              text: step.text,
              timestamp: ++clock,
            };
            await append[entry.system](key, message);
            entry.messages.push(message);
            exercised.appends++;
          } else if (step.type === "fork") {
            const last = entry.messages.at(-1);
            if (!last || last.role !== "assistant") continue;
            const result = await conversationRepository.forkConversation({
              system: entry.system,
              kind: entry.kind,
              libraryID: entry.libraryID,
              paperItemID: entry.paperItemID,
              sourceConversationKey: key,
              throughAssistantTimestamp: last.timestamp,
            });
            if (!result) {
              exercised.forksRefused++;
              continue;
            }
            exercised.forks++;
            const { messages: _unused, instanceID: _instance, ...base } = entry;
            const forkKey = adopt(result.entry, base, []);
            const copied = (
              await conversationRepository.loadMessages({
                system: entry.system,
                conversationKey: forkKey,
                limit: 200,
              })
            ).map(strip);
            assert.deepEqual(
              copied.map(({ role, text }) => ({ role, text })),
              entry.messages.map(({ role, text }) => ({ role, text })),
              "a fork does not hold the source's messages",
            );
            live.get(forkKey)!.messages = copied;
          } else {
            await conversationRepository.deleteLocalConversationRows({
              system: entry.system,
              kind: entry.kind,
              conversationKey: key,
              instanceID: entry.instanceID,
              libraryID: entry.libraryID,
              paperItemID: entry.paperItemID,
            });
            live.delete(key);
            deleted.add(key);
            exercised.deletes++;
          }
        }
        for (const [key, entry] of live) {
          const loaded = (
            await conversationRepository.loadMessages({
              system: entry.system,
              conversationKey: key,
              limit: 200,
            })
          ).map(strip);
          assert.deepEqual(
            loaded,
            entry.messages.map(strip),
            `${entry.system} conversation ${key} did not load back as saved`,
          );
        }
        for (const key of deleted) {
          const leftovers = rowsNaming(db, key).filter(
            (row) => !/key_ledger|tombstone/.test(row),
          );
          assert.deepEqual(
            leftovers,
            [],
            `rows left behind for deleted ${key}`,
          );
        }
      },
    ),
    { numRuns: Number(process.env.PROPERTY_RUNS) || 150 },
  );
  console.log(`exercised: ${JSON.stringify(exercised)}`);
});
