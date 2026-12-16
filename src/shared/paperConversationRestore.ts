declare const Zotero: any;

import { config } from "../../package.json";
import {
  getCurrentProfileSignature,
  initConversationRegistryStore,
  registerPaperRestoreTargetInvalidationListener,
  type PaperRestoreTargetInvalidation,
} from "./conversationRegistry";
import {
  hasConversationSchemaMigration,
  markConversationSchemaMigrationApplied,
} from "./conversationSchemaMigrations";
import type { ConversationSystem } from "./types";
import { CONVERSATION_STORE_TABLES_BY_SYSTEM } from "./conversationStore/storeTables";
import {
  CONVERSATION_SYSTEMS,
  isConversationSystem,
} from "../core/conversations/conversationSystems";
import { positiveIntOrNull, trimmedString } from "../core/values";
import { getZoteroDb } from "../core/zoteroDb";

/** Only upstream paper conversations live in a catalog of their own. */
const UPSTREAM_PAPER_CATALOG_TABLE =
  CONVERSATION_STORE_TABLES_BY_SYSTEM.upstream.catalogTables.paper;

export type PaperRestoreScope = {
  system: ConversationSystem;
  libraryID: number;
  paperItemID: number;
  profileSignature?: string;
};

export type PaperRestoreRuntimeReadiness = {
  /** Whether each conversation system's store finished initializing. */
  storeReady: Readonly<Record<ConversationSystem, boolean>>;
};

type RestoreEntry = {
  conversationKey: number;
  instanceID: string;
};

type EligibleRegistryRow = RestoreEntry & {
  system: ConversationSystem;
  profileSignature: string;
  libraryID: number;
  paperItemID: number;
  isPaperRestoreTarget: boolean;
};

type LegacyCandidate = {
  conversationKey: number;
  libraryID: number;
  paperItemID: number;
  priority: number;
};

const REGISTRY_TABLE = "llm_for_zotero_conversation_registry";

const RUNTIME_CONFIG: Record<
  ConversationSystem,
  {
    /** The pref the selections moved out of; null for a runtime that never had one. */
    preference: string | null;
    migrationID: string;
    description: string;
  }
> = {
  upstream: {
    preference: "lastUsedPaperConversationMap",
    migrationID: "paper-restore-selection-v1:upstream",
    description: "Move upstream paper restore selections from preferences",
  },
  claude_code: {
    preference: "claudeCodePaperConversationMap",
    migrationID: "paper-restore-selection-v1:claude-code",
    description: "Move Claude Code paper restore selections from preferences",
  },
  codex: {
    preference: "codexAppServerPaperConversationMap",
    migrationID: "paper-restore-selection-v1:codex",
    description: "Move Codex paper restore selections from preferences",
  },
  antigravity: {
    preference: null,
    migrationID: "paper-restore-selection-v1:antigravity",
    description: "Antigravity paper restore selections start in the registry",
  },
};

const restoreCache = new Map<string, RestoreEntry>();
const committedRestoreCache = new Map<string, RestoreEntry>();
const scopeGenerations = new Map<string, number>();
const stagedStartupCandidates = new Map<string, LegacyCandidate>();
const writableSystems = new Set<ConversationSystem>();
const initializedSystems = new Set<ConversationSystem>();

let writeQueue: Promise<void> = Promise.resolve();
let acceptingWrites = true;
let unregisterRegistryInvalidation: (() => void) | null = null;
let shutdownPhase: {
  addBlocker?: (name: string, condition: () => Promise<void>) => void;
  removeBlocker?: (condition: () => Promise<void>) => void;
} | null = null;
let shutdownBlocker: (() => Promise<void>) | null = null;

function normalizeScope(
  scope: PaperRestoreScope,
): Required<PaperRestoreScope> | null {
  const libraryID = positiveIntOrNull(scope.libraryID);
  const paperItemID = positiveIntOrNull(scope.paperItemID);
  if (!libraryID || !paperItemID) return null;
  return {
    system: scope.system,
    libraryID,
    paperItemID,
    profileSignature:
      trimmedString(scope.profileSignature) || getCurrentProfileSignature(),
  };
}

