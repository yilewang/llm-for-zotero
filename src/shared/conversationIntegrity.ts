import type { ConversationSystem } from "./types";
import {
  CONVERSATION_CATALOG_TABLES,
  CONVERSATION_STORE_TABLES,
} from "./conversationStore/storeTables";
import { messageJoinCondition } from "./conversationStore/messageConversationSelector";
import { getZoteroDb, type ZoteroDb } from "../core/zoteroDb";

function toNonNegativeInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

async function listExistingTables(db: ZoteroDb): Promise<Set<string>> {
  const rows = (await db.queryAsync?.(
    `SELECT name FROM sqlite_master WHERE type = 'table'`,
  )) as Array<{ name?: unknown }> | undefined;
  return new Set((rows || []).map((row) => String(row.name || "")));
}

async function readDbChangeToken(db: ZoteroDb): Promise<string | null> {
  try {
    const tcRows = (await db.queryAsync?.(
      `SELECT total_changes() AS tc`,
    )) as Array<{ tc?: unknown }> | undefined;
    const dvRows = (await db.queryAsync?.(`PRAGMA data_version`)) as
      | Array<{ data_version?: unknown }>
      | undefined;
    const tc = Number(tcRows?.[0]?.tc);
    const dv = Number(dvRows?.[0]?.data_version);
    if (Number.isFinite(tc) && Number.isFinite(dv)) return `${tc}:${dv}`;
  } catch {
    // Non-SQLite test doubles without total_changes()/data_version simply run the full query.
  }
  return null;
}

const lastCleanSummaryRepairToken = new WeakMap<object, Map<string, string>>();

export type ConversationIntegrityIssueCode =
  | "registry_blank_conversation_id"
  | "registry_invalid_scope"
  | "catalog_blank_conversation_id"
  | "catalog_missing_registry_row"
  | "catalog_summary_first_user_title_mismatch"
  | "catalog_summary_last_activity_mismatch"
  | "catalog_summary_user_turn_count_mismatch"
  | "message_blank_conversation_id"
  | "message_missing_catalog_row";

export type ConversationIntegrityIssue = {
  code: ConversationIntegrityIssueCode;
  tableName: string;
  system?: ConversationSystem;
  rowCount: number;
};

export type ConversationIntegrityReport = {
  ok: boolean;
  issues: ConversationIntegrityIssue[];
};

const CONVERSATION_REGISTRY_TABLE = "llm_for_zotero_conversation_registry";

/** Every messages table, in store order, with the catalogs its rows belong to. */
const MESSAGE_TABLES: Array<{
  system: ConversationSystem;
  messageTable: string;
  catalogTables: string[];
}> = CONVERSATION_STORE_TABLES.map((store) => ({
  system: store.system,
  messageTable: store.messageTable,
  catalogTables: Array.from(
    new Set([store.catalogTables.global, store.catalogTables.paper]),
  ),
}));

/**
 * Every catalog, in store order, with the activity fallback its summary uses:
 * a runtime catalog falls back to updated_at, an upstream one has only
 * created_at.
 */
const SUMMARY_TABLES: Array<{
  system: ConversationSystem;
  catalogTable: string;
  messageTable: string;
  activityFallbackSql: string;
}> = CONVERSATION_CATALOG_TABLES.map((catalog) => ({
  system: catalog.system,
  catalogTable: catalog.catalogTable,
  messageTable: catalog.messageTable,
  activityFallbackSql:
    catalog.system === "upstream"
      ? "c.created_at"
      : "c.updated_at, c.created_at",
}));

function firstUserTitleSql(messageTable: string): string {
  return `(SELECT m0.text
           FROM ${messageTable} m0
           WHERE ${messageJoinCondition("m0", "c")}
             AND m0.role = 'user'
           ORDER BY m0.timestamp ASC, m0.id ASC
           LIMIT 1)`;
}

function lastActivitySql(
  messageTable: string,
  activityFallbackSql: string,
): string {
  return `COALESCE(
           (
             SELECT MAX(m.timestamp)
             FROM ${messageTable} m
             WHERE ${messageJoinCondition("m", "c")}
           ),
           ${activityFallbackSql}
         )`;
}

function userTurnCountSql(messageTable: string): string {
  return `COALESCE(
           (
             SELECT SUM(CASE WHEN m.role = 'user' THEN 1 ELSE 0 END)
             FROM ${messageTable} m
             WHERE ${messageJoinCondition("m", "c")}
           ),
           0
         )`;
}

