/**
 * The subagent half of the composer's model menu.
 *
 * The menu opens on two cards: a small card on top naming the subagent and
 * its thinking level, and below it the chat model list. The subagent is the
 * model that reads papers for the chat model (digests and full reads; the
 * code calls it the reader). Clicking that card turns the menu into one card
 * for the subagent: a back row in its own header, a short explanation, the
 * thinking level (Low, Medium, High; greyed out for a model without levels),
 * then "Same as main agent", the runtime's own models (Codex, Claude Code)
 * and the configured API models grouped by provider. One subagent and one
 * level are kept per runtime; picking a model goes back to the first page,
 * picking a level stays on the subagent page.
 *
 * This module only builds the DOM and reads or writes the selection through
 * its dependencies. The button itself never shows the subagent; only its
 * tooltip does (`describeReaderSelection`).
 */
import { t } from "../../../../utils/i18n";
import { createElement } from "../../../../utils/domHelpers";
import type { RuntimeModelEntry } from "../../../../utils/modelProviders";
import {
  READER_LEVELS,
  sameReaderSelection,
  type ReaderLevel,
  type ReaderRuntimeKey,
  type ReaderSelection,
} from "../../../../shared/readerSelection";
import { MENU_OPTION_SELECTED_CLASS } from "./menuController";

/** The page the model menu shows: the chat models or the subagent page. */
export type ReaderMenuPage = "chat" | "subagent";

/** How a reader reads in the button's tooltip: "<provider> · <model>". */
export type ReaderDescription = { providerLabel: string; modelLabel: string };

type ProviderGroup = { providerLabel: string; entries: RuntimeModelEntry[] };

function groupByProvider(entries: RuntimeModelEntry[]): ProviderGroup[] {
  const groups: ProviderGroup[] = [];
  const byLabel = new Map<string, ProviderGroup>();
  for (const entry of entries) {
    let group = byLabel.get(entry.providerLabel);
    if (!group) {
      group = { providerLabel: entry.providerLabel, entries: [] };
      byLabel.set(entry.providerLabel, group);
      groups.push(group);
    }
    group.entries.push(entry);
  }
  return groups;
}

/** The runtime's own provider label, for a reader model its list lacks. */
const RUNTIME_PROVIDER_LABEL: Record<ReaderRuntimeKey, string> = {
  agent: "",
  codex: "Codex",
  claude: "Claude Code",
  antigravity: "Antigravity",
};

/**
 * The reader as the tooltip names it, or null for Same as main agent. An
 * entry that is gone (or WebChat) is Same as chat, as it is when a paper is
 * read.
 */
export function describeReaderSelection(params: {
  runtime: ReaderRuntimeKey;
  selection: ReaderSelection | null;
  lookupEntry: (entryId: string) => RuntimeModelEntry | null;
  runtimeEntries: RuntimeModelEntry[];
}): ReaderDescription | null {
  const { selection } = params;
  if (!selection) return null;
  if (selection.kind === "entry") {
    const entry = params.lookupEntry(selection.entryId);
    if (!entry || entry.authMode === "webchat") return null;
    return {
      providerLabel: entry.providerLabel,
      modelLabel: entry.displayModelLabel || entry.model,
    };
  }
  const own = params.runtimeEntries.find(
    (entry) => entry.model === selection.model,
  );
  const providerLabel =
    own?.providerLabel || RUNTIME_PROVIDER_LABEL[params.runtime];
  if (!providerLabel) return null;
  return {
    providerLabel,
    modelLabel: own?.displayModelLabel || selection.model,
  };
}

const READER_LEVEL_LABELS: Record<ReaderLevel, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

/** The tooltip line, e.g. "Subagent: Codex · gpt-6.1-sol". */
export function formatReaderTooltipLine(
  description: ReaderDescription | null,
): string {
  return description
    ? `${t("Subagent")}: ${description.providerLabel} · ${description.modelLabel}`
    : "";
}