function buildScopeKey(scope: Required<PaperRestoreScope>): string {
  return [
    scope.profileSignature,
    scope.system,
    scope.libraryID,
    scope.paperItemID,
  ].join(":");
}

function logRestoreError(message: string, error?: unknown): void {
  const suffix =
    error === undefined
      ? ""
      : `: ${error instanceof Error ? error.message : String(error)}`;
  Zotero?.debug?.(`[llm-for-zotero] ${message}${suffix}`);
}

function preferenceKey(system: ConversationSystem): string | null {
  const preference = RUNTIME_CONFIG[system].preference;
  return preference ? `${config.prefsPrefix}.${preference}` : null;
}

function readLegacyPreference(system: ConversationSystem): string {
  const key = preferenceKey(system);
  if (!key) return "";
  const value = Zotero?.Prefs?.get?.(key, true);
  return typeof value === "string" ? value.trim() : "";
}

function clearLegacyPreference(system: ConversationSystem): void {
  const key = preferenceKey(system);
  if (!key) return;
  if (typeof Zotero?.Prefs?.clear !== "function") {
    throw new Error("Zotero.Prefs.clear is unavailable");
  }
  Zotero.Prefs.clear(key, true);
}

async function requireExactlyOneChangedRow(
  queryAsync: (sql: string, params?: unknown[]) => Promise<unknown>,
): Promise<void> {
  const rows = (await queryAsync("SELECT changes() AS count")) as
    | Array<{ count?: unknown }>
    | undefined;
  if (Number(rows?.[0]?.count) !== 1) {
    throw new Error("Paper restore target changed before it could be marked");
  }
}

function parseLegacyPreference(
  system: ConversationSystem,
  raw: string,
  profileSignature: string,
): LegacyCandidate[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];

  const candidates = new Map<string, LegacyCandidate>();
  for (const [rawScope, rawConversationKey] of Object.entries(
    parsed as Record<string, unknown>,
  )) {
    const conversationKey = positiveIntOrNull(rawConversationKey);
    if (!conversationKey) continue;
    const parts = rawScope.split(":");
    let libraryID: number | null = null;
    let paperItemID: number | null = null;
    let priority = 0;
    if (system === "upstream" && parts.length === 2) {
      libraryID = positiveIntOrNull(parts[0]);
      paperItemID = positiveIntOrNull(parts[1]);
      priority = 2;
    } else if (system === "claude_code" && parts.length === 2) {
      libraryID = positiveIntOrNull(parts[0]);
      paperItemID = positiveIntOrNull(parts[1]);
      priority = 1;
    } else if (
      system !== "upstream" &&
      parts.length === 3 &&
      parts[0] === profileSignature
    ) {
      libraryID = positiveIntOrNull(parts[1]);
      paperItemID = positiveIntOrNull(parts[2]);
      priority = 2;
    }
    if (!libraryID || !paperItemID || !priority) continue;
    const scopeKey = `${libraryID}:${paperItemID}`;
    const current = candidates.get(scopeKey);
    if (!current || priority > current.priority) {
      candidates.set(scopeKey, {
        conversationKey,
        libraryID,
        paperItemID,
        priority,
      });
    }
  }
  return [...candidates.values()];
}

function getStagedStartupCandidates(
  system: ConversationSystem,
  profileSignature: string,
): LegacyCandidate[] {
  const prefix = `${profileSignature}:${system}:`;
  return [...stagedStartupCandidates.entries()]
    .filter(([key]) => key.startsWith(prefix))
    .map(([, candidate]) => candidate);
}

function mergeLegacyCandidates(
  legacy: LegacyCandidate[],
  staged: LegacyCandidate[],
): LegacyCandidate[] {
  const merged = new Map<string, LegacyCandidate>();
  for (const candidate of [...legacy, ...staged]) {
    const key = `${candidate.libraryID}:${candidate.paperItemID}`;
    const current = merged.get(key);
    if (!current || candidate.priority > current.priority) {
      merged.set(key, candidate);
    }
  }
  return [...merged.values()];
}

