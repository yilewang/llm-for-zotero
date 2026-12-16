// Times the conversation stores as the number of chats grows, to find any
// operation whose cost grows faster than the data. Run by hand:
//   npm run bench:store-scale
// The database is in memory and the engine is SQLite, as in Zotero, so the
// way a time grows carries over. The absolute numbers are a guide only.
import process from "node:process";
import { performance } from "node:perf_hooks";
import { installPropertyTestZotero } from "../support/zoteroDb";
import { startStores } from "../support/startStores";
import { startAgentStores } from "../support/startAgentStores";
import { appendMessage } from "../../src/utils/chatStore";
import { appendClaudeMessage } from "../../src/claudeCode/store";
import { appendCodexMessage } from "../../src/codexAppServer/store";
import { antigravityConversationStore } from "../../src/antigravity/store";
import { conversationRepository } from "../../src/core/conversations/repository";
import {
  CONVERSATION_SYSTEMS,
  type ConversationSystem,
} from "../../src/core/conversations/conversationSystems";
import {
  auditConversationIntegrity,
  repairConversationCatalogSummaries,
} from "../../src/shared/conversationIntegrity";
import {
  refreshConversationSearchIndex,
  searchConversationIndexWithStatus,
} from "../../src/shared/conversationSearchIndex";
import { pendingDeletionStore } from "../../src/core/conversations/pendingDeletionStore";
import { configurePendingDeletionSubsystem } from "../../src/modules/contextPanel/pendingDeletionWiring";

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
const MESSAGE_TABLE: Record<ConversationSystem, string> = {
  upstream: "llm_for_zotero_chat_messages",
  claude_code: "llm_for_zotero_claude_messages",
  codex: "llm_for_zotero_codex_messages",
  antigravity: "llm_for_zotero_antigravity_messages",
};

const SIZES = (process.env.SCALE_SIZES || "100,1000,5000")
  .split(",")
  .map(Number);
/** Messages per chat after seeding (two go through the stores, the rest by SQL). */
const MESSAGES_PER_CHAT = Number(process.env.SCALE_MESSAGES) || 20;
const WORDS =
  "attention transformer protein folding climate model survey method result dataset baseline ablation limit future theorem proof".split(
    " ",
  );
const sentence = (seed: number) =>
  Array.from(
    { length: 40 },
    (_, i) => WORDS[(seed * 7 + i * 13) % WORDS.length],
  ).join(" ");

const db = installPropertyTestZotero();
await startStores();
await startAgentStores();
configurePendingDeletionSubsystem();
await pendingDeletionStore.loadPersistedFence();

let clock = Date.now() + 86_400_000;
const keys: Record<ConversationSystem, number[]> = {
  upstream: [],
  claude_code: [],
  codex: [],
  antigravity: [],
};

async function seedUpTo(perSystem: number): Promise<void> {
  for (const system of CONVERSATION_SYSTEMS) {
    const fresh: number[] = [];
    while (keys[system].length < perSystem) {
      const index = keys[system].length;
      const kind = index % 4 === 0 ? ("paper" as const) : ("global" as const);
      const entry = await conversationRepository.createCatalogEntry({
        system,
        kind,
        libraryID: 1,
        paperItemID: kind === "paper" ? 1000 + (index % 300) : undefined,
      });
      if (!entry) throw new Error("no conversation");
      for (const role of ["user", "assistant"] as const) {
        await append[system](entry.conversationKey, {
          role,
          text: sentence(index + (role === "user" ? 0 : 1)),
          timestamp: ++clock,
        });
      }
      keys[system].push(entry.conversationKey);
      fresh.push(entry.conversationKey);
    }
    // The other messages of each new chat: copies of its stored rows with
    // later times, written straight to the message table.
    const table = MESSAGE_TABLE[system];
    const columns = (
      db.all(`PRAGMA table_info(${table})`) as { name: string }[]
    )
      .map((column) => column.name)
      .filter((name) => name !== "id");
    const copies = Math.max(0, MESSAGES_PER_CHAT / 2 - 1);
    // Only rows that exist now are copied, so each copy adds the same two.
    const lastStoredId = Number(
      db.all(`SELECT COALESCE(MAX(id), 0) AS id FROM ${table}`)[0].id,
    );
    await db.executeTransaction(async () => {
      for (const key of fresh) {
        for (let copy = 1; copy <= copies; copy++) {
          db.all(
            `INSERT INTO ${table} (${columns.join(", ")})
             SELECT ${columns
               .map((name) =>
                 name === "timestamp" ? `timestamp + ${copy * 10}` : name,
               )
               .join(", ")}
             FROM ${table} WHERE conversation_key = ? AND id <= ?`,
            [key, lastStoredId],
          );
        }
      }
    });
    clock += copies * 10 + 10;
  }
}