export type ReaderMenuDeps = {
  doc: Document;
  getRuntime: () => ReaderRuntimeKey;
  getSelection: (runtime: ReaderRuntimeKey) => ReaderSelection | null;
  setSelection: (
    runtime: ReaderRuntimeKey,
    selection: ReaderSelection | null,
  ) => void;
  /** Configured API models a reader may use (never WebChat). */
  getApiEntries: () => RuntimeModelEntry[];
  /** The runtime's own models; empty for the plugin Agent. */
  getRuntimeEntries: () => RuntimeModelEntry[];
  lookupEntry: (entryId: string) => RuntimeModelEntry | null;
  /** The runtime catalog's loading, error and retry rows, if any. */
  appendRuntimeCatalogStatus: (menu: HTMLDivElement) => void;
  appendProviderSection: (menu: HTMLDivElement, label: string) => void;
  optionTitle: (entry: RuntimeModelEntry, own: boolean) => string;
  isPrimaryPointerEvent: (event: Event) => boolean;
  /** Called after the page changed; rebuilds and repositions the menu. */
  onPageChange: (page: ReaderMenuPage) => void;
  /** Called after a subagent was picked; refreshes the button tooltip. */
  onPick: () => void;
  /** The subagent's thinking level for a runtime. */
  getLevel: (runtime: ReaderRuntimeKey) => ReaderLevel;
  setLevel: (runtime: ReaderRuntimeKey, level: ReaderLevel) => void;
  /** Whether the subagent (null: the main agent's model) has levels. */
  hasLevels: (
    runtime: ReaderRuntimeKey,
    selection: ReaderSelection | null,
  ) => boolean;
  /** Called after a level was picked; rebuilds the menu in place. */
  onLevelChange: () => void;
};