async function countRows(
  db: ZoteroDb,
  sql: string,
  params: unknown[] = [],
): Promise<number> {
  const rows = (await db.queryAsync?.(sql, params)) as
    | Array<{ rowCount?: unknown }>
    | undefined;
  const rowCount = Number(rows?.[0]?.rowCount);
  return Number.isFinite(rowCount) ? Math.max(0, Math.floor(rowCount)) : 0;
}

function addIssue(
  issues: ConversationIntegrityIssue[],
  issue: ConversationIntegrityIssue,
): void {
  if (issue.rowCount <= 0) return;
  issues.push(issue);
}

export async function auditConversationIntegrity(): Promise<ConversationIntegrityReport> {
  const db = getZoteroDb();
  if (!db?.queryAsync) {
    return { ok: true, issues: [] };
  }

  const issues: ConversationIntegrityIssue[] = [];
    const tables = await listExistingTables(db);
    const registryExists = tables.has(CONVERSATION_REGISTRY_TABLE);

    if (registryExists) {
      const regRows = (await db.queryAsync(
        `SELECT SUM(CASE WHEN conversation_id IS NULL OR TRIM(conversation_id) = '' THEN 1 ELSE 0 END) AS blankCount,
                SUM(CASE WHEN valid = 0 THEN 1 ELSE 0 END) AS invalidCount
         FROM ${CONVERSATION_REGISTRY_TABLE}`,
      )) as
        | Array<{ blankCount?: unknown; invalidCount?: unknown }>
        | undefined;
      addIssue(issues, {
        code: "registry_blank_conversation_id",
        tableName: CONVERSATION_REGISTRY_TABLE,
        rowCount: toNonNegativeInt(regRows?.[0]?.blankCount),
      });
      addIssue(issues, {
        code: "registry_invalid_scope",
        tableName: CONVERSATION_REGISTRY_TABLE,
        rowCount: toNonNegativeInt(regRows?.[0]?.invalidCount),
      });
    }

    for (const store of CONVERSATION_CATALOG_TABLES) {
      if (!tables.has(store.catalogTable)) continue;
      if (registryExists) {
        const catRows = (await db.queryAsync(
          `SELECT SUM(CASE WHEN c.conversation_id IS NULL OR TRIM(c.conversation_id) = '' THEN 1 ELSE 0 END) AS blankCount,
                  SUM(CASE WHEN c.conversation_id IS NOT NULL AND TRIM(c.conversation_id) <> '' AND r.conversation_id IS NULL THEN 1 ELSE 0 END) AS missingCount
           FROM ${store.catalogTable} c
           LEFT JOIN ${CONVERSATION_REGISTRY_TABLE} r
             ON r.conversation_id = c.conversation_id`,
        )) as
          | Array<{ blankCount?: unknown; missingCount?: unknown }>
          | undefined;
        addIssue(issues, {
          code: "catalog_blank_conversation_id",
          tableName: store.catalogTable,
          system: store.system,
          rowCount: toNonNegativeInt(catRows?.[0]?.blankCount),
        });
        addIssue(issues, {
          code: "catalog_missing_registry_row",
          tableName: store.catalogTable,
          system: store.system,
          rowCount: toNonNegativeInt(catRows?.[0]?.missingCount),
        });
      } else {
        addIssue(issues, {
          code: "catalog_blank_conversation_id",
          tableName: store.catalogTable,
          system: store.system,
          rowCount: await countRows(
            db,
            `SELECT COUNT(*) AS rowCount
             FROM ${store.catalogTable}
             WHERE conversation_id IS NULL
                OR TRIM(conversation_id) = ''`,
          ),
        });
      }
    }

    const blankMsgIdCache = new Map<string, boolean>();
    const hasBlankMessageConversationId = async (
      messageTable: string,
    ): Promise<boolean> => {
      const cached = blankMsgIdCache.get(messageTable);
      if (cached !== undefined) return cached;
      const rows = (await db.queryAsync!(
        `SELECT 1 AS present
         FROM ${messageTable}
         WHERE conversation_id IS NULL OR TRIM(conversation_id) = ''
         LIMIT 1`,
      )) as Array<{ present?: unknown }> | undefined;
      const value = Boolean(rows?.length);
      blankMsgIdCache.set(messageTable, value);
      return value;
    };

    for (const store of SUMMARY_TABLES) {
      if (!tables.has(store.catalogTable) || !tables.has(store.messageTable)) {
        continue;
      }
      const hasBlank = await hasBlankMessageConversationId(store.messageTable);
      const summaryRows = hasBlank
        ? ((await db.queryAsync(
            `SELECT
               SUM(CASE WHEN COALESCE(c.first_user_title, '') <> COALESCE(${firstUserTitleSql(store.messageTable)}, '') THEN 1 ELSE 0 END) AS titleMismatch,
               SUM(CASE WHEN COALESCE(c.last_activity_at, 0) <> COALESCE(${lastActivitySql(store.messageTable, store.activityFallbackSql)}, 0) THEN 1 ELSE 0 END) AS activityMismatch,
               SUM(CASE WHEN COALESCE(c.user_turn_count, 0) <> ${userTurnCountSql(store.messageTable)} THEN 1 ELSE 0 END) AS turnMismatch
             FROM ${store.catalogTable} c`,
          )) as
            | Array<{
                titleMismatch?: unknown;
                activityMismatch?: unknown;
                turnMismatch?: unknown;
              }>
            | undefined)
        : ((await db.queryAsync(
            `WITH agg AS (
               SELECT conversation_id,
                      MAX(timestamp) AS max_ts,
                      SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END) AS user_turn_count,
                      MIN(CASE WHEN role = 'user' THEN timestamp END) AS first_user_ts
               FROM ${store.messageTable}
               GROUP BY conversation_id
             ),
             first_ids AS (
               SELECT m.conversation_id, MIN(m.id) AS first_id
               FROM agg a
               JOIN ${store.messageTable} m
                 ON m.conversation_id = a.conversation_id
                AND m.role = 'user'
                AND m.timestamp = a.first_user_ts
               WHERE a.first_user_ts IS NOT NULL
               GROUP BY m.conversation_id
             )
             SELECT
               SUM(CASE WHEN COALESCE(c.first_user_title, '') <> COALESCE(m0.text, '') THEN 1 ELSE 0 END) AS titleMismatch,
               SUM(CASE WHEN COALESCE(c.last_activity_at, 0) <> COALESCE(COALESCE(a.max_ts, ${store.activityFallbackSql}), 0) THEN 1 ELSE 0 END) AS activityMismatch,
               SUM(CASE WHEN COALESCE(c.user_turn_count, 0) <> COALESCE(a.user_turn_count, 0) THEN 1 ELSE 0 END) AS turnMismatch
             FROM ${store.catalogTable} c
             LEFT JOIN agg a ON a.conversation_id = c.conversation_id
             LEFT JOIN first_ids f ON f.conversation_id = c.conversation_id
             LEFT JOIN ${store.messageTable} m0 ON m0.id = f.first_id`,
          )) as
            | Array<{
                titleMismatch?: unknown;
                activityMismatch?: unknown;
                turnMismatch?: unknown;
              }>
            | undefined);
      addIssue(issues, {
        code: "catalog_summary_first_user_title_mismatch",
        tableName: store.catalogTable,
        system: store.system,
        rowCount: toNonNegativeInt(summaryRows?.[0]?.titleMismatch),
      });
      addIssue(issues, {
        code: "catalog_summary_last_activity_mismatch",
        tableName: store.catalogTable,
        system: store.system,
        rowCount: toNonNegativeInt(summaryRows?.[0]?.activityMismatch),
      });
      addIssue(issues, {
        code: "catalog_summary_user_turn_count_mismatch",
        tableName: store.catalogTable,
        system: store.system,
        rowCount: toNonNegativeInt(summaryRows?.[0]?.turnMismatch),
      });
    }

    for (const store of MESSAGE_TABLES) {
      if (!tables.has(store.messageTable)) continue;
      const hasBlank = await hasBlankMessageConversationId(store.messageTable);
      if (hasBlank) {
        addIssue(issues, {
          code: "message_blank_conversation_id",
          tableName: store.messageTable,
          system: store.system,
          rowCount: await countRows(
            db,
            `SELECT COUNT(*) AS rowCount
             FROM ${store.messageTable}
             WHERE conversation_id IS NULL
                OR TRIM(conversation_id) = ''`,
          ),
        });
      }

      const existingCatalogs = store.catalogTables.filter((t) => tables.has(t));
      if (existingCatalogs.length) {
        const joins = existingCatalogs
          .map(
            (catalogTable, index) =>
              `LEFT JOIN ${catalogTable} c${index}
               ON c${index}.conversation_id = g.conversation_id`,
          )
          .join("\n");
        const missingPredicates = existingCatalogs
          .map((_, index) => `c${index}.conversation_id IS NULL`)
          .join("\n               AND ");
        addIssue(issues, {
          code: "message_missing_catalog_row",
          tableName: store.messageTable,
          system: store.system,
          rowCount: await countRows(
            db,
            `WITH grouped AS (
               SELECT conversation_id, COUNT(*) AS cnt
               FROM ${store.messageTable}
               WHERE conversation_id IS NOT NULL
                 AND TRIM(conversation_id) <> ''
               GROUP BY conversation_id
             )
             SELECT COALESCE(SUM(g.cnt), 0) AS rowCount
             FROM grouped g
             ${joins}
             WHERE ${missingPredicates}`,
          ),
        });
      }
    }

  return {
    ok: issues.length === 0,
    issues,
  };
}