function eligibleRegistryScanSql(
  system: ConversationSystem,
  targetsOnly: boolean,
): string {
  const upstreamJoin =
    system === "upstream"
      ? `JOIN ${UPSTREAM_PAPER_CATALOG_TABLE} pc
           ON pc.conversation_key = r.legacy_conversation_key
          AND pc.library_id = r.library_id
          AND pc.paper_item_id = r.paper_item_id
          AND COALESCE(pc.webchat_session, 0) = 0`
      : "";
  return `SELECT r.instance_id AS instanceID,
                 r.legacy_conversation_key AS conversationKey,
                 r.system,
                 r.profile_signature AS profileSignature,
                 r.library_id AS libraryID,
                 r.paper_item_id AS paperItemID,
                 r.is_paper_restore_target AS isPaperRestoreTarget
          FROM ${REGISTRY_TABLE} r
          JOIN items i
            ON i.itemID = r.paper_item_id
           AND i.libraryID = r.library_id
          LEFT JOIN deletedItems di ON di.itemID = i.itemID
          ${upstreamJoin}
          WHERE r.profile_signature = ?
            AND r.system = ?
            AND r.kind = 'paper'
            AND r.valid = 1
            AND r.paper_item_id IS NOT NULL
            AND di.itemID IS NULL
            ${targetsOnly ? "AND r.is_paper_restore_target = 1" : ""}`;
}

function staleMarkerWhereSql(system: ConversationSystem): string {
  const upstreamPredicate =
    system === "upstream"
      ? `OR NOT EXISTS (
           SELECT 1
           FROM ${UPSTREAM_PAPER_CATALOG_TABLE} pc
           WHERE pc.conversation_key = ${REGISTRY_TABLE}.legacy_conversation_key
             AND pc.library_id = ${REGISTRY_TABLE}.library_id
             AND pc.paper_item_id = ${REGISTRY_TABLE}.paper_item_id
             AND COALESCE(pc.webchat_session, 0) = 0
         )`
      : "";
  return `WHERE profile_signature = ?
            AND system = ?
            AND is_paper_restore_target = 1
            AND (
              valid = 0
              OR kind <> 'paper'
              OR paper_item_id IS NULL
              OR NOT EXISTS (
                SELECT 1
                FROM items i
                WHERE i.itemID = ${REGISTRY_TABLE}.paper_item_id
                  AND i.libraryID = ${REGISTRY_TABLE}.library_id
              )
              OR EXISTS (
                SELECT 1
                FROM deletedItems di
                WHERE di.itemID = ${REGISTRY_TABLE}.paper_item_id
              )
              ${upstreamPredicate}
            )`;
}

function normalizeEligibleRows(rows: unknown): EligibleRegistryRow[] {
  if (!Array.isArray(rows)) return [];
  const normalized: EligibleRegistryRow[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const system = row.system;
    const conversationKey = positiveIntOrNull(row.conversationKey);
    const libraryID = positiveIntOrNull(row.libraryID);
    const paperItemID = positiveIntOrNull(row.paperItemID);
    const profileSignature = trimmedString(row.profileSignature);
    if (
      !isConversationSystem(system) ||
      !conversationKey ||
      !libraryID ||
      !paperItemID ||
      !profileSignature
    ) {
      continue;
    }
    normalized.push({
      instanceID: trimmedString(row.instanceID),
      conversationKey,
      system,
      profileSignature,
      libraryID,
      paperItemID,
      isPaperRestoreTarget: Number(row.isPaperRestoreTarget) === 1,
    });
  }
  return normalized;
}

function installCacheEntries(rows: Iterable<EligibleRegistryRow>): void {
  for (const row of rows) {
    const scopeKey = buildScopeKey(row);
    const entry = {
      conversationKey: row.conversationKey,
      instanceID: row.instanceID,
    };
    restoreCache.set(scopeKey, entry);
    committedRestoreCache.set(scopeKey, entry);
  }
}

