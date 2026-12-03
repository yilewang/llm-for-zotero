import { config } from "../../../package.json";
import {
  DEFAULT_STANDALONE_SHORTCUT,
  formatShortcut,
  parseShortcut,
  readStandaloneShortcut,
  shortcutFromKeyEvent,
  writeStandaloneShortcut,
} from "../standaloneShortcut";

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "OS"]);

/**
 * The Settings row that changes the standalone window's shortcut: click the
 * box and press the new keys, Reset brings back the default, Turn off
 * removes it. Escape leaves the shortcut as it was.
 */
export function bindStandaloneShortcutPreference(doc: Document): void {
  const input = doc.querySelector<HTMLInputElement>(
    `#${config.addonRef}-standalone-shortcut`,
  );
  const resetBtn = doc.querySelector<HTMLButtonElement>(
    `#${config.addonRef}-standalone-shortcut-reset`,
  );
  const clearBtn = doc.querySelector<HTMLButtonElement>(
    `#${config.addonRef}-standalone-shortcut-clear`,
  );
  const hint = doc.querySelector<HTMLElement>(
    `#${config.addonRef}-standalone-shortcut-hint`,
  );
  if (!input) return;
  const isMac = Boolean(Zotero.isMac);
  const defaultHint = hint?.textContent || "";
  const setHint = (text: string | null) => {
    if (hint) hint.textContent = text ?? defaultHint;
  };
  const render = () => {
    const shortcut = readStandaloneShortcut();
    input.value = shortcut ? formatShortcut(shortcut, isMac) : "Off";
  };
  render();

  input.addEventListener("focus", () => {
    input.value = "Press the new keys…";
    setHint("Press Escape to keep the current shortcut.");
  });
  input.addEventListener("blur", () => {
    render();
    setHint(null);
  });
  input.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key === "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (MODIFIER_KEYS.has(event.key)) return;
    if (event.key === "Escape") {
      input.blur();
      return;
    }
    const shortcut = shortcutFromKeyEvent(event, isMac);
    if (!shortcut) {
      setHint(
        `Add ${isMac ? "Cmd, Ctrl or Option" : "Ctrl or Alt"} to a letter or number, or use an F key.`,
      );
      return;
    }
    writeStandaloneShortcut(shortcut);
    input.blur();
  });
  resetBtn?.addEventListener("click", () => {
    writeStandaloneShortcut(parseShortcut(DEFAULT_STANDALONE_SHORTCUT));
    render();
  });
  clearBtn?.addEventListener("click", () => {
    writeStandaloneShortcut(null);
    render();
  });
}
