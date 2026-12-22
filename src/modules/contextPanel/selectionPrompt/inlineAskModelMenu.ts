/** One model button and picker for the PDF reader and note editor. */
import { t } from "../../../utils/i18n";
import {
  dismissModelPicker,
  positionModelPicker,
} from "../setupHandlers/controllers/modelPickerSurface";
import {
  modelButtonLabelFits,
  pickerProviders,
  renderModelButtonLabel,
  renderModelPicker,
  setupModelPickerTrigger,
  type ModelButtonLabel,
} from "../setupHandlers/controllers/modelPickerCard";
import {
  getRecentModelEntryIds,
  groupModelChoices,
  type RuntimeModelEntry,
} from "../../../utils/modelProviders";
import { openPluginPreferencesTab } from "../../../utils/preferencesStartTab";
import { PREFERENCES_PANE_ID } from "../constants";
import type { InlineAskPalette } from "./inlineAskPalette";
import { createReaderOverlayElementFactory } from "./readerOverlayShared";

/** The model line: the model and effort the next question uses. */
export type InlineAskModelLine = Omit<ModelButtonLabel, "fast">;

/** The model and effort choices behind the model line. */
export type InlineAskModelPicker = {
  /** The line now; read again after each pick. */
  line(): InlineAskModelLine | null;
  /** A short note shown first (or null), then the models to choose from. */
  modelMenu(): {
    note: string | null;
    entries: RuntimeModelEntry[];
    selected?: RuntimeModelEntry;
  };
  pickModel(entryId: string): void;
  effortLevels(): Array<{ value: string; label: string; selected: boolean }>;
  pickEffort(value: string): void;
  /**
   * Called when the model menu opens: may start loading model
   * data (the Codex Direct catalog) and calls `onChange` when it arrives,
   * so the card redraws its line and the open menu.
   */
  prepareMenu?(onChange: () => void): void;
};

/** The menu panel's own style; the caller positions it. */
export function inlineAskMenuPanelCss(palette: InlineAskPalette): string[] {
  return [
    "position:absolute",
    "z-index:4",
    "display:grid",
    "gap:3px",
    "width:max-content",
    "min-width:150px",
    "max-width:240px",
    "max-height:min(320px, 60vh)",
    "overflow-y:auto",
    "padding:6px",
    "box-sizing:border-box",
    `border:1px solid ${palette.menuBorder}`,
    "border-radius:12px",
    `background:${palette.bg}`,
    `box-shadow:${palette.menuShadow}`,
  ];
}

export function inlineAskMenuSectionCss(palette: InlineAskPalette): string[] {
  return [
    "padding:4px 10px",
    "font-size:10px",
    "font-weight:600",
    `color:${palette.labelFg}`,
  ];
}

/** One radio option of the Inline Ask preferences menu. */
export function createInlineAskMenuOption(
  doc: Document,
  palette: InlineAskPalette,
  option: {
    attribute: string;
    value: string;
    text: string;
    selected: boolean;
    title?: string;
    pick: () => void;
  },
): HTMLButtonElement {
  const el = createReaderOverlayElementFactory(doc);
  const { selected } = option;
  const node = el("button", [
    `border:1px solid ${selected ? palette.accent : "transparent"}`,
    "border-radius:8px",
    "background:none",
    `color:${palette.fg}`,
    "text-align:left",
    "padding:7px 9px",
    "margin:0",
    "font:inherit",
    "font-size:11px",
    "line-height:1.2",
    "white-space:nowrap",
    "overflow:hidden",
    "text-overflow:ellipsis",
    "cursor:pointer",
  ]) as HTMLButtonElement;
  node.setAttribute("type", "button");
  node.setAttribute("role", "menuitemradio");
  node.setAttribute(option.attribute, option.value);
  node.setAttribute("aria-checked", selected ? "true" : "false");
  if (option.title) node.setAttribute("title", option.title);
  node.textContent = option.text;
  node.addEventListener("mouseenter", () => {
    if (!selected) node.style.borderColor = palette.menuBorder;
  });
  node.addEventListener("mouseleave", () => {
    if (!selected) node.style.borderColor = "transparent";
  });
  node.addEventListener("click", (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    option.pick();
  });
  return node;
}

