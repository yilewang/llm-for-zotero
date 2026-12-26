import { config } from "../../package.json";

/**
 * The plugin's keyboard shortcuts, each one changeable or off in Settings ›
 * Customization (keyboardShortcutsPanel.ts).
 *
 * Three scopes:
 * - "window" shortcuts work anywhere in a Zotero main window. They are XUL
 *   keys in a keyset of the plugin's own (installWindowShortcuts), so Zotero
 *   routes them like its own shortcuts, reader tabs included.
 * - "panel" shortcuts work while a chat panel or the standalone window has
 *   focus. The panel's keydown listener asks matchesShortcut.
 * - "composer" shortcuts are Enter with modifiers, pressed in a box that
 *   sends (classifySendBoxKey). Only they may use Enter, and they must.
 *
 * A pref holds a "+"-joined list such as "Accel+Shift+X": the modifiers
 * (Accel, Ctrl, Alt, Shift, Meta) and then one key (A-Z, 0-9, F1-F12, "=",
 * "-" or Enter). "Accel" is Cmd on macOS and Ctrl elsewhere. An empty value
 * turns the shortcut off; an unset or unusable value means the default.
 *
 * This module also owns the send key (readSendKey): whether Enter or
 * Cmd/Ctrl+Enter sends in the boxes that send a message, and the hint text
 * that names those keys, so every box and hint follows the same setting.
 */

export type ShortcutId =
  | "openStandalone"
  | "screenshotAsk"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "saveChatNote"
  | "steer";

export type ShortcutScope = "window" | "panel" | "composer";

type ShortcutDefinition = {
  pref: string;
  /**
   * The stored default. FOLLOWS_SEND_KEY means the default depends on the
   * send key (followingDefault).
   */
  defaultValue: string;
  scope: ShortcutScope;
  /** Settings row label, in English (t() translates it). */
  label: string;
  /** Where the shortcut works, under the label. */
  where: string;
};

/** Stored for a shortcut whose default follows the send key. */
const FOLLOWS_SEND_KEY = "auto";

export const SHORTCUT_DEFINITIONS: Readonly<
  Record<ShortcutId, ShortcutDefinition>
> = {
  openStandalone: {
    pref: "shortcutOpenStandalone",
    defaultValue: "Accel+Shift+J",
    scope: "window",
    label: "Open standalone window",
    where: "Anywhere in Zotero",
  },
  screenshotAsk: {
    pref: "shortcutScreenshotAsk",
    defaultValue: "Accel+Shift+X",
    scope: "window",
    label: "Ask about a screenshot",
    where: "In a PDF tab; opens the capture screen, then Inline Ask",
  },
  zoomIn: {
    pref: "shortcutZoomIn",
    defaultValue: "Accel+=",
    scope: "panel",
    label: "Zoom in",
    where: "While the chat panel or standalone window is focused",
  },
  zoomOut: {
    pref: "shortcutZoomOut",
    defaultValue: "Accel+-",
    scope: "panel",
    label: "Zoom out",
    where: "While the chat panel or standalone window is focused",
  },
  zoomReset: {
    pref: "shortcutZoomReset",
    defaultValue: "Accel+0",
    scope: "panel",
    label: "Reset zoom",
    where: "While the chat panel or standalone window is focused",
  },
  saveChatNote: {
    pref: "shortcutSaveChatNote",
    defaultValue: "Accel+S",
    scope: "panel",
    label: "Save chat as note",
    where: "While the chat panel or standalone window is focused",
  },
  steer: {
    pref: "shortcutSteer",
    defaultValue: FOLLOWS_SEND_KEY,
    scope: "composer",
    label: "Steer a running answer",
    where: "While an answer is running in the chat box",
  },
};

export const SHORTCUT_IDS = Object.keys(SHORTCUT_DEFINITIONS) as ShortcutId[];

/** The key element id older versions put straight into Zotero's main keyset. */
const LEGACY_STANDALONE_KEY_ID = "llmforzotero-key-standalone";
const KEYSET_ID = "llmforzotero-shortcuts-keyset";

const MODIFIER_ORDER = ["Accel", "Ctrl", "Alt", "Shift", "Meta"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];

export type Shortcut = { modifiers: Modifier[]; key: string };

