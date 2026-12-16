/**
 * The Sync tab of the preferences window, and the short Sync row on the
 * PDF Parsing tab that points to it.
 *
 * One switch, "Sync across computers", covers everything: chats, skills,
 * memory and settings (the plugin's own sync file in My Library) and MinerU
 * results (the MinerU companion files next to each PDF). The tab follows the
 * prototype Wayne chose (tmp/sync-design/sync-settings-prototype.html):
 *
 *   - Zotero sync not set up: an explanation and a button to Zotero's sync
 *     settings; the switch cannot be turned on.
 *   - Off: what sync does and what to sync. Turning the switch on turns
 *     sync on with the choices shown (prototype option A, 2026-12-14);
 *     turning it off again is the undo.
 *   - On: any problem or pause first, then the last sync in large type with
 *     Sync now beside it, what to sync (switches), the computers, and a
 *     folded "More" line holding what stays local, Restore a backup and
 *     Delete synced MinerU files (prototype option 3, chosen 2026-12-13).
 *
 * The panel only shows and asks; the sync engine owns every action.
 */
import { config } from "../../../package.json";
import { appLogger } from "../../core/logging";
import {
  cleanSyncedMineruPackages,
  repairMineruSyncPackages,
} from "../../services/mineru/sync";
import {
  getComputerName,
  getSyncComputers,
  getSyncStatus,
  isSyncApiKeysEnabled,
  isSyncDataEnabled,
  isSyncEnabled,
  listSyncBackups,
  onSyncStatusChanged,
  removeSyncComputer,
  restoreOwnSyncFile,
  restoreSyncBackup,
  restoreSyncComputer,
  setSyncChoice,
  syncNowWithZotero,
  takeCloneNotice,
  turnSyncOff,
  turnSyncOn,
  useThisZoteroAccount,
  type SyncBackupInfo,
  type SyncChoices,
  type SyncComputer,
  type SyncStatus,
} from "../../services/sync/syncEngine";
import {
  getZoteroSyncReadiness,
  openZoteroSyncSettings,
} from "../../services/sync/zoteroSyncFiles";
import { registerAddonDialog } from "../../utils/dialogRegistry";
import { el } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";
import {
  isMineruSyncChosen,
  isMineruSyncEnabled,
} from "../../utils/mineruConfig";
import { prefHasUserValue } from "../../utils/pluginPrefs";

const AMBER = "var(--accent-orange, #b26b00)";
const RED = "var(--accent-red, #c4001b)";
const GREEN = "var(--accent-green, #3aa76d)";
const GREY = "var(--fill-secondary, #9aa1a9)";

const KEYS_NOTE =
  "Keys are stored in your Zotero storage or WebDAV, next to your PDFs. Anyone who can open those files can read them. Turning this off stops future copies; keys already copied stay until you change them at the provider.";

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

/** "just now", "3 minutes ago", "2 hours ago", "yesterday", "12 days ago". */
export function formatSyncAgo(at: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60000);
  if (minutes < 1) return t("just now");
  if (minutes === 1) return t("1 minute ago");
  if (minutes < 60) return `${minutes} ${t("minutes ago")}`;
  const hours = Math.floor(minutes / 60);
  if (hours === 1) return t("1 hour ago");
  if (hours < 24) return `${hours} ${t("hours ago")}`;
  const days = Math.floor(hours / 24);
  if (days === 1) return t("yesterday");
  return `${days} ${t("days ago")}`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function button(
  doc: Document,
  label: string,
  onClick: () => void,
  accent = false,
): HTMLButtonElement {
  const btn = el(doc, "button", "", label);
  btn.type = "button";
  btn.className = "llm-pref-button";
  if (accent) {
    btn.setAttribute(
      "style",
      `background: ${GREEN}; border-color: ${GREEN}; color: #fff;`,
    );
  }
  btn.addEventListener("click", onClick);
  return btn;
}

function link(doc: Document, label: string, onClick: () => void): HTMLElement {
  const node = el(doc, "a", "", label);
  node.className = "llm-pref-link";
  node.setAttribute("role", "button");
  node.setAttribute("tabindex", "0");
  node.addEventListener("click", onClick);
  node.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onClick();
    }
  });
  return node;
}