export async function repairConversationCatalogSummaries(
  system?: ConversationSystem,
): Promise<void> {
  const db = getZoteroDb();
  if (!db?.queryAsync) return;
  const scopeKey = system ?? "*";
  const tokenBefore = await readDbChangeToken(db);
  if (tokenBefore) {
    const byScope = lastCleanSummaryRepairToken.get(db);
    if (
      byScope &&
      (byScope.get(scopeKey) === tokenBefore ||
        byScope.get("*") === tokenBefore)
    ) {
      return;
    }
  }
  const tables = await listExistingTables(db);
  const blankMsgIdCache = new Map<string, boolean>();
  for (const store of SUMMARY_TABLES) {
    if (system && store.system !== system) continue;
    if (!tables.has(store.catalogTable) || !tables.has(store.messageTable)) {
      continue;
    }
    let hasBlank = blankMsgIdCache.get(store.messageTable);
    if (hasBlank === undefined) {
      const blankRows = (await db.queryAsync(
        `SELECT 1 AS present
         FROM ${store.messageTable}
         WHERE conversation_id IS NULL OR TRIM(conversation_id) = ''
         LIMIT 1`,
      )) as Array<{ present?: unknown }> | undefined;
      hasBlank = Boolean(blankRows?.length);
      blankMsgIdCache.set(store.messageTable, hasBlank);
    }
    if (hasBlank) {
      const titleExpr = firstUserTitleSql(store.messageTable);
      const activityExpr = lastActivitySql(
        store.messageTable,
        store.activityFallbackSql,
      );
      const turnsExpr = userTurnCountSql(store.messageTable);
      await db.queryAsync(
        `UPDATE ${store.catalogTable} AS c
         SET first_user_title = ${titleExpr},
             last_activity_at = ${activityExpr},
             user_turn_count = ${turnsExpr}
         WHERE c.first_user_title IS NOT ${titleExpr}
            OR c.last_activity_at IS NOT ${activityExpr}
            OR c.user_turn_count IS NOT ${turnsExpr}`,
      );
    } else {
      await db.queryAsync(
        `WITH agg AS (
           SELECT conversation_id,
                  MAX(timestamp) AS max_ts,
                  SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END) AS user_turn_count,
                  MIN(CASE WHEN role = 'user' THEN timestamp END) AS first_user_ts
           FROM ${store.messageTable}
           GROUP BY conversation_id
         ),
         first_ids AS (
           SELECT m.conversation_id, MIN(m.id) AS first_id
           FROM agg a
           JOIN ${store.messageTable} m
             ON m.conversation_id = a.conversation_id
            AND m.role = 'user'
            AND m.timestamp = a.first_user_ts
           WHERE a.first_user_ts IS NOT NULL
           GROUP BY m.conversation_id
         ),
         desired AS (
           SELECT c.rowid AS target_rowid,
                  m0.text AS next_title,
                  COALESCE(a.max_ts, ${store.activityFallbackSql}) AS next_activity,
                  COALESCE(a.user_turn_count, 0) AS next_turns
           FROM ${store.catalogTable} c
           LEFT JOIN agg a ON a.conversation_id = c.conversation_id
           LEFT JOIN first_ids f ON f.conversation_id = c.conversation_id
           LEFT JOIN ${store.messageTable} m0 ON m0.id = f.first_id
         )
         UPDATE ${store.catalogTable} AS c
         SET first_user_title = desired.next_title,
             last_activity_at = desired.next_activity,
             user_turn_count = desired.next_turns
         FROM desired
         WHERE c.rowid = desired.target_rowid
           AND (
             c.first_user_title IS NOT desired.next_title
             OR c.last_activity_at IS NOT desired.next_activity
             OR c.user_turn_count IS NOT desired.next_turns
           )`,
      );
    }
  }
  const tokenAfter = await readDbChangeToken(db);
  if (tokenAfter) {
    let byScope = lastCleanSummaryRepairToken.get(db);
    if (!byScope) {
      byScope = new Map();
      lastCleanSummaryRepairToken.set(db, byScope);
    }
    byScope.set(scopeKey, tokenAfter);
  }
}
