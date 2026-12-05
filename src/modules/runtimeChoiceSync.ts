/**
 * Sync section for which runtimes (Claude Code, Codex, Antigravity) the user
 * wants on.
 *
 * Each runtime is a program that must be installed and signed in on every
 * computer, so its on/off switch stays this computer's own (classed
 * `device`). What travels is the wish: one record per runtime, on or off,
 * dated when the user flipped the switch (syncService records the time). A
 * computer applies a wish through the runtime's own switch owner, the same
 * path as Settings: it turns a runtime on only when it finds the runtime's
 * program here, and turns it off always. For a runtime left off for a
 * missing program the wish is kept, and the next start of Zotero checks
 * again, so installing the program later is enough.
 *
 * Codex's Zotero MCP entry in its own config file is never written here: the
 * user adds it once per computer from Settings.
 */
import { config } from "../../package.json";
import { applyClaudeCodeModePreferenceChange } from "../claudeCode/bootstrapGate";
import { resolveClaudeBridgeBinary } from "../claudeCode/bridgeBinaries";
import {
  getClaudeBridgeNodePathPref,
  getClaudeCliPathPref,
} from "../claudeCode/prefs";
import { applyCodexAppServerModePreferenceChange } from "../codexAppServer/modePreference";
import { getConfiguredCodexAppServerBinaryPath } from "../codexAppServer/binaryPath";
import { applyAntigravityModePreferenceChange } from "../antigravity/modePreference";
import { resolveAgyBinary } from "../antigravity/agyProcess";
import { getAntigravityBinaryPathPref } from "../antigravity/prefs";
import { appLogger } from "../core/logging";
import {
  RUNTIME_CONVERSATION_SYSTEMS,
  RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS,
  isRuntimeConversationSystem,
  type RuntimeConversationSystem,
} from "../core/conversations/conversationSystems";
import { prefChangedAt } from "../services/sync/syncEngine";
import type {
  LocalSyncItem,
  LocalSyncSnapshot,
  SyncChange,
  SyncSection,
} from "../services/sync/syncSection";
import { isRuntimeConversationSystemEnabled } from "../shared/conversationSystemPrefs";
import { resolveCodexBinary } from "../utils/codexAppServerProcess";
import { pathExists } from "../utils/geckoFs";
import { loadGeckoSubprocess } from "../utils/geckoSubprocess";

const SECTION_ID = "runtimes";
/** Wishes received from other computers, kept so a start can check again. */
const WANTED_PREF = `${config.prefsPrefix}.syncRuntimeWanted`;

type RuntimeOwner = {
  /** Whether the runtime's program is on this computer. */
  isProgramHere(): Promise<boolean>;
  /** Flips the switch the way Settings does. */
  setEnabled(enabled: boolean): Promise<void>;
};

async function found(lookUp: () => Promise<string>): Promise<boolean> {
  try {
    return Boolean(await lookUp());
  } catch {
    return false;
  }
}

const OWNERS: Record<RuntimeConversationSystem, RuntimeOwner> = {
  claude_code: {
    async isProgramHere() {
      let Subprocess: ReturnType<typeof loadGeckoSubprocess>;
      try {
        Subprocess = loadGeckoSubprocess();
      } catch {
        return false;
      }
      return (
        (await found(() =>
          resolveClaudeBridgeBinary(
            "node",
            getClaudeBridgeNodePathPref(),
            Subprocess,
          ),
        )) &&
        (await found(() =>
          resolveClaudeBridgeBinary(
            "claude",
            getClaudeCliPathPref(),
            Subprocess,
          ),
        ))
      );
    },
    setEnabled: (enabled) =>
      applyClaudeCodeModePreferenceChange(enabled, () => undefined),
  },
  codex: {
    isProgramHere: () =>
      found(async () => {
        const path = await resolveCodexBinary(
          getConfiguredCodexAppServerBinaryPath(),
        );
        return path && (await pathExists(path)) ? path : "";
      }),
    setEnabled: async (enabled) =>
      applyCodexAppServerModePreferenceChange(enabled),
  },
  antigravity: {
    isProgramHere: () =>
      found(() => resolveAgyBinary(getAntigravityBinaryPathPref())),
    setEnabled: (enabled) => applyAntigravityModePreferenceChange(enabled),
  },
};