function hint(doc: Document, text: string): HTMLElement {
  const node = el(doc, "span", "", text);
  node.className = "llm-pref-hint";
  return node;
}

function section(doc: Document, title?: string): HTMLElement {
  const node = el(doc, "div");
  node.className = "llm-pref-section";
  if (title) {
    const heading = el(doc, "span", "", title);
    heading.className = "llm-pref-section-title";
    node.appendChild(heading);
  }
  return node;
}

function alertBox(doc: Document, tone: "warn" | "bad" | "plain"): HTMLElement {
  const colour = tone === "bad" ? RED : tone === "warn" ? AMBER : "";
  const node = el(
    doc,
    "div",
    "display: flex; flex-direction: column; gap: 6px; padding: 8px 10px;" +
      " border-radius: 8px; font-size: 12px; color: FieldText;" +
      (colour
        ? ` border: 1px solid color-mix(in srgb, ${colour} 45%, var(--llm-pref-stroke));` +
          ` background: color-mix(in srgb, ${colour} 12%, var(--llm-pref-head));`
        : " border: 1px solid var(--llm-pref-stroke); background: var(--llm-pref-head);"),
  );
  return node;
}

/** An on/off switch line with an optional hint under its label. */
function toggle(
  doc: Document,
  label: string,
  checked: boolean,
  onChange: (value: boolean) => void,
  note?: string,
): HTMLElement {
  const row = el(doc, "label");
  row.className = "llm-pref-toggle";
  const input = el(doc, "input");
  input.type = "checkbox";
  input.className = "llm-pref-switch";
  input.setAttribute("aria-label", label);
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  row.append(el(doc, "span", "", label), input);
  if (note) row.appendChild(hint(doc, note));
  return row;
}

