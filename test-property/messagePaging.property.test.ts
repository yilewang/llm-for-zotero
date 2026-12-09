// A conversation of any length, read a page at a time, in all four runtimes.
// Pages put together must be the whole conversation: nothing repeated,
// nothing missing, also when timestamps collide and when a message is saved
// between two page reads. The attachment read must see every message.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { installPropertyTestZotero } from "./support/zoteroDb";
import { startStores } from "./support/startStores";
import { appendMessage, type StoredChatMessage } from "../src/utils/chatStore";
import { appendClaudeMessage } from "../src/claudeCode/store";
import { appendCodexMessage } from "../src/codexAppServer/store";
import { antigravityConversationStore } from "../src/antigravity/store";
import {
  conversationRepository,
  RECENT_MESSAGE_WINDOW,
} from "../src/core/conversations/repository";
import { storedMessageCursorOf } from "../src/shared/conversationMessageSql";
import {
  CONVERSATION_SYSTEMS,
  type ConversationSystem,
} from "../src/core/conversations/conversationSystems";

type Saved = Pick<StoredChatMessage, "role" | "text" | "timestamp"> & {
  attachments?: StoredChatMessage["attachments"];
};

const append: Record<
  ConversationSystem,
  (key: number, message: Saved) => Promise<void>
> = {
  upstream: (key, message) => appendMessage(key, message),
  claude_code: (key, message) => appendClaudeMessage(key, message),
  codex: (key, message) => appendCodexMessage(key, message),
  antigravity: (key, message) =>
    antigravityConversationStore.appendMessage(key, message),
};

const ready = (async () => {
  installPropertyTestZotero();
  await startStores();
})();

const view = (message: StoredChatMessage) =>
  `${message.timestamp}|${message.role}|${message.text}`;

// Timestamps step by 0 or 1, so runs of equal timestamps are common.
const messages = fc.array(
  fc.record({
    step: fc.integer({ min: 0, max: 1 }),
    role: fc.constantFrom("user" as const, "assistant" as const),
    file: fc.option(fc.integer({ min: 1, max: 6 }), { nil: undefined }),
  }),
  { minLength: 1, maxLength: 60 },
);

test("pages of a conversation put together are the whole conversation", async () => {
  await ready;
  let clock = 1_800_000_000_000;
  let pagesRead = 0;
  await fc.assert(
    fc.asyncProperty(
      fc.nat(CONVERSATION_SYSTEMS.length - 1),
      messages,
      fc.integer({ min: 1, max: 9 }),
      fc.integer({ min: 0, max: 3 }),
      async (systemIndex, drafts, pageSize, lateSaves) => {
        const system = CONVERSATION_SYSTEMS[systemIndex];
        const created = await conversationRepository.createCatalogEntry({
          system,
          kind: "global",
          libraryID: 1,
        });
        assert.ok(created);
        const target = { system, conversationKey: created.conversationKey };
        const hashes = new Set<string>();
        for (const [index, draft] of drafts.entries()) {
          clock += draft.step;
          const hash = draft.file
            ? String(draft.file).repeat(64).slice(0, 64)
            : "";
          if (hash) hashes.add(hash);
          await append[system](created.conversationKey, {
            role: draft.role,
            text: `m${index}`,
            timestamp: clock,
            ...(hash
              ? {
                  attachments: [
                    {
                      id: `a${index}`,
                      name: "f.pdf",
                      mimeType: "application/pdf",
                      sizeBytes: 1,
                      category: "pdf" as const,
                      contentHash: hash,
                    },
                  ],
                }
              : {}),
          });
        }
        const whole = await conversationRepository.loadMessages({
          ...target,
          limit: 100_000,
        });
        assert.equal(whole.length, drafts.length, "a saved message is missing");

        // Walk back from the newest page to the oldest.
        const paged: StoredChatMessage[] = [];
        let before: ReturnType<typeof storedMessageCursorOf> = null;
        let late = lateSaves;
        for (;;) {
          const page = await conversationRepository.loadMessages({
            ...target,
            limit: pageSize,
            ...(before ? { before } : {}),
          });
          pagesRead++;
          assert.ok(
            paged.length <= drafts.length + lateSaves,
            "paging went round in a circle",
          );
          paged.unshift(...page);
          if (page.length < pageSize) break;
          before = storedMessageCursorOf(page[0]);
          assert.ok(before, "a loaded message has no identity");
          // A message saved now is newer than every page still to be read.
          if (late-- > 0) {
            clock += 1;
            await append[system](created.conversationKey, {
              role: "assistant",
              text: "late",
              timestamp: clock,
            });
          }
        }
        assert.deepEqual(paged.map(view), whole.map(view));
        assert.equal(new Set(paged.map((m) => m.id)).size, paged.length);

        const everything = await conversationRepository.loadAllMessages(target);
        assert.deepEqual(
          everything.filter((m) => m.text !== "late").map(view),
          whole.map(view),
        );

        const attachments = (
          await conversationRepository.loadMessageFiles(target)
        ).flatMap((files) => files.attachments);
        assert.deepEqual(
          [...new Set(attachments.map((a) => a.contentHash))].sort(),
          [...hashes].sort(),
          "the attachment read missed a message",
        );
      },
    ),
    { numRuns: Number(process.env.PROPERTY_RUNS) || 150 },
  );
  console.log(`pages read: ${pagesRead}`);
});