function selectValidatedLegacyCandidates(
  system: ConversationSystem,
  profileSignature: string,
  candidates: LegacyCandidate[],
  rows: EligibleRegistryRow[],
): EligibleRegistryRow[] {
  if (!candidates.length) return [];
  const rowsByKey = new Map<number, EligibleRegistryRow>();
  for (const row of rows) rowsByKey.set(row.conversationKey, row);
  const selected: EligibleRegistryRow[] = [];
  for (const candidate of candidates) {
    const row = rowsByKey.get(candidate.conversationKey);
    if (
      !row ||
      row.system !== system ||
      row.profileSignature !== profileSignature ||
      row.libraryID !== candidate.libraryID ||
      row.paperItemID !== candidate.paperItemID
    ) {
      continue;
    }
    selected.push(row);
  }
  return selected;
}

async function initializeRuntime(
  system: ConversationSystem,
  profileSignature: string,
): Promise<void> {
  const db = getZoteroDb();
  if (!db?.queryAsync || !db.executeTransaction) {
    initializedSystems.add(system);
    logRestoreError(
      `Paper restore selection unavailable for ${system}: Zotero DB is unavailable`,
    );
    return;
  }
  const runtime = RUNTIME_CONFIG[system];
  const migrationApplied = await hasConversationSchemaMigration(
    runtime.migrationID,
  );
  const legacyCandidates = migrationApplied
    ? []
    : mergeLegacyCandidates(
        parseLegacyPreference(
          system,
          readLegacyPreference(system),
          profileSignature,
        ),
        getStagedStartupCandidates(system, profileSignature),
      );
  const scope = [profileSignature, system];

  let eligibleRows: EligibleRegistryRow[];
  try {
    eligibleRows = normalizeEligibleRows(
      await db.queryAsync(
        eligibleRegistryScanSql(system, migrationApplied),
        scope,
      ),
    );
  } catch (error) {
    initializedSystems.add(system);
    logRestoreError(
      `Paper restore selection scan failed for ${system}; retaining its legacy preference`,
      error,
    );
    return;
  }

  const validatedLegacy = selectValidatedLegacyCandidates(
    system,
    profileSignature,
    legacyCandidates,
    eligibleRows,
  );
  try {
    const where = staleMarkerWhereSql(system);
    // Most launches only read existing targets. Avoid waiting on Zotero's
    // writer for an empty repair. Recheck the predicate inside any write.
    const stale = migrationApplied
      ? await db.queryAsync(
          `SELECT 1 FROM ${REGISTRY_TABLE} ${where} LIMIT 1`,
          scope,
        )
      : null;
    if (!Array.isArray(stale) || stale.length) {
      await db.executeTransaction(async () => {
        await db.queryAsync(
          `UPDATE ${REGISTRY_TABLE} SET is_paper_restore_target = 0 ${where}`,
          scope,
        );
        if (!migrationApplied) {
          for (const row of validatedLegacy) {
            await db.queryAsync?.(
              `UPDATE ${REGISTRY_TABLE}
             SET is_paper_restore_target = 0
             WHERE profile_signature = ?
               AND system = ?
               AND library_id = ?
               AND paper_item_id = ?
               AND kind = 'paper'`,
              [profileSignature, system, row.libraryID, row.paperItemID],
            );
            await db.queryAsync?.(
              `UPDATE ${REGISTRY_TABLE}
             SET is_paper_restore_target = 1
             WHERE legacy_conversation_key = ?
               AND instance_id = ?
               AND profile_signature = ?
               AND system = ?
               AND library_id = ?
               AND paper_item_id = ?
               AND kind = 'paper'
               AND valid = 1`,
              [
                row.conversationKey,
                row.instanceID,
                profileSignature,
                system,
                row.libraryID,
                row.paperItemID,
              ],
            );
            await requireExactlyOneChangedRow(db.queryAsync!.bind(db));
          }
          await markConversationSchemaMigrationApplied(
            runtime.migrationID,
            runtime.description,
          );
        }
      });
    }
  } catch (error) {
    installCacheEntries(eligibleRows.filter((row) => row.isPaperRestoreTarget));
    installCacheEntries(validatedLegacy);
    initializedSystems.add(system);
    logRestoreError(
      `Paper restore selection migration failed for ${system}; using validated legacy state read-only for this session`,
      error,
    );
    return;
  }

  const selectedRows = migrationApplied
    ? eligibleRows.filter((row) => row.isPaperRestoreTarget)
    : validatedLegacy;
  installCacheEntries(selectedRows);
  initializedSystems.add(system);
  writableSystems.add(system);
  try {
    clearLegacyPreference(system);
  } catch (error) {
    logRestoreError(
      `Paper restore selection migration committed for ${system}, but its legacy preference could not be cleared`,
      error,
    );
  }
}

