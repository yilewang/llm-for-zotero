import { config, MAX_EDITABLE_SHORTCUTS } from "./constants";
import { shortcutTextCache } from "./state";
import {
  createCustomShortcutId,
  migrateShortcutDefaultsIfNeeded,
  normalizeShortcutOrderForVisibleIds,
  SHORTCUT_LISTS,
  type ShortcutListKind,
} from "./prefHelpers";
import { createShortcutRowView, type ShortcutRowView } from "./shortcutEditing";
import { setShortcutRowList } from "./shortcutRow";
import {
  recordShortcutEditsClearedByUser,
  recordShortcutsDeletedByUser,
} from "./shortcutSync";
import { showShortcutEditDialog } from "./shortcutEditDialog";
import { showStandaloneConfirmationDialog } from "./standaloneConfirmationDialog";
import { createElement } from "../../utils/domHelpers";
import { isChineseLocale, t } from "../../utils/i18n";

export function closeShortcutMenu(menu: HTMLDivElement | null): void {
  if (!menu) return;
  menu.style.display = "none";
  menu.dataset.menuKind = "";
  menu.dataset.shortcutId = "";
}

export function isShortcutMenuVisible(menu: HTMLDivElement | null): boolean {
  return Boolean(menu && menu.style.display !== "none");
}

async function fetchShortcutFile(path: string): Promise<string | null> {
  if (shortcutTextCache.has(path)) {
    return shortcutTextCache.get(path)!;
  }
  const uri = `chrome://${config.addonRef}/content/shortcuts/${path}`;
  const fetchFn = ztoolkit.getGlobal("fetch") as typeof fetch;
  try {
    const res = await fetchFn(uri);
    if (!res.ok) return null;
    const text = await res.text();
    shortcutTextCache.set(path, text);
    return text;
  } catch {
    return null;
  }
}

/**
 * Load a built-in shortcut prompt in the plugin's UI language, falling back
 * to the English file when no localized copy exists.
 */
export async function loadShortcutText(file: string): Promise<string> {
  if (isChineseLocale()) {
    const localized = await fetchShortcutFile(`zh-CN/${file}`);
    if (localized !== null) return localized;
  }
  const text = await fetchShortcutFile(file);
  if (text === null) {
    throw new Error(`Failed to load ${file}`);
  }
  return text;
}

/**
 * Puts a prompt that still needs a topic in the box, before what the user
 * has typed, and leaves the caret where the topic goes.
 */
function fillInputWithPrompt(input: HTMLTextAreaElement, prompt: string): void {
  const win = input.ownerDocument.defaultView;
  if (!win || input.disabled) return;
  // After "@" the paper picker reads the letters that follow it.
  const lead = prompt.endsWith("@") ? prompt : `${prompt} `;
  input.value = `${lead}${input.value.trimStart()}`;
  input.focus({ preventScroll: true });
  input.setSelectionRange(lead.length, lead.length);
  // The same event typing produces: it saves the draft, grows the box and
  // opens the paper picker.
  input.dispatchEvent(
    new win.InputEvent("input", { bubbles: true, inputType: "insertText" }),
  );
}

type Shortcut = {
  id: string;
  kind: "builtin" | "custom";
  prompt: string;
  label: string;
  fillsInput?: boolean;
};

const DEFAULT_CUSTOM_LABEL = "Custom Shortcut";

