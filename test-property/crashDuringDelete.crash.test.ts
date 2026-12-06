// Zotero killed in the middle of deleting a chat, at every point where the
// kill can leave a different database behind, for all four runtimes.
//
// Each case uses two real processes over one database file
// (support/crashChild.ts). The first stores two chats, starts deleting one,
// and is ended without cleanup just before a chosen unit of work. The second
// starts the stores as plugin startup does and finishes leftover deletes.
// Afterwards the deleted chat must be either wholly there (the kill came
// before the delete was recorded) or wholly gone. The other chat must be
// untouched.
//
// About 80 seconds with 8 processes at a time, so it runs only on request:
// npm run test:property:crash
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONVERSATION_SYSTEMS } from "../src/core/conversations/conversationSystems";

const support = join(dirname(fileURLToPath(import.meta.url)), "support");
const child = join(support, "crashChild.ts");
const register = join(support, "register.mjs");

function runChild(
  args: (string | number)[],
): Promise<{ code: number; lines: Record<string, unknown>[] }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", register, "--import", "tsx", child, ...args.map(String)],
      (error, stdout) => {
        const lines = stdout
          .split("\n")
          .filter((line) => line.startsWith("{"))
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const code =
          error && typeof error.code === "number" ? error.code : error ? 1 : 0;
        resolve({ code, lines });
      },
    );
  });
}

const INTACT = {
  listed: true,
  messages: 2,
  deleteRecords: 0,
  batchJobs: 1,
  retired: false,
  frozen: false,
};
const GONE = {
  listed: false,
  messages: 0,
  deleteRecords: 0,
  batchJobs: 0,
  retired: true,
  frozen: false,
};

// Finding 2026-12-05, reported and not yet decided. A Claude Code chat with no
// Claude session, killed after its rows are deleted and just before the
// delete record is removed: the chat is gone, but the record stays and is
// retried for ever. Once the rows are gone the record's library number is
// blanked (scrubCommittedConversationManifest), and the restart path needs
// that number to look up the chat's Claude cleanup job
// (ensureQueuedProviderCleanupJob). When that is fixed this becomes GONE.
const GONE_BUT_RECORD_STUCK = {
  ...GONE,
  deleteRecords: 1,
  frozen: true,
};
const isKnownStuckCase = (system: string, crashAt: number, units: number) =>
  system === "claude_code" && crashAt === units;

/** Runs `tasks` a few at a time, keeping the order of results. */
async function pooled<T>(tasks: (() => Promise<T>)[], size = 8): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < tasks.length) {
        const index = next++;
        results[index] = await tasks[index]();
      }
    }),
  );
  return results;
}

test("a kill at any point of a delete leaves the chat wholly there or wholly gone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "llm-crash-"));
  try {
    const failures: string[] = [];
    const summary: string[] = [];
    let stuckTotal = 0;
    for (const system of CONVERSATION_SYSTEMS) {
      const dry = await runChild([
        "run",
        join(dir, `${system}-dry.sqlite`),
        system,
        0,
      ]);
      const units = Number(dry.lines[1]?.units);
      assert.ok(dry.code === 0 && units > 0, `${system}: the dry run failed`);
      let intact = 0;
      let gone = 0;
      let stuck = 0;
      await pooled(
        Array.from({ length: units }, (_, index) => async () => {
          const crashAt = index + 1;
          const file = join(dir, `${system}-${crashAt}.sqlite`);
          const run = await runChild(["run", file, system, crashAt]);
          const keys = run.lines[0]?.keys as number[] | undefined;
          if (run.code !== 9 || !keys) {
            failures.push(
              `${system} unit ${crashAt}: the first process ended with ${run.code}, not at the crash point`,
            );
            return;
          }
          const recovered = await runChild(["recover", file, system, ...keys]);
          const state = recovered.lines[0] as
            | { victim: typeof GONE; bystander: typeof GONE }
            | undefined;
          if (recovered.code !== 0 || !state) {
            failures.push(
              `${system} unit ${crashAt}: the restart failed (${recovered.code})`,
            );
            return;
          }
          const victim = JSON.stringify(state.victim);
          if (victim === JSON.stringify(INTACT)) intact++;
          else if (victim === JSON.stringify(GONE)) gone++;
          else if (
            victim === JSON.stringify(GONE_BUT_RECORD_STUCK) &&
            isKnownStuckCase(system, crashAt, units)
          )
            stuck++;
          else
            failures.push(`${system} unit ${crashAt}: half-deleted ${victim}`);
          if (JSON.stringify(state.bystander) !== JSON.stringify(INTACT))
            failures.push(
              `${system} unit ${crashAt}: the other chat changed ${JSON.stringify(state.bystander)}`,
            );
        }),
      );
      stuckTotal += stuck;
      summary.push(
        `${system}: ${units} crash points, ${intact} left the chat whole, ${gone} finished the delete${stuck ? `, ${stuck} known stuck record` : ""}`,
      );
    }
    console.log(summary.join("\n"));
    assert.deepEqual(failures, []);
    assert.equal(
      stuckTotal,
      1,
      "the known stuck case changed; update the note above",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