const ENTER = "ENTER";

function normalizeKey(raw: string): string | null {
  const key = raw.trim().toUpperCase();
  if (/^[A-Z0-9=-]$/.test(key) || key === ENTER) return key;
  return /^F([1-9]|1[0-2])$/.test(key) ? key : null;
}

function isFunctionKey(key: string): boolean {
  return key.length > 1 && key.startsWith("F");
}

/** Enter belongs to the composer scope only, and a composer shortcut to it. */
export function shortcutFitsScope(id: ShortcutId, shortcut: Shortcut): boolean {
  return (
    (SHORTCUT_DEFINITIONS[id].scope === "composer") === (shortcut.key === ENTER)
  );
}

/**
 * Reads a stored shortcut; null when empty or not usable. A key with no
 * Cmd, Ctrl, Alt or Meta (other than an F key) is refused: it would fire
 * while typing.
 */
export function parseShortcut(value: string): Shortcut | null {
  const parts = `${value || ""}`
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const key = normalizeKey(parts[parts.length - 1]);
  if (!key) return null;
  const modifiers = new Set<Modifier>();
  for (const part of parts.slice(0, -1)) {
    const match = MODIFIER_ORDER.find(
      (name) => name.toLowerCase() === part.toLowerCase(),
    );
    if (!match) return null;
    modifiers.add(match);
  }
  const hasCommandModifier = (["Accel", "Ctrl", "Alt", "Meta"] as const).some(
    (name) => modifiers.has(name),
  );
  if (!hasCommandModifier && !isFunctionKey(key)) return null;
  return {
    modifiers: MODIFIER_ORDER.filter((name) => modifiers.has(name)),
    key,
  };
}

export function serializeShortcut(shortcut: Shortcut): string {
  return [...shortcut.modifiers, shortcut.key].join("+");
}

export function sameShortcut(a: Shortcut | null, b: Shortcut | null): boolean {
  return Boolean(a && b && serializeShortcut(a) === serializeShortcut(b));
}

function prefKey(id: ShortcutId): string {
  return `${config.prefsPrefix}.${SHORTCUT_DEFINITIONS[id].pref}`;
}

/**
 * The steer key's default: Cmd/Ctrl+Enter while Enter sends (as before the
 * setting existed), Cmd/Ctrl+Shift+Enter while Cmd/Ctrl+Enter sends.
 */
function followingDefault(): string {
  return readSendKey() === "accelEnter" ? "Accel+Shift+Enter" : "Accel+Enter";
}

export function defaultShortcut(id: ShortcutId): Shortcut {
  const value = SHORTCUT_DEFINITIONS[id].defaultValue;
  return parseShortcut(
    value === FOLLOWS_SEND_KEY ? followingDefault() : value,
  ) as Shortcut;
}

/** The shortcut in use: the default when unset or unusable, null when off. */
export function readShortcut(id: ShortcutId): Shortcut | null {
  const stored = Zotero.Prefs.get(prefKey(id), true);
  if (typeof stored !== "string") return defaultShortcut(id);
  if (!stored.trim()) return null;
  const shortcut = parseShortcut(stored);
  return shortcut && shortcutFitsScope(id, shortcut)
    ? shortcut
    : defaultShortcut(id);
}

export function isDefaultShortcut(id: ShortcutId): boolean {
  return sameShortcut(readShortcut(id), defaultShortcut(id));
}

/**
 * Saves a shortcut; null turns it off. The default is saved as the stored
 * default, so a default that follows the send key keeps following it.
 */
export function writeShortcut(id: ShortcutId, shortcut: Shortcut | null): void {
  Zotero.Prefs.set(
    prefKey(id),
    !shortcut
      ? ""
      : sameShortcut(shortcut, defaultShortcut(id))
        ? SHORTCUT_DEFINITIONS[id].defaultValue
        : serializeShortcut(shortcut),
    true,
  );
}

export function resetShortcut(id: ShortcutId): void {
  Zotero.Prefs.set(prefKey(id), SHORTCUT_DEFINITIONS[id].defaultValue, true);
}

function isMacPlatform(): boolean {
  return Boolean((Zotero as { isMac?: boolean }).isMac);
}

function keyLabel(key: string): string {
  return key === "=" ? "+" : key === "-" ? "−" : key === ENTER ? "Enter" : key;
}