/** One chat type's shortcuts in the row's order; null once `isCurrent` ends. */
async function loadShortcuts(
  mode: ShortcutListKind,
  isCurrent: () => boolean,
): Promise<Shortcut[] | null> {
  const list = SHORTCUT_LISTS[mode];
  const prompts = list.getOverrides();
  const labels = list.getLabels();
  const deletedIds = new Set(list.getDeletedIds());
  const shortcuts: Shortcut[] = [];
  for (const { id, label, file, fillsInput } of list.builtins) {
    if (deletedIds.has(id)) continue;
    const prompt =
      (prompts[id] || "").trim() ||
      (await loadShortcutText(file).catch(() => "")).trim();
    if (!isCurrent()) return null;
    const defaultLabel = mode === "library" ? t(label) : label;
    shortcuts.push({
      id,
      kind: "builtin",
      prompt,
      label: (labels[id] || "").trim() || defaultLabel,
      fillsInput,
    });
  }
  const customSlots = Math.max(0, MAX_EDITABLE_SHORTCUTS - shortcuts.length);
  for (const { id, label, prompt } of list.getCustom().slice(0, customSlots))
    shortcuts.push({
      id,
      kind: "custom",
      prompt: prompt.trim(),
      label: label.trim() || DEFAULT_CUSTOM_LABEL,
    });

  const savedOrder = list.getOrder();
  const order = normalizeShortcutOrderForVisibleIds(
    savedOrder,
    shortcuts.map(({ id }) => id),
  );
  if (
    order.length !== savedOrder.length ||
    order.some((id, index) => id !== savedOrder[index])
  )
    list.setOrder(order);
  return shortcuts.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

function saveShortcut(
  mode: ShortcutListKind,
  { id, kind, label }: Shortcut,
  next: { label: string; prompt: string },
): void {
  const list = SHORTCUT_LISTS[mode];
  const nextLabel = next.label.trim();
  const prompt = next.prompt.trim();
  if (kind === "custom") {
    list.setCustom(
      list
        .getCustom()
        .map((shortcut) =>
          shortcut.id === id
            ? { ...shortcut, label: nextLabel || label, prompt }
            : shortcut,
        ),
    );
    return;
  }
  list.setOverrides({ ...list.getOverrides(), [id]: prompt });
  const labels = list.getLabels();
  if (nextLabel) labels[id] = nextLabel;
  else {
    delete labels[id];
    recordShortcutEditsClearedByUser(mode, id, ["label"]);
  }
  list.setLabels(labels);
}

function addShortcut(
  mode: ShortcutListKind,
  next: { label: string; prompt: string },
): void {
  const list = SHORTCUT_LISTS[mode];
  const id = createCustomShortcutId();
  list.setCustom([
    ...list.getCustom(),
    {
      id,
      label: next.label.trim() || DEFAULT_CUSTOM_LABEL,
      prompt: next.prompt.trim(),
    },
  ]);
  list.setOrder([...list.getOrder(), id]);
}

/** Takes a shortcut out of the row. Returns what puts it back as it was. */
function removeShortcut(
  mode: ShortcutListKind,
  { id, kind }: Shortcut,
): () => void {
  const list = SHORTCUT_LISTS[mode];
  const order = list.getOrder();
  const custom = list.getCustom();
  const customIndex = custom.findIndex((shortcut) => shortcut.id === id);
  const prompts = list.getOverrides();
  const labels = list.getLabels();
  const prompt = prompts[id];
  const label = labels[id];

  if (kind === "custom") {
    list.setCustom(custom.filter((shortcut) => shortcut.id !== id));
    recordShortcutsDeletedByUser(mode, [id]);
  } else {
    list.setDeletedIds([...new Set([...list.getDeletedIds(), id])]);
    delete prompts[id];
    list.setOverrides(prompts);
    delete labels[id];
    list.setLabels(labels);
    recordShortcutEditsClearedByUser(mode, id, ["prompt", "label"]);
  }
  list.setOrder(order.filter((entry) => entry !== id));

  // Only this shortcut comes back: whatever else changed meanwhile stays.
  return () => {
    if (kind === "custom") {
      const now = list.getCustom().filter((shortcut) => shortcut.id !== id);
      if (customIndex >= 0) now.splice(customIndex, 0, custom[customIndex]);
      list.setCustom(now);
    } else {
      list.setDeletedIds(list.getDeletedIds().filter((entry) => entry !== id));
      recordShortcutEditsClearedByUser(mode, id, ["hidden"]);
      if (prompt) list.setOverrides({ ...list.getOverrides(), [id]: prompt });
      if (label) list.setLabels({ ...list.getLabels(), [id]: label });
    }
    const now = list.getOrder().filter((entry) => entry !== id);
    const next = order
      .slice(order.indexOf(id) + 1)
      .find((entry) => now.includes(entry));
    now.splice(next ? now.indexOf(next) : now.length, 0, id);
    list.setOrder(now);
  };
}

function resetShortcuts(mode: ShortcutListKind): void {
  const list = SHORTCUT_LISTS[mode];
  const ids = [...list.builtins, ...list.getCustom()].map(({ id }) => id);
  list.reset();
  recordShortcutsDeletedByUser(mode, ids);
  shortcutTextCache.clear();
}

/** How long "Removed … Undo" stays in the status line. */
const UNDO_NOTE_MS = 12000;

/**
 * Says something about the shortcuts in the status line under the composer.
 * The line gets its earlier text back afterwards, unless something else has
 * been written there meanwhile. Returns what takes the note away.
 */
function showShortcutNote(
  body: Element,
  text: string,
  undo?: () => void,
): () => void {
  const status = body.querySelector<HTMLElement>("#llm-status");
  if (!status) return () => {};
  const doc = body.ownerDocument!;
  const shown = status.querySelector<HTMLElement>(".llm-shortcut-note");
  const before = shown
    ? {
        text: shown.dataset.beforeText ?? "",
        className: shown.dataset.beforeClass ?? "llm-status",
      }
    : { text: status.textContent ?? "", className: status.className };
  const note = createElement(doc, "span", "llm-shortcut-note");
  note.dataset.beforeText = before.text;
  note.dataset.beforeClass = before.className;
  note.append(
    createElement(doc, "span", "llm-shortcut-note-text", { textContent: text }),
  );
  const clear = () => {
    if (note.parentElement !== status) return;
    status.textContent = before.text;
    status.className = before.className;
  };
  if (undo) {
    const button = createElement(doc, "button", "llm-shortcut-note-undo", {
      type: "button",
      textContent: t("Undo"),
    });
    button.addEventListener("click", () => {
      clear();
      undo();
    });
    note.append(button);
    doc.defaultView?.setTimeout(clear, UNDO_NOTE_MS);
  }
  status.replaceChildren(note);
  status.className = "llm-status";
  return clear;
}

type ShortcutRow = {
  view: ShortcutRowView;
  item: Zotero.Item | null | undefined;
  mode: ShortcutListKind;
  shortcuts: Shortcut[];
  /** Counts the renders, so that a slower one never replaces a newer one. */
  generation: number;
};

const shortcutRows = new WeakMap<Element, ShortcutRow>();

/** Wires a panel's row and its menu, once for as long as the row lives. */
function bindShortcutButtons(body: Element, container: HTMLElement) {
  const doc = body.ownerDocument as Document;
  const menu = body.querySelector<HTMLDivElement>("#llm-shortcut-menu");
  const menuItem = (name: string) =>
    body.querySelector<HTMLButtonElement>(`#llm-shortcut-menu-${name}`)!;
  const find = (id: string) =>
    row.shortcuts.find((shortcut) => shortcut.id === id);
  const redraw = () => renderShortcuts(body, row.item, row.mode);
  let clearHint = () => {};

  const use = (id: string) => {
    const shortcut = find(id);
    const input = body.querySelector<HTMLTextAreaElement>("#llm-input");
    const send = body.querySelector<HTMLButtonElement>("#llm-send");
    if (!shortcut?.prompt || !row.item || !input || !send) return;
    if (shortcut.fillsInput) {
      fillInputWithPrompt(input, shortcut.prompt);
      return;
    }
    input.value = shortcut.prompt;
    send.click();
  };

  const edit = async (id: string) => {
    const { mode } = row;
    const shortcut = find(id);
    if (!shortcut) return;
    const next = await openShortcutEditDialog(
      doc,
      shortcut.label,
      shortcut.prompt,
    );
    if (!next) return;
    saveShortcut(mode, shortcut, next);
    await redraw();
  };

  const add = async () => {
    const { mode } = row;
    const next = await openShortcutEditDialog(doc, "", "", "Add Shortcut");
    if (!next) return;
    addShortcut(mode, next);
    await redraw();
    row.view.showEnd();
  };

  const remove = async (id: string) => {
    const { mode } = row;
    const shortcut = find(id);
    if (!shortcut) return;
    const putBack = removeShortcut(mode, shortcut);
    await redraw();
    showShortcutNote(
      body,
      t("Removed “{label}”").replace("{label}", shortcut.label),
      () => {
        putBack();
        void redraw();
      },
    );
  };

  const reset = async () => {
    const { mode } = row;
    if (!(await openResetShortcutsDialog(doc))) return;
    resetShortcuts(mode);
    row.view.setEditing(false);
    await redraw();
  };

  /** The menu of a button, or of an empty row (null). */
  const openMenu = (event: MouseEvent, id: string | null) => {
    if (!menu) return;
    menu.dataset.menuKind = id ? "shortcut" : "panel";
    menu.dataset.shortcutId = id ?? "";
    // The row lets the pointer through its empty space (see .llm-shortcuts),
    // so a button's menu is the only place that offers the row's actions.
    for (const name of ["edit", "delete", "move"])
      menuItem(name).style.display = id ? "flex" : "none";
    for (const name of ["add", "reset"]) menuItem(name).style.display = "flex";
    menuItem("add").disabled = row.shortcuts.length >= MAX_EDITABLE_SHORTCUTS;
    placeShortcutMenu(menu, event.clientX + 4, event.clientY + 4);
  };

  if (menu) {
    const onMenu = (name: string, run: (id: string) => unknown) => {
      menuItem(name).onclick = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        const id = menu.dataset.shortcutId || "";
        closeShortcutMenu(menu);
        void run(id);
      };
    };
    onMenu("edit", edit);
    onMenu("delete", remove);
    onMenu("add", add);
    onMenu("move", () => row.view.setEditing(true));
    onMenu("reset", reset);
  }

  const row: ShortcutRow = {
    view: createShortcutRowView(container, {
      use,
      edit: (id) => void edit(id),
      remove: (id) => void remove(id),
      add: () => void add(),
      reorder: (ids) => {
        SHORTCUT_LISTS[row.mode].setOrder(ids);
        row.shortcuts.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      },
      openMenu,
      editingChanged: (editing) => {
        clearHint();
        clearHint = editing
          ? showShortcutNote(body, t("Drag to move, click to edit"))
          : () => {};
      },
    }),
    item: null,
    mode: "paper",
    shortcuts: [],
    generation: 0,
  };
  return row;
}