export function createInlineAskModelButton(
  fieldBar: HTMLElement,
  palette: InlineAskPalette,
  interactive: boolean,
  onResize?: () => void,
) {
  const doc = fieldBar.ownerDocument;
  const el = createReaderOverlayElementFactory(doc);
  // Reader frames lack zoteroPane.css. The trigger needs its icons even
  // before the first opening and after the menu has been removed.
  const style = el("style", []);
  style.textContent = __modelPickerStyles__;
  fieldBar.append(style);
  const button = el(interactive ? "button" : "span", [
    "display:inline-flex",
    "align-items:center",
    "justify-content:safe center",
    "overflow:hidden",
    "gap:5px",
    "min-width:0",
    "border:none",
    "background:transparent",
    "font:inherit",
    "font-weight:600",
    "line-height:1.2",
    "margin:0",
    "padding:5px 7px",
    "border-radius:7px",
    "white-space:nowrap",
    `--llm-effort-color:${palette.fill2}`,
    `color:${palette.fg}`,
    interactive ? "cursor:pointer" : "cursor:default",
  ]);
  if (interactive) {
    button.setAttribute("data-llm-inline-ask-model-toggle", "true");
    button.setAttribute("type", "button");
    setupModelPickerTrigger(button);
    button.addEventListener(
      "mouseenter",
      () => (button.style.background = palette.hover),
    );
    button.addEventListener("mouseleave", () => {
      if (button.getAttribute("aria-expanded") !== "true")
        button.style.background = "transparent";
    });
  }
  let line: InlineAskModelLine | null = null;
  const fit = () => {
    if (!line) return;
    renderModelButtonLabel(button, "full", line);
    if (button.clientWidth && !modelButtonLabelFits(button)) {
      if (line.effort) renderModelButtonLabel(button, "gauge", line);
      if (!modelButtonLabelFits(button))
        renderModelButtonLabel(button, "icon", line);
    }
  };
  // Watch the available row, not the button whose width changes as it fits.
  const observer = new doc.defaultView!.ResizeObserver(() => {
    fit();
    onResize?.();
  });
  observer.observe(fieldBar);
  return {
    button,
    fit,
    disconnect() {
      observer.disconnect();
      dismissModelPicker(button);
    },
    sync(next: InlineAskModelLine | null) {
      line = next;
      button.style.display = line ? "inline-flex" : "none";
      if (line) fit();
      else button.replaceChildren();
    },
    close(menu: HTMLElement) {
      button.setAttribute("aria-expanded", "false");
      button.style.background = "transparent";
      dismissModelPicker(button, () => menu.remove());
    },
  };
}

export function showInlineAskModelMenu(params: {
  root: HTMLElement;
  /** The side of the pop-up that does not hold the selected passage. */
  away: () => "above" | "below";
  trigger: ReturnType<typeof createInlineAskModelButton>;
  palette: InlineAskPalette;
  picker: InlineAskModelPicker;
  onChange: () => void;
  onClose: () => void;
  preserveEditorFocus?: boolean;
}): HTMLElement | null {
  const {
    root,
    away,
    trigger,
    palette,
    picker,
    onChange,
    onClose,
    preserveEditorFocus,
  } = params;
  const doc = root.ownerDocument;
  const el = createReaderOverlayElementFactory(doc);
  const menu = el("div", [
    "position:absolute",
    "z-index:4",
    "width:max-content",
    "max-width:calc(100vw - 16px)",
    `--material-background:${palette.bg}`,
    `--fill-primary:${palette.fg}`,
    `--fill-secondary:${palette.fill2}`,
    `--color-accent:${palette.accent}`,
  ]);
  menu.setAttribute("data-llm-inline-ask-model-menu", "model");
  const recent = getRecentModelEntryIds(picker.modelMenu().selected?.entryId);
  const draw = () => {
    const { note, entries, selected } = picker.modelMenu();
    const levels = picker.effortLevels();
    const auto = levels.find((level) => level.value === "auto") || null;
    renderModelPicker({
      menu,
      trigger: trigger.button,
      page: "inline",
      position: () =>
        positionModelPicker(menu, trigger.button, { overlay: root, away }),
      escape: onClose,
      preserveEditorFocus,
      content: {
        ...(note ? { note } : {}),
        providers: pickerProviders(groupModelChoices(entries), (entry) => ({
          selected: entry.entryId === selected?.entryId,
          disabled: entry.catalogAvailability === "saved-unavailable",
          data: { llmInlineAskModelOption: entry.entryId },
          pick: () => {
            if (entry.entryId === selected?.entryId) return;
            picker.pickModel(entry.entryId);
            onChange();
            draw();
          },
        })),
        recent,
        addProvider: () => {
          onClose();
          openPluginPreferencesTab(
            PREFERENCES_PANE_ID,
            "models",
            "add-provider",
          );
        },
        effort: {
          control: {
            auto,
            autoHint: t("The model decides how hard to think"),
            levels: levels.filter((level) => level !== auto),
            current: levels.find((level) => level.selected)?.value || "",
            speeds: null,
            select: (value) => picker.pickEffort(value),
          },
          model: selected?.model || "",
          modelKey: selected?.entryId || "",
          onChange,
        },
      },
    });
  };
  root.append(menu);
  try {
    draw();
  } catch (error) {
    ztoolkit.log("LLM: The Inline Ask model menu could not open", error);
    trigger.close(menu);
    return null;
  }
  trigger.button.setAttribute("aria-expanded", "true");
  picker.prepareMenu?.(() => {
    if (!root.isConnected) return;
    onChange();
    if (menu.isConnected && !menu.inert) draw();
  });
  return menu;
}