/**
 * How a shortcut reads: "⇧⌘X" on macOS (Apple's modifier order), and
 * "Ctrl+Shift+X" elsewhere. The "=" key shows as "+", as menus show zoom.
 */
export function formatShortcut(
  shortcut: Shortcut,
  isMac: boolean = isMacPlatform(),
): string {
  if (isMac) {
    const symbol: Record<Modifier, string> = {
      Ctrl: "⌃",
      Alt: "⌥",
      Shift: "⇧",
      Accel: "⌘",
      Meta: "⌘",
    };
    const order: Modifier[] = ["Ctrl", "Alt", "Shift", "Accel", "Meta"];
    const mods = order
      .filter((name) => shortcut.modifiers.includes(name))
      .map((name) => symbol[name]);
    return [...new Set(mods)].join("") + keyLabel(shortcut.key);
  }
  const word: Record<Modifier, string> = {
    Accel: "Ctrl",
    Ctrl: "Ctrl",
    Alt: "Alt",
    Shift: "Shift",
    Meta: "Super",
  };
  const mods = [...new Set(shortcut.modifiers.map((name) => word[name]))];
  return [...mods, keyLabel(shortcut.key)].join("+");
}

/** The current shortcut as text, or "" when it is off. */
export function shortcutText(id: ShortcutId): string {
  const shortcut = readShortcut(id);
  return shortcut ? formatShortcut(shortcut) : "";
}

/**
 * Shows the current shortcut at the end of a menu item, or nothing when it is
 * off. Call it as the menu opens, so it follows the setting.
 */
export function showShortcutInMenuItem(item: HTMLElement, id: ShortcutId) {
  item.querySelector(".llm-menu-item-keys")?.remove();
  const text = shortcutText(id);
  if (!text) return;
  const keys = item.ownerDocument!.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "span",
  ) as HTMLSpanElement;
  keys.className = "llm-menu-item-keys";
  // The item's name stays its label; the keys are for the eye.
  keys.setAttribute("aria-hidden", "true");
  keys.textContent = text;
  item.appendChild(keys);
}

type KeyEventLike = Pick<
  KeyboardEvent,
  "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
>;

/**
 * The key a press names: the character it types when that is a letter or a
 * digit, as XUL <key key="…"> matches by character (Ctrl+A on AZERTY is
 * "A", not the QWERTY Q in the same place). The physical key stands in only
 * when the character is not one (Option on a Mac, Shift on a digit, a
 * non-Latin layout), as Gecko's own matching falls back the same way.
 */
function keyFromEvent(event: KeyEventLike): string | null {
  const key = `${event.key || ""}`;
  if (key === "Enter") return ENTER;
  if (/^[a-z0-9]$/i.test(key)) return key.toUpperCase();
  if (key === "=" || key === "+") return "=";
  if (key === "-" || key === "_") return "-";
  const code = `${event.code || ""}`;
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (digit) return digit[1];
  if (code === "Equal" || code === "NumpadAdd") return "=";
  if (code === "Minus" || code === "NumpadSubtract") return "-";
  return normalizeKey(code) || normalizeKey(key);
}

/**
 * The shortcut a key press makes (recording one in Settings). Null for a
 * modifier alone or a key that cannot be a shortcut.
 */
export function shortcutFromKeyEvent(
  event: KeyEventLike,
  isMac: boolean = isMacPlatform(),
): Shortcut | null {
  const key = keyFromEvent(event);
  if (!key) return null;
  const modifiers: Modifier[] = [];
  if (isMac) {
    if (event.metaKey) modifiers.push("Accel");
    if (event.ctrlKey) modifiers.push("Ctrl");
  } else {
    if (event.ctrlKey) modifiers.push("Accel");
    if (event.metaKey) modifiers.push("Meta");
  }
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  return parseShortcut([...modifiers, key].join("+"));
}

/**
 * True when the press is this shortcut. A zoom shortcut left at its default
 * also takes Shift ("+" is Shift+= on most layouts), as the zoom keys did
 * before they were changeable.
 */
