import { config } from "../../../package.json";
import { HTML_NS } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";
import {
  defaultShortcut,
  findShortcutConflict,
  formatShortcut,
  isDefaultShortcut,
  readShortcut,
  resetShortcut,
  SHORTCUT_DEFINITIONS,
  SHORTCUT_IDS,
  shortcutFromKeyEvent,
  watchShortcutPrefs,
  writeShortcut,
  type ShortcutId,
} from "../keyboardShortcuts";

/**
 * The Keyboard shortcuts section on the Customization tab (approved
 * prototype): one row per shortcut with its label, where it works, the key
 * box and a Reset link when it differs from the default; Reset all on top.
 * Folded by default, like Message typography; it stays open or closed
 * across the re-renders below.
 *
 * Click a key box, then press the new keys: Escape cancels, Delete or
 * Backspace turns the shortcut off. A combination Zotero or another of the
 * plugin's shortcuts already uses is refused with the reason, and the old
 * shortcut stays. Every change applies at once (keyboardShortcuts.ts).
 */

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "OS"]);

const ERROR_COLOR = "#c0281c";
const ACCENT = "var(--accent-blue, #3478f6)";

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  css: string[] = [],
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as HTMLElementTagNameMap[K];
  if (css.length) node.style.cssText = css.join(";");
  if (text !== undefined) node.textContent = text;
  return node;
}

type RowState =
  | { kind: "rest" }
  | { kind: "recording"; error?: string; attempted?: string };

