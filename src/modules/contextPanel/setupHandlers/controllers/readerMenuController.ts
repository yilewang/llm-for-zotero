/** Subagent model and independent effort selection, scoped to each runtime.
 * The main picker owns the surrounding frame, list and page navigation. */
import { t } from "../../../../utils/i18n";
import { createElement } from "../../../../utils/domHelpers";
import {
  groupModelChoices,
  type RuntimeModelEntry,
} from "../../../../utils/modelProviders";
import {
  AUTO_READER_LEVEL,
  pickReaderLevel,
  sameReaderSelection,
  type ReaderLevel,
  type ReaderRuntimeKey,
  type ReaderSelection,
} from "../../../../shared/readerSelection";
import {
  appendModelLevels,
  type AppendModelProvider,
  appendModelRow,
  effortLabel,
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
  optionTitle: (entry: RuntimeModelEntry, own: boolean) => string;
  /** Rebuild after changing pages or selecting a model. */
  onChange: () => void;
  /** The subagent's stored thinking level for a runtime. */
  getLevel: (runtime: ReaderRuntimeKey) => ReaderLevel;
  setLevel: (runtime: ReaderRuntimeKey, level: ReaderLevel) => void;
  /** The levels the subagent (null: the main agent's model) can think at. */
  getLevelChoices: (
    runtime: ReaderRuntimeKey,
    selection: ReaderSelection | null,
  ) => ReaderLevelChoices;
};

export function createReaderMenuController(deps: ReaderMenuDeps) {
  let page: ReaderMenuPage = "main";

  const setPage = (next: ReaderMenuPage) => {
    if (page === next) return;
    page = next;
    deps.onChange();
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
    };
  };

  /** Open the independent subagent picker from its model and effort summary. */
  const appendSubagentRow = (footer: HTMLElement) => {
    const doc = deps.doc;
    const selection = shownSelection();
    const description = describeReaderSelection({
      runtime: deps.getRuntime(),
      selection,
      lookupEntry: deps.lookupEntry,
      runtimeEntries: deps.getRuntimeEntries(),
    });
    const level = effortLabel(levelControl(selection));
    const row = createElement(
      doc,
      "button",
      "llm-model-option llm-model-picker-model-row",
      { type: "button" },
    );
    row.dataset.modelMenuSubagent = "open";
    const value = createElement(doc, "span", "llm-model-picker-model-runtime");
    value.append(
      createElement(doc, "span", "llm-model-picker-name", {
        textContent: description?.modelLabel || t("Same as main"),
      }),
    );
    if (level)
      value.append(
        createElement(doc, "span", "llm-model-picker-reader-level", {
          textContent: ` · ${level}`,
        }),
      );
    row.append(
      createElement(doc, "span", "llm-model-picker-model-name", {
        textContent: t("Subagent"),
      }),
      value,
    );
    row.title = [
      t("Subagent"),
      description?.providerLabel,
      description?.modelLabel || t("Same as main agent"),
      level,
    ]
      .filter(Boolean)
      .join(" · ");
    row.setAttribute("aria-label", row.title);
    row.addEventListener("click", (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      setPage("subagent");
    });
    footer.appendChild(row);
  };

  const appendBackHeader = (stack: HTMLDivElement) => {
    const head = createElement(deps.doc, "div", "llm-model-menu-page-head");
    const back = createElement(deps.doc, "button", "llm-model-menu-back", {
      type: "button",
      textContent: t("Subagent"),
      title: t("Back to main agent"),
    });
    back.dataset.modelMenuBack = "subagent";
    back.setAttribute("aria-label", back.title);
    back.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setPage("main");
    });
    head.append(back);
    stack.prepend(head);
  };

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
    const selected = sameReaderSelection(params.current, params.selection);
    appendModelRow(menu, {
      name: params.label,
      title: params.title,
      data: params.dataset,
      selected,
      pick: () => {
        if (selected) return;
        deps.setSelection(deps.getRuntime(), params.selection);
        deps.onChange();
      },
    });
  };

  const appendSubagentPage = (
    stack: HTMLDivElement,
    menu: HTMLDivElement,
    appendProvider: AppendModelProvider,
    trigger: HTMLElement,
    mainEntryId: string,
  ) => {
    const doc = deps.doc;
    const runtime = deps.getRuntime();
    const apiEntries = deps.getApiEntries();
    const runtimeEntries = deps.getRuntimeEntries();
    // An entry that is gone reads as Same as chat, here and when reading.
    const selection = shownSelection();
    appendBackHeader(stack);
    menu.before(
      createElement(doc, "div", "llm-model-menu-explain", {
        textContent: t(
          "Reads papers for the main agent. Its effort is set separately.",
        ),
      }),
      createElement(doc, "div", "llm-model-menu-divider"),
    );
    menu.dataset.readerList = "true";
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
          : groupModelChoices(runtimeEntries);
      for (const group of own) {
        const models = appendProvider(group, runtime);
        for (const entry of group.entries) {
          const asSelection: ReaderSelection = {
            kind: "model",
            model: entry.model,
          };
          appendOption(models, {
            label: entry.displayModelLabel || entry.model || "default",
            title: deps.optionTitle(entry, true),
            dataset: { readerModel: entry.model },
            selection: asSelection,
            current: selection,
          });
        }
      }
    }
    for (const group of groupModelChoices(apiEntries)) {
      const models = appendProvider(group);
      for (const entry of group.entries) {
        const asSelection: ReaderSelection = {
          kind: "entry",
          entryId: entry.entryId,
        };
        appendOption(models, {
          label: entry.displayModelLabel || entry.model || "default",
          title: deps.optionTitle(entry, false),
          dataset: { readerEntryId: entry.entryId },
          selection: asSelection,
          current: selection,
        });
      }
    }
    appendModelLevels(stack, levelControl(selection), {
      trigger,
      modelKey: JSON.stringify(["subagent", runtime, selection ?? mainEntryId]),
      onEnter: () => setPage("main"),
    });
  };

  return {
    /** The page the menu shows now. */
    getPage: () => page,
    /** The menu always opens on the main page. */
    resetPage: () => {
      page = "main";
    },
    setPage,
    appendSubagentRow,
    appendSubagentPage,
  };
}
