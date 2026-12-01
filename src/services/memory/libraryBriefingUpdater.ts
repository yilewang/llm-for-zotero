import { appLogger } from "../../core/logging";
import {
  isMemoryEnabled,
  readMemoryFile,
  readMemoryState,
  writeMemoryFile,
  writeMemoryState,
} from "../../utils/memoryFiles";
import {
  getDefaultModelEntry,
  getLastUsedModelEntryId,
  getModelEntryById,
  type RuntimeModelEntry,
} from "../../utils/modelProviders";
import {
  callUtilityLLM,
  describeUtilityLLMFailure,
  type UtilityLLMParams,
} from "../../utils/utilityLLM";
import { libraryIndexService } from "../libraryIndexService";
import {
  zoteroChangeDispatcher,
  type ZoteroChangeEvent,
} from "../zoteroChangeDispatcher";
import {
  BRIEFING_DRAFT_INSTRUCTIONS,
  buildBriefingDraftInput,
  buildCollectionTree,
  describeLibraryDrift,
  libraryFingerprint,
  parseBriefingDraft,
  renderLibraryBriefing,
  validateBriefingPaths,
  type LibraryFingerprint,
} from "./libraryBriefing";

/**
 * Keeps `library.md` in step with the library.
 *
 * - Refresh (the icon on the Memory card) rebuilds the briefing now.
 * - The plugin also watches the library: when collections are added, renamed
 *   or removed, or many items arrive, it updates the briefing on its own once
 *   the library has been quiet for a minute. Finding the change needs no
 *   model call; only the update does.
 *
 * Drafting is one model call over the library's structure, with the model
 * loaded in the chat panel (the one its model menu last chose). The update keeps the briefing's lines that are still true
 * (the model is told to), and the result is checked so every collection it
 * names exists. It is saved like any other memory edit, so it shows in the
 * card's History with Undo.
 */

const STATE_NAME = "library-briefing";
const QUIET_MS = 60_000;
const DRAFT_TIMEOUT_MS = 120_000;
const DRAFT_OUTPUT_TOKENS = 2_000;

export type LibraryBriefingState = {
  fingerprint: LibraryFingerprint;
  updatedAt: number;
  reason: "refresh" | "auto";
  /** What had changed in the library, for "after 1 new collection, …". */
  changes: string[];
};

export type LibraryBriefingStatus = {
  running: boolean;
  /** The last failure, in words; cleared by the next success. */
  error?: string;
};

let status: LibraryBriefingStatus = { running: false };
const statusListeners = new Set<(status: LibraryBriefingStatus) => void>();

export function getLibraryBriefingStatus(): LibraryBriefingStatus {
  return status;
}

export function onLibraryBriefingStatus(
  listener: (status: LibraryBriefingStatus) => void,
): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function setStatus(next: LibraryBriefingStatus): void {
  status = next;
  for (const listener of Array.from(statusListeners)) {
    try {
      listener(status);
    } catch {
      /* a listener's failure is its own */
    }
  }
}

/**
 * The model the chat panel has loaded: what its model menu last chose, or
 * the first configured model when it never chose one.
 */
export function briefingModelEntry(): RuntimeModelEntry | null {
  return getModelEntryById(getLastUsedModelEntryId()) || getDefaultModelEntry();
}

export function readLibraryBriefingState(): Promise<LibraryBriefingState | null> {
  return readMemoryState<LibraryBriefingState>(STATE_NAME);
}

function userLibraryID(): number {
  return Zotero.Libraries.userLibraryID;
}

export type RefreshLibraryBriefingResult =
  | { ok: true; changed: boolean; dropped: string[] }
  | { ok: false; error: string };

let running: Promise<RefreshLibraryBriefingResult> | null = null;

/**
 * Rebuilds `library.md` from the library now. A refresh already running is
 * joined rather than started twice.
 */
export function refreshLibraryBriefing(
  options: {
    reason?: "refresh" | "auto";
    /** Test seam: replaces the model call. */
    llmCall?: UtilityLLMParams["llmCall"];
  } = {},
): Promise<RefreshLibraryBriefingResult> {
  if (running) return running;
  running = (async () => {
    setStatus({ running: true });
    try {
      const result = await draftAndSave(options.reason || "refresh", options);
      setStatus(
        result.ok
          ? { running: false }
          : { running: false, error: result.error },
      );
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatus({ running: false, error: message });
      return { ok: false as const, error: message };
    } finally {
      running = null;
    }
  })();
  return running;
}

