/**
 * Long work on Zotero's main thread must leave the window responsive. Loops
 * over bulk data call `await yieldWhenBusy()` between steps: it returns at
 * once until the main thread has been busy for a few milliseconds, then
 * waits one turn of the event loop so Zotero can draw and handle input.
 *
 * The clock is shared, because main-thread work runs one piece at a time:
 * it measures the time since any caller last gave Zotero a turn.
 */
const BUSY_BUDGET_MS = 15;

let busySince = Date.now();

export async function yieldWhenBusy(): Promise<void> {
  if (Date.now() - busySince < BUSY_BUDGET_MS) return;
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  busySince = Date.now();
}