function installRegistryInvalidationListener(): void {
  if (unregisterRegistryInvalidation) return;
  unregisterRegistryInvalidation =
    registerPaperRestoreTargetInvalidationListener((target) =>
      invalidatePaperRestoreTargetCache(
        target,
        target.conversationKey,
        target.instanceID || undefined,
      ),
    );
}

function resolveShutdownPhase(): typeof shutdownPhase {
  try {
    const chromeUtils = (globalThis as { ChromeUtils?: any }).ChromeUtils;
    const module = chromeUtils?.importESModule?.(
      "resource://gre/modules/AsyncShutdown.sys.mjs",
    );
    return module?.AsyncShutdown?.profileBeforeChange || null;
  } catch (error) {
    logRestoreError(
      "Could not register the paper restore shutdown blocker",
      error,
    );
    return null;
  }
}

function installShutdownBlocker(): void {
  if (shutdownBlocker) return;
  shutdownPhase = resolveShutdownPhase();
  if (!shutdownPhase?.addBlocker) return;
  shutdownBlocker = async () => {
    beginPaperRestoreSelectionShutdown();
    await flushPaperRestoreSelectionWrites();
  };
  shutdownPhase.addBlocker(
    "LLM for Zotero: flush paper conversation restore selections",
    shutdownBlocker,
  );
}

export async function initializePaperRestoreSelections(
  readiness: PaperRestoreRuntimeReadiness,
): Promise<void> {
  acceptingWrites = true;
  const readySystems: ConversationSystem[] = CONVERSATION_SYSTEMS.filter(
    (system) => readiness.storeReady[system],
  );
  for (const [key] of stagedStartupCandidates) {
    const system = key.split(":")[1] as ConversationSystem | undefined;
    if (system && !readySystems.includes(system)) {
      stagedStartupCandidates.delete(key);
    }
  }
  try {
    await initConversationRegistryStore();
  } catch (error) {
    for (const system of readySystems) {
      initializedSystems.add(system);
      logRestoreError(
        `Paper restore selection schema initialization failed for ${system}; retaining its legacy preference`,
        error,
      );
    }
    return;
  }
  installRegistryInvalidationListener();
  installShutdownBlocker();
  const profileSignature = getCurrentProfileSignature();
  for (const system of readySystems) {
    try {
      await initializeRuntime(system, profileSignature);
    } catch (error) {
      initializedSystems.add(system);
      logRestoreError(
        `Paper restore selection initialization failed for ${system}; retaining its legacy preference`,
        error,
      );
    } finally {
      const prefix = `${profileSignature}:${system}:`;
      for (const [key] of stagedStartupCandidates) {
        if (key.startsWith(prefix)) stagedStartupCandidates.delete(key);
      }
    }
  }
}

export function stagePaperRestoreTargetForStartup(
  scope: PaperRestoreScope,
  conversationKey: number,
): void {
  const normalized = normalizeScope(scope);
  const normalizedKey = positiveIntOrNull(conversationKey);
  if (!normalized || !normalizedKey) return;
  if (initializedSystems.has(normalized.system)) {
    logRestoreError(
      `Ignored late startup paper restore candidate for ${normalized.system}`,
    );
    return;
  }
  stagedStartupCandidates.set(buildScopeKey(normalized), {
    conversationKey: normalizedKey,
    libraryID: normalized.libraryID,
    paperItemID: normalized.paperItemID,
    priority: 3,
  });
}