function line(doc: Document): HTMLElement {
  const node = el(doc, "div", "flex-wrap: wrap;");
  node.className = "llm-pref-line";
  return node;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

type StatusView = { text: string; colour: string; on: boolean };

function describeStatus(status: SyncStatus): StatusView {
  switch (status.state) {
    case "off":
      return { text: t("Off"), colour: GREY, on: false };
    case "not-ready":
      return {
        text: t("Zotero sync is not set up"),
        colour: AMBER,
        on: isSyncEnabled(),
      };
    case "paused":
      return { text: t("Paused"), colour: AMBER, on: true };
    case "problem":
      return {
        text: `${t("Problem")}: ${status.message || t("sync did not finish")}`,
        colour: RED,
        on: true,
      };
    case "first-sync":
      return {
        text: t("Waiting for Zotero's first sync…"),
        colour: AMBER,
        on: true,
      };
    case "waiting": {
      const autoSync = getZoteroSyncReadiness();
      const text =
        autoSync.ready && !autoSync.autoSync
          ? t("Waiting for Zotero to sync (automatic sync is off)")
          : t("Waiting for Zotero to upload");
      return { text, colour: AMBER, on: true };
    }
    case "synced":
      if (!isSyncDataEnabled()) {
        return {
          text: isMineruSyncEnabled()
            ? t("On: MinerU results only")
            : t("On: nothing chosen to sync"),
          colour: isMineruSyncEnabled() ? GREEN : GREY,
          on: true,
        };
      }
      return {
        text: status.at
          ? `${t("Synced")} ${formatSyncAgo(status.at)}`
          : t("Synced"),
        colour: GREEN,
        on: true,
      };
  }
}

/**
 * The short line under the card's title. While sync runs, the body's large
 * status line carries the detail, so the title only says on, off or why not.
 */
function describeHeadSummary(status: SyncStatus, view: StatusView): string {
  switch (status.state) {
    case "off":
    case "not-ready":
    case "paused":
      return view.text;
    case "problem":
      return t("On, last sync failed");
    default:
      return t("On");
  }
}

// ---------------------------------------------------------------------------
// MinerU results: the existing companion-file mechanism
// ---------------------------------------------------------------------------

/** Makes the companion files for papers parsed before sync was on. */
function prepareExistingMineruResults(report: (text: string) => void): void {
  void (async () => {
    try {
      const result = await repairMineruSyncPackages({
        onProgress: (progress) => {
          report(
            `${t("Preparing MinerU results for sync")}: ${progress.scanned} ${t("checked")}, ${progress.published} ${t("prepared")}`,
          );
        },
      });
      report(
        `${t("MinerU results ready to sync")}: ${result.published} ${t("prepared")}, ${result.upToDate} ${t("already up to date")}` +
          (result.failed ? `, ${result.failed} ${t("failed")}` : ""),
      );
    } catch (err) {
      appLogger.warn("LLM sync: preparing MinerU results failed", err);
      report(
        `${t("Could not prepare MinerU results")}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  })();
}

async function confirmMineruFileDeletion(): Promise<boolean> {
  const dialogData: { [key: string]: unknown } = {
    loadCallback: () => undefined,
    unloadCallback: () => undefined,
  };
  const dialog = new ztoolkit.Dialog(1, 1)
    .addCell(0, 0, {
      tag: "div",
      namespace: "html",
      properties: {
        textContent: t(
          "Synced MinerU files are Zotero attachment items next to each PDF. Syncing MinerU results will be turned off, then those files will be deleted. Zotero may show sync conflicts while it syncs these deletions. If that happens, choose the local/deleted version to remove already-uploaded files from Zotero sync. The MinerU results on this computer are kept.",
        ),
      },
      styles: { width: "420px", lineHeight: "1.45", whiteSpace: "pre-line" },
    })
    .addButton(t("Turn off and delete"), "delete")
    .addButton(t("Cancel"), "cancel")
    .setDialogData(dialogData)
    .open(t("Delete synced MinerU files?"));
  const unregister = registerAddonDialog(dialog);
  try {
    await (dialogData as { unloadLock: { promise: Promise<void> } }).unloadLock
      .promise;
  } finally {
    unregister();
  }
  return (dialogData as { _lastButtonId?: string })._lastButtonId === "delete";
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

type PanelState = {
  win: Window;
  doc: Document;
  root: HTMLElement;
  /** Choices shown while sync is off, used when the switch turns it on. */
  pending: SyncChoices;
  busy: boolean;
  /** One line under the status line: the result of the last action. */
  message: string;
  /** The folded "More" line is open; kept across re-renders. */
  moreOpen: boolean;
  cloneNotice: boolean;
  backups: SyncBackupInfo[] | null;
  /** The computer whose Remove asks for confirmation, inline in its list. */
  removing: SyncComputer | null;
  /** The computer just moved to the trash, for Undo. */
  removed: { name: string; keys: string[] } | null;
};

/** A first setup offers everything; turning sync on again offers MinerU as it was. */
function initialChoices(): SyncChoices {
  return {
    data: true,
    mineru: prefHasUserValue("syncEnabled") ? isMineruSyncChosen() : true,
    apiKeys: isSyncApiKeysEnabled(),
  };
}

function render(state: PanelState): void {
  const { doc, root } = state;
  const status = getSyncStatus();
  const view = describeStatus(status);
  if (status.state !== "off") {
    // While sync is on the stored choices are shown; once it is turned off,
    // the choices offered for turning it on again start from them.
    state.pending = initialChoices();
  }
  root.replaceChildren();

  const intro = el(
    doc,
    "p",
    "",
    t(
      "Keep your chats, skills, memory and settings the same on all your computers, using Zotero's own sync.",
    ),
  );
  intro.className = "llm-pref-intro";
  root.appendChild(intro);

  const row = el(doc, "div");
  row.className = "llm-pref-row";
  row.id = `${config.addonRef}-sync-row`;
  const head = el(
    doc,
    "div",
    "grid-template-columns: 18px minmax(0, 1fr) auto;",
  );
  head.className = "llm-pref-row-head";
  const icon = el(doc, "span");
  icon.className = "llm-pref-row-icon llm-pref-row-icon--sync";
  const titles = el(doc, "div", "display: grid; gap: 1px; min-width: 0;");
  const name = el(doc, "span", "", t("Sync across computers"));
  name.className = "llm-pref-row-name";
  const sub = el(doc, "span");
  sub.className = "llm-pref-row-sub";
  const dot = el(doc, "span", `background: ${view.colour};`);
  dot.className = "llm-pref-row-dot";
  const summary = el(doc, "span", "", describeHeadSummary(status, view));
  summary.className = "llm-pref-row-summary";
  sub.append(dot, summary);
  titles.append(name, sub);
  if (status.state === "first-sync") {
    titles.appendChild(
      hint(
        doc,
        t(
          "Your library is still downloading. Sync starts by itself when Zotero finishes.",
        ),
      ),
    );
  }
  const syncSwitch = el(doc, "input");
  syncSwitch.type = "checkbox";
  syncSwitch.className = "llm-pref-switch";
  syncSwitch.setAttribute("aria-label", t("Sync across computers"));
  syncSwitch.checked = view.on;
  syncSwitch.disabled =
    state.busy || (status.state === "not-ready" && !isSyncEnabled());
  syncSwitch.addEventListener("change", () => {
    if (isSyncEnabled()) {
      turnSyncOff();
      state.message = "";
      render(state);
    } else {
      turnOn(state);
    }
  });
  head.append(icon, titles, syncSwitch);
  row.appendChild(head);

  const body = el(doc, "div");
  body.className = "llm-pref-row-body";
  row.appendChild(body);
  root.appendChild(row);

  if (status.state === "not-ready") {
    renderNotReady(state, body);
  } else if (status.state === "off") {
    renderOff(state, body);
  } else {
    renderOn(state, body, status);
  }
}

function renderNotReady(state: PanelState, body: HTMLElement): void {
  const { doc } = state;
  const box = alertBox(doc, "warn");
  const text = el(doc, "span");
  text.append(
    t("Sync uses Zotero's own sync. Sign in to Zotero sync and tick"),
    " ",
    el(doc, "b", "", t("Sync attachment files in My Library")),
    t(", then come back."),
  );
  box.append(
    text,
    button(doc, t("Open Zotero sync settings"), () => openZoteroSyncSettings()),
  );
  body.appendChild(box);
  const more = section(doc);
  more.appendChild(
    hint(
      doc,
      t(
        "Your chats, skills, memory and settings will then follow you to every computer where you use Zotero. Nothing is sent anywhere else.",
      ),
    ),
  );
  body.appendChild(more);
}

function whatToSync(state: PanelState, live: boolean): HTMLElement {
  const { doc } = state;
  const choices: SyncChoices = live
    ? {
        data: isSyncDataEnabled(),
        mineru: isMineruSyncEnabled(),
        apiKeys: isSyncApiKeysEnabled(),
      }
    : state.pending;
  const set = (choice: keyof SyncChoices, value: boolean) => {
    if (!live) {
      state.pending[choice] = value;
      if (choice === "apiKeys") render(state);
      return;
    }
    setSyncChoice(choice, value);
    if (choice === "mineru" && value) {
      prepareExistingMineruResults((text) => showMessage(state, text));
    }
    render(state);
  };
  const box = section(doc, t("What to sync"));
  // The key warning only matters once keys are copied; before that, one line
  // says where they stay.
  const keysNote = choices.apiKeys
    ? t(KEYS_NOTE)
    : t("Off: keys stay on this computer.");
  box.append(
    toggle(
      doc,
      t("Chats, skills, memory and settings"),
      choices.data,
      (value) => set("data", value),
      t("Includes chats about group-library papers. Only you can see them."),
    ),
    toggle(
      doc,
      t("MinerU parsed papers"),
      choices.mineru,
      (value) => set("mineru", value),
      t("Full text and figures, saved next to each PDF."),
    ),
    toggle(
      doc,
      t("API keys"),
      choices.apiKeys,
      (value) => set("apiKeys", value),
      keysNote,
    ),
  );
  return box;
}

function renderOff(state: PanelState, body: HTMLElement): void {
  const { doc } = state;
  const intro = section(doc);
  intro.appendChild(
    hint(
      doc,
      t(
        'Turn on to keep chats, skills, memory and settings the same on every computer where you use Zotero. It adds one "LLM for Zotero sync" collection to My Library and changes nothing else.',
      ),
    ),
  );
  body.append(intro, whatToSync(state, false), renderMore(state, false));
}

/** Turns sync on with the choices shown while it was off. */
function turnOn(state: PanelState): void {
  const choices = { ...state.pending };
  state.busy = true;
  render(state);
  void turnSyncOn(choices)
    .catch((err) => appLogger.error("LLM sync: turning on failed", err))
    .finally(() => {
      state.busy = false;
      render(state);
    });
  if (choices.mineru) {
    prepareExistingMineruResults((text) => showMessage(state, text));
  }
}

function renderOn(
  state: PanelState,
  body: HTMLElement,
  status: SyncStatus,
): void {
  const { doc } = state;
  if (state.cloneNotice) {
    const note = alertBox(doc, "plain");
    note.appendChild(
      el(
        doc,
        "span",
        "",
        `${t("This Zotero profile was copied from another computer, so it now syncs as a computer of its own")}: ${getComputerName()}.`,
      ),
    );
    body.appendChild(note);
  }
  if (status.state === "paused" && status.reason === "trashed") {
    const box = alertBox(doc, "warn");
    box.appendChild(
      el(
        doc,
        "span",
        "",
        t(
          "This computer's sync data was moved to the Zotero trash, so sync is paused. Nothing has been deleted from your chats.",
        ),
      ),
    );
    const actions = line(doc);
    actions.append(
      button(
        doc,
        t("Restore it"),
        () => runAction(state, () => restoreOwnSyncFile()),
        true,
      ),
      button(doc, t("Turn off sync"), () => {
        turnSyncOff();
        render(state);
      }),
    );
    box.appendChild(actions);
    body.appendChild(box);
  } else if (status.state === "paused" && status.reason === "account") {
    const box = alertBox(doc, "warn");
    box.appendChild(
      el(
        doc,
        "span",
        "",
        t(
          "Zotero is now signed in to a different Zotero account than when sync last ran, so sync is paused. Nothing has been changed.",
        ),
      ),
    );
    const actions = line(doc);
    actions.append(
      button(
        doc,
        t("Sync with this account"),
        () => runAction(state, () => useThisZoteroAccount()),
        true,
      ),
      button(doc, t("Turn off sync"), () => {
        turnSyncOff();
        render(state);
      }),
    );
    box.appendChild(actions);
    body.appendChild(box);
  } else if (status.state === "paused" && status.reason === "newer-data") {
    const box = alertBox(doc, "warn");
    box.appendChild(
      el(
        doc,
        "span",
        "",
        t(
          "This computer used a newer version of LLM for Zotero, so sync is paused. Update the plugin to keep syncing. Nothing has been changed.",
        ),
      ),
    );
    const actions = line(doc);
    actions.append(
      button(doc, t("Turn off sync"), () => {
        turnSyncOff();
        render(state);
      }),
    );
    box.appendChild(actions);
    body.appendChild(box);
  } else if (status.state === "problem") {
    const box = alertBox(doc, "bad");
    box.appendChild(
      el(
        doc,
        "span",
        "",
        `${status.message || t("Sync did not finish.")} ${t("Nothing on this computer was lost.")}`,
      ),
    );
    body.appendChild(box);
  }

  const computers = getSyncComputers();
  body.appendChild(renderStatusLine(state, status, computers));
  body.appendChild(whatToSync(state, true));
  body.appendChild(renderComputers(state, computers));
  body.appendChild(renderMore(state, true));
}

/**
 * The answer to "is it working?": the last sync in large type, the button
 * that runs one beside it, and which computer this is.
 */
function renderStatusLine(
  state: PanelState,
  status: SyncStatus,
  computers: SyncComputer[],
): HTMLElement {
  const { doc } = state;
  const failed = status.state === "problem";
  const view = describeStatus(status);
  const box = section(doc);
  const grid = el(
    doc,
    "div",
    "display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; align-items: center;",
  );
  const big = el(
    doc,
    "span",
    `font-size: 15px; font-weight: 600; color: ${failed ? RED : "FieldText"};`,
    failed ? t("Last sync failed") : view.text,
  );
  const syncButton = button(
    doc,
    failed ? t("Try again") : t("Sync now"),
    () => runAction(state, () => syncNowWithZotero()),
    failed,
  );
  syncButton.disabled = state.busy || status.state === "paused";
  grid.append(big, syncButton);
  const self = computers.find((computer) => computer.self);
  if (self) {
    const where = hint(doc, "");
    where.append(
      `${t("{count} computers · this one is").replace("{count}", String(computers.length))} `,
      el(doc, "b", "", self.name),
    );
    grid.appendChild(where);
  }
  box.appendChild(grid);
  if (state.message) box.appendChild(hint(doc, state.message));
  return box;
}

/**
 * Rarely needed things, folded: what never leaves this computer and, while
 * sync is on, backups and deleting the synced MinerU files.
 */
function renderMore(state: PanelState, on: boolean): HTMLElement {
  const { doc } = state;
  const box = section(doc);
  const details = el(doc, "details") as HTMLDetailsElement;
  details.open = state.moreOpen;
  details.addEventListener("toggle", () => {
    state.moreOpen = details.open;
  });
  const summary = el(
    doc,
    "summary",
    "cursor: pointer;",
    on
      ? t("More: what stays on this computer, backups, MinerU files")
      : t("More: what stays on this computer"),
  );
  summary.className = "llm-pref-hint";
  const inner = el(doc, "div", "margin-top: 8px;");
  inner.className = "llm-pref-section";
  inner.appendChild(
    hint(
      doc,
      t(
        "Always stays on this computer: program paths and local servers, permission modes, sign-ins (Codex, Claude Code, Copilot, web chat), caches and the search index.",
      ),
    ),
  );
  if (on) {
    const actions = line(doc);
    const remove = button(
      doc,
      t("Delete synced MinerU files…"),
      () => void deleteMineruFiles(state),
    );
    remove.style.color = RED;
    actions.append(
      button(doc, t("Restore a backup…"), () => void toggleBackups(state)),
      remove,
    );
    inner.appendChild(actions);
    if (state.backups) inner.appendChild(renderBackups(state, state.backups));
  }
  details.append(summary, inner);
  box.appendChild(details);
  return box;
}

/** Another computer silent for longer than this is shown as stale. */
const STALE_COMPUTER_DAYS = 7;

/** Whole days since another computer last wrote, once it counts as stale. */
function staleDays(computer: SyncComputer, now = Date.now()): number {
  if (computer.self || computer.problem || !computer.writtenAt) return 0;
  const days = Math.floor((now - computer.writtenAt) / 86400000);
  return days > STALE_COMPUTER_DAYS ? days : 0;
}

/** "last synced 3 minutes ago", or why the computer's file can't be read. */
function describeComputer(computer: SyncComputer): string {
  if (computer.problem) return `${t("can't be read")}: ${computer.problem}`;
  if (computer.self) {
    return computer.sizeBytes ? formatSize(computer.sizeBytes) : "";
  }
  const stale = staleDays(computer);
  if (stale)
    return t("not synced for {days} days").replace("{days}", String(stale));
  return computer.writtenAt
    ? `${t("last synced")} ${formatSyncAgo(computer.writtenAt)}`
    : "";
}

function renderComputers(
  state: PanelState,
  computers: SyncComputer[],
): HTMLElement {
  const { doc } = state;
  const box = section(doc, t("Computers"));
  const list = el(
    doc,
    "div",
    "display: flex; flex-direction: column; gap: 6px;",
  );
  for (const computer of computers) {
    const entry = el(
      doc,
      "div",
      "display: grid; grid-template-columns: 14px minmax(0, 1fr) auto auto; gap: 8px; align-items: center; font-size: 12px; color: FieldText;",
    );
    const icon = el(doc, "span", "width: 14px; height: 14px;");
    icon.className = "llm-pref-row-icon llm-pref-row-icon--display";
    const label = el(doc, "span", "min-width: 0;", computer.name);
    if (computer.self) {
      label.append(" ", hint(doc, `(${t("this computer")})`));
    }
    const noteColour = computer.problem
      ? RED
      : staleDays(computer)
        ? AMBER
        : "var(--fill-secondary, #888)";
    const note = el(
      doc,
      "span",
      `font-size: 11px; color: ${noteColour}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;`,
      describeComputer(computer),
    );
    if (computer.problem) note.title = computer.problem;
    entry.append(icon, label, note);
    if (computer.self) {
      entry.appendChild(el(doc, "span"));
    } else {
      const remove = link(doc, t("Remove"), () => {
        state.removing = computer;
        render(state);
      });
      remove.style.fontSize = "11px";
      remove.setAttribute("aria-label", `${t("Remove")} ${computer.name}`);
      entry.appendChild(remove);
    }
    list.appendChild(entry);
    if (state.removing?.id === computer.id) {
      list.appendChild(renderRemoveConfirm(state, computer));
    }
  }
  if (state.removed) {
    const { name, keys } = state.removed;
    const done = el(
      doc,
      "div",
      "display: flex; gap: 8px; font-size: 11px; color: var(--fill-secondary, #888);",
      `“${name}” ${t("was moved to the Zotero trash.")}`,
    );
    done.appendChild(
      link(doc, t("Undo"), () => {
        state.removed = null;
        runAction(state, () => restoreSyncComputer(keys));
      }),
    );
    list.appendChild(done);
  }
  if (computers.length === 1 && !state.removed) {
    list.appendChild(
      hint(
        doc,
        t(
          "No other computer yet. Turn on sync in LLM for Zotero on your other computers, signed in to the same Zotero account.",
        ),
      ),
    );
  }
  box.appendChild(list);
  return box;
}

/** Asks once, inline under the computer, before moving its files. */
function renderRemoveConfirm(
  state: PanelState,
  computer: SyncComputer,
): HTMLElement {
  const { doc } = state;
  const box = el(
    doc,
    "div",
    "display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--llm-pref-stroke); background: var(--llm-pref-surface); font-size: 12px; color: FieldText;",
  );
  box.appendChild(
    el(
      doc,
      "span",
      "",
      `${t("Move the sync files of")} “${computer.name}” (${describeComputer(computer)}) ${t("to the Zotero trash? If that computer is still in use, it will pause and offer to put them back.")}`,
    ),
  );
  const actions = line(doc);
  const move = button(doc, t("Move to trash"), () => {
    state.removing = null;
    runAction(state, async () => {
      const keys = await removeSyncComputer(computer.id);
      state.removed = keys.length ? { name: computer.name, keys } : null;
    });
  });
  move.style.color = RED;
  move.style.borderColor = `color-mix(in srgb, ${RED} 45%, var(--llm-pref-stroke))`;
  actions.append(
    move,
    button(doc, t("Cancel"), () => {
      state.removing = null;
      render(state);
    }),
  );
  box.appendChild(actions);
  return box;
}

function renderBackups(
  state: PanelState,
  backups: SyncBackupInfo[],
): HTMLElement {
  const { doc } = state;
  const box = alertBox(doc, "plain");
  box.appendChild(
    hint(
      doc,
      t(
        "Before sync replaces anything on this computer, it keeps a copy here. Restoring one puts that content back, and keeps a copy of what it replaces.",
      ),
    ),
  );
  if (!backups.length) {
    box.appendChild(hint(doc, t("No backups yet.")));
  }
  for (const backup of backups.slice(0, 20)) {
    const entry = line(doc);
    entry.setAttribute(
      "style",
      "display: flex; justify-content: space-between; gap: 10px; font-size: 12px;",
    );
    entry.append(
      el(
        doc,
        "span",
        "min-width: 0; overflow-wrap: anywhere;",
        `${new Date(backup.at).toLocaleString()} · ${backup.reason}`,
      ),
      button(doc, t("Restore"), () => {
        const confirmed = confirmDialog(
          state.win,
          t("Restore this backup?"),
          t(
            "The content saved in this backup replaces the current content on this computer, and the next sync sends it to your other computers. A copy of the current content is kept first.",
          ),
        );
        if (!confirmed) return;
        runAction(state, async () => {
          await restoreSyncBackup(backup.folder);
          state.backups = null;
          state.message = t("Backup restored.");
        });
      }),
    );
    box.appendChild(entry);
  }
  return box;
}

function confirmDialog(win: Window, title: string, text: string): boolean {
  const prompt = (
    globalThis as {
      Services?: {
        prompt?: {
          confirm?: (win: Window, title: string, text: string) => boolean;
        };
      };
    }
  ).Services?.prompt;
  return prompt?.confirm ? prompt.confirm(win, title, text) : win.confirm(text);
}

async function toggleBackups(state: PanelState): Promise<void> {
  if (state.backups) {
    state.backups = null;
  } else {
    try {
      state.backups = await listSyncBackups();
    } catch (err) {
      appLogger.warn("LLM sync: listing backups failed", err);
      state.backups = [];
    }
  }
  render(state);
}

async function deleteMineruFiles(state: PanelState): Promise<void> {
  if (!(await confirmMineruFileDeletion())) return;
  setSyncChoice("mineru", false);
  showMessage(state, t("Deleting synced MinerU files…"));
  try {
    const result = await cleanSyncedMineruPackages();
    showMessage(
      state,
      `${t("Deleted synced MinerU files")}: ${result.deleted}` +
        (result.failed ? `, ${result.failed} ${t("failed")}` : "") +
        ".",
    );
  } catch (err) {
    showMessage(
      state,
      `${t("Could not delete synced MinerU files")}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function showMessage(state: PanelState, text: string): void {
  state.message = text;
  if (!state.win.closed) render(state);
}

function runAction(state: PanelState, action: () => Promise<void>): void {
  state.busy = true;
  render(state);
  void action()
    .catch((err) => {
      appLogger.error("LLM sync: action failed", err);
      state.message = err instanceof Error ? err.message : String(err);
    })
    .finally(() => {
      state.busy = false;
      if (!state.win.closed) render(state);
    });
}

export function registerSyncPreferencePanel(win: Window): void {
  const doc = win.document;
  const root = doc.querySelector(
    `#${config.addonRef}-sync-root`,
  ) as HTMLElement | null;
  if (!root) return;
  const state: PanelState = {
    win,
    doc,
    root,
    pending: initialChoices(),
    busy: false,
    message: "",
    moreOpen: false,
    cloneNotice: takeCloneNotice(),
    backups: null,
    removing: null,
    removed: null,
  };
  render(state);
  // The status changes with sync cycles and with Zotero's own sync settings,
  // which have no event here: re-read both while the window is open.
  const stop = onSyncStatusChanged(() => {
    if (!win.closed) render(state);
  });
  const timer = win.setInterval(() => {
    const panel = doc.querySelector(
      '[data-pref-panel="sync"]',
    ) as HTMLElement | null;
    if (panel && panel.style.display !== "none" && !state.busy) render(state);
  }, 30000);
  doc
    .querySelector('[data-pref-tab="sync"]')
    ?.addEventListener("click", () => render(state));
  win.addEventListener("unload", () => {
    stop();
    win.clearInterval(timer);
  });
}

/** The Sync row on the PDF Parsing tab: whether MinerU results sync, and a link. */
export function registerMineruSyncPointer(win: Window): void {
  const doc = win.document;
  const dot = doc.getElementById(`${config.addonRef}-mineru-sync-dot`);
  const summary = doc.getElementById(`${config.addonRef}-mineru-sync-summary`);
  const open = doc.getElementById(`${config.addonRef}-mineru-sync-open`);
  const update = () => {
    const on = isSyncEnabled() && isMineruSyncEnabled();
    if (dot) dot.style.background = on ? GREEN : GREY;
    if (summary) {
      summary.textContent = on
        ? t("MinerU results sync with your other plugin data")
        : t("MinerU results stay on this computer");
    }
  };
  update();
  open?.addEventListener("click", () => {
    const tab = doc.querySelector(
      '[data-pref-tab="sync"]',
    ) as HTMLElement | null;
    tab?.click();
  });
  doc
    .querySelector('[data-pref-tab="mineru"]')
    ?.addEventListener("click", update);
  const stop = onSyncStatusChanged(update);
  win.addEventListener("unload", stop);
}