export function matchesShortcut(
  id: ShortcutId,
  event: KeyEventLike,
  isMac: boolean = isMacPlatform(),
): boolean {
  const shortcut = readShortcut(id);
  if (!shortcut) return false;
  const pressed = shortcutFromKeyEvent(event, isMac);
  if (!pressed) return false;
  if (sameShortcut(pressed, shortcut)) return true;
  // Shift with a letter is a different shortcut (Cmd/Ctrl+Shift+S is Zotero's).
  if (
    SHORTCUT_DEFINITIONS[id].scope !== "panel" ||
    /^[A-Z]$/.test(shortcut.key) ||
    !isDefaultShortcut(id)
  )
    return false;
  const withoutShift = {
    ...pressed,
    modifiers: pressed.modifiers.filter((name) => name !== "Shift"),
  };
  return sameShortcut(withoutShift, shortcut);
}

/** Zotero's own changeable shortcuts (Cmd/Ctrl+Shift and a letter). */
const ZOTERO_KEY_LABELS: Record<string, string> = {
  saveToZotero: "Save to Zotero",
  newItem: "New Item",
  newNote: "New Note",
  library: "Focus Library",
  quicksearch: "Quick Search",
  copySelectedItemCitationsToClipboard: "Copy Citation",
  copySelectedItemsToClipboard: "Copy Bibliography",
  sync: "Sync",
  toggleAllRead: "Mark All as Read",
  toggleRead: "Toggle Read",
  showTabsMenu: "Show Tabs Menu",
};

export type ShortcutConflict =
  | { kind: "zotero"; label: string }
  | { kind: "plugin"; id: ShortcutId }
  | { kind: "send" };

/** What already uses `shortcut`, other than shortcut `id` itself. */
export function findShortcutConflict(
  id: ShortcutId,
  shortcut: Shortcut,
): ShortcutConflict | null {
  if (sameShortcut(sendShortcut(), shortcut)) return { kind: "send" };
  for (const other of SHORTCUT_IDS) {
    if (other !== id && sameShortcut(readShortcut(other), shortcut))
      return { kind: "plugin", id: other };
  }
  for (const [name, label] of Object.entries(ZOTERO_KEY_LABELS)) {
    let letter: unknown = "";
    try {
      letter = Zotero.Prefs.get(`extensions.zotero.keys.${name}`, true);
    } catch {
      letter = "";
    }
    if (typeof letter !== "string" || !letter.trim()) continue;
    const zotero = parseShortcut(`Accel+Shift+${letter.trim()}`);
    if (sameShortcut(zotero, shortcut)) return { kind: "zotero", label };
  }
  return null;
}

/** Called when a window shortcut fires in a main window. */
export type WindowShortcutHandlers = Partial<
  Record<ShortcutId, (win: Window) => void>
>;

function toXulModifiers(modifiers: Modifier[]): string {
  const map: Record<Modifier, string> = {
    Accel: "accel",
    Ctrl: "control",
    Alt: "alt",
    Shift: "shift",
    Meta: "meta",
  };
  return modifiers.map((name) => map[name]).join(",");
}

/** Removes the keys this or an older version added to a main window. */
export function removeWindowShortcuts(doc: Document): void {
  doc
    .querySelectorAll(`[id="${KEYSET_ID}"], [id="${LEGACY_STANDALONE_KEY_ID}"]`)
    .forEach((el: Element) => el.remove());
}

/**
 * Puts the current window shortcuts into a main window. The keys go in a
 * keyset of their own that is replaced whole on every change: Firefox reads
 * a keyset's keys once, so a key edited in place keeps its old shortcut.
 */
export function installWindowShortcuts(
  doc: Document,
  handlers: WindowShortcutHandlers,
): void {
  removeWindowShortcuts(doc);
  const xulDoc = doc as Document & {
    createXULElement: (tag: string) => Element;
  };
  const keyset = xulDoc.createXULElement("keyset");
  keyset.id = KEYSET_ID;
  for (const id of SHORTCUT_IDS) {
    const handler = handlers[id];
    if (!handler || SHORTCUT_DEFINITIONS[id].scope !== "window") continue;
    const shortcut = readShortcut(id);
    if (!shortcut) continue;
    const key = xulDoc.createXULElement("key");
    key.id = `${KEYSET_ID}-${id}`;
    const modifiers = toXulModifiers(shortcut.modifiers);
    if (modifiers) key.setAttribute("modifiers", modifiers);
    if (isFunctionKey(shortcut.key)) {
      key.setAttribute("keycode", `VK_${shortcut.key}`);
    } else {
      key.setAttribute("key", shortcut.key);
    }
    // Firefox skips a key with neither command nor oncommand.
    key.setAttribute("oncommand", "void(0)");
    key.addEventListener("command", () => {
      const win = doc.defaultView;
      if (win) handler(win);
    });
    keyset.appendChild(key);
  }
  doc.documentElement?.appendChild(keyset);
}