export function getPaperRestoreTarget(scope: PaperRestoreScope): number | null {
  const normalized = normalizeScope(scope);
  if (!normalized || !initializedSystems.has(normalized.system)) return null;
  return restoreCache.get(buildScopeKey(normalized))?.conversationKey || null;
}

function enqueueWrite(
  label: string,
  run: () => Promise<void>,
  onFailure?: () => void,
): void {
  const attempt = writeQueue.then(run, run);
  writeQueue = attempt.catch((error) => {
    onFailure?.();
    logRestoreError(label, error);
  });
}

async function persistScopeSelection(
  scope: Required<PaperRestoreScope>,
  conversationKey: number | null,
): Promise<RestoreEntry | null> {
  const db = getZoteroDb();
  if (!db?.queryAsync || !db.executeTransaction) {
    throw new Error("Zotero DB is unavailable");
  }
  let selected: RestoreEntry | null = null;
  let ineligible = false;
  // An ineligible conversation is an expected refusal, not a failure: the
  // transaction ends without writing and the refusal is raised after it.
  // Throwing inside would roll back every statement that ran on the shared
  // connection meanwhile, including Zotero's own temporary tables (the item
  // list builds its search results in one, and loses them).
  await db.executeTransaction(async () => {
    if (conversationKey) {
      const upstreamJoin =
        scope.system === "upstream"
          ? `JOIN ${UPSTREAM_PAPER_CATALOG_TABLE} pc
               ON pc.conversation_key = r.legacy_conversation_key
              AND pc.library_id = r.library_id
              AND pc.paper_item_id = r.paper_item_id
              AND COALESCE(pc.webchat_session, 0) = 0`
          : "";
      const rows = normalizeEligibleRows(
        await db.queryAsync?.(
          `SELECT r.instance_id AS instanceID,
                  r.legacy_conversation_key AS conversationKey,
                  r.system,
                  r.profile_signature AS profileSignature,
                  r.library_id AS libraryID,
                  r.paper_item_id AS paperItemID,
                  r.is_paper_restore_target AS isPaperRestoreTarget
           FROM ${REGISTRY_TABLE} r
           JOIN items i
             ON i.itemID = r.paper_item_id
            AND i.libraryID = r.library_id
           LEFT JOIN deletedItems di ON di.itemID = i.itemID
           ${upstreamJoin}
           WHERE r.legacy_conversation_key = ?
             AND r.profile_signature = ?
             AND r.system = ?
             AND r.kind = 'paper'
             AND r.library_id = ?
             AND r.paper_item_id = ?
             AND r.valid = 1
             AND di.itemID IS NULL
           LIMIT 1`,
          [
            conversationKey,
            scope.profileSignature,
            scope.system,
            scope.libraryID,
            scope.paperItemID,
          ],
        ),
      );
      const row = rows[0];
      if (!row) {
        ineligible = true;
        return;
      }
      selected = {
        conversationKey: row.conversationKey,
        instanceID: row.instanceID,
      };
    }
    await db.queryAsync?.(
      `UPDATE ${REGISTRY_TABLE}
       SET is_paper_restore_target = 0
       WHERE profile_signature = ?
         AND system = ?
         AND library_id = ?
         AND paper_item_id = ?
         AND kind = 'paper'
         AND is_paper_restore_target = 1`,
      [
        scope.profileSignature,
        scope.system,
        scope.libraryID,
        scope.paperItemID,
      ],
    );
    if (selected) {
      await db.queryAsync?.(
        `UPDATE ${REGISTRY_TABLE}
         SET is_paper_restore_target = 1
         WHERE legacy_conversation_key = ?
           AND instance_id = ?
           AND profile_signature = ?
           AND system = ?
           AND library_id = ?
           AND paper_item_id = ?
           AND kind = 'paper'
           AND valid = 1`,
        [
          selected.conversationKey,
          selected.instanceID,
          scope.profileSignature,
          scope.system,
          scope.libraryID,
          scope.paperItemID,
        ],
      );
      await requireExactlyOneChangedRow(db.queryAsync!.bind(db));
    }
  });
  if (ineligible) {
    throw new Error("Conversation is not an eligible paper restore target");
  }
  return selected;
}

