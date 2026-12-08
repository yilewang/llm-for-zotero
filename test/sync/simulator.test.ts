/**
 * The random simulator in CI: a fixed list of seeds, so every failure
 * replays exactly (`test/sync/simulate.ts <seed> 1 --shrink`).
 *
 * A seed listed in EXPECTED_FAILURES shows a known fault and must fail;
 * every other seed must pass. When a fix makes a listed seed pass, this
 * test says so, and the seed comes off the list with the fix.
 */
import assert from "node:assert/strict";
import * as os from "node:os";
import { runSeeds } from "./simulate";

const FIRST_SEED = 1;
const SEEDS = Number(process.env.SYNC_SEEDS || 40);

/** Seed → the plan step that fixes the fault it shows. */
const EXPECTED_FAILURES: Record<number, string> = {};

describe("sync random simulator", function () {
  this.timeout(30 * 60_000);

  it(`${SEEDS} random histories: same everywhere, nothing lost`, async function () {
    const seeds = Array.from({ length: SEEDS }, (_, i) => FIRST_SEED + i);
    const jobs = Number(
      process.env.SYNC_JOBS || Math.max(1, Math.floor(os.cpus().length / 3)),
    );
    const results = await runSeeds(seeds, jobs);
    const problems: string[] = [];
    for (const result of results) {
      const expected = EXPECTED_FAILURES[result.seed];
      if (!result.ok && !expected) {
        problems.push(
          `seed ${result.seed} failed at ${result.where}: ${result.message?.split("\n")[0]}`,
        );
      }
      if (result.ok && expected) {
        problems.push(
          `seed ${result.seed} now passes: remove it from EXPECTED_FAILURES (step ${expected})`,
        );
      }
    }
    assert.deepEqual(problems, [], problems.join("\n"));
  });
});
