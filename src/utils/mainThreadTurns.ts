/**
 * Long work on Zotero's main thread must leave the window responsive. Loops
 * over bulk data call `await yieldWhenBusy()` between steps: it returns at
 * once until the main thread has been busy for a few milliseconds, then
 * waits one turn of the event loop so Zotero can draw and handle input.
 *
 * The clock is shared, because main-thread work runs one piece at a time:
 * it measures the time since any caller last gave Zotero a turn. The budget
 * is elapsed time, so a slower computer yields after less work, not later.
 */
const BUSY_BUDGET_MS = 10;

/**
 * Elapsed time, from a clock that only moves forward with real time: the
 * monotonic clock where this scope has one, else the wall clock.
 */
function elapsedMs(): number {
  const clock = (globalThis as { performance?: { now?: () => number } })
    .performance;
  return clock?.now ? clock.now() : Date.now();
}

let busySince = elapsedMs();

/** True once the main thread has been busy for the budget. */
export function mainThreadBusy(): boolean {
  return elapsedMs() - busySince >= BUSY_BUDGET_MS;
}

/** One promise for every call that need not wait: no garbage per call. */
const NOT_BUSY: Promise<void> = Promise.resolve();

function nextTurn(): Promise<void> {
  return new Promise<void>((resolve) =>
    setTimeout(() => {
      busySince = elapsedMs();
      resolve();
    }, 0),
  );
}

/**
 * Resolves at once while within the budget, else after one turn of the
 * event loop. Not an async function: loops call it per item, and an async
 * function makes a new promise on every call.
 */
export function yieldWhenBusy(): Promise<void> {
  return mainThreadBusy() ? nextTurn() : NOT_BUSY;
}

/** The items `keep` accepts, in order, with turns for Zotero. */
export async function filterWithTurns<T>(
  items: Iterable<T>,
  keep: (item: T) => boolean,
): Promise<T[]> {
  const kept: T[] = [];
  for (const item of items) {
    await yieldWhenBusy();
    if (keep(item)) kept.push(item);
  }
  return kept;
}

/** Items per run sorted in one go before the runs are merged. */
const SORTED_RUN = 256;

/**
 * A sorted copy of `items`, as Array.prototype.sort gives it (stable),
 * with turns for Zotero: sorting thousands of items with a comparison
 * function in one call holds the window. Short runs are sorted in one go,
 * then merged pairwise, yielding when busy.
 */
export async function sortWithTurns<T>(
  items: ReadonlyArray<T>,
  compare: (a: T, b: T) => number,
): Promise<T[]> {
  let from: T[] = [];
  for (let start = 0; start < items.length; start += SORTED_RUN) {
    from.push(...items.slice(start, start + SORTED_RUN).sort(compare));
    await yieldWhenBusy();
  }
  let to: T[] = new Array<T>(from.length);
  for (let width = SORTED_RUN; width < from.length; width *= 2) {
    for (let left = 0; left < from.length; left += 2 * width) {
      const middle = Math.min(left + width, from.length);
      const end = Math.min(left + 2 * width, from.length);
      let i = left;
      let j = middle;
      let k = left;
      while (i < middle && j < end) {
        // The left run first on ties: the sort stays stable.
        to[k++] = compare(from[j], from[i]) < 0 ? from[j++] : from[i++];
        if ((k & 255) === 0) await yieldWhenBusy();
      }
      while (i < middle) to[k++] = from[i++];
      while (j < end) to[k++] = from[j++];
      await yieldWhenBusy();
    }
    [from, to] = [to, from];
  }
  return from;
}