export function rememberPaperRestoreTarget(
  scope: PaperRestoreScope,
  conversationKey: number,
): void {
  const normalized = normalizeScope({
    system: scope.system,
    libraryID: scope.libraryID,
    paperItemID: Number(scope.paperItemID),
    profileSignature: scope.profileSignature,
  });
  const normalizedKey = positiveIntOrNull(conversationKey);
  if (!normalized || !normalizedKey) return;
  if (!acceptingWrites || !writableSystems.has(normalized.system)) {
    logRestoreError(
      `Ignored paper restore selection before ${normalized.system} initialization`,
    );
    return;
  }
  const scopeKey = buildScopeKey(normalized);
  if (restoreCache.get(scopeKey)?.conversationKey === normalizedKey) return;
  const generation = (scopeGenerations.get(scopeKey) || 0) + 1;
  scopeGenerations.set(scopeKey, generation);
  restoreCache.set(scopeKey, {
    conversationKey: normalizedKey,
    instanceID: "",
  });
  enqueueWrite(
    `Could not persist paper restore selection for ${normalized.system}/${normalized.libraryID}/${normalized.paperItemID}`,
    async () => {
      const selected = await persistScopeSelection(normalized, normalizedKey);
      if (!selected) throw new Error("Restore target was not persisted");
      committedRestoreCache.set(scopeKey, selected);
      if (scopeGenerations.get(scopeKey) === generation) {
        restoreCache.set(scopeKey, selected);
      }
    },
    () => {
      if (scopeGenerations.get(scopeKey) !== generation) return;
      const committed = committedRestoreCache.get(scopeKey);
      if (committed) restoreCache.set(scopeKey, committed);
      else restoreCache.delete(scopeKey);
    },
  );
}

export function forgetPaperRestoreTarget(
  scope: PaperRestoreScope,
  expectedKey?: number,
): void {
  const normalized = normalizeScope(scope);
  if (!normalized) return;
  const scopeKey = buildScopeKey(normalized);
  const current = restoreCache.get(scopeKey);
  const normalizedExpected = positiveIntOrNull(expectedKey);
  if (normalizedExpected && current?.conversationKey !== normalizedExpected)
    return;
  if (!current) return;
  if (!acceptingWrites || !writableSystems.has(normalized.system)) return;
  const generation = (scopeGenerations.get(scopeKey) || 0) + 1;
  scopeGenerations.set(scopeKey, generation);
  restoreCache.delete(scopeKey);
  enqueueWrite(
    `Could not clear paper restore selection for ${normalized.system}/${normalized.libraryID}/${normalized.paperItemID}`,
    async () => {
      await persistScopeSelection(normalized, null);
      committedRestoreCache.delete(scopeKey);
    },
    () => {
      if (scopeGenerations.get(scopeKey) !== generation) return;
      const committed = committedRestoreCache.get(scopeKey);
      if (committed) restoreCache.set(scopeKey, committed);
    },
  );
}