test("reading everything crosses page edges without loss", async () => {
  await ready;
  for (const system of CONVERSATION_SYSTEMS) {
    const created = await conversationRepository.createCatalogEntry({
      system,
      kind: "global",
      libraryID: 1,
    });
    assert.ok(created);
    const count = RECENT_MESSAGE_WINDOW * 2 + 1;
    for (let index = 0; index < count; index++) {
      await append[system](created.conversationKey, {
        role: index % 2 ? "assistant" : "user",
        text: `m${index}`,
        // Pairs share a timestamp, as a fast turn can.
        timestamp: 1_900_000_000_000 + Math.floor(index / 2),
      });
    }
    const target = { system, conversationKey: created.conversationKey };
    const everything = await conversationRepository.loadAllMessages(target);
    assert.deepEqual(
      everything.map((m) => m.text),
      Array.from({ length: count }, (_, index) => `m${index}`),
      `${system}: order or count is wrong`,
    );
    const newest = await conversationRepository.loadMessages(target);
    assert.equal(newest.length, RECENT_MESSAGE_WINDOW);
    assert.equal(newest.at(-1)?.text, `m${count - 1}`);
  }
});

// Finding 3 (2026-12-05): until then every save deleted all but the newest
// 200 messages. These are the save functions the Claude Code and Antigravity
// runtimes use, which did that deleting themselves.
test("a long conversation keeps its first message and its first attachment", async () => {
  await ready;
  const { appendClaudeConversationMessageWithinWriteLock } =
    await import("../src/claudeCode/runtime");
  const { appendAntigravityConversationMessageWithinWriteLock } =
    await import("../src/antigravity/conversationWrites");
  const save: Record<
    ConversationSystem,
    (key: number, message: Saved) => Promise<void>
  > = {
    ...append,
    claude_code: (key, message) =>
      appendClaudeConversationMessageWithinWriteLock(key, message),
    antigravity: (key, message) =>
      appendAntigravityConversationMessageWithinWriteLock(key, message),
  };
  const hash = "ab".repeat(32);
  for (const system of CONVERSATION_SYSTEMS) {
    const created = await conversationRepository.createCatalogEntry({
      system,
      kind: "global",
      libraryID: 1,
    });
    assert.ok(created);
    const count = RECENT_MESSAGE_WINDOW + 50;
    for (let index = 0; index < count; index++) {
      await save[system](created.conversationKey, {
        role: index % 2 ? "assistant" : "user",
        text: `m${index}`,
        timestamp: 2_000_000_000_000 + index,
        ...(index === 4
          ? {
              attachments: [
                {
                  id: "early",
                  name: "early.pdf",
                  mimeType: "application/pdf",
                  sizeBytes: 1,
                  category: "pdf" as const,
                  contentHash: hash,
                },
              ],
            }
          : {}),
      });
    }
    const target = { system, conversationKey: created.conversationKey };
    const everything = await conversationRepository.loadAllMessages(target);
    assert.equal(everything.length, count, `${system}: messages were lost`);
    assert.equal(everything[0].text, "m0");
    const first = await conversationRepository.loadMessages({
      ...target,
      fromStart: true,
      limit: 3,
    });
    assert.deepEqual(
      first.map((m) => m.text),
      ["m0", "m1", "m2"],
    );
    const texts = await conversationRepository.loadMessageTexts(target);
    assert.equal(texts.length, count);
    const attachments = (
      await conversationRepository.loadMessageFiles(target)
    ).flatMap((files) => files.attachments);
    assert.deepEqual(
      attachments.map((a) => a.contentHash),
      [hash],
      `${system}: the early attachment is no longer seen`,
    );
  }
});
