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
import { isReaderApiEntry } from "../../../../agent/reader/readerChoiceFromSelection";
import {
  effortLabel,
  type EffortChoice,
  type EffortControl,
} from "./modelEffortSlider";
import { shortModelName } from "../../../modelDisplayName";
import { pickerProviders, type ModelPickerContent } from "./modelPickerCard";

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
  /** The loading, error and empty rows that apply to the chat's lists. */
  appendCatalogStatus: (list: HTMLDivElement) => void;
  addProvider: () => void;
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
    if (stored?.kind !== "entry") return stored;
    const entry = deps.lookupEntry(stored.entryId);
    return entry && isReaderApiEntry(entry) ? stored : null;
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

  /** Opens the subagent page, and names its model and effort. */
  const createSubagentRow = (): HTMLButtonElement => {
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
      "llm-model-option llm-model-picker-subagent",
      { type: "button" },
    );
    row.dataset.modelMenuSubagent = "open";
    row.append(
      createElement(doc, "span", "", { textContent: t("Subagent") }),
      createElement(doc, "span", "llm-model-picker-name", {
        textContent: description
          ? shortModelName({ model: description.modelLabel })
          : t("Same as main"),
      }),
      createElement(doc, "span", "llm-model-picker-reader-level", {
        textContent: level ? ` · ${level}` : "",
      }),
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
    return row;
  };

  /** The subagent page: the main model, the runtime's own, then API models. */
  const getSubagentContent = (main: {
    entryId: string;
    model: string;
  }): ModelPickerContent => {
    const runtime = deps.getRuntime();
    const runtimeEntries = deps.getRuntimeEntries();
    // An entry that is gone reads as Same as chat, here and when reading.
    const selection = shownSelection();
    const choose = (next: ReaderSelection | null) => ({
      selected: sameReaderSelection(selection, next),
      pick: () => {
        if (sameReaderSelection(selection, next)) return;
        deps.setSelection(runtime, next);
        deps.onChange();
      },
    });
    const own =
      selection?.kind === "model" &&
      !runtimeEntries.some((entry) => entry.model === selection.model)
        ? // The picked model is not in the list yet (the catalog loads late);
          // keep it visible and selected rather than lose it.
          [
            {
              entryId: `reader::${selection.model}`,
              model: selection.model,
              displayModelLabel: selection.model,
              providerLabel: RUNTIME_PROVIDER_LABEL[runtime],
            } as RuntimeModelEntry,
            ...runtimeEntries,
          ]
        : runtimeEntries;
    const model =
      selection?.kind === "model"
        ? selection.model
        : (selection && deps.lookupEntry(selection.entryId)?.model) ||
          main.model;
    return {
      back: {
        label: t("Subagent"),
        title: t("Back to main agent"),
        go: () => setPage("main"),
      },
      lead: {
        id: "same",
        model: "",
        name: t("Same as main agent"),
        data: { readerOption: "same" },
        ...choose(null),
      },
      providers: [
        ...(own.length
          ? pickerProviders(
              [
                {
                  groupId: runtime,
                  providerLabel:
                    RUNTIME_PROVIDER_LABEL[runtime] || own[0].providerLabel,
                  entries: own,
                },
              ],
              (entry) => ({
                title: deps.optionTitle(entry, true),
                data: { readerModel: entry.model },
                ...choose({ kind: "model", model: entry.model }),
              }),
              runtime,
            )
          : []),
        ...pickerProviders(
          groupModelChoices(deps.getApiEntries()),
          (entry) => ({
            title: deps.optionTitle(entry, false),
            data: { readerEntryId: entry.entryId },
            ...choose({ kind: "entry", entryId: entry.entryId }),
          }),
        ),
      ],
      addProvider: deps.addProvider,
      appendStatus: deps.appendCatalogStatus,
      effort: {
        control: levelControl(selection),
        model,
        runtime: selection?.kind === "entry" ? "agent" : runtime,
        modelKey: JSON.stringify([
          "subagent",
          runtime,
          selection ?? main.entryId,
        ]),
      },
    };
  };

  return {
    /** The page the menu shows now. */
    getPage: () => page,
    /** The menu always opens on the main page. */
    resetPage: () => {
      page = "main";
    },
    setPage,
    createSubagentRow,
    getSubagentContent,
  };
}
