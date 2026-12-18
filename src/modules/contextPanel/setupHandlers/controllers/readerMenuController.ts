/**
 * The subagent row of the composer's model menu, and its subagent page.
 *
 * The menu opens on one page (modelPickerCard.ts and setupHandlers): the
 * main agent's model list, the current model open on its thinking levels,
 * its speed rows, and at the bottom one row naming the subagent and its
 * level. The subagent is the model that reads papers for the main agent
 * (digests and full reads; the code calls it the reader). That row opens
 * the subagent page: a back row in its own header, a short explanation,
 * then a model list built like the main one: "Same as main agent", the
 * runtime's own models (Codex, Claude Code) and the configured API models
 * grouped by provider, the subagent's model open on its thinking levels
 * (the levels its model has, Auto where the route has one). One subagent
 * and one level are kept per runtime. Picking a model stays on the page;
 * picking a level closes the menu, as on the main page.
 *
 * This module only builds the DOM and reads or writes the selection through
 * its dependencies. The button itself never shows the subagent; only its
 * tooltip does (`describeReaderSelection`).
 */
import { t } from "../../../../utils/i18n";
import { createElement } from "../../../../utils/domHelpers";
import type { RuntimeModelEntry } from "../../../../utils/modelProviders";
import {
  AUTO_READER_LEVEL,
  pickReaderLevel,
  sameReaderSelection,
  type ReaderLevel,
  type ReaderRuntimeKey,
  type ReaderSelection,
} from "../../../../shared/readerSelection";
import { MENU_OPTION_SELECTED_CLASS } from "./menuController";
import {
  appendModelLevels,
  fillModelRow,
  type EffortChoice,
  type EffortControl,
} from "./modelPickerCard";

/** The page the menu shows: the main agent's, or the subagent's. */
export type ReaderMenuPage = "main" | "subagent";

/**
 * The thinking levels a subagent model has, least first, and its Auto (or
 * Default) choice, if its route has one. Values are the levels' ids.
 */
export type ReaderLevelChoices = {
  auto: EffortChoice | null;
  levels: EffortChoice[];
};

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
  /** Called after a subagent was picked or folded; rebuilds the menu in
   *  place and refreshes the button tooltip. */
  onPick: () => void;
  /** Called after the subagent's level was picked: closes the menu. */
  onLevelPick: () => void;
  /** The subagent's stored thinking level for a runtime. */
  getLevel: (runtime: ReaderRuntimeKey) => ReaderLevel;
  setLevel: (runtime: ReaderRuntimeKey, level: ReaderLevel) => void;
  /** The levels the subagent (null: the main agent's model) can think at. */
  getLevelChoices: (
    runtime: ReaderRuntimeKey,
    selection: ReaderSelection | null,
  ) => ReaderLevelChoices;
  /** The main agent's model name, for "Same as main agent". */
  getMainModelLabel: () => string;
};

