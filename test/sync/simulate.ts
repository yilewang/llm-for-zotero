/**
 * Runs the random simulator over many seeds, outside Mocha.
 *
 *   node --import tsx --import ./test/sync/harness/loader.mjs \
 *     test/sync/simulate.ts [first seed] [count] [--shrink] [--jobs N]
 *
 * Prints one line per failing seed, and with --shrink the shortest list of
 * steps that still fails, ready to replay as a named scenario.
 */
import * as os from "node:os";
import {
  randomHistory,
  runHistory,
  shrink,
  type RunResult,
} from "./harness/simulator";

const args = process.argv.slice(2);
const numbers = args.filter((a) => /^\d+$/.test(a)).map(Number);
const first = numbers[0] ?? 1;
const count = numbers[1] ?? 50;
const jobsAt = args.indexOf("--jobs");
const jobs =
  jobsAt >= 0
    ? Number(args[jobsAt + 1])
    : Math.max(1, Math.floor(os.cpus().length / 2));
const wantShrink = args.includes("--shrink");

export async function runSeeds(
  seeds: number[],
  concurrency: number,
  onResult?: (result: RunResult) => void,
): Promise<RunResult[]> {
  const results: RunResult[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < seeds.length) {
        const seed = seeds[next++];
        const result = await runHistory(seed, randomHistory(seed));
        results.push(result);
        onResult?.(result);
      }
    }),
  );
  return results.sort((a, b) => a.seed - b.seed);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const started = Date.now();
  const seeds = Array.from({ length: count }, (_, i) => first + i);
  const results = await runSeeds(seeds, jobs, (r) => {
    if (!r.ok)
      console.log(
        `seed ${r.seed}: ${r.where}: ${r.message?.split("\n")[0].slice(0, 300)}`,
      );
  });
  const failed = results.filter((r) => !r.ok);
  console.log(
    `${results.length} runs, ${failed.length} failed, ${((Date.now() - started) / 1000).toFixed(1)} s with ${jobs} at a time; mean run ${(
      results.reduce((s, r) => s + r.ms, 0) /
      results.length /
      1000
    ).toFixed(2)} s`,
  );
  if (wantShrink) {
    for (const r of failed) {
      const small = await shrink(r);
      console.log(
        `\nseed ${r.seed} shrunk to ${small.steps.length} steps on ${small.computers.join(",")}: ${small.where}`,
      );
      for (const step of small.steps) console.log(`  ${JSON.stringify(step)}`);
      console.log(`  -> ${small.message?.split("\n")[0].slice(0, 400)}`);
    }
  }
}
