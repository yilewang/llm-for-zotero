import {
  getRuntimeKindKeyBand,
  UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE,
  UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
  isConversationKeyForKind,
  isEphemeralConversationKey,
} from "./conversationKeySpace";
import {
  buildConversationID,
  getCurrentProfileSignature,
  getRegisteredConversationScopesBatch,
  validateConversationScopeAgainstRegistered,
  type ConversationRegistryRow,
} from "./conversationRegistry";
import {
  CONVERSATION_SYSTEMS,
  normalizeConversationSystem,
  type ConversationSystem,
  type RuntimeConversationSystem,
} from "../core/conversations/conversationSystems";
import { CONVERSATION_STORE_TABLES_BY_SYSTEM } from "./conversationStore/storeTables";
import { positiveIntOrZero } from "../core/values";
import { getZoteroDb, tableExists, type ZoteroDb } from "../core/zoteroDb";

const UPSTREAM_TABLES = CONVERSATION_STORE_TABLES_BY_SYSTEM.upstream;

export const CONVERSATION_SEARCH_INDEX_TABLE =
  "llm_for_zotero_conversation_search_index";

export const CONVERSATION_SEARCH_BODY_CHAR_LIMIT = 200_000;

const SEARCH_INDEX_LIBRARY_INDEX =
  "llm_for_zotero_conversation_search_index_library_idx";
const SEARCH_INDEX_ACTIVE_LIBRARY_INDEX =
  "llm_for_zotero_conversation_search_index_active_library_idx";
const SEARCH_INDEX_LEGACY_KEY_INDEX =
  "llm_for_zotero_conversation_search_index_legacy_key_idx";

const initializedSearchIndexDbs = new WeakSet<object>();
const lastCleanSearchRefreshToken = new WeakMap<object, Map<string, string>>();
type IndexedSearchCoverage = {
  indexedRowCount: number;
  catalogRowCount: number;
  missingIndexedRowCount: number;
  staleIndexedRowCount: number;
  truncatedRowCount: number;
};
const searchCoverageCache = new WeakMap<
  object,
  { token: string; entries: Map<string, IndexedSearchCoverage> }
>();
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const CONTROL_CHAR_GLOBAL_PATTERN =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

async function readSearchDbChangeToken(db: ZoteroDb): Promise<string | null> {
  try {
    const tcRows = (await db.queryAsync?.(`SELECT total_changes() AS tc`)) as
      | Array<{ tc?: unknown }>
      | undefined;
    const dvRows = (await db.queryAsync?.(`PRAGMA data_version`)) as
      | Array<{ data_version?: unknown }>
      | undefined;
    const tc = Number(tcRows?.[0]?.tc);
    const dv = Number(dvRows?.[0]?.data_version);
    if (Number.isFinite(tc) && Number.isFinite(dv)) return `${tc}:${dv}`;
  } catch {
    // Non-SQLite mock DBs simply run the full refresh.
  }
  return null;
}

const MESSAGE_JOIN_CONDITION =
  "(m.conversation_key = c.conversation_key OR m.conversation_id = c.conversation_id)";

const FIRST_USER_MESSAGE_SQL = `(SELECT m0.text
  FROM {messageTable} m0
  WHERE (m0.conversation_key = c.conversation_key OR m0.conversation_id = c.conversation_id)
    AND m0.role = 'user'
  ORDER BY m0.timestamp ASC, m0.id ASC
  LIMIT 1)`;

export type ConversationSearchIndexMatch = {
  conversationID: string;
  conversationKey: number;
  system: ConversationSystem;
  kind: "global" | "paper";
  libraryID: number;
  paperItemID?: number;
  title: string;
  bodyText: string;
  lastActivityAt: number;
  userTurnCount: number;
  bodyTruncated?: boolean;
};

export type ConversationSearchIndexStatus =
  | "ready"
  | "empty"
  | "stale"
  | "truncated"
  | "unavailable";

export type ConversationSearchIndexResult = {
  matches: ConversationSearchIndexMatch[];
  status: ConversationSearchIndexStatus;
  indexedRowCount: number;
  catalogRowCount: number;
  staleIndexedRowCount: number;
  truncatedRowCount: number;
};

function normalizeText(value: unknown, maxLength = 2_000_000): string {
  if (typeof value !== "string") return "";
  const cleaned = CONTROL_CHAR_PATTERN.test(value)
    ? value.replace(CONTROL_CHAR_GLOBAL_PATTERN, " ")
    : value;
  const trimmed = cleaned.trim();
  return trimmed.length <= maxLength ? trimmed : trimmed.slice(0, maxLength);
}

function normalizeSystem(value: unknown): ConversationSystem | null {
  return typeof value === "string" ? normalizeConversationSystem(value) : null;
}

function normalizeKind(value: unknown): "global" | "paper" | null {
  return value === "global" || value === "paper" ? value : null;
}

function normalizeOptionalLimit(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.max(1, Math.min(500, Math.floor(parsed)));
}

function normalizeSearchQuery(value: unknown): string {
  return normalizeText(value, 512).replace(/\s+/g, " ").toLocaleLowerCase();
}

function tokenizeSearchQuery(value: unknown): string[] {
  const normalized = normalizeSearchQuery(value);
  if (!normalized) return [];
  return Array.from(
    new Set(
      normalized
        .split(/\s+/)
        .map((token) => token.trim())
        .filter(Boolean),
    ),
  );
}