async function draftAndSave(
  reason: "refresh" | "auto",
  options: { llmCall?: UtilityLLMParams["llmCall"] },
): Promise<RefreshLibraryBriefingResult> {
  const entry = briefingModelEntry();
  if (!options.llmCall && (!entry || entry.authMode === "webchat")) {
    return {
      ok: false,
      error:
        "Choose an API model in the chat panel to refresh the library briefing.",
    };
  }
  const snapshot = await libraryIndexService.getSnapshot(userLibraryID());
  const tree = buildCollectionTree(snapshot);
  const fingerprint = libraryFingerprint(tree);
  const previous = await readLibraryBriefingState();
  const changes = previous
    ? describeLibraryDrift(previous.fingerprint, fingerprint)
    : [];
  const current = await readMemoryFile("library");
  const result = await callUtilityLLM({
    prompt: buildBriefingDraftInput({
      snapshot,
      tree,
      currentBriefing: current,
      changes,
    }),
    systemMessages: [BRIEFING_DRAFT_INSTRUCTIONS],
    model: entry?.model || "briefing-test-model",
    apiBase: entry?.apiBase,
    apiKey: entry?.apiKey,
    authMode: entry?.authMode === "webchat" ? undefined : entry?.authMode,
    providerProtocol: entry?.providerProtocol,
    jsonBudget: DRAFT_OUTPUT_TOKENS,
    timeoutMs: DRAFT_TIMEOUT_MS,
    allowImplicitConnection: true,
    llmCall: options.llmCall,
  });
  if (!result.ok) {
    const detail = describeUtilityLLMFailure(result);
    appLogger.warn(`LLM: library briefing draft failed: ${detail}`);
    return { ok: false, error: `The model could not draft it (${detail}).` };
  }
  const parsed = parseBriefingDraft(result.text);
  if (!parsed) {
    return { ok: false, error: "The model's answer could not be read." };
  }
  const { briefing, dropped } = validateBriefingPaths(parsed, tree);
  const version = await writeMemoryFile(
    "library",
    renderLibraryBriefing(briefing),
    "refresh",
  );
  const state: LibraryBriefingState = {
    fingerprint,
    updatedAt: Date.now(),
    reason,
    changes,
  };
  await writeMemoryState(STATE_NAME, state);
  return { ok: true, changed: Boolean(version), dropped };
}

/**
 * Compares the library with the briefing's last fingerprint and updates the
 * briefing when something worth it changed. A library with no briefing yet
 * is left alone: the first draft is the user's choice (the Refresh icon).
 */
export async function checkLibraryBriefingDrift(
  options: { llmCall?: UtilityLLMParams["llmCall"] } = {},
): Promise<"updated" | "unchanged" | "skipped" | "failed"> {
  if (!isMemoryEnabled() || running) return "skipped";
  if (!(await readMemoryFile("library")).trim()) return "skipped";
  const snapshot = await libraryIndexService.getSnapshot(userLibraryID());
  const fingerprint = libraryFingerprint(buildCollectionTree(snapshot));
  const previous = await readLibraryBriefingState();
  if (!previous) {
    // A briefing written by hand: start watching from the library as it is.
    await writeMemoryState(STATE_NAME, {
      fingerprint,
      updatedAt: Date.now(),
      reason: "refresh",
      changes: [],
    } satisfies LibraryBriefingState);
    return "unchanged";
  }
  if (!describeLibraryDrift(previous.fingerprint, fingerprint).length) {
    return "unchanged";
  }
  const result = await refreshLibraryBriefing({ reason: "auto", ...options });
  return result.ok ? "updated" : "failed";
}

const WATCHED_TYPES = new Set([
  "collection",
  "collection-item",
  "item",
  "trash",
]);
let quietTimer: ReturnType<typeof setTimeout> | null = null;

/** Starts watching the library; returns a stop function. */
export function startLibraryBriefingWatcher(): () => void {
  const unsubscribe = zoteroChangeDispatcher.subscribe(
    "memory-library-briefing",
    (change: ZoteroChangeEvent) => {
      if (!WATCHED_TYPES.has(change.type)) return;
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(() => {
        quietTimer = null;
        void checkLibraryBriefingDrift().catch((error) =>
          appLogger.warn(
            `LLM: library briefing check failed: ${String(error)}`,
          ),
        );
      }, QUIET_MS);
    },
  );
  return () => {
    unsubscribe();
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = null;
  };
}
