/**
 * `scenario()` wraps a Mocha test with the harness's "expected to fail" mark.
 *
 * A scenario marked `failsUntil: "3.4"` shows a known fault that step 3.4 of
 * the next-stage plan fixes. While the fault is there the test passes and
 * says so; when the scenario starts passing, the test fails, so the mark is
 * removed with the fix and can never go stale.
 */
import { World } from "./world";

export type ScenarioOptions = {
  computers: string[];
  /** The plan step that fixes the fault this scenario shows. */
  failsUntil?: string;
  seed?: number;
  /** Start with sync off on every computer. */
  syncOff?: boolean;
  /** Computers whose Zotero downloads files only as needed. */
  onDemand?: string[];
};

export function scenario(
  title: string,
  options: ScenarioOptions,
  body: (world: World) => Promise<void>,
): void {
  const label = !options.failsUntil
    ? title
    : /^\d/.test(options.failsUntil)
      ? `${title} [expected to fail until step ${options.failsUntil}]`
      : `${title} [expected to fail: ${options.failsUntil}]`;
  it(label, async function () {
    const world = await World.create(options.computers, {
      seed: options.seed,
      syncOn: !options.syncOff,
      onDemand: options.onDemand,
    });
    let failure: unknown = null;
    try {
      await body(world);
    } catch (err) {
      failure = err;
    } finally {
      await world.stop();
    }
    // SYNC_RAW=1 shows every scenario's real result, marks ignored.
    if (!options.failsUntil || process.env.SYNC_RAW) {
      if (failure) throw failure;
      return;
    }
    if (!failure) {
      throw new Error(
        `This scenario now passes. Remove its "failsUntil: ${options.failsUntil}" mark.`,
      );
    }
    const message =
      failure instanceof Error ? failure.message : String(failure);
    this.test!.title = `${label} (fails as expected: ${message.split("\n")[0].slice(0, 140)})`;
  });
}
