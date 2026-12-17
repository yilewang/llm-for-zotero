// A stand-in for Zotero.DB backed by an in-memory SQLite database, so storage
// code can run under Node with real SQL. It mirrors the two behaviours the
// plugin relies on: a transaction inside a transaction joins the outer one,
// and separate transactions run one after another.
import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";

export type PropertyTestDb = {
  queryAsync: (sql: string, params?: unknown[]) => Promise<unknown[]>;
  valueQueryAsync: (sql: string, params?: unknown[]) => Promise<unknown>;
  executeTransaction: <T>(task: () => Promise<T>) => Promise<T>;
  /** Direct read for assertions, outside the plugin's own code paths. */
  all: (sql: string, params?: unknown[]) => Record<string, unknown>[];
  close: () => void;
  /** Counts of what the plugin's code asked for, for tests that care. */
  stats: { statements: number; transactions: number; units: number };
};

export type PropertyTestDbOptions = {
  /** A database file instead of memory, so a second process can open it. */
  path?: string;
  /**
   * Called before each unit of work that commits on its own: a statement
   * outside a transaction, or a whole outermost transaction. A process that
   * dies inside a transaction loses the whole transaction, so stopping before
   * each unit covers every distinct state a crash can leave on disk.
   */
  beforeUnit?: (unit: number) => void;
};

function bind(params?: unknown[]): never[] {
  return (params || []).map((value) =>
    value === undefined ? null : typeof value === "boolean" ? +value : value,
  ) as never[];
}

export function createPropertyTestDb(
  options: PropertyTestDbOptions = {},
): PropertyTestDb {
  const db = new DatabaseSync(options.path || ":memory:");
  const inTransaction = new AsyncLocalStorage<true>();
  let queue: Promise<unknown> = Promise.resolve();
  const stats = { statements: 0, transactions: 0, units: 0 };
  const unit = () => options.beforeUnit?.(++stats.units);
  const run = (sql: string, params?: unknown[]): unknown[] => {
    const statement = db.prepare(sql);
    if (statement.columns().length) return statement.all(...bind(params));
    statement.run(...bind(params));
    return [];
  };
  return {
    stats,
    async queryAsync(sql, params) {
      stats.statements++;
      if (!inTransaction.getStore()) unit();
      return run(sql, params);
    },
    async valueQueryAsync(sql, params) {
      stats.statements++;
      if (!inTransaction.getStore()) unit();
      const first = run(sql, params)[0] as Record<string, unknown> | undefined;
      // Zotero answers false when there is no row.
      return first ? Object.values(first)[0] : false;
    },
    executeTransaction<T>(task: () => Promise<T>): Promise<T> {
      if (inTransaction.getStore()) return task();
      stats.transactions++;
      const result = queue.then(async () => {
        unit();
        db.exec("BEGIN");
        try {
          const value = await inTransaction.run(true, task);
          db.exec("COMMIT");
          return value;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      });
      queue = result.catch(() => undefined);
      return result;
    },
    all(sql, params) {
      return run(sql, params) as Record<string, unknown>[];
    },
    close() {
      db.close();
    },
  };
}

/**
 * Timers the plugin asks its main window for. They never fire on their own:
 * a test decides when time passes by calling the pending callbacks itself.
 */
export const heldTimers = new Map<number, () => void>();
let nextTimerId = 0;
const heldTimerWindow = {
  setTimeout(callback: () => void): number {
    heldTimers.set(++nextTimerId, callback);
    return nextTimerId;
  },
  clearTimeout(id: number): void {
    heldTimers.delete(id);
  },
};

/** Puts a fresh database on `globalThis.Zotero.DB` and returns it. */
export function installPropertyTestZotero(
  options: PropertyTestDbOptions = {},
): PropertyTestDb {
  const db = createPropertyTestDb(options);
  (globalThis as { Zotero?: unknown }).Zotero = {
    DB: db,
    getMainWindow: () => heldTimerWindow,
    Profile: { dir: "/property-test/profile" },
    debug: () => undefined,
    logError: () => undefined,
    Prefs: {
      get: () => undefined,
      set: () => undefined,
      clear: () => undefined,
    },
  };
  return db;
}