type PrefsObserverApi = {
  registerObserver: (
    name: string,
    handler: () => void,
    global?: boolean,
  ) => symbol | number;
  unregisterObserver: (id: symbol | number) => void;
};

/**
 * Calls `onChange` when any shortcut pref or the send key changes. Returns a function that
 * stops watching.
 */
export function watchShortcutPrefs(onChange: () => void): () => void {
  const prefs = Zotero.Prefs as unknown as PrefsObserverApi;
  const ids: Array<symbol | number> = [];
  const names = [...SHORTCUT_IDS.map(prefKey), SEND_KEY_PREF];
  for (const name of names) {
    try {
      ids.push(prefs.registerObserver(name, () => onChange(), true));
    } catch {
      // Without observers a change applies at the next start.
    }
  }
  return () => {
    for (const observerId of ids.splice(0)) {
      try {
        prefs.unregisterObserver(observerId);
      } catch {
        // Already gone.
      }
    }
  };
}

// ── The send key ────────────────────────────────────────────────────────────

/**
 * Which key sends in the boxes that send a message (the chat box in the
 * panel and the standalone window, the Inline Ask card, the note writing
 * pop-up): "enter" (the default) or "accelEnter" (Cmd/Ctrl+Enter).
 */
export type SendKey = "enter" | "accelEnter";

const SEND_KEY_PREF = `${config.prefsPrefix}.sendKey`;

export function readSendKey(): SendKey {
  return Zotero.Prefs.get(SEND_KEY_PREF, true) === "accelEnter"
    ? "accelEnter"
    : "enter";
}

export function writeSendKey(sendKey: SendKey): void {
  Zotero.Prefs.set(SEND_KEY_PREF, sendKey, true);
}

function sendShortcut(): Shortcut | null {
  return readSendKey() === "accelEnter"
    ? { modifiers: ["Accel"], key: ENTER }
    : null;
}

/**
 * What a key press does in a box that sends a message:
 * - "send": the send key.
 * - "steer": the steer key; the chat box steers a running answer with it,
 *   and sends with it when nothing runs.
 * - "newline": Enter that only adds a line; the box keeps its default.
 * - "other": not Enter, or Enter that belongs to an input method choosing
 *   characters.
 */
export type SendBoxKeyAction = "send" | "steer" | "newline" | "other";

export function classifySendBoxKey(
  event: KeyEventLike & Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">>,
  isMac: boolean = isMacPlatform(),
): SendBoxKeyAction {
  if (event.key !== "Enter") return "other";
  if (event.isComposing || event.keyCode === 229) return "other";
  const steer = readShortcut("steer");
  if (steer && sameShortcut(shortcutFromKeyEvent(event, isMac), steer))
    return "steer";
  if (readSendKey() === "enter") return event.shiftKey ? "newline" : "send";
  const accel = isMac ? event.metaKey : event.ctrlKey;
  const otherCommand = isMac ? event.ctrlKey : event.metaKey;
  return accel && !otherCommand && !event.shiftKey && !event.altKey
    ? "send"
    : "newline";
}

/** The keys the send-box hints name, as they read on this computer. */
export function sendKeyLabels(isMac: boolean = isMacPlatform()): {
  /** The key that sends, such as "Enter" or "⌘Enter". */
  send: string;
  /** The key a hint offers for a new line. */
  newline: string;
  /** The steer key, or "" when it is off. */
  steer: string;
} {
  const send = sendShortcut();
  const steer = readShortcut("steer");
  return {
    send: send ? formatShortcut(send, isMac) : "Enter",
    newline: send ? "Enter" : "Shift+Enter",
    steer: steer ? formatShortcut(steer, isMac) : "",
  };
}