function escapeLikeToken(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

type ParsedCanonicalConversationID = {
  profileSignature: string;
  system: ConversationSystem;
  kind: "global" | "paper";
  libraryID: number;
  paperItemID: number;
  conversationKey: number;
};

function parseCanonicalConversationID(
  conversationID: string,
): ParsedCanonicalConversationID | null {
  const match =
    /^lfz:([^:]+):([a-z_]+):(global|paper):lib-(\d+):paper-(\d+):legacy-(\d+)$/.exec(
      conversationID,
    );
  if (!match || !normalizeSystem(match[2])) return null;
  const [
    ,
    profileSignature,
    system,
    kind,
    libraryID,
    paperItemID,
    conversationKey,
  ] = match;
  return {
    profileSignature,
    system: system as ConversationSystem,
    kind: kind as "global" | "paper",
    libraryID: Number(libraryID),
    paperItemID: Number(paperItemID),
    conversationKey: Number(conversationKey),
  };
}

function canonicalConversationIDConflictsWithScope(params: {
  conversationID: string;
  profileSignature: string;
  system: ConversationSystem;
  kind: "global" | "paper";
  libraryID: number;
  paperItemID?: number;
  conversationKey: number;
}): boolean {
  const parsed = parseCanonicalConversationID(params.conversationID);
  if (!parsed) return false;
  return (
    parsed.profileSignature !== params.profileSignature ||
    parsed.system !== params.system ||
    parsed.kind !== params.kind ||
    parsed.libraryID !== params.libraryID ||
    parsed.paperItemID !==
      (params.kind === "paper" ? params.paperItemID || 0 : 0) ||
    parsed.conversationKey !== params.conversationKey
  );
}

async function getTableInfo(
  db: ZoteroDb,
  tableName: string,
): Promise<Array<{ name?: unknown; pk?: unknown }>> {
  return ((await db.queryAsync?.(`PRAGMA table_info(${tableName})`)) ||
    []) as Array<{ name?: unknown; pk?: unknown }>;
}

async function dropSearchIndexCache(db: ZoteroDb): Promise<void> {
  await db.queryAsync?.(
    `DROP TABLE IF EXISTS ${CONVERSATION_SEARCH_INDEX_TABLE}`,
  );
}

async function ensureSearchIndexSchema(db: ZoteroDb): Promise<void> {
  if (!(await tableExists(db, CONVERSATION_SEARCH_INDEX_TABLE))) return;
  const columns = await getTableInfo(db, CONVERSATION_SEARCH_INDEX_TABLE);
  const searchKeyColumn = columns.find(
    (column) => column.name === "search_key",
  );
  const conversationIDColumn = columns.find(
    (column) => column.name === "conversation_id",
  );
  if (!searchKeyColumn || Number(searchKeyColumn.pk || 0) <= 0) {
    await dropSearchIndexCache(db);
    return;
  }
  if (Number(conversationIDColumn?.pk || 0) > 0) {
    await dropSearchIndexCache(db);
  }
}

export async function initConversationSearchIndexStore(): Promise<boolean> {
  const db = getZoteroDb();
  if (!db?.queryAsync) return false;
  if (initializedSearchIndexDbs.has(db)) return true;
  await ensureSearchIndexSchema(db);
  await db.queryAsync(
    `CREATE TABLE IF NOT EXISTS ${CONVERSATION_SEARCH_INDEX_TABLE} (
      search_key TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      legacy_conversation_key INTEGER NOT NULL,
      system TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('global', 'paper')),
      library_id INTEGER NOT NULL,
      paper_item_id INTEGER,
      title TEXT,
      body_text TEXT NOT NULL,
      last_activity_at INTEGER NOT NULL,
      user_turn_count INTEGER NOT NULL,
      indexed_at INTEGER NOT NULL
    )`,
  );
  await db.queryAsync(
    `CREATE INDEX IF NOT EXISTS ${SEARCH_INDEX_LIBRARY_INDEX}
     ON ${CONVERSATION_SEARCH_INDEX_TABLE}
       (system, library_id, user_turn_count, last_activity_at DESC)`,
  );
  await db.queryAsync(
    `CREATE INDEX IF NOT EXISTS ${SEARCH_INDEX_ACTIVE_LIBRARY_INDEX}
     ON ${CONVERSATION_SEARCH_INDEX_TABLE}
       (system, library_id, last_activity_at DESC, legacy_conversation_key DESC)
     WHERE user_turn_count > 0`,
  );
  await db.queryAsync(
    `CREATE INDEX IF NOT EXISTS ${SEARCH_INDEX_LEGACY_KEY_INDEX}
     ON ${CONVERSATION_SEARCH_INDEX_TABLE}
       (system, legacy_conversation_key)`,
  );
  initializedSearchIndexDbs.add(db);
  return true;
}

const SEARCH_INDEX_UPSERT_CONFLICT_SQL = `ON CONFLICT(search_key) DO UPDATE SET
       conversation_id = excluded.conversation_id,
       legacy_conversation_key = excluded.legacy_conversation_key,
       system = excluded.system,
       kind = excluded.kind,
       library_id = excluded.library_id,
       paper_item_id = excluded.paper_item_id,
       title = excluded.title,
       body_text = excluded.body_text,
       last_activity_at = excluded.last_activity_at,
       user_turn_count = excluded.user_turn_count,
       indexed_at = excluded.indexed_at
     WHERE ${CONVERSATION_SEARCH_INDEX_TABLE}.conversation_id IS NOT excluded.conversation_id
        OR ${CONVERSATION_SEARCH_INDEX_TABLE}.legacy_conversation_key IS NOT excluded.legacy_conversation_key
        OR ${CONVERSATION_SEARCH_INDEX_TABLE}.system IS NOT excluded.system
        OR ${CONVERSATION_SEARCH_INDEX_TABLE}.kind IS NOT excluded.kind
        OR ${CONVERSATION_SEARCH_INDEX_TABLE}.library_id IS NOT excluded.library_id
        OR ${CONVERSATION_SEARCH_INDEX_TABLE}.paper_item_id IS NOT excluded.paper_item_id
        OR ${CONVERSATION_SEARCH_INDEX_TABLE}.title IS NOT excluded.title
        OR ${CONVERSATION_SEARCH_INDEX_TABLE}.body_text IS NOT excluded.body_text
        OR ${CONVERSATION_SEARCH_INDEX_TABLE}.last_activity_at IS NOT excluded.last_activity_at
        OR ${CONVERSATION_SEARCH_INDEX_TABLE}.user_turn_count IS NOT excluded.user_turn_count`;

async function refreshCatalogIntoSearchIndex(params: {
  system: ConversationSystem;
  catalogTable: string;
  messageTable: string;
  kindSql: string;
  paperItemIDSql: string;
  activitySql: string;
  activityFallbackSql: string;
  groupBySql: string;
  validitySql?: string;
  filterSql?: string;
  filterParams?: unknown[];
}): Promise<void> {
  const db = getZoteroDb();
  if (!db?.queryAsync) return;
  if (
    !(await tableExists(db, params.catalogTable)) ||
    !(await tableExists(db, params.messageTable))
  ) {
    return;
  }
  // Full-catalog refreshes use a single-pass CTE over the message table (no
  // MULTI-INDEX OR and no correlated FIRST_USER_MESSAGE_SQL subquery) whenever
  // all message rows already align on conversation_id. Single-conversation
  // refreshes keep the indexed filter predicate directly.
  let canUseSinglePassCte = !params.filterSql;
  if (canUseSinglePassCte) {
    const mismatchRows = (await db.queryAsync(
      `SELECT 1 AS present
       FROM ${params.messageTable} m
       LEFT JOIN ${params.catalogTable} c
         ON c.conversation_key = m.conversation_key
       WHERE m.conversation_id IS NULL
          OR TRIM(m.conversation_id) = ''
          OR (c.conversation_id IS NOT NULL AND m.conversation_id <> c.conversation_id)
       LIMIT 1`,
    )) as Array<{ present?: unknown }> | undefined;
    canUseSinglePassCte = !mismatchRows?.length;
  }
  if (canUseSinglePassCte) {
    await db.queryAsync(
      `WITH agg AS (
         SELECT conversation_id,
                SUBSTR(COALESCE(GROUP_CONCAT(SUBSTR(text, 1, ?), char(10)), ''), 1, ?) AS body_text,
                MAX(timestamp) AS max_ts,
                MIN(CASE WHEN role = 'user' THEN timestamp END) AS first_user_ts,
                COALESCE(SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END), 0) AS user_turn_count
         FROM ${params.messageTable}
         GROUP BY conversation_id
       ),
       first_user_ids AS (
         SELECT a.conversation_id,
                MIN(m.id) AS first_user_id
         FROM ${params.catalogTable} c
         JOIN agg a
           ON a.conversation_id = c.conversation_id
         JOIN ${params.messageTable} m
           ON m.conversation_id = a.conversation_id
          AND m.role = 'user'
          AND m.timestamp = a.first_user_ts
         WHERE (c.title IS NULL OR TRIM(c.title) = '')
           AND a.first_user_ts IS NOT NULL
         GROUP BY a.conversation_id
       )
       INSERT INTO ${CONVERSATION_SEARCH_INDEX_TABLE}
         (search_key, conversation_id, legacy_conversation_key, system, kind, library_id, paper_item_id, title, body_text, last_activity_at, user_turn_count, indexed_at)
       SELECT ? || ':' || c.conversation_key,
              c.conversation_id,
              c.conversation_key,
              ?,
              ${params.kindSql},
              c.library_id,
              ${params.paperItemIDSql},
              COALESCE(NULLIF(TRIM(c.title), ''), fu.text, ''),
              COALESCE(a.body_text, ''),
              COALESCE(a.max_ts, ${params.activityFallbackSql}),
              COALESCE(a.user_turn_count, 0),
              ?
       FROM ${params.catalogTable} c
       LEFT JOIN agg a
         ON a.conversation_id = c.conversation_id
       LEFT JOIN first_user_ids fui
         ON fui.conversation_id = c.conversation_id
       LEFT JOIN ${params.messageTable} fu
         ON fu.id = fui.first_user_id
       WHERE c.conversation_id IS NOT NULL
         AND TRIM(c.conversation_id) <> ''
         AND c.library_id > 0
         ${params.validitySql ? `AND (${params.validitySql})` : ""}
       ${SEARCH_INDEX_UPSERT_CONFLICT_SQL}`,
      [
        CONVERSATION_SEARCH_BODY_CHAR_LIMIT,
        CONVERSATION_SEARCH_BODY_CHAR_LIMIT,
        params.system,
        params.system,
        Date.now(),
      ],
    );
    return;
  }
  const firstUserMessageSql = FIRST_USER_MESSAGE_SQL.replace(
    /\{messageTable\}/g,
    params.messageTable,
  );
  await db.queryAsync(
    `INSERT INTO ${CONVERSATION_SEARCH_INDEX_TABLE}
      (search_key, conversation_id, legacy_conversation_key, system, kind, library_id, paper_item_id, title, body_text, last_activity_at, user_turn_count, indexed_at)
     SELECT ? || ':' || c.conversation_key,
            c.conversation_id,
            c.conversation_key,
            ?,
            ${params.kindSql},
            c.library_id,
            ${params.paperItemIDSql},
            COALESCE(NULLIF(TRIM(c.title), ''), ${firstUserMessageSql}, ''),
            SUBSTR(COALESCE(GROUP_CONCAT(SUBSTR(m.text, 1, ?), char(10)), ''), 1, ?),
            ${params.activitySql},
            COALESCE(SUM(CASE WHEN m.role = 'user' THEN 1 ELSE 0 END), 0),
            ?
     FROM ${params.catalogTable} c
     LEFT JOIN ${params.messageTable} m
       ON ${MESSAGE_JOIN_CONDITION}
     WHERE c.conversation_id IS NOT NULL
       AND TRIM(c.conversation_id) <> ''
       AND c.library_id > 0
       ${params.validitySql ? `AND (${params.validitySql})` : ""}
       ${params.filterSql ? `AND (${params.filterSql})` : ""}
     GROUP BY ${params.groupBySql}
     ${SEARCH_INDEX_UPSERT_CONFLICT_SQL}`,
    [
      params.system,
      params.system,
      CONVERSATION_SEARCH_BODY_CHAR_LIMIT,
      CONVERSATION_SEARCH_BODY_CHAR_LIMIT,
      Date.now(),
      ...(params.filterParams || []),
    ],
  );
}

function buildCatalogConversationFilter(params: {
  conversationID?: string;
  conversationKey?: number;
}): { filterSql?: string; filterParams?: unknown[] } {
  const conversationID =
    typeof params.conversationID === "string"
      ? normalizeText(params.conversationID, 512)
      : "";
  if (conversationID) {
    return {
      filterSql: "c.conversation_id = ?",
      filterParams: [conversationID],
    };
  }
  const conversationKey = positiveIntOrZero(params.conversationKey);
  if (conversationKey) {
    return {
      filterSql: "c.conversation_key = ?",
      filterParams: [conversationKey],
    };
  }
  return {};
}

type SearchIndexCatalogDescriptor = {
  tableName: string;
  validitySql: string;
};

const UPSTREAM_GLOBAL_VALIDITY_SQL = [
  `c.conversation_key >= ${UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE}`,
  `c.conversation_key < ${UPSTREAM_RUNTIME_CONVERSATION_KEY_END}`,
  // Ephemeral webchat sessions never belong in history search.
  "COALESCE(c.webchat_session, 0) = 0",
].join(" AND ");

const UPSTREAM_PAPER_VALIDITY_SQL = [
  "c.conversation_key > 0",
  `c.conversation_key < ${UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE}`,
  "c.paper_item_id IS NOT NULL",
  "c.paper_item_id > 0",
  "c.session_version IS NOT NULL",
  "c.session_version > 0",
  // Ephemeral webchat sessions never belong in history search.
  "COALESCE(c.webchat_session, 0) = 0",
].join(" AND ");

/** A runtime catalog row is valid when its key sits in its kind's band. */
function runtimeValiditySql(system: RuntimeConversationSystem): string {
  const global = getRuntimeKindKeyBand(system, "global");
  const paper = getRuntimeKindKeyBand(system, "paper");
  return [
    "(",
    "  (",
    "    c.kind = 'global'",
    `    AND c.conversation_key >= ${global.start}`,
    `    AND c.conversation_key < ${global.endExclusive}`,
    "  )",
    "  OR",
    "  (",
    "    c.kind = 'paper'",
    `    AND c.conversation_key >= ${paper.start}`,
    `    AND c.conversation_key < ${paper.endExclusive}`,
    "    AND c.paper_item_id IS NOT NULL",
    "    AND c.paper_item_id > 0",
    "  )",
    ")",
  ].join("\n");
}

function getCoverageCatalogDescriptors(
  system: ConversationSystem,
): SearchIndexCatalogDescriptor[] {
  if (system === "upstream") {
    return [
      {
        tableName: UPSTREAM_TABLES.catalogTables.global,
        validitySql: UPSTREAM_GLOBAL_VALIDITY_SQL,
      },
      {
        tableName: UPSTREAM_TABLES.catalogTables.paper,
        validitySql: UPSTREAM_PAPER_VALIDITY_SQL,
      },
    ];
  }
  return [
    {
      tableName:
        CONVERSATION_STORE_TABLES_BY_SYSTEM[system].catalogTables.global,
      validitySql: runtimeValiditySql(system),
    },
  ];
}

async function getExistingCatalogDescriptors(
  db: ZoteroDb,
  system: ConversationSystem,
): Promise<SearchIndexCatalogDescriptor[]> {
  const existingCatalogs: SearchIndexCatalogDescriptor[] = [];
  for (const catalog of getCoverageCatalogDescriptors(system)) {
    if (await tableExists(db, catalog.tableName))
      existingCatalogs.push(catalog);
  }
  return existingCatalogs;
}

function buildLiveCatalogUnionSql(
  catalogs: SearchIndexCatalogDescriptor[],
  params: { libraryScoped: boolean; requireUserTurns: boolean },
): string {
  return catalogs
    .map(
      (catalog) =>
        `SELECT c.conversation_key AS conversation_key,
                c.library_id AS library_id
         FROM ${catalog.tableName} c
         WHERE ${params.libraryScoped ? "c.library_id = ?" : "c.library_id > 0"}
           AND c.conversation_id IS NOT NULL
           AND TRIM(c.conversation_id) <> ''
           ${params.requireUserTurns ? "AND COALESCE(c.user_turn_count, 0) > 0" : ""}
           AND (${catalog.validitySql})`,
    )
    .join("\nUNION ALL\n");
}

async function getLiveCatalogSearchFilter(params: {
  db: ZoteroDb;
  system: ConversationSystem;
  libraryID: number;
  indexAlias: string;
}): Promise<{ sql: string; params: unknown[] } | null> {
  const existingCatalogs = await getExistingCatalogDescriptors(
    params.db,
    params.system,
  );
  if (!existingCatalogs.length) return null;
  const catalogUnion = buildLiveCatalogUnionSql(existingCatalogs, {
    libraryScoped: true,
    requireUserTurns: true,
  });
  return {
    sql: `EXISTS (
         SELECT 1
         FROM (${catalogUnion}) live_catalog
         WHERE live_catalog.conversation_key = ${params.indexAlias}.legacy_conversation_key
           AND live_catalog.library_id = ${params.indexAlias}.library_id
       )`,
    params: existingCatalogs.map(() => params.libraryID),
  };
}

async function pruneStaleSearchRows(params: {
  system: ConversationSystem;
  catalogs: SearchIndexCatalogDescriptor[];
}): Promise<void> {
  const db = getZoteroDb();
  if (!db?.queryAsync) return;
  const existingCatalogs: SearchIndexCatalogDescriptor[] = [];
  for (const catalog of params.catalogs) {
    if (await tableExists(db, catalog.tableName))
      existingCatalogs.push(catalog);
  }
  if (!existingCatalogs.length) {
    await db.queryAsync(
      `DELETE FROM ${CONVERSATION_SEARCH_INDEX_TABLE}
       WHERE system = ?`,
      [params.system],
    );
    return;
  }
  const keepSql = buildLiveCatalogUnionSql(existingCatalogs, {
    libraryScoped: false,
    requireUserTurns: false,
  });
  await db.queryAsync(
    `DELETE FROM ${CONVERSATION_SEARCH_INDEX_TABLE}
     WHERE system = ?
       AND NOT EXISTS (
         SELECT 1
         FROM (${keepSql}) live_catalog
         WHERE live_catalog.conversation_key = ${CONVERSATION_SEARCH_INDEX_TABLE}.legacy_conversation_key
           AND live_catalog.library_id = ${CONVERSATION_SEARCH_INDEX_TABLE}.library_id
       )`,
    [params.system],
  );
}

export async function refreshConversationSearchIndexForSystem(
  system: ConversationSystem,
): Promise<boolean> {
  const initialized = await initConversationSearchIndexStore();
  if (!initialized) return false;
  const db = getZoteroDb();
  const tokenBefore = db ? await readSearchDbChangeToken(db) : null;
  if (db && tokenBefore) {
    const bySystem = lastCleanSearchRefreshToken.get(db);
    if (
      bySystem &&
      (bySystem.get(system) === tokenBefore ||
        bySystem.get("*") === tokenBefore)
    ) {
      return true;
    }
  }
  if (system === "upstream") {
    await refreshCatalogIntoSearchIndex({
      system,
      catalogTable: UPSTREAM_TABLES.catalogTables.global,
      messageTable: UPSTREAM_TABLES.messageTable,
      kindSql: "'global'",
      paperItemIDSql: "NULL",
      activitySql: "COALESCE(MAX(m.timestamp), c.created_at)",
      activityFallbackSql: "c.created_at",
      groupBySql:
        "c.conversation_id, c.conversation_key, c.library_id, c.created_at, c.title",
      validitySql: UPSTREAM_GLOBAL_VALIDITY_SQL,
    });
    await refreshCatalogIntoSearchIndex({
      system,
      catalogTable: UPSTREAM_TABLES.catalogTables.paper,
      messageTable: UPSTREAM_TABLES.messageTable,
      kindSql: "'paper'",
      paperItemIDSql: "c.paper_item_id",
      activitySql: "COALESCE(MAX(m.timestamp), c.created_at)",
      activityFallbackSql: "c.created_at",
      groupBySql:
        "c.conversation_id, c.conversation_key, c.library_id, c.paper_item_id, c.created_at, c.title",
      validitySql: UPSTREAM_PAPER_VALIDITY_SQL,
    });
    await pruneStaleSearchRows({
      system,
      catalogs: getCoverageCatalogDescriptors(system),
    });
  } else {
    const runtimeTables = CONVERSATION_STORE_TABLES_BY_SYSTEM[system];
    const catalogTable = runtimeTables.catalogTables.global;
    const messageTable = runtimeTables.messageTable;
    await refreshCatalogIntoSearchIndex({
      system,
      catalogTable,
      messageTable,
      kindSql: "c.kind",
      paperItemIDSql: "c.paper_item_id",
      activitySql: "COALESCE(MAX(m.timestamp), c.updated_at, c.created_at)",
      activityFallbackSql: "c.updated_at, c.created_at",
      groupBySql:
        "c.conversation_id, c.conversation_key, c.library_id, c.kind, c.paper_item_id, c.created_at, c.updated_at, c.title",
      validitySql: runtimeValiditySql(system),
    });
    await pruneStaleSearchRows({
      system,
      catalogs: getCoverageCatalogDescriptors(system),
    });
  }
  const tokenAfter = db ? await readSearchDbChangeToken(db) : null;
  if (db && tokenAfter) {
    let bySystem = lastCleanSearchRefreshToken.get(db);
    if (!bySystem) {
      bySystem = new Map();
      lastCleanSearchRefreshToken.set(db, bySystem);
    }
    bySystem.set(system, tokenAfter);
  }
  return true;
}

export async function refreshConversationSearchIndexForConversation(params: {
  system: ConversationSystem;
  conversationID?: string;
  conversationKey?: number;
}): Promise<boolean> {
  const system = normalizeSystem(params.system);
  if (!system) return false;
  // A temporary side chat's key (reserved band) is never indexed.
  if (
    params.conversationKey !== undefined &&
    isEphemeralConversationKey(params.conversationKey)
  ) {
    return false;
  }
  const filter = buildCatalogConversationFilter(params);
  if (!filter.filterSql) return false;
  const initialized = await initConversationSearchIndexStore();
  if (!initialized) return false;
  const db = getZoteroDb();
  const isGlobalUpstream =
    system === "upstream" &&
    params.conversationKey !== undefined &&
    isConversationKeyForKind("upstream", "global", params.conversationKey);
  const isPaperUpstream =
    system === "upstream" &&
    params.conversationKey !== undefined &&
    isConversationKeyForKind("upstream", "paper", params.conversationKey);
  const catalogsToCheck: Array<{ table: string; validitySql: string }> = [];
  if (system === "upstream") {
    if (!isPaperUpstream) {
      catalogsToCheck.push({
        table: UPSTREAM_TABLES.catalogTables.global,
        validitySql: UPSTREAM_GLOBAL_VALIDITY_SQL,
      });
      await refreshCatalogIntoSearchIndex({
        system,
        catalogTable: UPSTREAM_TABLES.catalogTables.global,
        messageTable: UPSTREAM_TABLES.messageTable,
        kindSql: "'global'",
        paperItemIDSql: "NULL",
        activitySql: "COALESCE(MAX(m.timestamp), c.created_at)",
        activityFallbackSql: "c.created_at",
        groupBySql:
          "c.conversation_id, c.conversation_key, c.library_id, c.created_at, c.title",
        validitySql: UPSTREAM_GLOBAL_VALIDITY_SQL,
        ...filter,
      });
    }
    if (!isGlobalUpstream) {
      catalogsToCheck.push({
        table: UPSTREAM_TABLES.catalogTables.paper,
        validitySql: UPSTREAM_PAPER_VALIDITY_SQL,
      });
      await refreshCatalogIntoSearchIndex({
        system,
        catalogTable: UPSTREAM_TABLES.catalogTables.paper,
        messageTable: UPSTREAM_TABLES.messageTable,
        kindSql: "'paper'",
        paperItemIDSql: "c.paper_item_id",
        activitySql: "COALESCE(MAX(m.timestamp), c.created_at)",
        activityFallbackSql: "c.created_at",
        groupBySql:
          "c.conversation_id, c.conversation_key, c.library_id, c.paper_item_id, c.created_at, c.title",
        validitySql: UPSTREAM_PAPER_VALIDITY_SQL,
        ...filter,
      });
    }
  } else {
    const runtimeTables = CONVERSATION_STORE_TABLES_BY_SYSTEM[system];
    const catalogTable = runtimeTables.catalogTables.global;
    const messageTable = runtimeTables.messageTable;
    const validitySql = runtimeValiditySql(system);
    catalogsToCheck.push({ table: catalogTable, validitySql });
    await refreshCatalogIntoSearchIndex({
      system,
      catalogTable,
      messageTable,
      kindSql: "c.kind",
      paperItemIDSql: "c.paper_item_id",
      activitySql: "COALESCE(MAX(m.timestamp), c.updated_at, c.created_at)",
      activityFallbackSql: "c.updated_at, c.created_at",
      groupBySql:
        "c.conversation_id, c.conversation_key, c.library_id, c.kind, c.paper_item_id, c.created_at, c.updated_at, c.title",
      validitySql,
      ...filter,
    });
  }
  // If the target conversation no longer satisfies catalog validity (e.g.
  // deleted or flipped to webchat_session = 1), remove any stale search row.
  if (db?.queryAsync && catalogsToCheck.length) {
    let stillLive = false;
    for (const cat of catalogsToCheck) {
      if (!(await tableExists(db, cat.table))) continue;
      const rows = (await db.queryAsync(
        `SELECT 1 AS present
         FROM ${cat.table} c
         WHERE c.conversation_id IS NOT NULL
           AND TRIM(c.conversation_id) <> ''
           AND c.library_id > 0
           AND (${cat.validitySql})
           AND (${filter.filterSql})
         LIMIT 1`,
        filter.filterParams || [],
      )) as Array<{ present?: unknown }> | undefined;
      if (rows?.length) {
        stillLive = true;
        break;
      }
    }
    if (!stillLive) {
      await deleteConversationSearchIndexRowInTransaction({
        system,
        conversationID: params.conversationID,
        conversationKey: params.conversationKey,
      });
    }
  }
  return true;
}

export async function deleteConversationSearchIndexRowInTransaction(params: {
  conversationID?: string;
  system?: ConversationSystem;
  conversationKey?: number;
}): Promise<boolean> {
  const db = getZoteroDb();
  if (!db?.queryAsync) return false;
  const conversationID =
    typeof params.conversationID === "string"
      ? normalizeText(params.conversationID, 512)
      : "";
  const system = normalizeSystem(params.system);
  const conversationKey = positiveIntOrZero(params.conversationKey);
  if (!conversationID && !conversationKey) return false;
  if (conversationID && conversationKey) {
    if (system) {
      await db.queryAsync(
        `DELETE FROM ${CONVERSATION_SEARCH_INDEX_TABLE}
         WHERE conversation_id = ?
            OR (system = ? AND legacy_conversation_key = ?)`,
        [conversationID, system, conversationKey],
      );
    } else {
      await db.queryAsync(
        `DELETE FROM ${CONVERSATION_SEARCH_INDEX_TABLE}
         WHERE conversation_id = ? OR legacy_conversation_key = ?`,
        [conversationID, conversationKey],
      );
    }
    return true;
  }
  if (conversationID) {
    await db.queryAsync(
      `DELETE FROM ${CONVERSATION_SEARCH_INDEX_TABLE}
       WHERE conversation_id = ?`,
      [conversationID],
    );
    return true;
  }
  if (system) {
    await db.queryAsync(
      `DELETE FROM ${CONVERSATION_SEARCH_INDEX_TABLE}
       WHERE system = ?
         AND legacy_conversation_key = ?`,
      [system, conversationKey],
    );
    return true;
  }
  await db.queryAsync(
    `DELETE FROM ${CONVERSATION_SEARCH_INDEX_TABLE}
     WHERE legacy_conversation_key = ?`,
    [conversationKey],
  );
  return true;
}

/**
 * Delete a search-index row outside a caller-owned transaction.
 *
 * Schema initialization is intentionally kept here. Destructive conversation
 * transactions must call `deleteConversationSearchIndexRowInTransaction`
 * instead after initializing the index, so a DDL statement can never be
 * nested inside the atomic local deletion.
 */
export async function deleteConversationSearchIndexRow(params: {
  conversationID?: string;
  system?: ConversationSystem;
  conversationKey?: number;
}): Promise<boolean> {
  const initialized = await initConversationSearchIndexStore();
  if (!initialized) return false;
  return deleteConversationSearchIndexRowInTransaction(params);
}

export async function refreshConversationSearchIndex(): Promise<boolean> {
  const initialized = await initConversationSearchIndexStore();
  if (!initialized) return false;
  const db = getZoteroDb();
  const tokenBefore = db ? await readSearchDbChangeToken(db) : null;
  if (db && tokenBefore) {
    const bySystem = lastCleanSearchRefreshToken.get(db);
    if (bySystem?.get("*") === tokenBefore) return true;
  }
  for (const system of CONVERSATION_SYSTEMS) {
    await refreshConversationSearchIndexForSystem(system);
  }
  const tokenAfter = db ? await readSearchDbChangeToken(db) : null;
  if (db && tokenAfter) {
    let bySystem = lastCleanSearchRefreshToken.get(db);
    if (!bySystem) {
      bySystem = new Map();
      lastCleanSearchRefreshToken.set(db, bySystem);
    }
    bySystem.set("*", tokenAfter);
  }
  return true;
}

async function getIndexedSearchCoverage(params: {
  system: ConversationSystem;
  libraryID: number;
  changeToken?: string | null;
}): Promise<IndexedSearchCoverage> {
  const db = getZoteroDb();
  if (!db?.queryAsync) {
    return {
      indexedRowCount: 0,
      catalogRowCount: 0,
      missingIndexedRowCount: 0,
      staleIndexedRowCount: 0,
      truncatedRowCount: 0,
    };
  }
  const cacheKey = `${params.system}:${params.libraryID}`;
  const changeToken =
    params.changeToken !== undefined
      ? params.changeToken
      : await readSearchDbChangeToken(db);
  if (changeToken) {
    const bucket = searchCoverageCache.get(db);
    if (bucket && bucket.token === changeToken) {
      const hit = bucket.entries.get(cacheKey);
      if (hit) return hit;
    }
  }
  const cacheAndReturn = (
    result: IndexedSearchCoverage,
  ): IndexedSearchCoverage => {
    if (changeToken) {
      let bucket = searchCoverageCache.get(db);
      if (!bucket || bucket.token !== changeToken) {
        bucket = { token: changeToken, entries: new Map() };
        searchCoverageCache.set(db, bucket);
      }
      bucket.entries.set(cacheKey, result);
    }
    return result;
  };
  const indexedRows = (await db.queryAsync(
    `SELECT COUNT(*) AS indexedRowCount,
            SUM(CASE WHEN LENGTH(COALESCE(body_text, '')) >= ? THEN 1 ELSE 0 END) AS truncatedRowCount
     FROM ${CONVERSATION_SEARCH_INDEX_TABLE}
     WHERE system = ?
       AND library_id = ?
       AND user_turn_count > 0`,
    [CONVERSATION_SEARCH_BODY_CHAR_LIMIT, params.system, params.libraryID],
  )) as
    | Array<{
        indexedRowCount?: unknown;
        truncatedRowCount?: unknown;
      }>
    | undefined;
  const indexedRowCount = positiveIntOrZero(indexedRows?.[0]?.indexedRowCount);
  const truncatedRowCount = positiveIntOrZero(
    indexedRows?.[0]?.truncatedRowCount,
  );

  const existingCatalogs = await getExistingCatalogDescriptors(
    db,
    params.system,
  );
  if (!existingCatalogs.length) {
    return cacheAndReturn({
      indexedRowCount,
      catalogRowCount: 0,
      missingIndexedRowCount: 0,
      staleIndexedRowCount: indexedRowCount,
      truncatedRowCount,
    });
  }
  const catalogUnion = buildLiveCatalogUnionSql(existingCatalogs, {
    libraryScoped: true,
    requireUserTurns: true,
  });
  const catalogParams = existingCatalogs.map(() => params.libraryID);
  // One index row per chat is looked up by (system, conversation key). The
  // unary plus keeps SQLite from choosing the library index for this join:
  // that index matches more of the terms, so the planner preferred it, and
  // then read every indexed chat of the library once per chat. Every history
  // search runs this check, so its time grew with the square of the number
  // of chats (1.6 s at 4,000 chats).
  const catalogRows = (await db.queryAsync(
    `SELECT COUNT(*) AS catalogRowCount,
            SUM(CASE WHEN si.search_key IS NULL THEN 1 ELSE 0 END) AS missingIndexedRowCount
     FROM (${catalogUnion}) c
     LEFT JOIN ${CONVERSATION_SEARCH_INDEX_TABLE} si
       ON si.system = ?
      AND si.legacy_conversation_key = c.conversation_key
      AND +si.library_id = c.library_id
      AND +si.user_turn_count > 0`,
    [...catalogParams, params.system],
  )) as
    | Array<{
        catalogRowCount?: unknown;
        missingIndexedRowCount?: unknown;
      }>
    | undefined;
  const staleRows = (await db.queryAsync(
    `SELECT COUNT(*) AS staleIndexedRowCount
     FROM ${CONVERSATION_SEARCH_INDEX_TABLE} si
     WHERE si.system = ?
       AND si.library_id = ?
       AND si.user_turn_count > 0
       AND NOT EXISTS (
         SELECT 1
         FROM (${catalogUnion}) live_catalog
         WHERE live_catalog.conversation_key = si.legacy_conversation_key
           AND live_catalog.library_id = si.library_id
       )`,
    [params.system, params.libraryID, ...catalogParams],
  )) as
    | Array<{
        staleIndexedRowCount?: unknown;
      }>
    | undefined;
  return cacheAndReturn({
    indexedRowCount,
    catalogRowCount: positiveIntOrZero(catalogRows?.[0]?.catalogRowCount),
    missingIndexedRowCount: positiveIntOrZero(
      catalogRows?.[0]?.missingIndexedRowCount,
    ),
    staleIndexedRowCount: positiveIntOrZero(
      staleRows?.[0]?.staleIndexedRowCount,
    ),
    truncatedRowCount,
  });
}

function normalizeMatch(
  row: Record<string, unknown>,
  registeredByKey: Map<number, ConversationRegistryRow>,
  hasDb: boolean,
  profileSignature: string,
): ConversationSearchIndexMatch | null {
  const conversationID = normalizeText(row.conversationID, 512);
  const conversationKey = positiveIntOrZero(row.conversationKey);
  const system = normalizeSystem(row.system);
  const kind = normalizeKind(row.kind);
  const libraryID = positiveIntOrZero(row.libraryID);
  const paperItemID = positiveIntOrZero(row.paperItemID);
  const lastActivityAt = Number(row.lastActivityAt);
  const userTurnCount = Number(row.userTurnCount);
  const bodyTruncated = Boolean(Number(row.bodyTruncated || 0));
  if (!conversationID || !conversationKey || !system || !kind || !libraryID) {
    return null;
  }
  if (kind === "paper" && !paperItemID) return null;
  if (!isConversationKeyForKind(system, kind, conversationKey)) return null;
  if (
    canonicalConversationIDConflictsWithScope({
      conversationID,
      profileSignature,
      conversationKey,
      system,
      kind,
      libraryID,
      paperItemID,
    })
  ) {
    return null;
  }
  const validation = validateConversationScopeAgainstRegistered(
    {
      conversationKey,
      system,
      kind,
      libraryID,
      paperItemID: kind === "paper" ? paperItemID : undefined,
    },
    registeredByKey.get(conversationKey) || null,
    { hasDb, profileSignature },
  );
  if (!validation.valid) return null;
  const canonicalConversationID =
    validation.registered?.conversationID ||
    validation.target?.conversationID ||
    buildConversationID({
      conversationKey,
      system,
      kind,
      libraryID,
      paperItemID: kind === "paper" ? paperItemID : undefined,
      profileSignature,
    });
  return {
    conversationID: canonicalConversationID,
    conversationKey,
    system,
    kind,
    libraryID,
    paperItemID: kind === "paper" ? paperItemID : undefined,
    title: normalizeText(row.title, 512),
    bodyText: normalizeText(row.bodyText),
    lastActivityAt: Number.isFinite(lastActivityAt)
      ? Math.max(0, Math.floor(lastActivityAt))
      : 0,
    userTurnCount: Number.isFinite(userTurnCount)
      ? Math.max(0, Math.floor(userTurnCount))
      : 0,
    ...(bodyTruncated ? { bodyTruncated: true } : {}),
  };
}

async function normalizeMatches(
  rows: Array<Record<string, unknown>> | undefined,
): Promise<ConversationSearchIndexMatch[]> {
  if (!rows?.length) return [];
  const keys: number[] = [];
  for (const row of rows) {
    const key = positiveIntOrZero(row.conversationKey);
    if (key) keys.push(key);
  }
  const registeredByKey = await getRegisteredConversationScopesBatch(keys);
  const hasDb = Boolean(getZoteroDb()?.queryAsync);
  const profileSignature = getCurrentProfileSignature();
  const matches: ConversationSearchIndexMatch[] = [];
  for (const row of rows) {
    const normalized = normalizeMatch(
      row,
      registeredByKey,
      hasDb,
      profileSignature,
    );
    if (normalized) matches.push(normalized);
  }
  return matches;
}

export async function searchConversationIndexWithStatus(params: {
  system: ConversationSystem;
  libraryID: number;
  query: string;
  limit?: number;
  refresh?: boolean;
  /**
   * Rows whose title or text contains every word (AND), not any word (OR).
   * The "paper chat" / "library chat" label is not matched in this mode.
   * The agent's past_chat_search collects its full matches this way, so a
   * common word cannot push an older full match past the limit.
   */
  matchAllWords?: boolean;
  /** Only paper chats of this Zotero item. */
  paperItemID?: number;
  /** Only rows whose last activity is at or after this time (ms). */
  minLastActivityAt?: number;
}): Promise<ConversationSearchIndexResult> {
  const system = normalizeSystem(params.system);
  const libraryID = positiveIntOrZero(params.libraryID);
  const tokens = tokenizeSearchQuery(params.query);
  if (!system || !libraryID || !tokens.length) {
    return {
      matches: [],
      status: "unavailable",
      indexedRowCount: 0,
      catalogRowCount: 0,
      staleIndexedRowCount: 0,
      truncatedRowCount: 0,
    };
  }
  const initialized = await initConversationSearchIndexStore();
  if (!initialized) {
    return {
      matches: [],
      status: "unavailable",
      indexedRowCount: 0,
      catalogRowCount: 0,
      staleIndexedRowCount: 0,
      truncatedRowCount: 0,
    };
  }
  if (params.refresh === true) {
    await refreshConversationSearchIndexForSystem(system);
  }
  const db = getZoteroDb();
  if (!db?.queryAsync) {
    return {
      matches: [],
      status: "unavailable",
      indexedRowCount: 0,
      catalogRowCount: 0,
      staleIndexedRowCount: 0,
      truncatedRowCount: 0,
    };
  }
  const coverageToken = await readSearchDbChangeToken(db);
  const coverage = await getIndexedSearchCoverage({
    system,
    libraryID,
    changeToken: coverageToken,
  });
  const tokenClauses: string[] = [];
  const queryParams: unknown[] = [system, libraryID];
  for (const token of tokens) {
    const pattern = `%${escapeLikeToken(token)}%`;
    if (params.matchAllWords) {
      tokenClauses.push(
        "(LOWER(COALESCE(si.title, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(si.body_text, '')) LIKE ? ESCAPE '\\')",
      );
      queryParams.push(pattern, pattern);
      continue;
    }
    const matchesGlobalLabel = "library chat".includes(token);
    const matchesPaperLabel = "paper chat".includes(token);
    if (matchesGlobalLabel && matchesPaperLabel) {
      tokenClauses.push("1 = 1");
      continue;
    }
    const labelClause = matchesGlobalLabel
      ? " OR si.kind = 'global'"
      : matchesPaperLabel
        ? " OR si.kind = 'paper'"
        : "";
    tokenClauses.push(
      `(LOWER(COALESCE(si.title, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(si.body_text, '')) LIKE ? ESCAPE '\\'${labelClause})`,
    );
    queryParams.push(pattern, pattern);
  }
  const limit = normalizeOptionalLimit(params.limit);
  const tokenFilterSql = tokenClauses.join(
    params.matchAllWords ? "\n        AND " : "\n        OR ",
  );
  const extraFilters: string[] = [];
  const paperItemID = positiveIntOrZero(params.paperItemID);
  if (paperItemID) {
    extraFilters.push("si.kind = 'paper' AND si.paper_item_id = ?");
    queryParams.push(paperItemID);
  }
  const minLastActivityAt = Number(params.minLastActivityAt);
  if (Number.isFinite(minLastActivityAt) && minLastActivityAt > 0) {
    extraFilters.push("si.last_activity_at >= ?");
    queryParams.push(Math.floor(minLastActivityAt));
  }
  const extraFilterSql = extraFilters
    .map((clause) => `\n       AND ${clause}`)
    .join("");
  const runSearchQuery = async (
    liveCatalogFilter: { sql: string; params: unknown[] } | null,
  ) =>
    (await db.queryAsync(
      `SELECT si.conversation_id AS conversationID,
            si.legacy_conversation_key AS conversationKey,
            si.system,
            si.kind,
            si.library_id AS libraryID,
            si.paper_item_id AS paperItemID,
            si.title,
            si.body_text AS bodyText,
            si.last_activity_at AS lastActivityAt,
            si.user_turn_count AS userTurnCount,
            CASE WHEN LENGTH(COALESCE(si.body_text, '')) >= ? THEN 1 ELSE 0 END AS bodyTruncated
     FROM ${CONVERSATION_SEARCH_INDEX_TABLE} si
     WHERE si.system = ?
       AND si.library_id = ?
       AND si.user_turn_count > 0
       AND (${tokenFilterSql})${extraFilterSql}${
         liveCatalogFilter ? `\n       AND ${liveCatalogFilter.sql}` : ""
       }
     ORDER BY si.last_activity_at DESC, si.legacy_conversation_key DESC
     ${limit ? "LIMIT ?" : ""}`,
      [
        CONVERSATION_SEARCH_BODY_CHAR_LIMIT,
        ...queryParams,
        ...(liveCatalogFilter ? liveCatalogFilter.params : []),
        ...(limit ? [limit] : []),
      ],
    )) as Array<Record<string, unknown>> | undefined;
  let rows: Array<Record<string, unknown>> | undefined = [];
  if (coverage.indexedRowCount > 0 && coverage.catalogRowCount > 0) {
    if (coverageToken && coverage.staleIndexedRowCount === 0) {
      rows = await runSearchQuery(null);
      const tokenAfter = await readSearchDbChangeToken(db);
      if (tokenAfter !== coverageToken) {
        const liveCatalogFilter = await getLiveCatalogSearchFilter({
          db,
          system,
          libraryID,
          indexAlias: "si",
        });
        rows = liveCatalogFilter ? await runSearchQuery(liveCatalogFilter) : [];
      }
    } else {
      const liveCatalogFilter = await getLiveCatalogSearchFilter({
        db,
        system,
        libraryID,
        indexAlias: "si",
      });
      rows = liveCatalogFilter ? await runSearchQuery(liveCatalogFilter) : [];
    }
  }
  const matches = await normalizeMatches(rows);
  const hasMissingIndexedRows =
    coverage.catalogRowCount > coverage.indexedRowCount ||
    coverage.missingIndexedRowCount > 0;
  const hasStaleIndexedRows = coverage.staleIndexedRowCount > 0;
  const status: ConversationSearchIndexStatus =
    coverage.indexedRowCount <= 0 && coverage.catalogRowCount > 0
      ? "empty"
      : hasMissingIndexedRows || hasStaleIndexedRows
        ? "stale"
        : coverage.truncatedRowCount > 0
          ? "truncated"
          : "ready";
  return {
    matches,
    status,
    indexedRowCount: coverage.indexedRowCount,
    catalogRowCount: coverage.catalogRowCount,
    staleIndexedRowCount: coverage.staleIndexedRowCount,
    truncatedRowCount: coverage.truncatedRowCount,
  };
}

export async function loadTruncatedConversationIndexMatches(params: {
  system: ConversationSystem;
  libraryID: number;
  limit?: number;
}): Promise<ConversationSearchIndexMatch[]> {
  const system = normalizeSystem(params.system);
  const libraryID = positiveIntOrZero(params.libraryID);
  if (!system || !libraryID) return [];
  const initialized = await initConversationSearchIndexStore();
  if (!initialized) return [];
  const db = getZoteroDb();
  if (!db?.queryAsync) return [];
  const limit = normalizeOptionalLimit(params.limit);
  const liveCatalogFilter = await getLiveCatalogSearchFilter({
    db,
    system,
    libraryID,
    indexAlias: "si",
  });
  if (!liveCatalogFilter) return [];
  const queryParams: unknown[] = [
    system,
    libraryID,
    CONVERSATION_SEARCH_BODY_CHAR_LIMIT,
    ...liveCatalogFilter.params,
  ];
  if (limit) queryParams.push(limit);
  const rows = (await db.queryAsync(
    `SELECT si.conversation_id AS conversationID,
            si.legacy_conversation_key AS conversationKey,
            si.system,
            si.kind,
            si.library_id AS libraryID,
            si.paper_item_id AS paperItemID,
            si.title,
            si.body_text AS bodyText,
            si.last_activity_at AS lastActivityAt,
            si.user_turn_count AS userTurnCount,
            1 AS bodyTruncated
     FROM ${CONVERSATION_SEARCH_INDEX_TABLE} si
     WHERE si.system = ?
       AND si.library_id = ?
       AND si.user_turn_count > 0
       AND LENGTH(COALESCE(si.body_text, '')) >= ?
       AND ${liveCatalogFilter.sql}
     ORDER BY si.last_activity_at DESC, si.legacy_conversation_key DESC
     ${limit ? "LIMIT ?" : ""}`,
    queryParams,
  )) as Array<Record<string, unknown>> | undefined;
  return await normalizeMatches(rows);
}