function placeShortcutMenu(menu: HTMLDivElement, x: number, y: number): void {
  const win = menu.ownerDocument?.defaultView;
  if (!win) return;
  const viewportMargin = 8;
  menu.style.position = "fixed";
  menu.style.display = "grid";
  menu.style.visibility = "hidden";
  menu.style.maxHeight = `${Math.max(120, win.innerHeight - viewportMargin * 2)}px`;
  menu.style.overflowY = "auto";

  const menuRect = menu.getBoundingClientRect();
  const maxLeft = win.innerWidth - menuRect.width - viewportMargin;
  const maxTop = win.innerHeight - menuRect.height - viewportMargin;
  const left = Math.min(
    Math.max(viewportMargin, x),
    Math.max(viewportMargin, maxLeft),
  );
  const top = Math.min(
    Math.max(viewportMargin, y),
    Math.max(viewportMargin, maxTop),
  );
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  menu.style.visibility = "visible";
}

export async function renderShortcuts(
  body: Element,
  item?: Zotero.Item | null,
  mode: ShortcutListKind = "paper",
): Promise<void> {
  const container = body.querySelector<HTMLElement>("#llm-shortcuts");
  if (!container) return;
  let row = shortcutRows.get(container);
  if (!row) {
    row = bindShortcutButtons(body, container);
    shortcutRows.set(container, row);
  }
  // Another chat type's row: its buttons are not the ones being edited.
  if (row.mode !== mode) row.view.setEditing(false);
  row.item = item;
  row.mode = mode;
  row.generation += 1;
  const { generation } = row;
  setShortcutRowList(container, mode);

  // No item means no chat to send a library prompt to.
  if (mode === "library" && !item) {
    row.shortcuts = [];
    row.view.draw([], false);
    return;
  }
  migrateShortcutDefaultsIfNeeded();
  const shortcuts = await loadShortcuts(
    mode,
    () => row.generation === generation,
  );
  if (!shortcuts || row.generation !== generation) return;
  row.shortcuts = shortcuts;
  row.view.draw(
    shortcuts.map(({ id, label, prompt }) => ({
      id,
      label,
      usable: Boolean(item && prompt),
    })),
    shortcuts.length < MAX_EDITABLE_SHORTCUTS,
  );
}

export async function openShortcutEditDialog(
  doc: Document,
  initialLabel: string,
  initialPrompt: string,
  dialogTitle = "Edit Shortcut",
): Promise<{ label: string; prompt: string } | null> {
  return await showShortcutEditDialog(doc, {
    title: t(dialogTitle),
    initialLabel: initialLabel || "",
    initialPrompt: initialPrompt || "",
    labelText: t("Label"),
    promptText: t("Prompt"),
    confirmLabel: t("Save"),
    cancelLabel: t("Cancel"),
  });
}

export async function openResetShortcutsDialog(
  doc: Document,
): Promise<boolean> {
  return await showStandaloneConfirmationDialog(doc, {
    title: t("Reset Shortcuts"),
    message: t(
      "Reset all shortcuts to their default labels, prompts, order, and visibility?",
    ),
    confirmLabel: t("Reset"),
    cancelLabel: t("Cancel"),
    destructive: true,
  });
}
