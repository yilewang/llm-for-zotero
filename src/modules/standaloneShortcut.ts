import { config } from "../../package.json";

/**
 * The keyboard shortcut that opens the standalone window. Users can change it
 * in Settings, because Ctrl+Shift+L is taken by the system or the input method
 * on some computers (often Linux), and Zotero then never sees it.
 *
 * The pref holds a "+"-joined list such as "Accel+Shift+L": the modifiers
 * (Accel, Ctrl, Alt, Shift, Meta) and then one key (A-Z, 0-9 or F1-F12).
 * "Accel" is Cmd on macOS and Ctrl elsewhere. An empty value turns the
 * shortcut off.
 */
export const STANDALONE_SHORTCUT_PREF = "standaloneShortcut";
export const DEFAULT_STANDALONE_SHORTCUT = "Accel+Shift+L";

/** Older versions put the key straight into Zotero's main keyset. */
export const LEGACY_STANDALONE_SHORTCUT_KEY_ID = "llmforzotero-key-standalone";
const KEYSET_ID = "llmforzotero-keyset";
const KEY_ID = "llmforzotero-key-open-standalone";

const MODIFIER_ORDER = ["Accel", "Ctrl", "Alt", "Shift", "Meta"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];

export type ParsedShortcut = { modifiers: Modifier[]; key: string };

function normalizeKey(raw: string): string | null {
  const key = raw.trim().toUpperCase();
  if (/^[A-Z0-9]$/.test(key)) return key;
  const fKey = /^F([1-9]|1[0-2])$/.exec(key);
  return fKey ? key : null;
}

function isFunctionKey(key: string): boolean {
  return key.length > 1 && key.startsWith("F");
}

/**
 * Reads a stored shortcut. Returns null for a value that is empty or not
 * usable, such as a letter with no Ctrl, Alt or Cmd (it would fire while
 * typing).
 */
export function parseShortcut(value: string): ParsedShortcut | null {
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
  const hasCommandModifier = ["Accel", "Ctrl", "Alt", "Meta"].some((name) =>
    modifiers.has(name as Modifier),
  );
  if (!hasCommandModifier && !isFunctionKey(key)) return null;
  return {
    modifiers: MODIFIER_ORDER.filter((name) => modifiers.has(name)),
    key,
  };
}

export function serializeShortcut(shortcut: ParsedShortcut): string {
  return [...shortcut.modifiers, shortcut.key].join("+");
}

/** The shortcut from the pref: the default when unset or unusable, null when off. */
export function readStandaloneShortcut(): ParsedShortcut | null {
  const stored = Zotero.Prefs.get(
    `${config.prefsPrefix}.${STANDALONE_SHORTCUT_PREF}`,
    true,
  );
  if (typeof stored !== "string") {
    return parseShortcut(DEFAULT_STANDALONE_SHORTCUT);
  }
  if (!stored.trim()) return null;
  return parseShortcut(stored) || parseShortcut(DEFAULT_STANDALONE_SHORTCUT);
}

export function writeStandaloneShortcut(shortcut: ParsedShortcut | null): void {
  Zotero.Prefs.set(
    `${config.prefsPrefix}.${STANDALONE_SHORTCUT_PREF}`,
    shortcut ? serializeShortcut(shortcut) : "",
    true,
  );
}

/** How the shortcut reads to people, e.g. "Ctrl+Shift+L" or "Cmd+Shift+L". */
export function formatShortcut(
  shortcut: ParsedShortcut,
  isMac: boolean,
): string {
  const label = (name: Modifier): string => {
    if (name === "Accel") return isMac ? "Cmd" : "Ctrl";
    if (name === "Alt") return isMac ? "Option" : "Alt";
    if (name === "Meta") return isMac ? "Cmd" : "Super";
    return name;
  };
  return [...shortcut.modifiers.map(label), shortcut.key].join("+");
}

type KeyEventLike = Pick<
  KeyboardEvent,
  "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
>;

/**
 * The shortcut a key press makes, for recording a new one in Settings.
 * Reads the physical key (event.code) so Option and Shift, which change the
 * typed character, still give the letter on the key. Returns null for a press
 * of a modifier alone or a key that cannot be a shortcut.
 */
export function shortcutFromKeyEvent(
  event: KeyEventLike,
  isMac: boolean,
): ParsedShortcut | null {
  const code = `${event.code || ""}`;
  let key: string | null = null;
  const letter = /^Key([A-Z])$/.exec(code);
  const digit = /^Digit([0-9])$/.exec(code);
  if (letter) key = letter[1];
  else if (digit) key = digit[1];
  else key = normalizeKey(code) || normalizeKey(`${event.key || ""}`);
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

/** Removes the shortcut this or an older version added to a main window. */
export function removeStandaloneShortcut(doc: Document): void {
  doc
    .querySelectorAll(
      `[id="${KEYSET_ID}"], [id="${LEGACY_STANDALONE_SHORTCUT_KEY_ID}"]`,
    )
    .forEach((el: Element) => el.remove());
}

/**
 * Puts the current shortcut into a main window. The key goes in a keyset of
 * its own that is replaced as a whole on every change: Firefox reads a
 * keyset's keys once, so editing a key in place would keep the old shortcut.
 */
export function installStandaloneShortcut(
  doc: Document,
  onCommand: () => void,
): void {
  removeStandaloneShortcut(doc);
  const shortcut = readStandaloneShortcut();
  if (!shortcut) return;
  const xulDoc = doc as Document & {
    createXULElement: (tag: string) => Element;
  };
  const keyset = xulDoc.createXULElement("keyset");
  keyset.id = KEYSET_ID;
  const key = xulDoc.createXULElement("key");
  key.id = KEY_ID;
  const modifiers = toXulModifiers(shortcut.modifiers);
  if (modifiers) key.setAttribute("modifiers", modifiers);
  if (isFunctionKey(shortcut.key)) {
    key.setAttribute("keycode", `VK_${shortcut.key}`);
  } else {
    key.setAttribute("key", shortcut.key);
  }
  // A key with no command or oncommand is skipped by Firefox.
  key.setAttribute("oncommand", "void(0)");
  key.addEventListener("command", () => onCommand());
  keyset.appendChild(key);
  doc.documentElement?.appendChild(keyset);
}

/**
 * Re-installs the shortcut in every main window when the pref changes.
 * Returns a function that stops watching.
 */
export function watchStandaloneShortcutPref(reinstall: () => void): () => void {
  let observerId: symbol | number | null = null;
  try {
    observerId = (
      Zotero.Prefs as unknown as {
        registerObserver: (
          name: string,
          handler: () => void,
          global?: boolean,
        ) => symbol | number;
      }
    ).registerObserver(
      `${config.prefsPrefix}.${STANDALONE_SHORTCUT_PREF}`,
      () => reinstall(),
      true,
    );
  } catch {
    observerId = null;
  }
  return () => {
    if (observerId === null) return;
    try {
      (
        Zotero.Prefs as unknown as {
          unregisterObserver: (id: symbol | number) => void;
        }
      ).unregisterObserver(observerId);
    } catch {
      // Already gone.
    }
    observerId = null;
  };
}
