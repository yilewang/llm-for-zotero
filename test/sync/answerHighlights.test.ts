import assert from "node:assert/strict";
import type { StoredChatMessage } from "../../src/utils/chatStore";
import type { Computer } from "./harness/network";
import { scenario } from "./harness/scenario";

const add = {
  passage: { root: 0, start: 0, words: "first" },
  color: "yellow",
};

async function answer(computer: Computer, key: number) {
  return (
    await computer.call<StoredChatMessage[]>("storedMessages", { key })
  ).at(-1)!;
}

describe("synced answer highlights", function () {
  this.timeout(120_000);

  scenario(
    "sends colours and removals without replacing the answer row",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await world.newChat(A, [["question", "first answer"]]);
      await A.call("highlight", { key, change: add });
      await world.settle();
      const other = await world.keyOf(B, "question");
      const saved = await answer(B, other);
      const mark = saved.answerHighlights?.[0];
      assert.ok(mark && "color" in mark);
      assert.equal(mark.color, "yellow");
      assert.equal(mark.start, 0);
      await A.call("highlight", {
        key,
        change: { id: mark.id, color: "blue" },
      });
      await world.settle();
      const changed = await answer(B, other);
      assert.equal(changed.id, saved.id);
      assert.equal(changed.editStamp, saved.editStamp);
      assert.deepEqual(changed.answerHighlights, [
        { ...mark, color: "blue", rev: 2 },
      ]);
      await B.call("highlight", { key: other, change: { id: mark.id } });
      await world.settle();
      assert.deepEqual((await answer(A, key)).answerHighlights, [
        { id: mark.id, rev: 3, removed: true },
      ]);
      await world.assertConverged();
      await A.call("highlight", { key, change: add });
      await world.settle();
      await A.call("deleteChat", { key });
      await world.settle();
      await world.assertNowhere("first answer");
    },
  );

  scenario(
    "merges independent offline marks and prefers removal to a concurrent recolour",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      const key = await world.newChat(A, [["question", "first second"]]);
      await world.settle();
      const other = await world.keyOf(B, "question");
      await A.call("highlight", { key, change: add });
      await B.call("highlight", {
        key: other,
        change: {
          passage: { root: 0, start: 5, words: "second" },
          color: "red",
        },
      });
      await world.settle();
      const marks = (await answer(A, key)).answerHighlights!;
      assert.equal(marks.length, 2);
      assert.deepEqual((await answer(B, other)).answerHighlights, marks);
      const id = marks[0].id;
      await A.call("highlight", { key, change: { id } });
      await B.call("highlight", {
        key: other,
        change: { id, color: "purple" },
      });
      // Multiple offline edits to an old mark must not resurrect a removal.
      await B.call("highlight", {
        key: other,
        change: { id, color: "blue" },
      });
      await world.settle();
      for (const device of [A, B, C]) {
        const row = await answer(device, await world.keyOf(device, "question"));
        assert.deepEqual(row.answerHighlights, [
          { id, rev: 2, removed: true },
          marks[1],
        ]);
      }
      await world.assertConverged();
    },
  );

  scenario(
    "a remote highlight keeps the local Codex thread attached",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      type Thread = {
        key: number;
        session?: string;
        message: StoredChatMessage;
      };
      await A.call("seedCodexThread");
      await world.settle();
      const saved = await A.call<Thread>("readCodexThread");
      assert.equal(saved.session, "local-thread");
      const remote = await B.call<Thread>("readCodexThread");
      assert.ok(!remote.session);
      await B.call("highlight", {
        key: remote.key,
        system: "codex",
        change: add,
      });
      await world.settle();
      const updated = await A.call<Thread>("readCodexThread");
      assert.equal(updated.session, saved.session);
      assert.equal(updated.message.id, saved.message.id);
      assert.deepEqual(
        updated.message.answerHighlights,
        (await B.call<Thread>("readCodexThread")).message.answerHighlights,
      );
      assert.equal(updated.message.answerHighlights?.length, 1);
      await world.assertConverged();
    },
  );

  scenario(
    "a highlight cannot resurrect a deleted turn or leak into a retry",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await world.newChat(A, [
        ["start", "first answer"],
        ["next", "first result"],
      ]);
      await world.settle();
      const other = await world.keyOf(B, "start");
      await A.call("highlight", { key, change: add });
      await B.call("deleteTurn", { key: other, index: 1 });
      await world.settle();
      await world.assertNowhere("first result");
      await A.call("highlight", { key, change: add });
      await world.settle();
      await B.call("retryLastAnswer", { key: other, answer: "replacement" });
      await world.settle();
      await world.assertEverywhere("replacement");
      assert.equal((await answer(A, key)).answerHighlights, undefined);
      assert.equal((await answer(B, other)).answerHighlights, undefined);
      await world.assertConverged();
    },
  );
});
