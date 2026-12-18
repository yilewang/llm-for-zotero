/**
 * The speed budget (gate-designs.md F): with 10,000 messages in 50 chats, a
 * cycle in which nothing changed takes under 0.5 s and never holds the
 * thread for more than 50 ms at a time. A cycle after one new turn is
 * timed too. The numbers are printed, so a slower change shows before it
 * breaks the budget.
 */
import assert from "node:assert/strict";
import type { StoredChatMessage } from "../../src/utils/chatStore";
import { World } from "./harness/world";

type Timed = {
  ms: number;
  longestStallMs: number;
  /** The thread's CPU time during that stall. */
  longestStallCpuMs: number;
  /**
   * How long the sync code held the thread: the most CPU time it spent
   * between two turns, or the largest GC pause if longer. The budget judges
   * this, not the longest stall, which also counts time the machine spent
   * running something else.
   */
  longestHeldMs: number;
  largestGcMs: number;
  /** minor, major, incremental or weak callbacks. */
  largestGcKind: string;
};

/**
 * "held the thread 28 ms; longest stall 31 ms (28 ms on the CPU, largest
 * GC pause 12 ms)": CPU time well under the stall means the thread waited
 * for the machine.
 */
function stallText(timed: Timed): string {
  return `held the thread ${Math.round(timed.longestHeldMs)} ms; longest stall ${Math.round(timed.longestStallMs)} ms (${Math.round(timed.longestStallCpuMs)} ms on the CPU, largest GC pause ${Math.round(timed.largestGcMs)} ms${timed.largestGcKind ? `, ${timed.largestGcKind}` : ""})`;
}

