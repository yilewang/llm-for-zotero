/**
 * The named sync scenarios (step1-harness-design.md, section 4).
 *
 * Each runs the plugin's real chat stores and sync engine on simulated
 * computers. A scenario marked `failsUntil` shows a known fault; the plan
 * step named there fixes it, and removes the mark.
 */
import assert from "node:assert/strict";
import { scenario } from "./harness/scenario";
import type { World } from "./harness/world";

/** Only this computer exchanges files this round (the others stay offline). */
async function roundOn(world: World, ...names: string[]): Promise<void> {
  for (const name of names) await world.net.round(world.computers[name]);
}

async function countEverywhere(world: World, text: string): Promise<number[]> {
  const counts: number[] = [];
  for (const computer of Object.values(world.computers)) {
    const chats = await computer.chats();
    counts.push(
      chats.filter((chat) => chat.messages.some((m) => m.endsWith(`: ${text}`)))
        .length,
    );
  }
  return counts;
}

describe("sync scenarios", function () {
  this.timeout(120_000);

  scenario(
    "1. three computers: a branch, and a retry of a seen answer, both settle",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      // A continues offline.
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      // B asks a question that reaches C; each then has its own answer.
      await world.send(B, await world.keyOf(B, "q0"), "qS", "aB");
      await roundOn(world, "B", "C");
      await world.later();
      await C.call("retryLastAnswer", {
        key: await world.keyOf(C, "qS"),
        answer: "aC",
      });
      await world.settle();
      await world.assertConverged();
      // C saw aB before retrying it: the retry replaces it, as it would on
      // one computer (a retry keeps the message, gate-designs.md B). A's
      // turn and the shared question's turn are two branches.
      for (const text of ["aA", "aC"]) await world.assertEverywhere(text);
      await world.assertNowhere("aB");
    },
  );

  scenario(
    "2. the same, with the files arriving one by one over several cycles",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      const net = world.net;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      await world.send(B, await world.keyOf(B, "q0"), "qS", "aB");
      await roundOn(world, "B", "C");
      await world.later();
      await C.call("retryLastAnswer", {
        key: await world.keyOf(C, "qS"),
        answer: "aC",
      });
      // Everyone writes; then each computer sees one other computer at a time.
      for (const computer of [A, B, C]) {
        await computer.cycle();
        await net.upload(computer);
      }
      for (const [to, from] of [
        [A, "B"],
        [B, "C"],
        [C, "A"],
        [A, "C"],
        [B, "A"],
        [C, "B"],
      ] as const) {
        await net.download(to, { from: [from] });
        await to.cycle();
        await net.upload(to);
      }
      await world.settle();
      await world.assertConverged();
      for (const text of ["aA", "aC"]) await world.assertEverywhere(text);
      await world.assertNowhere("aB");
    },
  );

  scenario(
    "3. a retry changes which branch becomes the fork (Fable's counterexample)",
    { computers: ["A", "B", "C", "D"] },
    async (world) => {
      // Fable's case: A has [P, a1@100]; B has [P, q@200, b1]; A then
      // retries a1, which moves it to @300, after B's q.
      const { A, B } = world.computers;
      const net = world.net;
      const key = await A.call<number>("createGlobalChat");
      await A.call("appendMessage", {
        key,
        role: "user",
        text: "P",
        timestamp: await world.later(),
      });
      await world.settle();
      // A answers P; B, not seeing that answer, asks again and gets b1.
      await A.call("appendMessage", {
        key,
        role: "assistant",
        text: "a1",
        timestamp: await world.later(),
      });
      await net.round(A);
      const keyB = await world.keyOf(B, "P");
      const atQ = await world.later();
      await B.call("appendMessage", {
        key: keyB,
        role: "user",
        text: "q",
        timestamp: atQ,
      });
      await B.call("appendMessage", {
        key: keyB,
        role: "assistant",
        text: "b1",
        timestamp: atQ + 1,
      });
      await B.cycle();
      await net.upload(B);
      // C merges A's first answer with B's branch.
      await roundOn(world, "C");
      // A retries a1 (stamped later than q) without having seen B.
      await world.later();
      await A.call("retryLastAnswer", { key, answer: "a1 retried" });
      await A.cycle();
      await net.upload(A);
      // D merges A's retried answer with B's branch.
      await roundOn(world, "D");
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("a1 retried");
      await world.assertEverywhere("b1");
      assert.deepEqual(
        await countEverywhere(world, "b1"),
        [1, 1, 1, 1],
        "b1 is in one chat only",
      );
    },
  );

  scenario(
    "3b. a simple fork on three computers keeps both branches and goes quiet",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      // Both continue the chat at once: it forks.
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("aA");
      await world.assertEverywhere("aB");
    },
  );

  scenario(
    "3i. a crash while a branch moves to its fork loses nothing",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const net = world.net;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      await net.round(A);
      // B takes A's branch in: its own branch moves to a new chat (the
      // fork), and B stops dead as that chat is made.
      await net.zoteroSync(B);
      await B.call("crashAt", {
        pattern: "INSERT INTO llm_for_zotero_global_conversations",
      });
      await assert.rejects(B.cycle(), /stopped/);
      await B.restart();
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("aA");
      await world.assertEverywhere("aB");
    },
  );

  scenario(
    "3j. a crash while a fork's own branch moves to a second fork loses nothing",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      const net = world.net;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      // A, offline, continues the chat; later B does, and B's branch reaches
      // C. When A takes B's branch in, A's earlier branch stays in the chat
      // and B's moves to a fork.
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      await net.round(B);
      await net.round(C);
      await net.round(A);
      // A now has a fork for one of the branches; it continues whichever
      // chat holds B's branch, while C, which saw only B's branch,
      // continues it too.
      await world.send(C, await world.keyOf(C, "aB"), "qC", "aC");
      await world.send(A, await world.keyOf(A, "aB"), "qF", "aF");
      // C sends without taking A's files in first.
      await C.cycle();
      await net.upload(C);
      // A takes C's branch in: the fork that holds B's branch gets a fork of
      // its own, and A stops dead as that chat is made.
      await net.zoteroSync(A);
      await A.call("crashAt", {
        pattern: "INSERT INTO llm_for_zotero_global_conversations",
      });
      await assert.rejects(A.cycle(), /stopped/);
      await A.restart();
      await world.settle();
      await world.assertConverged();
      for (const text of ["aA", "aB", "aF", "aC"]) {
        await world.assertEverywhere(text);
      }
    },
  );

  scenario(
    "3c. three computers continue one chat at once: all keep their turns and sync goes quiet (found by the simulator, seed 5)",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      await world.send(C, await world.keyOf(C, "q0"), "qC", "aC");
      await world.settle();
      await world.assertConverged();
      for (const text of ["aA", "aB", "aC"]) await world.assertEverywhere(text);
    },
  );

  // Every order in which three branches meet gives the same chats.
  const threeBranchResults: string[][] = [];
  for (const order of [
    ["A", "B", "C"],
    ["A", "C", "B"],
    ["B", "A", "C"],
    ["B", "C", "A"],
    ["C", "A", "B"],
    ["C", "B", "A"],
  ]) {
    scenario(
      `3d. three branches meeting in the order ${order.join(", ")} give the same forks`,
      { computers: ["A", "B", "C"] },
      async (world) => {
        const { A, B, C } = world.computers;
        const net = world.net;
        await world.newChat(A, [["q0", "a0"]]);
        await world.settle();
        await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
        await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
        await world.send(C, await world.keyOf(C, "q0"), "qC", "aC");
        for (const computer of [A, B, C]) {
          await computer.cycle();
          await net.upload(computer);
        }
        // Each computer in turn takes the files of those before it only.
        for (let i = 1; i < order.length; i++) {
          const to = world.computers[order[i]];
          await net.download(to, { from: order.slice(0, i) });
          await to.cycle();
          await net.upload(to);
        }
        await world.settle();
        const chats = await world.assertConverged();
        // The branch that started first (A's) stays; the others are forks
        // with the shared start, each once.
        assert.equal(chats.length, 3);
        const root = await A.chatWith("aA");
        assert.ok(root && !root.title.endsWith("(branch)"));
        for (const text of ["aB", "aC"]) {
          const fork = await A.chatWith(text);
          assert.ok(fork?.title.endsWith("(branch)"), `${text} is not a fork`);
          assert.ok(fork.messages.some((m) => m.endsWith(": a0")));
          assert.equal(fork.messages.length, 4);
        }
        const summary = chats.map(
          (chat) =>
            `${chat.title}|${chat.messages.map((m) => m.split(": ")[1]).join(",")}`,
        );
        threeBranchResults.push(summary);
        assert.deepEqual(summary, threeBranchResults[0]);
      },
    );
  }

  scenario(
    "3e. a turn deleted in the middle while the other computer continues makes no fork",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
        ["q2", "a2"],
      ]);
      await world.settle();
      await A.call("deleteTurn", { key: await world.keyOf(A, "q1"), index: 1 });
      await world.send(B, await world.keyOf(B, "q2"), "q3", "a3");
      await world.settle();
      const chats = await world.assertConverged();
      assert.equal(chats.length, 1);
      await world.assertNowhere("q1");
      await world.assertEverywhere("a3");
    },
  );

  scenario(
    "3f. the last turn deleted on one computer while the other continues makes no fork",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      await A.call("deleteTurn", { key: await world.keyOf(A, "q1"), index: 1 });
      await world.send(B, await world.keyOf(B, "q1"), "q2", "a2");
      await world.settle();
      const chats = await world.assertConverged();
      assert.equal(chats.length, 1);
      await world.assertNowhere("a1");
      await world.assertEverywhere("a2");
    },
  );

  scenario(
    "3g. a fork deleted on one computer is not made again by a computer that was offline",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      const net = world.net;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await C.stop();
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      // C syncs with B's branch before A's arrives, then goes offline.
      await roundOn(world, "B");
      await C.restart();
      await net.round(C);
      await C.stop();
      await world.settle();
      // A and B now have the fork with aB; the user deletes it on A.
      const fork = await A.chatWith("aB");
      assert.ok(fork?.title.endsWith("(branch)"));
      await A.call("deleteChat", { key: fork.key });
      await world.settle();
      // C is stopped: only the running computers can be asked.
      for (const computer of [A, B]) {
        assert.equal(await computer.chatWith("aB"), undefined);
      }
      // C comes back with its stale copy of the chat holding aB.
      await C.restart();
      await world.settle();
      await world.assertConverged();
      await world.assertNowhere("aB");
      await world.assertEverywhere("aA");
    },
  );

  scenario(
    "3h. a deleted fork comes back, asking, when an offline computer had continued it",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      const net = world.net;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await C.stop();
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      await roundOn(world, "B");
      await C.restart();
      await net.round(C);
      await C.stop();
      await world.settle();
      const fork = await A.chatWith("aB");
      assert.ok(fork);
      await A.call("deleteChat", { key: fork.key });
      await world.settle();
      // Offline, C continues B's branch after the deletion.
      await C.restart();
      await world.later();
      await world.send(C, await world.keyOf(C, "aB"), "qC", "aC");
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("aC");
      const note = await A.call<{ by: string } | null>("chatDeletedOn", {
        key: (await A.chatWith("aC"))!.key,
      });
      assert.ok(note, "A does not ask");
    },
  );

  scenario(
    "3k. a deleted fork comes back, asking, when an offline computer had continued it before the deletion",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      const net = world.net;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await C.stop();
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      await roundOn(world, "B");
      // C takes B's branch and, offline, continues it at once.
      await C.restart();
      await net.round(C);
      await world.send(C, await world.keyOf(C, "aB"), "qC", "aC");
      await C.stop();
      await world.settle();
      // A, never having seen aC, deletes the fork later.
      await world.later();
      const fork = await A.chatWith("aB");
      assert.ok(fork?.title.endsWith("(branch)"));
      await A.call("deleteChat", { key: fork.key });
      await world.settle();
      await C.restart();
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("aC");
      const note = await A.call<{ by: string } | null>("chatDeletedOn", {
        key: (await A.chatWith("aC"))!.key,
      });
      assert.ok(note, "A does not ask");
    },
  );

  scenario(
    "4. a rename on one computer and a reply on another both stay",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await world.later();
      await A.call("renameChat", {
        key: await world.keyOf(A, "q0"),
        title: "Renamed on A",
      });
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      await world.settle();
      const chats = await world.assertConverged();
      assert.equal(chats.length, 1);
      assert.equal(chats[0].title, "Renamed on A");
      await world.assertEverywhere("aB");
    },
  );

  scenario(
    "4b. an automatic title made later never beats a rename",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await world.later();
      await B.call("renameChat", {
        key: await world.keyOf(B, "q0"),
        title: "Renamed on B",
      });
      // A, not yet seeing it, titles the chat automatically, later.
      await world.later();
      await A.call("autoTitleChat", {
        key: await world.keyOf(A, "q0"),
        title: "Generated on A",
      });
      await world.settle();
      const chats = await world.assertConverged();
      assert.equal(chats.length, 1);
      assert.equal(chats[0].title, "Renamed on B");
    },
  );

  scenario(
    "4c. two renames at once: the later one wins everywhere",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await world.later();
      await A.call("renameChat", {
        key: await world.keyOf(A, "q0"),
        title: "First rename, on A",
      });
      await world.later();
      await B.call("renameChat", {
        key: await world.keyOf(B, "q0"),
        title: "Later rename, on B",
      });
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      await world.settle();
      const chats = await world.assertConverged();
      assert.equal(chats.length, 1);
      assert.equal(chats[0].title, "Later rename, on B");
      await world.assertEverywhere("aA");
    },
  );

  scenario(
    "4d. a rename made while a merge writes the chat beats the older incoming title",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await world.later();
      await B.call("renameChat", {
        key: await world.keyOf(B, "q0"),
        title: "Earlier rename, on B",
      });
      await world.net.zoteroSync(B);
      await B.call("cycle");
      await world.net.upload(B);
      // A takes in B's rename; the user renames on A in the middle of it.
      await world.later();
      await A.call("renameBeforeSyncTitle", {
        key: await world.keyOf(A, "q0"),
        title: "Later rename, on A",
      });
      await world.settle();
      const chats = await world.assertConverged();
      assert.equal(chats.length, 1);
      assert.equal(chats[0].title, "Later rename, on A");
    },
  );

  scenario(
    "5. the 200-message trim on one computer does not delete on another",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const turns: [string, string][] = [];
      for (let i = 0; i < 100; i++) turns.push([`q${i}`, `a${i}`]);
      await world.newChat(A, turns);
      await world.settle();
      await world.assertEverywhere("q0");
      // B's next turn trims its oldest turn locally.
      await world.send(B, await world.keyOf(B, "q0"), "q100", "a100");
      await world.settle();
      await world.assertEverywhere("a100");
      assert.ok(await A.chatWith("q0"), "A lost q0 although nobody deleted it");
    },
  );

  scenario(
    "6. a retry on one computer while the other continues",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      await world.later();
      await A.call("retryLastAnswer", {
        key: await world.keyOf(A, "q1"),
        answer: "a1 retried",
      });
      await world.send(B, await world.keyOf(B, "q1"), "q2", "a2");
      await world.settle();
      const chats = await world.assertConverged();
      await world.assertEverywhere("a1 retried");
      await world.assertEverywhere("a2");
      await world.assertNowhere("a1");
      assert.equal(chats.length, 1, "the retry made a second chat");
    },
  );

  scenario(
    "6b. a retry stamped after the other computer's new turn stays under its own question",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      // B's turn comes first; A's retry is stamped a minute later.
      await world.send(B, await world.keyOf(B, "q1"), "q2", "a2");
      await world.later();
      await A.call("retryLastAnswer", {
        key: await world.keyOf(A, "q1"),
        answer: "a1 retried",
      });
      await world.settle();
      const chats = await world.assertConverged();
      assert.equal(chats.length, 1);
      const order = chats[0].messages.map((m) => m.split(": ")[1]);
      assert.deepEqual(order, ["q0", "a0", "q1", "a1 retried", "q2", "a2"]);
    },
  );

  scenario(
    "7. a turn deleted on one computer and retried on the other: the whole turn stays",
    { computers: ["A", "B"] },
    async (world) => {
      // Wayne's rule (2026-12-06): a delete made without seeing a later
      // edit does not remove the edited message, and the turn is the unit,
      // so the question stays with its retried answer.
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      await world.later();
      await A.call("deleteTurn", { key: await world.keyOf(A, "q1"), index: 1 });
      await B.call("retryLastAnswer", {
        key: await world.keyOf(B, "q1"),
        answer: "a1 retried",
      });
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("a1 retried");
      await world.assertEverywhere("q1");
      await world.assertNowhere("a1");
    },
  );

  describe("8. deletions with sync on", function () {
    scenario("8a. delete turn", { computers: ["A", "B"] }, async (world) => {
      const { A } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
        ["q2", "a2"],
      ]);
      await world.settle();
      await A.call("deleteTurn", { key: await world.keyOf(A, "q1"), index: 1 });
      await world.settle();
      await world.assertConverged();
      await world.assertNowhere("q1");
      await world.assertEverywhere("q2");
    });

    scenario(
      "8b. edit an earlier question (later turns removed)",
      { computers: ["A", "B"] },
      async (world) => {
        const { A } = world.computers;
        await world.newChat(A, [
          ["q0", "a0"],
          ["q1", "a1"],
          ["q2", "a2"],
        ]);
        await world.settle();
        const key = await world.keyOf(A, "q0");
        await A.call("truncateAfter", { key, index: 0 });
        await world.later();
        await A.call("editLastQuestion", {
          key,
          question: "q0 edited",
          answer: "a0 new",
        });
        await world.settle();
        await world.assertConverged();
        await world.assertNowhere("q1");
        await world.assertNowhere("q2");
        await world.assertEverywhere("a0 new");
      },
    );

    scenario("8c. delete chat", { computers: ["A", "B"] }, async (world) => {
      const { A } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.newChat(A, [["other", "kept"]]);
      await world.settle();
      await A.call("deleteChat", { key: await world.keyOf(A, "q0") });
      await world.settle();
      await world.assertConverged();
      await world.assertNowhere("q0");
      await world.assertEverywhere("kept");
    });
  });

  describe("8. deletions with sync off", function () {
    scenario(
      "8d. delete turn while off",
      { computers: ["A", "B"] },
      async (world) => {
        const { A } = world.computers;
        await world.newChat(A, [
          ["q0", "a0"],
          ["q1", "a1"],
          ["q2", "a2"],
        ]);
        await world.settle();
        await A.turnSyncOff();
        await A.call("deleteTurn", {
          key: await world.keyOf(A, "q1"),
          index: 1,
        });
        await A.turnSyncOn();
        await world.settle();
        await world.assertConverged();
        await world.assertNowhere("q1");
      },
    );

    scenario(
      "8e. delete chat while off",
      { computers: ["A", "B"] },
      async (world) => {
        const { A } = world.computers;
        await world.newChat(A, [["q0", "a0"]]);
        await world.newChat(A, [["other", "kept"]]);
        await world.settle();
        await A.turnSyncOff();
        await A.call("deleteChat", { key: await world.keyOf(A, "q0") });
        await A.turnSyncOn();
        await world.settle();
        await world.assertConverged();
        await world.assertNowhere("q0");
      },
    );
  });

  scenario(
    "9. a chat deleted on one computer but continued on another is kept",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await A.call("deleteChat", { key: await world.keyOf(A, "q0") });
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("aB");
      // Every computer, A too, asks whether to delete it here as well.
      const idA = await A.call<string>("computerId");
      for (const computer of [A, B]) {
        const note = await computer.call<{ by: string } | null>(
          "chatDeletedOn",
          { key: await world.keyOf(computer, "aB") },
        );
        assert.equal(note?.by, idA, `${computer.name} does not ask`);
      }
    },
  );

  scenario(
    "9b. keeping a chat deleted elsewhere stops the question everywhere",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await A.call("deleteChat", { key: await world.keyOf(A, "q0") });
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      await world.settle();
      assert.ok(
        await B.call("chatDeletedOn", { key: await world.keyOf(B, "aB") }),
        "B does not ask",
      );
      await B.call("keepChat", { key: await world.keyOf(B, "aB") });
      await world.settle();
      await world.assertConverged();
      for (const computer of [A, B]) {
        const note = await computer.call("chatDeletedOn", {
          key: await world.keyOf(computer, "aB"),
        });
        assert.equal(note, null, `${computer.name} still asks`);
      }
    },
  );

  scenario(
    "9c. deleting it there too, after the question, removes it everywhere",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.newChat(A, [["other", "kept"]]);
      await world.settle();
      await A.call("deleteChat", { key: await world.keyOf(A, "q0") });
      await world.send(B, await world.keyOf(B, "q0"), "qB", "aB");
      await world.settle();
      await B.call("deleteChat", { key: await world.keyOf(B, "aB") });
      await world.settle();
      await world.assertConverged();
      await world.assertNowhere("aB");
      await world.assertEverywhere("kept");
    },
  );

  scenario(
    "9d. the same turn deleted on two computers at once",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
        ["q2", "a2"],
      ]);
      await world.settle();
      await A.call("deleteTurn", { key: await world.keyOf(A, "q1"), index: 1 });
      await B.call("deleteTurn", { key: await world.keyOf(B, "q1"), index: 1 });
      await world.send(B, await world.keyOf(B, "q2"), "q3", "a3");
      await world.settle();
      const chats = await world.assertConverged();
      assert.equal(chats.length, 1);
      await world.assertNowhere("q1");
      await world.assertEverywhere("a3");
    },
  );

  scenario(
    "9e. a turn that came back after a retry can be deleted again",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      await world.later();
      await A.call("deleteTurn", { key: await world.keyOf(A, "q1"), index: 1 });
      await B.call("retryLastAnswer", {
        key: await world.keyOf(B, "q1"),
        answer: "a1 retried",
      });
      await world.settle();
      await world.assertEverywhere("a1 retried");
      await world.later();
      await A.call("deleteTurn", { key: await world.keyOf(A, "q1"), index: 1 });
      await world.settle();
      await world.assertConverged();
      await world.assertNowhere("q1");
      await world.assertNowhere("a1 retried");
      await world.assertEverywhere("a0");
    },
  );

  scenario(
    "9f. a cleared chat is cleared everywhere, and stays in sync",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      await A.call("clearChat", { key });
      await world.settle();
      await world.assertConverged();
      await world.assertNowhere("q0");
      await world.assertNowhere("a1");
      await world.send(A, key, "q2", "a2");
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("a2");
      await world.assertNowhere("q0");
      assert.ok(await B.chatWith("a2"));
    },
  );

  scenario(
    "10. one computer alone: a message gone without a delete still travels",
    { computers: ["A", "B"], syncOff: true },
    async (world) => {
      const { A, B } = world.computers;
      const turns: [string, string][] = [];
      for (let i = 0; i < 100; i++) turns.push([`q${i}`, `a${i}`]);
      await world.newChat(A, turns);
      await A.turnSyncOn();
      await world.net.round(A);
      // The trim removes q0 here; no user deleted it.
      await world.send(A, await world.keyOf(A, "q1"), "q100", "a100");
      await world.net.round(A);
      // A second computer joins later.
      await B.turnSyncOn();
      await world.settle();
      assert.ok(await B.chatWith("a100"));
      assert.ok(
        await B.chatWith("q0"),
        "q0 never reached B although nobody deleted it",
      );
    },
  );

  scenario(
    "10b. a cycle in which nothing changed reads no message, and a change is read",
    { computers: ["A", "B"] },
    async (world) => {
      const { A } = world.computers;
      const key = await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.newChat(A, [["p0", "b0"]]);
      // A pasted screenshot, stored inside its message.
      await A.call("sendPicture", {
        key,
        question: "what is in this figure?",
        answer: "a bar chart",
        at: await world.later(),
      });
      await world.settle();
      await world.assertEverywhere("a bar chart");
      // Reads of message rows, from any chat store.
      const messageReads = (statements: string[]) =>
        statements.filter((sql) =>
          /\bSELECT\b[\s\S]*\bFROM\s+\w*(messages|message_removals)\b/i.test(
            sql,
          ),
        );
      await A.call("recordStatements", { on: true });
      await A.cycle();
      const quiet = await A.call<string[]>("recordStatements", { on: false });
      assert.deepEqual(messageReads(quiet), []);
      // A new turn in one chat: that chat alone is read again.
      await world.send(A, key, "q2", "a2");
      await A.call("recordStatements", { on: true });
      await A.cycle();
      const changed = await A.call<string[]>("recordStatements", {
        on: false,
      });
      assert.ok(messageReads(changed).length > 0);
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("a2");
      // A rename is a change too.
      await A.call("renameChat", { key, title: "Renamed" });
      await world.settle();
      const chats = await world.assertConverged();
      assert.ok(chats.some((chat) => chat.title === "Renamed"));
    },
  );

  scenario(
    "10c. API keys are off until chosen, and travel only between computers that both chose them",
    { computers: ["A", "B"], syncOff: true },
    async (world) => {
      const { A, B } = world.computers;
      // Never chosen: off.
      assert.equal(await A.call("keysEnabled"), false);
      await A.call("setPref", { name: "tavilyApiKey", value: "key-from-A" });
      await A.turnSyncOn();
      await B.turnSyncOn();
      await world.settle();
      assert.equal(
        await B.call("pref", {
          name: "extensions.zotero.llmforzotero.tavilyApiKey",
        }),
        undefined,
      );
      // Only A sends keys: B, not taking them, still has none.
      await A.call("setSyncChoice", { choice: "apiKeys", value: true });
      await world.settle();
      assert.equal(
        await B.call("pref", {
          name: "extensions.zotero.llmforzotero.tavilyApiKey",
        }),
        undefined,
      );
      // Both chose them: the key arrives.
      await B.call("setSyncChoice", { choice: "apiKeys", value: true });
      await world.settle();
      assert.equal(
        await B.call("pref", {
          name: "extensions.zotero.llmforzotero.tavilyApiKey",
        }),
        "key-from-A",
      );
    },
  );

  scenario(
    "10e. a key kept on one computer never follows its provider entry to another address",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const entry = (apiBase: string, apiKey: string) => ({
        id: "shared-entry",
        authMode: "api_key",
        apiBase,
        apiKey,
        models: [{ id: "m1", model: "model-one" }],
      });
      const onB = async () =>
        (
          await B.call<Array<{ id: string; apiBase: string; apiKey?: string }>>(
            "providers",
          )
        ).find((group) => group.id === "shared-entry");
      await A.call("setProviders", {
        groups: [entry("https://api.example.com/v1", "key-of-A")],
      });
      await world.settle();
      // Keys stay on each computer: B enters its own for the same entry.
      assert.equal((await onB())?.apiKey, "");
      await world.later();
      await B.call("setProviders", {
        groups: [entry("https://api.example.com/v1", "key-of-B")],
      });
      await world.settle();
      assert.equal((await onB())?.apiKey, "key-of-B");
      // A changes only a model: B keeps its key.
      await world.later();
      await A.call("setProviders", {
        groups: [
          {
            ...entry("https://api.example.com/v1", "key-of-A"),
            models: [{ id: "m2", model: "model-two" }],
          },
        ],
      });
      await world.settle();
      assert.equal((await onB())?.apiKey, "key-of-B");
      // A points the entry at another server: B's key does not go there.
      await world.later();
      await A.call("setProviders", {
        groups: [entry("https://other.example.net/v1", "key-of-A")],
      });
      await world.settle();
      const moved = await onB();
      assert.equal(moved?.apiBase, "https://other.example.net/v1");
      assert.equal(moved?.apiKey, "");
    },
  );

  scenario(
    "9g. a turn that survived a deletion is kept when the length limit trims it later",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      await world.later();
      await A.call("deleteTurn", { key: await world.keyOf(A, "q1"), index: 1 });
      await B.call("retryLastAnswer", {
        key: await world.keyOf(B, "q1"),
        answer: "a1 retried",
      });
      await world.settle();
      await world.assertEverywhere("a1 retried");
      // B goes on until its store trims the oldest four messages.
      const key = await world.keyOf(B, "q1");
      for (let i = 2; i < 102; i++) await world.send(B, key, `q${i}`, `a${i}`);
      await world.settle();
      // B's store set the turn aside; A, which shows the whole chat, keeps it.
      assert.ok(await A.chatWith("q1"));
      assert.ok(await A.chatWith("a1 retried"));
      assert.ok(await A.chatWith("a101"));
    },
  );

  scenario(
    "9h. clearing a chat whose oldest turns were trimmed clears them everywhere too",
    { computers: ["A", "B"] },
    async (world) => {
      const { A } = world.computers;
      const key = await world.newChat(A, [["q0", "a0"]]);
      for (let i = 1; i < 101; i++) await world.send(A, key, `q${i}`, `a${i}`);
      await world.settle();
      // A's store keeps q0 and a0 aside (trimmed); B shows them.
      assert.ok(await world.computers.B.chatWith("q0"));
      await A.call("clearChat", { key });
      await world.settle();
      await world.assertConverged();
      await world.assertNowhere("q0");
      await world.assertNowhere("q100");
    },
  );

  scenario(
    "9i. restoring a backup made before a deletion brings the turn back everywhere",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      await world.later();
      await A.call("deleteTurn", { key: await world.keyOf(A, "q1"), index: 1 });
      await world.settle();
      await world.assertNowhere("a1");
      // B kept what the deletion replaced in a backup; the user restores it.
      const backups =
        await B.call<{ folder: string; reason: string }[]>("backups");
      assert.ok(backups.length > 0, "B made no backup");
      await world.later();
      await B.call("restoreBackup", { folder: backups[0].folder });
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("a1");
      await world.assertEverywhere("q1");
    },
  );

  scenario(
    "9j. undoing a restore that brought a deleted chat back deletes it everywhere",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await world.later();
      await A.call("deleteChat", { key: await world.keyOf(A, "q0") });
      await world.settle();
      await world.assertNowhere("a0");
      // B restores the backup that still held the chat: it comes back.
      const before =
        await B.call<{ folder: string; reason: string }[]>("backups");
      assert.ok(before.length > 0, "B made no backup");
      await world.later();
      await B.call("restoreBackup", { folder: before[0].folder });
      await world.settle();
      await world.assertEverywhere("a0");
      // The user undoes it with the backup the restore made.
      const after =
        await B.call<{ folder: string; reason: string }[]>("backups");
      const undo = after.find(
        (backup) => backup.reason === "before restoring a backup",
      );
      assert.ok(undo, JSON.stringify(after));
      await world.later();
      await B.call("restoreBackup", { folder: undo.folder });
      await world.settle();
      await world.assertConverged();
      await world.assertNowhere("a0");
    },
  );

  scenario(
    "10d. forking at a retried answer copies only what comes before it in the chat",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      // B adds a turn; A, not yet seeing it, retries its last answer later.
      await world.send(B, await world.keyOf(B, "q1"), "q2", "a2");
      await world.later();
      await A.call("retryLastAnswer", { key, answer: "a1 retried" });
      await world.settle();
      await world.assertConverged();
      const copied = await A.call<string[]>("forkAt", {
        key: await world.keyOf(A, "a1 retried"),
        answer: "a1 retried",
      });
      assert.deepEqual(copied, ["q0", "a0", "q1", "a1 retried"]);
    },
  );

  scenario(
    "11. arrival order and duplicate arrivals do not change the result",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      const net = world.net;
      await world.newChat(A, [["shared", "s0"]]);
      await world.settle();
      await world.newChat(A, [["only A", "x"]]);
      await world.newChat(B, [["only B", "y"]]);
      await world.newChat(C, [["only C", "z"]]);
      await world.send(B, await world.keyOf(B, "shared"), "from B", "b1");
      for (const computer of [A, B, C]) {
        await computer.cycle();
        await net.upload(computer);
      }
      // C sees B before A; A sees C twice; B sees A, then everything again.
      await net.download(C, { from: ["B"] });
      await C.cycle();
      await net.download(C, { from: ["A"] });
      await C.cycle();
      await net.download(A, { from: ["C"] });
      await A.cycle();
      await net.download(A, { from: ["C"] });
      await A.cycle();
      await net.download(B, { from: ["A"] });
      await B.cycle();
      await world.settle();
      await world.assertConverged();
      for (const text of ["x", "y", "z", "b1"])
        await world.assertEverywhere(text);
    },
  );

  scenario(
    "12. a stale file from a long-offline computer does not undo newer work",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
        ["q2", "a2"],
      ]);
      await world.settle();
      // C is offline from here; A and B go on.
      const live = async () => {
        await roundOn(world, "A", "B");
        await roundOn(world, "A", "B");
      };
      await world.send(A, await world.keyOf(A, "q0"), "q3", "a3");
      await live();
      await A.call("deleteTurn", { key: await world.keyOf(A, "q1"), index: 1 });
      await live();
      await world.send(B, await world.keyOf(B, "q0"), "q4", "a4");
      await live();
      await world.later(60 * 24 * 7);
      // C comes back a week later.
      await world.settle();
      await world.assertConverged();
      await world.assertNowhere("q1");
      for (const text of ["a3", "a4", "a2"]) await world.assertEverywhere(text);
    },
  );

  scenario(
    "13. a chat whose paper arrives after it completes once the paper is here",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const net = world.net;
      const paper = await A.call<{ id: number; key: string }>("addPaper", {
        title: "A paper",
      });
      const key = await A.call<number>("createPaperChat", {
        paperItemID: paper.id,
      });
      await world.send(A, key, "about the paper", "paper answer");
      await world.net.round(A);
      // B gets A's sync file but not yet the paper item.
      await net.download(B, { except: [paper.key] });
      await B.cycle();
      assert.equal(
        await B.chatWith("paper answer"),
        undefined,
        "the chat came without its paper",
      );
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("paper answer");
      // Step 3.3 adds: a message trimmed meanwhile is not forgotten.
    },
  );

  scenario(
    "14. a crash in the middle of writing a chat, then a restart",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const net = world.net;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      for (let i = 1; i <= 3; i++) {
        await world.send(B, await world.keyOf(B, "q0"), `q${i}`, `a${i}`);
      }
      await net.round(B);
      // A stops dead at its second message write while applying B's turns.
      await net.zoteroSync(A);
      await A.call("crashAt", {
        pattern: "INSERT INTO llm_for_zotero_chat_messages",
        after: 1,
      });
      await assert.rejects(A.cycle(), /stopped/);
      await A.restart();
      await world.settle();
      await world.assertConverged();
      for (const text of ["a1", "a2", "a3"]) await world.assertEverywhere(text);
    },
  );

  scenario(
    "14b. after that crash, a turn sent before the next sync stays (found by the simulator, seed 80)",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const net = world.net;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await world.send(B, await world.keyOf(B, "q0"), "q1", "a1");
      await net.round(B);
      await net.zoteroSync(A);
      await A.call("crashAt", {
        pattern: "INSERT INTO llm_for_zotero_chat_messages",
        after: 0,
      });
      await assert.rejects(A.cycle(), /stopped/);
      await A.restart();
      // The user goes on in that chat before the next sync cycle.
      await world.send(A, await world.keyOf(A, "q0"), "q2", "a2");
      await world.settle();
      await world.assertConverged();
      for (const text of ["a1", "a2"]) await world.assertEverywhere(text);
    },
  );

  scenario(
    "14c. a crash halfway through a long write, then a restart: nothing lost",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const net = world.net;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      const keyB = await world.keyOf(B, "q0");
      for (let i = 1; i <= 30; i++) {
        await world.send(B, keyB, `q${i}`, `a${i}`);
      }
      await net.round(B);
      await net.zoteroSync(A);
      await A.call("crashAt", {
        pattern: "INSERT INTO llm_for_zotero_chat_messages",
        after: 40,
      });
      await assert.rejects(A.cycle(), /stopped/);
      await A.restart();
      await world.send(A, await world.keyOf(A, "q0"), "qA", "aA");
      await world.settle();
      await world.assertConverged();
      for (const text of ["a1", "a15", "a30", "aA"]) {
        await world.assertEverywhere(text);
      }
    },
  );

  scenario(
    "15. an edit on one computer survives a later reply on another (found by the simulator, seed 41)",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      await world.later();
      await B.call("editLastQuestion", {
        key: await world.keyOf(B, "q1"),
        question: "q1 edited",
        answer: "a1 new",
      });
      await world.send(A, await world.keyOf(A, "q1"), "q2", "a2");
      await world.settle();
      await world.assertConverged();
      for (const text of ["q1 edited", "a1 new", "a2"])
        await world.assertEverywhere(text);
    },
  );

  scenario(
    "15b. two computers edit the same question: the later edit wins everywhere",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [
        ["q0", "a0"],
        ["q1", "a1"],
      ]);
      await world.settle();
      await world.later();
      await A.call("editLastQuestion", {
        key: await world.keyOf(A, "q1"),
        question: "q1 by A",
        answer: "a1 by A",
      });
      await world.later();
      await B.call("editLastQuestion", {
        key: await world.keyOf(B, "q1"),
        question: "q1 by B",
        answer: "a1 by B",
      });
      await world.settle();
      const chats = await world.assertConverged();
      assert.equal(chats.length, 1, "the edits made a second chat");
      for (const text of ["q1 by B", "a1 by B"]) {
        await world.assertEverywhere(text);
      }
      for (const text of ["q1 by A", "a1 by A"]) {
        await world.assertNowhere(text);
      }
    },
  );

  scenario(
    "16. an older plugin's file is shown as needing an update and changes nothing here",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.newChat(A, [["other", "kept"]]);
      await world.settle();
      // B deletes a chat and starts another, and its files then look as an
      // older plugin wrote them (format 1).
      await B.call("deleteChat", { key: await world.keyOf(B, "q0") });
      await world.newChat(B, [["from old B", "old answer"]]);
      await world.net.round(B);
      await world.net.rewriteFilesOf(B, (header) => {
        header.format = 1;
      });
      await world.net.round(A);
      assert.ok(await A.chatWith("q0"), "the older file deleted a chat on A");
      assert.equal(
        await A.chatWith("from old B"),
        undefined,
        "the older file added a chat on A",
      );
      const peers = Object.values(
        JSON.parse(
          String(
            (await A.call("pref", {
              name: "extensions.zotero.llmforzotero.syncPeers",
            })) || "{}",
          ),
        ),
      ) as Array<{ problem?: string; name?: string }>;
      assert.ok(
        peers.some(
          (peer) =>
            /older version of the plugin/.test(peer.problem || "") &&
            peer.name === "B",
        ),
        `B is not listed as needing an update: ${JSON.stringify(peers)}`,
      );
      // A's own sync goes on: its new chat reaches nobody it should not, and
      // a later cycle still runs without a problem.
      await world.newChat(A, [["after", "still syncing"]]);
      const status = await A.cycle();
      assert.notEqual(status.state, "problem", JSON.stringify(status));
    },
  );

  scenario(
    "16b. installing this version again after a newer one never writes over the newer file",
    { computers: ["A", "B"] },
    async (world) => {
      const { A } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      const idBefore = (await A.call<{ computerId: string }>("info"))
        .computerId;
      const { path, format } = await A.call<{ path: string; format: number }>(
        "rewriteOwnFileAsNewerPlugin",
      );
      // This version runs again and has something new to send.
      await world.newChat(A, [["after downgrade", "new"]]);
      await A.cycle();
      assert.equal(
        await A.call("fileFormat", { path }),
        format,
        "the newer plugin's file was written over",
      );
      const idAfter = (await A.call<{ computerId: string }>("info")).computerId;
      assert.notEqual(idAfter, idBefore, "A kept writing as the newer plugin");
      await world.settle();
      await world.assertEverywhere("after downgrade");
    },
  );

  scenario(
    "16c. going back to an older version pauses sync there, sends nothing and loses nothing; updating again resumes it",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const { SYNC_DATA_VERSION } =
        await import("../../src/services/sync/syncDataVersion");
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      // A newer version runs on A, then this version is installed again.
      await A.call("runAsPluginVersion", { version: SYNC_DATA_VERSION + 1 });
      await A.call("runAsPluginVersion", { version: SYNC_DATA_VERSION });
      const filesOfA = () =>
        world.net
          .serverFiles()
          .filter((file) => file.from === "A")
          .map((file) => [file.key, Buffer.from(file.bytes).toString("hex")]);
      const before = filesOfA();
      await world.newChat(A, [["while older", "kept here"]]);
      const status = await A.cycle();
      assert.deepEqual(
        status,
        { state: "paused", reason: "newer-data" },
        "the older version did not pause",
      );
      await world.net.round(A);
      assert.deepEqual(filesOfA(), before, "the older version sent A's file");
      await world.net.round(B);
      assert.equal(
        await B.chatWith("while older"),
        undefined,
        "the older version sent a chat",
      );
      // Other computers sync on as usual.
      await world.newChat(B, [["from B", "b"]]);
      await world.net.round(B);
      assert.notEqual((await B.cycle()).state, "paused");
      // The newer version again: A sends and receives as before.
      await A.call("runAsPluginVersion", { version: SYNC_DATA_VERSION + 1 });
      assert.notEqual((await A.cycle()).state, "paused");
      await world.settle();
      await world.assertEverywhere("while older");
      await world.assertEverywhere("from B");
      await world.assertEverywhere("q0");
    },
  );

  scenario(
    "16d. a computer on an older version passes on message fields it does not know",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      // A newer version on A adds a field to the messages of a new chat.
      await world.newChat(A, [["q1", "a1"]]);
      await world.net.round(A);
      await world.net.rewriteFilesOf(A, () => undefined, {
        id: "chats",
        edit: (records) => {
          for (const record of records) {
            if (record.data?.title !== "q1") continue;
            for (const message of record.data.messages) {
              message.fromNewerVersion = { kept: true };
            }
          }
        },
      });
      await world.net.round(B);
      await world.net.round(B);
      const ownRecords = [...(await world.net.serverRecords()).entries()]
        .filter(([key]) => key.startsWith("B/chats/"))
        .map(([, text]) => JSON.parse(text))
        .filter((record) => record.data?.title === "q1");
      assert.equal(ownRecords.length, 1, "B's file has no q1 chat");
      for (const message of ownRecords[0].data.messages) {
        assert.deepEqual(
          message.fromNewerVersion,
          { kept: true },
          "B dropped a field it does not know",
        );
      }
      assert.ok(await B.chatWith("q1"), "B does not show the chat");
    },
  );

  scenario(
    "17. a record whose check throws marks its file damaged; this computer's own sync goes on",
    { computers: ["A", "B", "C"] },
    async (world) => {
      const { A, B, C } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      // B's settings file holds a provider whose address is not text.
      await world.newChat(B, [["from B", "b"]]);
      await world.net.round(B);
      await world.net.rewriteFilesOf(B, () => undefined, {
        id: "settings",
        edit: (records) => {
          const model = records[0] || { vv: { x: 1 }, at: 1, by: "x" };
          records.push({
            ...model,
            id: "provider:broken",
            data: { id: "broken", authMode: "api_key", apiBase: 5, models: [] },
            h: undefined,
          });
        },
      });
      await world.net.round(A);
      const status = await A.cycle();
      assert.notEqual(status.state, "problem", JSON.stringify(status));
      assert.equal(
        await A.chatWith("from B"),
        undefined,
        "a chat from the damaged file was applied",
      );
      const peers = Object.values(
        JSON.parse(
          String(
            (await A.call("pref", {
              name: "extensions.zotero.llmforzotero.syncPeers",
            })) || "{}",
          ),
        ),
      ) as Array<{ problem?: string }>;
      assert.ok(
        peers.some((peer) => /damaged/.test(peer.problem || "")),
        `B is not listed as damaged: ${JSON.stringify(peers)}`,
      );
      // A's own change still reaches C.
      await world.newChat(A, [["after", "still syncing"]]);
      await world.net.round(A);
      await world.net.round(C);
      assert.ok(await C.chatWith("after"), "A stopped sending");
    },
  );
});