export function createReaderMenuController(deps: ReaderMenuDeps) {
  let page: ReaderMenuPage = "main";
  /** Whether the subagent's model is folded away on its page; it opens
   *  unfolded, and a newly picked model opens too. */
  let subagentClosed = false;

  const setPage = (next: ReaderMenuPage) => {
    if (page === next) return;
    page = next;
    subagentClosed = false;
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

  /**
   * The subagent's levels as one thinking control: the stored level, or the
   * one a read uses on this model (`pickReaderLevel`), is checked.
   */
  const levelControl = (selection: ReaderSelection | null): EffortControl => {
    const runtime = deps.getRuntime();
    const choices = deps.getLevelChoices(runtime, selection);
    const picked = pickReaderLevel(
      deps.getLevel(runtime),
      choices.levels.map((choice) => choice.value),
      Boolean(choices.auto),
    );
    return {
      auto: choices.auto,
      autoHint: t("The model decides how hard to think"),
      levels: choices.levels,
      current: picked,
      select: (value) => deps.setLevel(runtime, value || AUTO_READER_LEVEL),
      speeds: null,
      emptyNote: t("This model has no thinking setting"),
    };
  };

  /** The level's name as the subagent row shows it; empty for none. */
  const levelLabel = (control: EffortControl): string => {
    if (!control.levels.length) return "";
    if (control.auto && control.current === control.auto.value)
      return control.auto.label;
    return (
      control.levels.find((choice) => choice.value === control.current)
        ?.label || ""
    );
  };

  /** The subagent's model name; the main agent's for Same as main agent. */
  const modelLabel = (selection: ReaderSelection | null): string => {
    const description = describeReaderSelection({
      runtime: deps.getRuntime(),
      selection,
      lookupEntry: deps.lookupEntry,
      runtimeEntries: deps.getRuntimeEntries(),
    });
    return description ? description.modelLabel : deps.getMainModelLabel();
  };

  /**
   * The main page's last row: "Subagent" on the left; its model (or Same as
   * main) and level, grey, with an arrow on the right. Opens the subagent
   * page.
   */
  const appendSubagentRow = (stack: HTMLDivElement) => {
    const doc = deps.doc;
    const selection = shownSelection();
    const description = describeReaderSelection({
      runtime: deps.getRuntime(),
      selection,
      lookupEntry: deps.lookupEntry,
      runtimeEntries: deps.getRuntimeEntries(),
    });
    const level = levelLabel(levelControl(selection));
    const footer = createElement(doc, "div", "llm-model-picker-footer");
    const row = createElement(
      doc,
      "button",
      "llm-response-menu-item llm-model-option llm-model-picker-model-row",
      { type: "button" },
    );
    row.dataset.modelMenuSubagent = "open";
    const value = [
      description ? description.modelLabel : t("Same as main"),
      level,
    ]
      .filter(Boolean)
      .join(" · ");
    row.append(
      createElement(doc, "span", "llm-model-picker-model-name", {
        textContent: t("Subagent"),
      }),
      createElement(doc, "span", "llm-model-picker-model-runtime", {
        textContent: value,
      }),
    );
    row.title = description
      ? `${t("Subagent")}: ${description.providerLabel} · ${description.modelLabel}`
      : `${t("Subagent")}: ${t("Same as main agent")}`;
    row.addEventListener("click", (event: Event) => {
      if (!deps.isPrimaryPointerEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setPage("subagent");
    });
    footer.appendChild(row);
    stack.appendChild(footer);
  };

  /** A page's header: one back row, in its own shaded strip. */
  const appendBackHeader = (
    stack: HTMLDivElement,
    params: { label: string; title: string; to: ReaderMenuPage; key: string },
  ) => {
    const doc = deps.doc;
    const head = createElement(doc, "div", "llm-model-menu-page-head");
    const back = createElement(doc, "button", "llm-model-menu-back", {
      type: "button",
      textContent: params.label,
      title: params.title,
    });
    back.dataset.modelMenuBack = params.key;
    back.addEventListener("click", (event: Event) => {
      if (!deps.isPrimaryPointerEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setPage(params.to);
    });
    head.appendChild(back);
    stack.appendChild(head);
  };

  /**
   * One subagent model of the page's list, as the main list shows models:
   * its name, a chevron if it has levels. The current one is semibold and,
   * unless folded, open on its levels (its level in grey while folded).
   * Clicking it folds or opens it; clicking another model picks it, open.
   */
  const appendOption = (
    menu: HTMLDivElement,
    params: {
      label: string;
      title?: string;
      dataset: Record<string, string>;
      selection: ReaderSelection | null;
      current: ReaderSelection | null;
    },
  ) => {
    const doc = deps.doc;
    const isCurrent = sameReaderSelection(params.current, params.selection);
    const choices = deps.getLevelChoices(deps.getRuntime(), params.selection);
    const hasLevels = choices.levels.length > 0;
    const open = isCurrent && !subagentClosed;
    const control = isCurrent ? levelControl(params.selection) : null;
    const option = createElement(
      doc,
      "button",
      "llm-response-menu-item llm-model-option llm-model-picker-reader-option",
      {
        type: "button",
        ...(params.title ? { title: params.title } : {}),
      },
    );
    fillModelRow(doc, option, {
      name: params.label,
      value: control && !open ? levelLabel(control) : "",
      hasLevels,
      open,
    });
    option.classList.toggle(MENU_OPTION_SELECTED_CLASS, isCurrent);
    for (const [key, value] of Object.entries(params.dataset)) {
      option.dataset[key] = value;
    }
    option.addEventListener("click", (event: Event) => {
      if (!deps.isPrimaryPointerEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (isCurrent) {
        subagentClosed = !subagentClosed;
      } else {
        deps.setSelection(deps.getRuntime(), params.selection);
        subagentClosed = false;
      }
      deps.onPick();
    });
    menu.appendChild(option);
    if (open && control)
      appendModelLevels({
        doc,
        container: menu,
        control,
        isPrimaryPointerEvent: deps.isPrimaryPointerEvent,
        onPick: () => deps.onLevelPick(),
      });
  };

  /**
   * The subagent page: back row, explanation, then its model list, which
   * scrolls, built like the main list: the subagent's model open on its
   * levels.
   */
  const appendSubagentPage = (stack: HTMLDivElement) => {
    const doc = deps.doc;
    const runtime = deps.getRuntime();
    const apiEntries = deps.getApiEntries();
    const runtimeEntries = deps.getRuntimeEntries();
    // An entry that is gone reads as Same as chat, here and when reading.
    const selection = shownSelection();
    appendBackHeader(stack, {
      label: t("Subagent"),
      title: t("Back to main agent"),
      to: "main",
      key: "subagent",
    });
    const top = createElement(doc, "div", "llm-model-picker-subagent-top");
    stack.appendChild(top);
    top.appendChild(
      createElement(doc, "div", "llm-model-menu-explain", {
        textContent: t(
          "Reads many papers in parallel for the main agent, for library-wide questions and full-paper reads. Pick a fast, low-cost model.",
        ),
      }),
    );
    stack.appendChild(createElement(doc, "div", "llm-model-menu-divider"));
    const menu = createElement(
      doc,
      "div",
      "llm-model-menu-list",
    ) as HTMLDivElement;
    menu.dataset.readerList = "true";
    stack.appendChild(menu);
    appendOption(menu, {
      label: t("Same as main agent"),
      dataset: { readerOption: "same" },
      selection: null,
      current: selection,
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
            dataset: { readerModel: entry.model },
            selection: asSelection,
            current: selection,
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
          dataset: { readerEntryId: entry.entryId },
          selection: asSelection,
          current: selection,
        });
      }
    }
  };

  return {
    /** The page the menu shows now. */
    getPage: () => page,
    /** The menu always opens on the main page. */
    resetPage: () => {
      page = "main";
      subagentClosed = false;
    },
    setPage,
    appendSubagentRow,
    appendSubagentPage,
  };
}