export function createReaderMenuController(deps: ReaderMenuDeps) {
  let page: ReaderMenuPage = "chat";

  const setPage = (next: ReaderMenuPage) => {
    if (page === next) return;
    page = next;
    deps.onPageChange(next);
  };

  /** The selection as the menu shows it; a gone entry reads as Same as chat. */
  const shownSelection = (): ReaderSelection | null => {
    const stored = deps.getSelection(deps.getRuntime());
    return stored?.kind === "entry" &&
      !deps.getApiEntries().some((entry) => entry.entryId === stored.entryId)
      ? null
      : stored;
  };

  /** The level as the menu shows it; a dash for a model without levels. */
  const levelLabel = (): string => {
    const runtime = deps.getRuntime();
    return deps.hasLevels(runtime, shownSelection())
      ? t(READER_LEVEL_LABELS[deps.getLevel(runtime)])
      : "—";
  };

  /**
   * The thinking level: a small grey label over a Low / Medium / High
   * switch, greyed out with a note for a model without levels.
   */
  const appendLevelSwitch = (menu: HTMLDivElement) => {
    const doc = deps.doc;
    const runtime = deps.getRuntime();
    const enabled = deps.hasLevels(runtime, shownSelection());
    const current = deps.getLevel(runtime);
    const wrap = createElement(doc, "div", "llm-model-menu-level");
    wrap.appendChild(
      createElement(doc, "span", "llm-model-menu-level-label", {
        textContent: t("Thinking"),
      }),
    );
    const group = createElement(doc, "div", "llm-model-menu-level-switch");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", t("Subagent thinking level"));
    for (const level of READER_LEVELS) {
      const on = enabled && level === current;
      const button = createElement(
        doc,
        "button",
        "llm-model-menu-level-option",
        { type: "button", textContent: t(READER_LEVEL_LABELS[level]) },
      ) as HTMLButtonElement;
      button.dataset.readerLevel = level;
      button.disabled = !enabled;
      button.setAttribute("aria-pressed", on ? "true" : "false");
      button.classList.toggle("llm-model-menu-level-option-on", on);
      button.addEventListener("click", (event: Event) => {
        if (!deps.isPrimaryPointerEvent(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (level === deps.getLevel(runtime)) return;
        deps.setLevel(runtime, level);
        deps.onLevelChange();
      });
      group.appendChild(button);
    }
    wrap.appendChild(group);
    if (!enabled)
      wrap.appendChild(
        createElement(doc, "span", "llm-model-menu-level-note", {
          textContent: t("This model has no thinking levels."),
        }),
      );
    menu.appendChild(wrap);
    menu.appendChild(createElement(doc, "div", "llm-model-menu-divider"));
  };

  /** A menu card: the bordered, rounded box the menu's parts sit in. */
  const createCard = (className: string): HTMLDivElement =>
    createElement(deps.doc, "div", `llm-model-menu-card ${className}`);

  /** The small grey title of a card ("Main Agent" over the chat models). */
  const appendCardTitle = (card: HTMLDivElement, text: string) => {
    const title = createElement(deps.doc, "div", "llm-model-menu-card-title", {
      textContent: text,
    });
    title.setAttribute("aria-hidden", "true");
    card.appendChild(title);
  };

  /**
   * The subagent card above the chat model list: a small grey "Subagent"
   * label over the current choice, with an arrow that opens the subagent page.
   */
  const appendSubagentCard = (stack: HTMLDivElement) => {
    const doc = deps.doc;
    const card = createCard("llm-model-menu-subagent-card");
    const cell = createElement(doc, "button", "llm-model-menu-subagent-cell", {
      type: "button",
    });
    cell.dataset.modelMenuSubagent = "open";
    const description = describeReaderSelection({
      runtime: deps.getRuntime(),
      selection: shownSelection(),
      lookupEntry: deps.lookupEntry,
      runtimeEntries: deps.getRuntimeEntries(),
    });
    const text = createElement(doc, "span", "llm-model-menu-subagent-text");
    const value = createElement(doc, "span", "llm-model-menu-subagent-value", {
      textContent: description
        ? description.modelLabel
        : t("Same as main agent"),
    });
    value.appendChild(
      createElement(doc, "span", "llm-model-menu-subagent-level", {
        textContent: ` · ${levelLabel()}`,
      }),
    );
    text.append(
      createElement(doc, "span", "llm-model-menu-subagent-label", {
        textContent: t("Subagent"),
      }),
      value,
    );
    const chevron = createElement(
      doc,
      "span",
      "llm-model-menu-subagent-chevron",
    );
    chevron.setAttribute("aria-hidden", "true");
    cell.append(text, chevron);
    cell.title = description
      ? `${t("Subagent")}: ${description.providerLabel} · ${description.modelLabel}`
      : `${t("Subagent")}: ${t("Same as main agent")}`;
    cell.addEventListener("click", (event: Event) => {
      if (!deps.isPrimaryPointerEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setPage("subagent");
    });
    card.appendChild(cell);
    stack.appendChild(card);
  };

  /** The subagent page's header: one back row, in its own shaded strip. */
  const appendSubagentHeader = (card: HTMLDivElement) => {
    const doc = deps.doc;
    const head = createElement(doc, "div", "llm-model-menu-page-head");
    const back = createElement(doc, "button", "llm-model-menu-back", {
      type: "button",
      textContent: t("Subagent"),
      title: t("Back to main agent"),
    });
    back.dataset.modelMenuSubagent = "back";
    back.addEventListener("click", (event: Event) => {
      if (!deps.isPrimaryPointerEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setPage("chat");
    });
    head.appendChild(back);
    card.appendChild(head);
  };

  const appendOption = (
    menu: HTMLDivElement,
    params: {
      label: string;
      title?: string;
      selected: boolean;
      dataset: Record<string, string>;
      selection: ReaderSelection | null;
    },
  ) => {
    const option = createElement(
      deps.doc,
      "button",
      "llm-response-menu-item llm-model-option",
      {
        type: "button",
        textContent: params.label,
        ...(params.title ? { title: params.title } : {}),
      },
    );
    option.classList.toggle(MENU_OPTION_SELECTED_CLASS, params.selected);
    for (const [key, value] of Object.entries(params.dataset)) {
      option.dataset[key] = value;
    }
    option.addEventListener("click", (event: Event) => {
      if (!deps.isPrimaryPointerEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      deps.setSelection(deps.getRuntime(), params.selection);
      deps.onPick();
      setPage("chat");
    });
    menu.appendChild(option);
  };

  /** The subagent page, one card: back row, explanation, Same as main agent,
   *  the runtime's own models, then the API models by provider. */
  const appendReaderList = (stack: HTMLDivElement) => {
    const runtime = deps.getRuntime();
    const apiEntries = deps.getApiEntries();
    const runtimeEntries = deps.getRuntimeEntries();
    // An entry that is gone reads as Same as chat, here and when reading.
    const selection = shownSelection();
    const card = createCard("llm-model-menu-page");
    appendSubagentHeader(card);
    const menu = createElement(
      deps.doc,
      "div",
      "llm-model-menu-card-list",
    ) as HTMLDivElement;
    card.appendChild(menu);
    stack.appendChild(card);
    menu.appendChild(
      createElement(deps.doc, "div", "llm-model-menu-explain", {
        textContent: t(
          "Reads many papers in parallel for the main agent, for library-wide questions and full-paper reads. Pick a fast, low-cost model.",
        ),
      }),
    );
    appendLevelSwitch(menu);
    appendOption(menu, {
      label: t("Same as main agent"),
      selected: !selection,
      dataset: { readerOption: "same" },
      selection: null,
    });
    if (runtime !== "agent") {
      deps.appendRuntimeCatalogStatus(menu);
      const own =
        selection?.kind === "model" &&
        !runtimeEntries.some((entry) => entry.model === selection.model)
          ? // The picked model is not in the list yet (the catalog loads
            // late); keep it visible and selected rather than lose it.
            [
              {
                providerLabel: RUNTIME_PROVIDER_LABEL[runtime],
                entries: [
                  {
                    entryId: `reader::${selection.model}`,
                    model: selection.model,
                    displayModelLabel: selection.model,
                    providerLabel: RUNTIME_PROVIDER_LABEL[runtime],
                  } as RuntimeModelEntry,
                  ...runtimeEntries,
                ],
              },
            ]
          : groupByProvider(runtimeEntries);
      for (const group of own) {
        deps.appendProviderSection(menu, group.providerLabel);
        for (const entry of group.entries) {
          const asSelection: ReaderSelection = {
            kind: "model",
            model: entry.model,
          };
          appendOption(menu, {
            label: entry.displayModelLabel || entry.model || "default",
            title: deps.optionTitle(entry, true),
            selected: sameReaderSelection(selection, asSelection),
            dataset: { readerModel: entry.model },
            selection: asSelection,
          });
        }
      }
    }
    for (const group of groupByProvider(apiEntries)) {
      deps.appendProviderSection(menu, group.providerLabel);
      for (const entry of group.entries) {
        const asSelection: ReaderSelection = {
          kind: "entry",
          entryId: entry.entryId,
        };
        appendOption(menu, {
          label: entry.displayModelLabel || entry.model || "default",
          title: deps.optionTitle(entry, false),
          selected: sameReaderSelection(selection, asSelection),
          dataset: { readerEntryId: entry.entryId },
          selection: asSelection,
        });
      }
    }
  };

  return {
    /** The page the menu shows now. */
    getPage: () => page,
    /** The menu always opens on the chat model page. */
    resetPage: () => {
      page = "chat";
    },
    createCard,
    appendCardTitle,
    appendSubagentCard,
    appendReaderList,
  };
}