async function time(
  task: () => Promise<unknown>,
  repeats = 5,
): Promise<number> {
  const samples: number[] = [];
  for (let i = 0; i < repeats; i++) {
    const start = performance.now();
    await task();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

const results: Record<string, number[]> = {};
const record = (name: string, ms: number) =>
  (results[name] ||= []).push(Math.round(ms * 100) / 100);

for (const size of SIZES) {
  const seedStart = performance.now();
  await seedUpTo(size);
  process.stderr.write(
    `seeded ${size} chats per runtime in ${Math.round(performance.now() - seedStart)} ms\n`,
  );
  const statements = async (task: () => Promise<unknown>) => {
    const before = db.stats.statements;
    await task();
    return db.stats.statements - before;
  };

  record("launch: start the stores", await time(startStores, 3));
  record("launch: statements run", await statements(startStores));
  record(
    "launch: catalog maintenance",
    await time(repairConversationCatalogSummaries, 3),
  );
  record("launch: integrity audit", await time(auditConversationIntegrity, 3));
  record(
    "launch: load unfinished deletes",
    await time(() => pendingDeletionStore.loadPersistedFence()),
  );
  record(
    "search: rebuild the whole index",
    await time(refreshConversationSearchIndex, 3),
  );

  for (const system of ["upstream", "codex"] as const) {
    const label = system === "upstream" ? "built-in" : "codex";
    const last = keys[system][keys[system].length - 1];
    record(
      `${label}: history menu, newest 100`,
      await time(() =>
        conversationRepository.listAllCatalogEntries({ system, libraryID: 1 }),
      ),
    );
    record(
      `${label}: history, every chat`,
      await time(() =>
        conversationRepository.listAllCatalogEntries({
          system,
          libraryID: 1,
          limit: null,
        }),
      ),
    );
    record(
      `${label}: count chats`,
      await time(() =>
        conversationRepository.countAllCatalogEntries({ system, libraryID: 1 }),
      ),
    );
    record(
      `${label}: chats of one paper`,
      await time(() =>
        conversationRepository.listCatalogEntries({
          system,
          kind: "paper",
          libraryID: 1,
          paperItemID: 1004,
        }),
      ),
    );
    record(
      `${label}: open a chat (200 messages)`,
      await time(() =>
        conversationRepository.loadMessages({
          system,
          conversationKey: last,
          limit: 200,
        }),
      ),
    );
    record(
      `${label}: search history, word found often`,
      await time(() =>
        searchConversationIndexWithStatus({
          system,
          libraryID: 1,
          query: "protein folding",
          refresh: false,
        }),
      ),
    );
    record(
      `${label}: search history, refresh first`,
      await time(
        () =>
          searchConversationIndexWithStatus({
            system,
            libraryID: 1,
            query: "protein folding",
            refresh: true,
          }),
        3,
      ),
    );
    record(
      `${label}: save one message`,
      await time(() =>
        append[system](last, {
          role: "user",
          text: sentence(3),
          timestamp: ++clock,
        }),
      ),
    );
    record(
      `${label}: new chat`,
      await time(async () => {
        const entry = await conversationRepository.createCatalogEntry({
          system,
          kind: "global",
          libraryID: 1,
        });
        keys[system].push(entry!.conversationKey);
      }),
    );
    record(
      `${label}: delete a chat`,
      await time(async () => {
        const key = keys[system].pop()!;
        await conversationRepository.deleteLocalConversationRows({
          system,
          kind: "global",
          conversationKey: key,
        });
      }),
    );
  }
}

const width = Math.max(...Object.keys(results).map((name) => name.length));
console.log(
  `${"chats per runtime".padEnd(width)}  ${SIZES.map((size) => String(size).padStart(9)).join("")}   growth`,
);
for (const [name, values] of Object.entries(results)) {
  const growth = values.at(-1)! / Math.max(values[0], 0.01);
  console.log(
    `${name.padEnd(width)}  ${values.map((value) => String(value).padStart(9)).join("")}   x${growth.toFixed(1)}`,
  );
}
process.exit(0);