export function registerKeyboardShortcutsPreferencePanel(win: Window): void {
  const doc = win.document;
  const root = doc.querySelector(
    `#${config.addonRef}-keyboard-shortcuts-root`,
  ) as HTMLElement | null;
  if (!root) return;
  const isMac = Boolean((Zotero as { isMac?: boolean }).isMac);
  const states = new Map<ShortcutId, RowState>();
  let focusAfterRender: ShortcutId | null = null;

  const modifierHint = isMac
    ? t("A shortcut needs ⌘, ⌃ or ⌥.")
    : t("A shortcut needs Ctrl or Alt.");

  const fold = el(doc, "details", ["display:block"]);
  const summary = el(
    doc,
    "summary",
    [
      "font-size:11px",
      "color:var(--fill-secondary, #888)",
      "cursor:pointer",
      "user-select:none",
    ],
    t("Keyboard shortcuts"),
  );
  const body = el(doc, "div", ["margin-top:8px", "padding-left:14px"]);
  fold.append(summary, body);
  root.replaceChildren(fold);

  const render = () => {
    body.replaceChildren();
    const section = el(doc, "div", [
      "display:flex",
      "flex-direction:column",
      "gap:6px",
    ]);
    section.setAttribute("data-llm-keyboard-shortcuts", "true");

    // The hint, with Reset all at the end of its line.
    const head = el(doc, "div", [
      "display:flex",
      "align-items:center",
      "gap:10px",
    ]);
    const resetAll = el(doc, "button", [], t("Reset all"));
    resetAll.type = "button";
    resetAll.disabled = SHORTCUT_IDS.every((id) => isDefaultShortcut(id));
    resetAll.addEventListener("click", () => {
      states.clear();
      for (const id of SHORTCUT_IDS) resetShortcut(id);
      render();
    });
    const hint = el(
      doc,
      "span",
      ["flex:1", "font-size:11px", "color:var(--fill-secondary, #888)"],
      `${t("Click a shortcut and press the new keys. Esc cancels, Delete turns it off.")} ${modifierHint}`,
    );

    const table = el(doc, "div", [
      "display:flex",
      "flex-direction:column",
      "border:1px solid var(--fill-quinary, rgba(0,0,0,0.12))",
      "border-radius:8px",
      "overflow:hidden",
    ]);
    SHORTCUT_IDS.forEach((id, index) => {
      table.append(renderRow(id, index === SHORTCUT_IDS.length - 1));
    });

    head.append(hint, resetAll);
    section.append(head, table);
    body.append(section);
    if (focusAfterRender) {
      body
        .querySelector<HTMLElement>(
          `[data-llm-shortcut-box="${focusAfterRender}"]`,
        )
        ?.focus();
      focusAfterRender = null;
    }
  };

  const finish = (id: ShortcutId) => {
    states.set(id, { kind: "rest" });
    render();
  };

  const onKeyDown = (id: ShortcutId, event: KeyboardEvent) => {
    if (event.key === "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (MODIFIER_KEYS.has(event.key)) return;
    if (event.key === "Escape") {
      finish(id);
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      writeShortcut(id, null);
      finish(id);
      return;
    }
    const shortcut = shortcutFromKeyEvent(event, isMac);
    if (!shortcut) {
      states.set(id, { kind: "recording", error: modifierHint });
      focusAfterRender = id;
      render();
      return;
    }
    const keys = formatShortcut(shortcut, isMac);
    const conflict = findShortcutConflict(id, shortcut);
    if (conflict) {
      const error =
        conflict.kind === "zotero"
          ? t("{keys} is Zotero's “{name}”. Pick another.")
              .replace("{keys}", keys)
              .replace("{name}", t(conflict.label))
          : t("{keys} is already “{name}”. Pick another.")
              .replace("{keys}", keys)
              .replace("{name}", t(SHORTCUT_DEFINITIONS[conflict.id].label));
      states.set(id, { kind: "recording", error, attempted: keys });
      focusAfterRender = id;
      render();
      return;
    }
    writeShortcut(id, shortcut);
    finish(id);
  };

  const renderRow = (id: ShortcutId, last: boolean): HTMLElement => {
    const definition = SHORTCUT_DEFINITIONS[id];
    const state = states.get(id) || { kind: "rest" };
    const recording = state.kind === "recording";
    const error = recording ? state.error : undefined;
    const row = el(doc, "div", [
      "display:grid",
      "grid-template-columns:minmax(0,1fr) 128px 56px",
      "align-items:center",
      "gap:10px",
      "padding:8px 12px",
      ...(last
        ? []
        : ["border-bottom:1px solid var(--fill-quinary, rgba(0,0,0,0.08))"]),
    ]);
    row.setAttribute("data-llm-shortcut-row", id);

    const text = el(doc, "div", [
      "display:flex",
      "flex-direction:column",
      "gap:1px",
      "min-width:0",
    ]);
    const label = el(
      doc,
      "span",
      ["font-weight:600", "font-size:12px"],
      t(definition.label),
    );
    const where = el(
      doc,
      "span",
      [
        "font-size:11px",
        `color:${error ? ERROR_COLOR : "var(--fill-secondary, #888)"}`,
      ],
      error ||
        (recording
          ? t("Press keys · Esc cancels · Delete turns off")
          : t(definition.where)),
    );
    text.append(label, where);

    const current = readShortcut(id);
    const box = el(doc, "button", [
      "font:inherit",
      "font-size:12px",
      "padding:4px 8px",
      "border-radius:6px",
      "text-align:center",
      "cursor:pointer",
      "white-space:nowrap",
      "overflow:hidden",
      "text-overflow:ellipsis",
      ...(error
        ? [
            `border:2px solid ${ERROR_COLOR}`,
            `color:${ERROR_COLOR}`,
            "font-weight:600",
          ]
        : recording
          ? [`border:2px solid ${ACCENT}`, `color:${ACCENT}`]
          : current
            ? [
                "border:1px solid var(--fill-quarternary, rgba(0,0,0,0.2))",
                "font-weight:600",
              ]
            : [
                "border:1px dashed var(--fill-quarternary, rgba(0,0,0,0.25))",
                "color:var(--fill-secondary, #888)",
              ]),
    ]);
    box.type = "button";
    box.setAttribute("data-llm-shortcut-box", id);
    box.textContent = recording
      ? state.attempted || t("Press keys…")
      : current
        ? formatShortcut(current, isMac)
        : t("Off");
    box.title = t(definition.label);
    box.addEventListener("click", () => {
      if (recording) return;
      for (const other of SHORTCUT_IDS) states.set(other, { kind: "rest" });
      states.set(id, { kind: "recording" });
      focusAfterRender = id;
      render();
    });
    if (recording) {
      box.addEventListener("keydown", (event) => onKeyDown(id, event), true);
      box.addEventListener("blur", () => {
        // A re-render moves focus to the new box; only a real blur ends it.
        doc.defaultView?.setTimeout(() => {
          const active = doc.activeElement as HTMLElement | null;
          if (active?.getAttribute("data-llm-shortcut-box") === id) return;
          if (states.get(id)?.kind === "recording") finish(id);
        }, 0);
      });
    }

    const reset = el(doc, "span", ["font-size:11px", "text-align:center"]);
    if (sameAsDefault(id)) {
      reset.textContent = t("Default");
      reset.style.color = "var(--fill-tertiary, #b0b0b5)";
    } else {
      const link = el(
        doc,
        "a",
        ["cursor:pointer", "color:var(--accent-blue, #2b62c9)"],
        t("Reset"),
      );
      link.setAttribute("href", "#");
      link.addEventListener("click", (event) => {
        event.preventDefault();
        states.set(id, { kind: "rest" });
        resetShortcut(id);
        render();
      });
      reset.append(link);
    }
    row.append(text, box, reset);
    return row;
  };

  const sameAsDefault = (id: ShortcutId): boolean => {
    const current = readShortcut(id);
    return Boolean(
      current &&
      formatShortcut(current, isMac) ===
        formatShortcut(defaultShortcut(id), isMac),
    );
  };

  render();
  // A change made elsewhere (another Settings window) shows here too.
  const stop = watchShortcutPrefs(() => {
    const recordingNow = SHORTCUT_IDS.some(
      (id) => states.get(id)?.kind === "recording",
    );
    if (!recordingNow) render();
  });
  win.addEventListener("unload", stop, { once: true });
}
