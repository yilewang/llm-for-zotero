import { config, MAX_EDITABLE_SHORTCUTS } from "./constants";
import type { CustomShortcut } from "./types";
import {
  shortcutTextCache,
  shortcutMoveModeState,
  shortcutRenderState,
  shortcutEscapeListenerAttached,
} from "./state";
import {
  createCustomShortcutId,
  migrateShortcutDefaultsIfNeeded,
  normalizeShortcutOrderForVisibleIds,
  SHORTCUT_LISTS,
  type ShortcutListKind,
} from "./prefHelpers";
import { setStatus } from "./textUtils";
import {
  recordShortcutEditsClearedByUser,
  recordShortcutsDeletedByUser,
} from "./shortcutSync";
import { showShortcutEditDialog } from "./shortcutEditDialog";
import { showStandaloneConfirmationDialog } from "./standaloneConfirmationDialog";
import { isChineseLocale, t } from "../../utils/i18n";

const shortcutRenderGeneration = new WeakMap<Element, number>();

export function closeShortcutMenu(menu: HTMLDivElement | null): void {
  if (!menu) return;
  menu.style.display = "none";
  menu.dataset.menuKind = "";
  menu.dataset.shortcutId = "";
  menu.dataset.shortcutKind = "";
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

/** Draws the row again as it was last drawn. */
function rerenderShortcuts(body: Element): void {
  const last = shortcutRenderState.get(body);
  if (last) void renderShortcuts(body, last.item, last.mode);
}

export async function renderShortcuts(
  body: Element,
  item?: Zotero.Item | null,
  mode: ShortcutListKind = "paper",
) {
  const renderGeneration = (shortcutRenderGeneration.get(body) || 0) + 1;
  shortcutRenderGeneration.set(body, renderGeneration);
  const isCurrentRender = () =>
    shortcutRenderGeneration.get(body) === renderGeneration;
  // Another chat's row: its buttons are not the ones being moved.
  if ((shortcutRenderState.get(body)?.mode ?? mode) !== mode)
    shortcutMoveModeState.set(body, false);
  shortcutRenderState.set(body, { item, mode });
  const list = SHORTCUT_LISTS[mode];
  const rerender = () => renderShortcuts(body, item, mode);

  const container = body.querySelector(
    "#llm-shortcuts",
  ) as HTMLDivElement | null;
  const menu = body.querySelector(
    "#llm-shortcut-menu",
  ) as HTMLDivElement | null;
  const menuEdit = body.querySelector(
    "#llm-shortcut-menu-edit",
  ) as HTMLButtonElement | null;
  const menuDelete = body.querySelector(
    "#llm-shortcut-menu-delete",
  ) as HTMLButtonElement | null;
  const menuAdd = body.querySelector(
    "#llm-shortcut-menu-add",
  ) as HTMLButtonElement | null;
  const menuMove = body.querySelector(
    "#llm-shortcut-menu-move",
  ) as HTMLButtonElement | null;
  const menuReset = body.querySelector(
    "#llm-shortcut-menu-reset",
  ) as HTMLButtonElement | null;
  if (!container) return;
  // No item means no chat to send a library prompt to.
  if (mode === "library" && !item) {
    container.replaceChildren();
    return;
  }

  migrateShortcutDefaultsIfNeeded();

  const moveMode = shortcutMoveModeState.get(body) === true;
  const overrides = list.getOverrides();
  const labelOverrides = list.getLabels();
  const deletedIds = new Set(list.getDeletedIds());
  const builtins = list.builtins.filter(
    (shortcut) => !deletedIds.has(shortcut.id),
  );
  const customShortcuts = list.getCustom();

  const availableCustomSlots = Math.max(
    0,
    MAX_EDITABLE_SHORTCUTS - builtins.length,
  );
  const visibleCustomShortcuts = customShortcuts.slice(0, availableCustomSlots);
  const editableShortcutsRaw: Array<{
    id: string;
    kind: "builtin" | "custom";
    prompt: string;
    label: string;
    defaultLabel: string;
    fillsInput?: boolean;
  }> = [];

  for (const shortcut of builtins) {
    let promptText = (overrides[shortcut.id] || "").trim();
    if (!promptText) {
      try {
        promptText = (await loadShortcutText(shortcut.file)).trim();
        if (!isCurrentRender()) return;
      } catch {
        if (!isCurrentRender()) return;
        promptText = "";
      }
    }
    const defaultLabel =
      mode === "library" ? t(shortcut.label) : shortcut.label;
    const labelText = (labelOverrides[shortcut.id] || defaultLabel).trim();
    editableShortcutsRaw.push({
      id: shortcut.id,
      kind: "builtin",
      prompt: promptText,
      label: labelText || defaultLabel,
      defaultLabel,
      fillsInput: shortcut.fillsInput,
    });
  }

  for (const shortcut of visibleCustomShortcuts) {
    const label = shortcut.label.trim() || "Custom Shortcut";
    editableShortcutsRaw.push({
      id: shortcut.id,
      kind: "custom",
      prompt: shortcut.prompt.trim(),
      label,
      defaultLabel: label,
    });
  }
  const currentVisibleIds = editableShortcutsRaw.map((shortcut) => shortcut.id);
  const currentVisibleSet = new Set(currentVisibleIds);
  const savedOrder = list.getOrder();
  const normalizedOrder = normalizeShortcutOrderForVisibleIds(
    savedOrder,
    currentVisibleIds,
  );
  if (
    normalizedOrder.length !== savedOrder.length ||
    normalizedOrder.some((id, index) => id !== savedOrder[index])
  ) {
    list.setOrder(normalizedOrder);
  }
  if (!isCurrentRender()) return;
  container.innerHTML = "";
  container.dataset.moveMode = String(moveMode);
  const orderIndex = new Map(
    normalizedOrder.map((shortcutId, index) => [shortcutId, index]),
  );
  const editableShortcuts = editableShortcutsRaw.sort(
    (a, b) =>
      (orderIndex.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
      (orderIndex.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
  const orderedEditableIds = editableShortcuts.map((shortcut) => shortcut.id);
  const canAddShortcut = editableShortcuts.length < MAX_EDITABLE_SHORTCUTS;
  let draggingShortcutId = "";
  let draggingButton: HTMLButtonElement | null = null;

  const setMoveMode = async (next: boolean) => {
    shortcutMoveModeState.set(body, next);
    await rerender();
  };

  const removeShortcut = async (
    shortcutId: string,
    kind: "builtin" | "custom",
  ) => {
    if (kind === "custom") {
      const nextCustomShortcuts = list
        .getCustom()
        .filter((shortcut) => shortcut.id !== shortcutId);
      list.setCustom(nextCustomShortcuts);
      recordShortcutsDeletedByUser(mode, [shortcutId]);
    } else {
      const nextDeletedIds = new Set(list.getDeletedIds());
      nextDeletedIds.add(shortcutId);
      list.setDeletedIds(Array.from(nextDeletedIds));

      const nextOverrides = list.getOverrides();
      delete nextOverrides[shortcutId];
      list.setOverrides(nextOverrides);

      const nextLabelOverrides = list.getLabels();
      delete nextLabelOverrides[shortcutId];
      list.setLabels(nextLabelOverrides);
      recordShortcutEditsClearedByUser(mode, shortcutId, ["prompt", "label"]);
    }

    const nextOrder = list.getOrder().filter((id) => id !== shortcutId);
    list.setOrder(nextOrder);
    await rerender();
  };

  const addShortcut = async () => {
    const updated = await openShortcutEditDialog(
      body.ownerDocument as Document,
      "",
      "",
      "Add Shortcut",
    );
    if (!updated) return;

    const prompt = updated.prompt.trim();
    if (!prompt) {
      const status = body.querySelector("#llm-status") as HTMLElement | null;
      if (status) setStatus(status, "Shortcut prompt cannot be empty", "error");
      return;
    }

    const currentDeleted = new Set(list.getDeletedIds());
    const visibleBuiltinCount = list.builtins.filter(
      (shortcut) => !currentDeleted.has(shortcut.id),
    ).length;
    const currentCustomShortcuts = list.getCustom();
    if (
      visibleBuiltinCount + currentCustomShortcuts.length >=
      MAX_EDITABLE_SHORTCUTS
    ) {
      const status = body.querySelector("#llm-status") as HTMLElement | null;
      if (status) {
        setStatus(
          status,
          `Maximum ${MAX_EDITABLE_SHORTCUTS} editable shortcuts allowed`,
          "error",
        );
      }
      return;
    }

    const nextCustomShortcut: CustomShortcut = {
      id: createCustomShortcutId(),
      label: updated.label.trim() || "Custom Shortcut",
      prompt,
    };
    const nextCustomShortcuts = [...currentCustomShortcuts, nextCustomShortcut];
    list.setCustom(nextCustomShortcuts);
    const currentOrder = list
      .getOrder()
      .filter((id) => currentVisibleSet.has(id));
    list.setOrder([...currentOrder, nextCustomShortcut.id]);
    await rerender();
  };

  const positionShortcutMenu = (x: number, y: number) => {
    if (!menu) return;
    const win = body.ownerDocument?.defaultView;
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
  };

  const openMenuForShortcut = (
    event: MouseEvent,
    shortcutId: string,
    shortcutKind: "builtin" | "custom",
  ) => {
    if (
      !menu ||
      !menuEdit ||
      !menuDelete ||
      !menuAdd ||
      !menuMove ||
      !menuReset
    ) {
      return;
    }
    menu.dataset.menuKind = "shortcut";
    menu.dataset.shortcutId = shortcutId;
    menu.dataset.shortcutKind = shortcutKind;
    // The row lets the pointer through its empty space (see .llm-shortcuts),
    // so a button's menu is the only place that offers the row's actions.
    menuEdit.style.display = "flex";
    menuDelete.style.display = "flex";
    menuAdd.style.display = "flex";
    menuMove.style.display = "flex";
    menuReset.style.display = "flex";
    menuAdd.disabled = !canAddShortcut;
    menuMove.disabled = orderedEditableIds.length < 2;
    menu.style.display = "grid";
    positionShortcutMenu(event.clientX + 4, event.clientY + 4);
  };

  const openMenuForPanel = (event: { clientX: number; clientY: number }) => {
    if (
      !menu ||
      !menuEdit ||
      !menuDelete ||
      !menuAdd ||
      !menuMove ||
      !menuReset
    ) {
      return;
    }
    menu.dataset.menuKind = "panel";
    menu.dataset.shortcutId = "";
    menu.dataset.shortcutKind = "";
    menuEdit.style.display = "none";
    menuDelete.style.display = "none";
    menuAdd.style.display = "flex";
    menuMove.style.display = "flex";
    menuReset.style.display = "flex";
    menuAdd.disabled = !canAddShortcut;
    menuMove.disabled = orderedEditableIds.length < 2;
    menu.style.display = "grid";
    positionShortcutMenu(event.clientX + 4, event.clientY + 4);
  };

  for (const shortcut of editableShortcuts) {
    const btn = body.ownerDocument!.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "button",
    ) as HTMLButtonElement;
    btn.className = "llm-shortcut-btn";
    btn.type = "button";
    btn.textContent = "";
    btn.dataset.shortcutId = shortcut.id;
    btn.dataset.shortcutKind = shortcut.kind;
    btn.dataset.prompt = shortcut.prompt;
    btn.dataset.label = shortcut.label;
    btn.dataset.defaultLabel = shortcut.defaultLabel;
    if (shortcut.fillsInput) btn.dataset.fillsInput = "true";
    btn.disabled = !moveMode && (!item || !shortcut.prompt);
    btn.draggable = moveMode;
    if (moveMode) btn.classList.add("llm-shortcut-move-mode");

    if (moveMode) {
      const handle = body.ownerDocument!.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "span",
      ) as HTMLSpanElement;
      handle.className = "llm-shortcut-drag-handle";
      handle.textContent = "≡";
      handle.title = "Drag to reorder";
      handle.draggable = false;
      handle.addEventListener("click", (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
      });
      btn.appendChild(handle);
    }

    const label = body.ownerDocument!.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLSpanElement;
    label.className = "llm-shortcut-label";
    label.textContent = shortcut.label;
    btn.appendChild(label);

    container.appendChild(btn);
  }

  // With every shortcut deleted, the row has no button to carry the menu and
  // its empty space lets the pointer through. An invisible button across the
  // row keeps Add and Reset reachable by right click while the row looks
  // empty, for people who want no shortcuts.
  if (!editableShortcuts.length) {
    const btn = body.ownerDocument!.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "button",
    ) as HTMLButtonElement;
    btn.className = "llm-shortcut-btn llm-shortcut-empty-menu";
    btn.type = "button";
    btn.dataset.shortcutAction = "menu";
    btn.setAttribute("aria-label", t("Add Shortcut"));
    container.appendChild(btn);
  }

  const getShortcutButtonFromEventTarget = (
    target: EventTarget | null,
  ): HTMLButtonElement | null => {
    const node = target as Node | null;
    if (!node || typeof node !== "object") return null;
    let element: Element | null = null;
    if ((node as any).nodeType === 1) {
      element = node as unknown as Element;
    } else if ((node as any).nodeType === 3) {
      element = (node as any).parentElement || null;
    }
    if (!element || typeof (element as any).closest !== "function") return null;
    const btn = element.closest(
      ".llm-shortcut-btn",
    ) as HTMLButtonElement | null;
    if (!btn || !container.contains(btn)) return null;
    return btn;
  };

  container.onclick = (e: Event) => {
    const mouseEvent = e as MouseEvent;
    const btn = getShortcutButtonFromEventTarget(mouseEvent.target);
    if (!btn) return;
    mouseEvent.preventDefault();
    mouseEvent.stopPropagation();
    // The empty row's strip opens its menu on a right click only, so a
    // left click on a row the user chose to leave empty does nothing.
    if (btn.dataset.shortcutAction === "menu") return;
    const shortcutId = btn.dataset.shortcutId || "";
    if (!shortcutId || moveMode || !item) return;
    const nextPrompt = (btn.dataset.prompt || "").trim();
    if (!nextPrompt) return;
    const inputBox = body.querySelector(
      "#llm-input",
    ) as HTMLTextAreaElement | null;
    const sendBtn = body.querySelector("#llm-send") as HTMLButtonElement | null;
    if (!inputBox || !sendBtn) return;
    if (btn.dataset.fillsInput) {
      fillInputWithPrompt(inputBox, nextPrompt);
      return;
    }
    inputBox.value = nextPrompt;
    sendBtn.click();
  };

  container.oncontextmenu = (e: Event) => {
    const mouseEvent = e as MouseEvent;
    const btn = getShortcutButtonFromEventTarget(mouseEvent.target);
    mouseEvent.preventDefault();
    mouseEvent.stopPropagation();
    if (!btn || btn.dataset.shortcutAction === "menu") {
      openMenuForPanel(mouseEvent);
      return;
    }
    const shortcutId = btn.dataset.shortcutId || "";
    const shortcutKind = btn.dataset.shortcutKind || "";
    if (
      shortcutId &&
      (shortcutKind === "builtin" || shortcutKind === "custom")
    ) {
      openMenuForShortcut(mouseEvent, shortcutId, shortcutKind);
    }
  };

  container.ondragstart = (e: Event) => {
    const dragEvent = e as DragEvent;
    if (!moveMode) return;
    const btn = getShortcutButtonFromEventTarget(dragEvent.target);
    if (!btn) return;
    const shortcutId = btn.dataset.shortcutId || "";
    if (!shortcutId) {
      dragEvent.preventDefault();
      return;
    }
    draggingShortcutId = shortcutId;
    draggingButton = btn;
    btn.classList.add("llm-shortcut-dragging");
    if (dragEvent.dataTransfer) {
      dragEvent.dataTransfer.effectAllowed = "move";
      dragEvent.dataTransfer.setData("text/plain", shortcutId);
      const rect = btn.getBoundingClientRect();
      dragEvent.dataTransfer.setDragImage(
        btn,
        Math.floor(rect.width / 2),
        Math.floor(rect.height / 2),
      );
    }
  };

  container.ondragenter = (e: Event) => {
    const dragEvent = e as DragEvent;
    if (!moveMode) return;
    dragEvent.preventDefault();
    const btn = getShortcutButtonFromEventTarget(dragEvent.target);
    if (!btn) return;
    const targetId = btn.dataset.shortcutId || "";
    if (!draggingShortcutId || !targetId || draggingShortcutId === targetId) {
      return;
    }
    btn.classList.add("llm-shortcut-drop-target");
  };

  container.ondragover = (e: Event) => {
    const dragEvent = e as DragEvent;
    if (!moveMode) return;
    dragEvent.preventDefault();
    if (dragEvent.dataTransfer) dragEvent.dataTransfer.dropEffect = "move";
    const btn = getShortcutButtonFromEventTarget(dragEvent.target);
    if (!btn) return;
    const targetId = btn.dataset.shortcutId || "";
    if (!draggingShortcutId || !targetId || draggingShortcutId === targetId) {
      return;
    }
    btn.classList.add("llm-shortcut-drop-target");
  };

  container.ondragleave = (e: Event) => {
    const dragEvent = e as DragEvent;
    if (!moveMode) return;
    const btn = getShortcutButtonFromEventTarget(dragEvent.target);
    btn?.classList.remove("llm-shortcut-drop-target");
  };

  container.ondrop = async (e: Event) => {
    const dragEvent = e as DragEvent;
    if (!moveMode) return;
    dragEvent.preventDefault();
    const btn = getShortcutButtonFromEventTarget(dragEvent.target);
    if (!btn) return;
    btn.classList.remove("llm-shortcut-drop-target");
    const targetId = btn.dataset.shortcutId || "";
    if (!targetId || !draggingShortcutId || draggingShortcutId === targetId) {
      return;
    }
    const sourceId =
      draggingShortcutId ||
      (dragEvent.dataTransfer
        ? dragEvent.dataTransfer.getData("text/plain")
        : "");
    if (!sourceId) return;
    const nextOrder = orderedEditableIds.slice();
    const fromIndex = nextOrder.indexOf(sourceId);
    const toIndex = nextOrder.indexOf(targetId);
    if (fromIndex < 0 || toIndex < 0) return;
    const [moved] = nextOrder.splice(fromIndex, 1);
    nextOrder.splice(toIndex, 0, moved);
    list.setOrder(nextOrder);
    await rerender();
  };

  container.ondragend = () => {
    draggingShortcutId = "";
    if (draggingButton) {
      draggingButton.classList.remove("llm-shortcut-dragging");
      draggingButton = null;
    }
    const highlighted = container.querySelectorAll(".llm-shortcut-drop-target");
    highlighted.forEach((el: Element) =>
      (el as HTMLElement).classList.remove("llm-shortcut-drop-target"),
    );
  };

  if (menu && menuEdit && menuDelete && menuAdd && menuMove && menuReset) {
    menuEdit.onclick = async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (menu.dataset.menuKind !== "shortcut") return;
      const shortcutId = menu.dataset.shortcutId || "";
      const shortcutKind = menu.dataset.shortcutKind || "";
      if (!shortcutId || !shortcutKind) return;
      const target = container.querySelector(
        `.llm-shortcut-btn[data-shortcut-id="${shortcutId}"]`,
      ) as HTMLButtonElement | null;
      const currentPrompt = target?.dataset.prompt || "";
      const currentLabel = target?.dataset.label || "";
      const updated = await openShortcutEditDialog(
        body.ownerDocument as Document,
        currentLabel,
        currentPrompt,
      );
      if (!updated) {
        menu.style.display = "none";
        return;
      }
      const nextPrompt = updated.prompt.trim();
      if (!nextPrompt) {
        const status = body.querySelector("#llm-status") as HTMLElement | null;
        if (status)
          setStatus(status, "Shortcut prompt cannot be empty", "error");
        menu.style.display = "none";
        return;
      }
      const nextLabel = updated.label.trim();

      if (shortcutKind === "custom") {
        const nextCustomShortcuts = list.getCustom().map((shortcut) =>
          shortcut.id === shortcutId
            ? {
                ...shortcut,
                label: nextLabel || shortcut.label || "Custom Shortcut",
                prompt: nextPrompt,
              }
            : shortcut,
        );
        list.setCustom(nextCustomShortcuts);
      } else {
        const nextOverrides = list.getOverrides();
        nextOverrides[shortcutId] = nextPrompt;
        list.setOverrides(nextOverrides);

        const nextLabelOverrides = list.getLabels();
        if (nextLabel) {
          nextLabelOverrides[shortcutId] = nextLabel;
        } else {
          delete nextLabelOverrides[shortcutId];
          recordShortcutEditsClearedByUser(mode, shortcutId, ["label"]);
        }
        list.setLabels(nextLabelOverrides);
      }

      menu.style.display = "none";
      menu.dataset.menuKind = "";
      menu.dataset.shortcutId = "";
      menu.dataset.shortcutKind = "";
      await rerender();
    };

    menuDelete.onclick = async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (menu.dataset.menuKind !== "shortcut") return;
      const shortcutId = menu.dataset.shortcutId || "";
      const shortcutKind = menu.dataset.shortcutKind || "";
      if (
        !shortcutId ||
        (shortcutKind !== "builtin" && shortcutKind !== "custom")
      ) {
        return;
      }
      await removeShortcut(shortcutId, shortcutKind);
      menu.style.display = "none";
      menu.dataset.menuKind = "";
      menu.dataset.shortcutId = "";
      menu.dataset.shortcutKind = "";
    };

    menuAdd.onclick = async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (!menu.dataset.menuKind || menuAdd.disabled) return;
      menu.style.display = "none";
      menu.dataset.menuKind = "";
      menu.dataset.shortcutId = "";
      menu.dataset.shortcutKind = "";
      await addShortcut();
    };

    menuMove.onclick = async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (!menu.dataset.menuKind || menuMove.disabled) return;
      menu.style.display = "none";
      menu.dataset.menuKind = "";
      menu.dataset.shortcutId = "";
      menu.dataset.shortcutKind = "";
      const next = shortcutMoveModeState.get(body) !== true;
      await setMoveMode(next);
    };

    menuReset.onclick = async (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (!menu.dataset.menuKind) return;
      const shouldReset = await openResetShortcutsDialog(
        body.ownerDocument as Document,
      );
      if (!shouldReset) {
        menu.style.display = "none";
        menu.dataset.menuKind = "";
        menu.dataset.shortcutId = "";
        menu.dataset.shortcutKind = "";
        return;
      }
      const resetIds = [
        ...list.builtins.map((shortcut) => shortcut.id),
        ...list.getCustom().map((shortcut) => shortcut.id),
      ];
      list.reset();
      recordShortcutsDeletedByUser(mode, resetIds);
      shortcutTextCache.clear();
      shortcutMoveModeState.set(body, false);
      menu.style.display = "none";
      menu.dataset.menuKind = "";
      menu.dataset.shortcutId = "";
      menu.dataset.shortcutKind = "";
      await rerender();
    };

    const bodyEl = body as HTMLElement;
    if (!bodyEl.dataset.llmShortcutBodyClickAttached) {
      bodyEl.dataset.llmShortcutBodyClickAttached = "true";
      body.addEventListener("click", (e: Event) => {
        const target = e.target as Node | null;
        const targetEl = target as Element | null;
        const clickedShortcutButton = Boolean(
          targetEl?.closest(".llm-shortcut-btn"),
        );
        closeShortcutMenu(menu);
        if (
          shortcutMoveModeState.get(body) === true &&
          !clickedShortcutButton
        ) {
          shortcutMoveModeState.set(body, false);
          rerenderShortcuts(body);
        }
        if (shortcutMoveModeState.get(body) === true && !target) {
          shortcutMoveModeState.set(body, false);
          rerenderShortcuts(body);
        }
      });
    }

    const ownerDoc = body.ownerDocument;
    if (ownerDoc && !shortcutEscapeListenerAttached.has(ownerDoc)) {
      shortcutEscapeListenerAttached.add(ownerDoc);
      ownerDoc.addEventListener(
        "keydown",
        (e: Event) => {
          const keyEvent = e as KeyboardEvent;
          if (keyEvent.key !== "Escape") return;
          if (isShortcutMenuVisible(menu)) {
            keyEvent.preventDefault();
            closeShortcutMenu(menu);
            return;
          }
          if (shortcutMoveModeState.get(body) !== true) return;
          keyEvent.preventDefault();
          shortcutMoveModeState.set(body, false);
          rerenderShortcuts(body);
        },
        true,
      );
    }
  }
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