type Wish = { on: boolean; at: number };

/** The wishes received from other computers, dated when they arrived. */
function readReceived(): Partial<Record<RuntimeConversationSystem, Wish>> {
  try {
    const value = JSON.parse(
      String(Zotero.Prefs.get(WANTED_PREF, true) || "{}"),
    );
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/**
 * What the user wants for one runtime: the newer of the last flip here and
 * the last wish received. A received wish that could not be applied (no
 * program here) still counts, so this computer never sends back "off" for
 * a runtime the user turned on elsewhere.
 */
function currentWish(
  system: RuntimeConversationSystem,
  received: Partial<Record<RuntimeConversationSystem, Wish>>,
): Wish | undefined {
  const enabled = isRuntimeConversationSystemEnabled(system);
  const flippedAt = prefChangedAt(
    RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS[system].enablePref,
  );
  const fromElsewhere = received[system];
  if (
    fromElsewhere &&
    typeof fromElsewhere.on === "boolean" &&
    (flippedAt === undefined || fromElsewhere.at >= flippedAt)
  ) {
    return fromElsewhere;
  }
  if (flippedAt !== undefined) return { on: enabled, at: flippedAt };
  // Switched on before change times were kept: older than any change.
  if (enabled) return { on: true, at: 0 };
  // Never switched here: says nothing, so it never turns others off.
  return undefined;
}

/**
 * Brings the switches in line with the wishes: on where the program is
 * here, off always. `onlyTurnOn` leaves switched-on runtimes alone (the
 * check at start, which only looks for newly installed programs).
 */
async function applyWishes(
  systems: readonly RuntimeConversationSystem[],
  onlyTurnOn = false,
): Promise<void> {
  const received = readReceived();
  for (const system of systems) {
    const wish = currentWish(system, received);
    if (!wish) continue;
    const enabled = isRuntimeConversationSystemEnabled(system);
    if (wish.on === enabled || (onlyTurnOn && !wish.on)) continue;
    const owner = OWNERS[system];
    try {
      if (wish.on && !(await owner.isProgramHere())) continue;
      await owner.setEnabled(wish.on);
    } catch (err) {
      appLogger.warn(
        `LLM sync: could not turn ${wish.on ? "on" : "off"} ${system}`,
        err,
      );
    }
  }
}

/** At start: turns on wished runtimes whose program has been installed since. */
export function checkWishedRuntimes(): Promise<void> {
  return applyWishes(RUNTIME_CONVERSATION_SYSTEMS, true);
}

export const runtimeChoiceSyncSection: SyncSection = {
  id: SECTION_ID,
  rereadBeforeApply: true,

  async readLocal(): Promise<LocalSyncSnapshot> {
    const received = readReceived();
    const items = new Map<string, LocalSyncItem>();
    for (const system of RUNTIME_CONVERSATION_SYSTEMS) {
      const wish = currentWish(system, received);
      if (wish) items.set(system, { data: wish.on, changedAt: wish.at });
    }
    return { items, complete: true };
  },

  isKnownRecord(id: string): boolean {
    return isRuntimeConversationSystem(id);
  },

  isValidData(id: string, data: unknown): boolean {
    return isRuntimeConversationSystem(id) && typeof data === "boolean";
  },

  async apply(changes: SyncChange[]): Promise<void> {
    const received = readReceived();
    const systems: RuntimeConversationSystem[] = [];
    const now = Date.now();
    for (const change of changes) {
      if (change.kind !== "write" || !isRuntimeConversationSystem(change.id)) {
        continue;
      }
      received[change.id] = { on: change.data === true, at: now };
      systems.push(change.id);
    }
    if (!systems.length) return;
    Zotero.Prefs.set(WANTED_PREF, JSON.stringify(received), true);
    await applyWishes(systems);
  },
};