export function invalidatePaperRestoreTargetCache(
  scope: PaperRestoreScope | PaperRestoreTargetInvalidation,
  expectedKey: number,
  expectedInstanceID?: string,
): void {
  const normalized = normalizeScope({
    system: scope.system,
    libraryID: scope.libraryID,
    paperItemID: Number(scope.paperItemID),
    profileSignature: scope.profileSignature,
  });
  const normalizedExpected = positiveIntOrNull(expectedKey);
  if (!normalized || !normalizedExpected) return;
  const scopeKey = buildScopeKey(normalized);
  const current = restoreCache.get(scopeKey);
  if (!current || current.conversationKey !== normalizedExpected) return;
  const instanceID = trimmedString(expectedInstanceID);
  if (instanceID && current.instanceID !== instanceID) return;
  restoreCache.delete(scopeKey);
  const committed = committedRestoreCache.get(scopeKey);
  if (
    committed?.conversationKey === normalizedExpected &&
    (!instanceID || committed.instanceID === instanceID)
  ) {
    committedRestoreCache.delete(scopeKey);
  }
  scopeGenerations.set(scopeKey, (scopeGenerations.get(scopeKey) || 0) + 1);
}

export function forgetPaperRestoreTargetsForItems(itemIDs: number[]): void {
  if (!itemIDs.length) return;
  const itemIDSet = new Set(itemIDs);
  const affectedScopeKeys = new Set<string>();
  for (const scopeKey of new Set([
    ...restoreCache.keys(),
    ...committedRestoreCache.keys(),
  ])) {
    const paperItemID = positiveIntOrNull(scopeKey.split(":").at(-1));
    if (!paperItemID || !itemIDSet.has(paperItemID)) continue;
    affectedScopeKeys.add(scopeKey);
    restoreCache.delete(scopeKey);
    committedRestoreCache.delete(scopeKey);
    scopeGenerations.set(scopeKey, (scopeGenerations.get(scopeKey) || 0) + 1);
  }
  if (!acceptingWrites || !writableSystems.size) return;
  const placeholders = itemIDs.map(() => "?").join(", ");
  enqueueWrite(
    "Could not clear paper restore selections for removed Zotero items",
    async () => {
      const db = getZoteroDb();
      if (!db?.queryAsync || !db.executeTransaction) {
        throw new Error("Zotero DB is unavailable");
      }
      await db.executeTransaction(async () => {
        await db.queryAsync?.(
          `UPDATE ${REGISTRY_TABLE}
           SET is_paper_restore_target = 0
           WHERE paper_item_id IN (${placeholders})
             AND kind = 'paper'
             AND is_paper_restore_target = 1`,
          itemIDs,
        );
      });
      for (const scopeKey of affectedScopeKeys) {
        committedRestoreCache.delete(scopeKey);
      }
    },
  );
}

export async function clearPaperRestoreTargetsForWorkflowTests(): Promise<void> {
  await flushPaperRestoreSelectionWrites();
  const profileSignature = getCurrentProfileSignature();
  for (const scopeKey of [...restoreCache.keys()]) {
    if (!scopeKey.startsWith(`${profileSignature}:`)) continue;
    restoreCache.delete(scopeKey);
    committedRestoreCache.delete(scopeKey);
    scopeGenerations.delete(scopeKey);
  }
  const db = getZoteroDb();
  if (!db?.queryAsync || !db.executeTransaction) return;
  await db.executeTransaction(async () => {
    await db.queryAsync?.(
      `UPDATE ${REGISTRY_TABLE}
       SET is_paper_restore_target = 0
       WHERE profile_signature = ?
         AND kind = 'paper'
         AND is_paper_restore_target = 1`,
      [profileSignature],
    );
  });
}

export function beginPaperRestoreSelectionShutdown(): void {
  acceptingWrites = false;
}

export async function flushPaperRestoreSelectionWrites(): Promise<void> {
  await writeQueue;
}

export async function shutdownPaperRestoreSelections(): Promise<void> {
  beginPaperRestoreSelectionShutdown();
  await flushPaperRestoreSelectionWrites();
  if (shutdownBlocker && shutdownPhase?.removeBlocker) {
    shutdownPhase.removeBlocker(shutdownBlocker);
  }
  shutdownBlocker = null;
  shutdownPhase = null;
  unregisterRegistryInvalidation?.();
  unregisterRegistryInvalidation = null;
  restoreCache.clear();
  committedRestoreCache.clear();
  scopeGenerations.clear();
  stagedStartupCandidates.clear();
  writableSystems.clear();
  initializedSystems.clear();
}
