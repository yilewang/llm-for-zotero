/**
 * Runs a table setup once per database: the first caller starts it, later
 * callers wait on the same work, and a failed setup is tried again by the
 * next caller. Remembered per `Zotero.DB` object, so a different database
 * (a test that starts a fresh one) is set up again.
 */

declare const Zotero: any;

export function oncePerDatabase(
  setup: () => Promise<unknown>,
): () => Promise<void> {
  let ready: { db: unknown; task: Promise<void> } | null = null;
  return async () => {
    const db = Zotero.DB;
    if (!ready || ready.db !== db) {
      const task = setup().then(() => undefined);
      const entry = { db, task };
      ready = entry;
      task.catch(() => {
        if (ready === entry) ready = null;
      });
    }
    await ready.task;
  };
}