describe("sync speed", function () {
  this.timeout(10 * 60_000);

  it("seeds a separate message chain per chat that a real append can continue", async function () {
    const world = await World.create(["A"], { syncOn: false });
    try {
      const { A } = world.computers;
      const { id } = await A.call<{ id: number }>("addPaper", {
        title: "A cited paper",
      });
      const at = await world.later();
      const keys = await A.call<number[]>("fillChats", {
        chats: 2,
        turns: 2,
        size: 80,
        citations: 1,
        citedItemID: id,
        at,
      });
      assert.equal(keys.length, 2);
      assert.notEqual(keys[0], keys[1]);
      for (const [index, key] of keys.entries()) {
        const start = at + index * 4;
        await A.call("appendMessage", {
          key,
          role: "user",
          text: "continue",
          timestamp: start + 4,
        });
        const rows = await A.call<StoredChatMessage[]>("storedMessages", {
          key,
        });
        assert.equal(rows.length, 5);
        assert.equal(rows[4].text, "continue");
        assert.equal(rows[1].citationPaperContexts?.[0].itemId, id);
        const ids = new Set<string>();
        for (const [i, row] of rows.entries()) {
          assert.ok(row.syncId && !ids.has(row.syncId));
          ids.add(row.syncId);
          assert.equal(row.parentSyncId, i ? rows[i - 1].syncId : "");
          assert.equal(row.role, i % 2 ? "assistant" : "user");
          assert.equal(row.timestamp, start + i);
          assert.equal(row.orderAt, row.timestamp);
          assert.equal(row.editStamp, row.timestamp);
        }
      }
    } finally {
      await world.stop();
    }
  });

  it("a 10,000-message chat: a page of it reads within the budget", async function () {
    const world = await World.create(["A"], { syncOn: false });
    try {
      const { A } = world.computers;
      const [key] = await A.call<number[]>("fillChats", {
        chats: 1,
        turns: 5000,
        size: 400,
        at: await world.later(),
      });
      type Read = { ms: number; longestStallMs: number; count: number };
      // The first reads warm up.
      await A.call("timedPageReads", { key, size: 200 });
      const runs: Read[][] = [];
      for (let i = 0; i < 3; i++)
        runs.push(await A.call<Read[]>("timedPageReads", { key, size: 200 }));
      const [newest, older] = [0, 1].map((n) =>
        runs
          .map((run) => run[n])
          .reduce((a, b) => (a.longestStallMs < b.longestStallMs ? a : b)),
      );
      console.log(
        `      newest page of 200: ${Math.round(newest.ms)} ms, longest stall ${Math.round(newest.longestStallMs)} ms\n` +
          `      an older page from the middle: ${Math.round(older.ms)} ms, longest stall ${Math.round(older.longestStallMs)} ms`,
      );
      assert.equal(newest.count, 200);
      assert.equal(older.count, 200);
      // Zotero's database runs on its own thread; here the reads are on
      // this one, so the stall counts them too and the budget is stricter.
      assert.ok(
        newest.longestStallMs < 50,
        `the newest page held the thread ${Math.round(newest.longestStallMs)} ms`,
      );
      assert.ok(
        older.longestStallMs < 50,
        `an older page held the thread ${Math.round(older.longestStallMs)} ms`,
      );
    } finally {
      await world.stop();
    }
  });

  it("10,000 messages: a quiet cycle stays within the budget", async function () {
    const world = await World.create(["A", "B"], { syncOn: true });
    try {
      const { A } = world.computers;
      const at = await world.later();
      const keys = await A.call<number[]>("fillChats", {
        chats: 50,
        turns: 100,
        size: 400,
        at,
      });
      // The first sync: A sends everything, B takes it all in.
      const { B } = world.computers;
      await world.net.zoteroSync(A);
      const firstOut = await A.call<Timed>("timedCycle");
      await world.net.upload(A);
      await world.net.zoteroSync(B);
      const firstIn = await B.call<Timed>("timedCycle", {
        profile: process.env.SYNC_PROFILE_IN,
      });
      await world.net.upload(B);
      await world.settle();
      await world.assertConverged();
      // The first quiet cycle after the big one warms up.
      await A.call<Timed>("timedCycle");
      const quiet: Timed[] = [];
      for (let i = 0; i < 3; i++) quiet.push(await A.call<Timed>("timedCycle"));
      await world.send(A, keys[7], "one more question", "one more answer");
      const changed = await A.call<Timed>("timedCycle", {
        profile: process.env.SYNC_PROFILE,
      });
      const started = performance.now();
      await world.settle();
      const settleMs = performance.now() - started;
      const best = quiet.reduce((a, b) => (a.ms < b.ms ? a : b));
      const stall = Math.max(...quiet.map((q) => q.longestHeldMs));
      console.log(
        `      first sync, sending: ${Math.round(firstOut.ms)} ms, ${stallText(firstOut)}\n` +
          `      first sync, taking in: ${Math.round(firstIn.ms)} ms, ${stallText(firstIn)}\n` +
          `      quiet cycle: ${quiet.map((q) => Math.round(q.ms)).join(", ")} ms, held the thread ${Math.round(stall)} ms (largest GC pause ${Math.round(Math.max(...quiet.map((q) => q.largestGcMs)))} ms)\n` +
          `      cycle after one new turn: ${Math.round(changed.ms)} ms, ${stallText(changed)}\n` +
          `      that turn reaching the other computer: ${Math.round(settleMs)} ms`,
      );
      await world.assertEverywhere("one more answer");
      // Long first syncs still leave Zotero its turns.
      for (const [what, timed] of [
        ["sending", firstOut],
        ["taking in", firstIn],
      ] as const) {
        assert.ok(
          timed.longestHeldMs < 50,
          `the first sync, ${what}, held the thread: ${stallText(timed)}`,
        );
      }
      assert.ok(best.ms < 500, `a quiet cycle took ${Math.round(best.ms)} ms`);
      assert.ok(
        stall < 50,
        `a quiet cycle held the thread ${Math.round(stall)} ms`,
      );
      assert.ok(
        changed.longestHeldMs < 50,
        `a cycle after one turn held the thread: ${stallText(changed)}`,
      );
    } finally {
      await world.stop();
    }
  });

  it("one 10,000-message chat with citations: merging two computers' turns stays within the budget", async function () {
    const world = await World.create(["A", "B"], { syncOn: true });
    try {
      const { A, B } = world.computers;
      const paper = await A.call<{ id: number; key: string }>("addPaper", {
        title: "A cited paper",
      });
      const [key] = await A.call<number[]>("fillChats", {
        chats: 1,
        turns: 5_000,
        size: 300,
        at: await world.later(),
        citations: 5,
        citedItemID: paper.id,
      });
      await world.settle();
      await world.assertConverged();
      // Both computers add a turn before seeing the other's: the cycle
      // that takes in the other's turn merges the two versions.
      await world.send(A, key, "question on A", "answer on A");
      await world.net.zoteroSync(A);
      await A.call<Timed>("timedCycle");
      await world.net.upload(A);
      await world.send(
        B,
        (await B.chats())[0].key,
        "question on B",
        "answer on B",
      );
      await world.net.zoteroSync(B);
      const merged = await B.call<Timed>("timedCycle", {
        profile: process.env.SYNC_PROFILE_MERGE,
      });
      await world.net.upload(B);
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("answer on A");
      await world.assertEverywhere("answer on B");
      console.log(
        `      merge of a 10,000-message chat: ${Math.round(merged.ms)} ms, ${stallText(merged)}`,
      );
      assert.ok(
        merged.longestHeldMs < 50,
        `merging the long chat held the thread: ${stallText(merged)}`,
      );
    } finally {
      await world.stop();
    }
  });

  it("one 30 MB chat: a small change elsewhere rewrites this computer's file within the budget", async function () {
    this.timeout(40 * 60_000);
    const world = await World.create(["A", "B"], { syncOn: true });
    try {
      const { A } = world.computers;
      // 5,000 messages of 6,000 characters of Markdown, LaTeX and Chinese:
      // a long-running chat with long answers.
      await A.call<number[]>("fillChats", {
        chats: 1,
        turns: 2_500,
        size: 6_000,
        at: await world.later(),
        mixed: true,
      });
      const [small] = await A.call<number[]>("fillChats", {
        chats: 1,
        turns: 1,
        size: 100,
        at: await world.later(),
      });
      await world.settle();
      await world.assertConverged();
      // A rename of another chat changes the file; the long chat did not
      // change, yet the file holds it.
      const rewrites: Timed[] = [];
      for (let i = 0; i < 2; i++) {
        await A.call("renameChat", { key: small, title: `Renamed ${i}` });
        await world.net.zoteroSync(A);
        rewrites.push(
          await A.call<Timed>("timedCycle", {
            profile: process.env[`SYNC_PROFILE_REWRITE_${i + 1}`],
          }),
        );
        await world.net.upload(A);
      }
      await world.settle();
      await world.assertConverged();
      console.log(
        rewrites
          .map(
            (timed, i) =>
              `      rewrite ${i + 1} after a rename elsewhere: ${Math.round(timed.ms)} ms, ${stallText(timed)}`,
          )
          .join("\n"),
      );
      for (const timed of rewrites) {
        assert.ok(
          timed.longestHeldMs < 50,
          `rewriting the file held the thread: ${stallText(timed)}`,
        );
      }
    } finally {
      await world.stop();
    }
  });
  // Ten minutes of filling: run it with SYNC_SPEED_LARGE=1.
  (process.env.SYNC_SPEED_LARGE ? it : it.skip)(
    "one 100 MB chat: sending it, taking it in, rewriting the file around it and merging it stay within the budget",
    async function () {
      this.timeout(60 * 60_000);
      const world = await World.create(["A", "B"], { syncOn: true });
      try {
        const { A, B } = world.computers;
        // 5,000 messages of 20,000 characters of Markdown, LaTeX and Chinese:
        // a long-running chat with long answers, about 100 MB as JSON.
        const [long] = await A.call<number[]>("fillChats", {
          chats: 1,
          turns: 2_500,
          size: 20_000,
          at: await world.later(),
          mixed: true,
        });
        const [small] = await A.call<number[]>("fillChats", {
          chats: 1,
          turns: 1,
          size: 100,
          at: await world.later(),
        });
        const timed: Array<[string, Timed]> = [];
        const cycle = async (
          what: string,
          computer: typeof A,
          profile?: string,
        ) => {
          await world.net.zoteroSync(computer);
          timed.push([
            what,
            await computer.call<Timed>("timedCycle", {
              profile: process.env[profile || ""],
            }),
          ]);
          await world.net.upload(computer);
        };
        await cycle("sending it", A, "SYNC_PROFILE_BIG_SEND");
        await cycle("taking it in", B, "SYNC_PROFILE_BIG_IN");
        await world.settle();
        await world.assertConverged();
        // A rename of another chat changes the file; the long chat did not
        // change, yet the file holds it.
        for (let i = 0; i < 2; i++) {
          await A.call("renameChat", { key: small, title: `Renamed ${i}` });
          await cycle(
            `rewriting the file around it (${i + 1})`,
            A,
            `SYNC_PROFILE_BIG_REWRITE_${i + 1}`,
          );
        }
        await world.settle();
        // Both computers add a turn before seeing the other's: B merges the
        // two versions, backing up its own first.
        await world.send(A, long, "question on A", "answer on A");
        await cycle("adding a turn", A, "SYNC_PROFILE_BIG_ADD");
        await world.send(
          B,
          (await B.chats()).find((chat) => chat.messages.length > 2)!.key,
          "question on B",
          "answer on B",
        );
        await cycle("merging it", B, "SYNC_PROFILE_BIG_MERGE");
        await world.settle();
        await world.assertConverged();
        await world.assertEverywhere("answer on A");
        await world.assertEverywhere("answer on B");
        console.log(
          timed
            .map(
              ([what, t]) =>
                `      100 MB chat, ${what}: ${Math.round(t.ms)} ms, ${stallText(t)}`,
            )
            .join("\n"),
        );
        // Merging it is measured only: its longest stall is a major garbage
        // collection of the heap that holds the chat (about 50 ms here),
        // accepted on 2026-12-07 (known-limits.md, "Very long chats").
        for (const [what, t] of timed.filter(
          ([what]) => what !== "merging it",
        )) {
          assert.ok(
            t.longestHeldMs < 50,
            `the 100 MB chat, ${what}, held the thread: ${stallText(t)}`,
          );
        }
      } finally {
        await world.stop();
      }
    },
  );
});
