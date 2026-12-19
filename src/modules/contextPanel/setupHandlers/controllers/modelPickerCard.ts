/** Shared model list and pinned controls for chat, retry, and Inline Ask.
 * Callers own the available choices, their persistence, and menu placement. */
import { t } from "../../../../utils/i18n";
import { createElement } from "../../../../utils/domHelpers";
import { getModelProviderGroups } from "../../../../utils/modelProviders";
import type { ReaderRuntimeKey } from "../../../../shared/readerSelection";
import {
  describeAuthFamily,
  type ProviderRowIconModifier,
} from "../../../preferences/providerCards/providerRowHeader";
import { MENU_OPTION_SELECTED_CLASS } from "./menuController";
import { MODEL_PICKER_DEFAULT_HEIGHT } from "./modelPickerSurface";
/** One effort choice: the value the runtime stores, and its name. */
export type EffortChoice = { value: string; label: string };

/** One speed beyond standard, such as Claude Code Fast or a Codex tier. */
export type SpeedTier = {
  id: string;
  name: string;
  description: string;
  /** Shown below the controls while the tier is on. */
  notice?: string;
};

export type SpeedControl = {
  tiers: SpeedTier[];
  /** A tier advertised by other models, shown disabled to keep the list steady. */
  unavailable?: string;
  /** The tier the chat runs at; "" for standard. */
  getActive: () => string;
  /** Turns a tier on, or standard speed on for "". */
  setActive: (id: string) => void;
};

/** How the selected model's effort is chosen, whatever the runtime. */
export type EffortControl = {
  /** "Auto" or "Default": the model picks; null when the model has none. */
  auto: EffortChoice | null;
  /** What Auto (or Default) does: the wand's tooltip. */
  autoHint: string;
  /** The levels the user can pick, least effort first. */
  levels: EffortChoice[];
  /** The stored value; compared without case. */
  current: string;
  select: (value: string) => void;
  /** The speed switches; null when the model offers none. */
  speeds: SpeedControl | null;
};

export const sameEffortValue = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether the control's current value is its Auto (or Default) choice. */
export function isEffortAuto(control: EffortControl): boolean {
  if (!control.auto) return false;
  if (sameEffortValue(control.current, control.auto.value)) return true;
  // A stored value the model does not list reads as Auto, as it is sent.
  return !control.levels.some((level) =>
    sameEffortValue(level.value, control.current),
  );
}

/** The index of the current level, or -1 while Auto is on. */
export function currentEffortIndex(control: EffortControl): number {
  if (isEffortAuto(control)) return -1;
  return control.levels.findIndex((level) =>
    sameEffortValue(level.value, control.current),
  );
}

/** The effort's name, as the button shows it; "" for none. */
export function effortLabel(control: EffortControl): string {
  if (!control.levels.length) return "";
  const index = currentEffortIndex(control);
  if (index >= 0) return control.levels[index].label;
  return control.auto?.label || control.current;
}

/** Each switch selects its tier or returns to standard speed. */
export function appendSpeedToggles(params: {
  doc: Document;
  container: HTMLElement;
  speeds: SpeedControl;
  onChange: () => void;
}): void {
  const { doc, speeds } = params;
  const tiers: SpeedTier[] =
    !speeds.tiers.length && speeds.unavailable
      ? [
          {
            id: "",
            name: speeds.unavailable,
            description: t("Unavailable for this model"),
          },
        ]
      : speeds.tiers;
  const rows = tiers.map((tier) => {
    const row = createElement(
      doc,
      "button",
      "llm-model-option llm-model-picker-speed",
      { type: "button" },
    );
    row.disabled = !speeds.tiers.length;
    row.setAttribute("role", "switch");
    row.title = tier.description;
    row.setAttribute("aria-description", tier.description);
    row.appendChild(
      createElement(doc, "span", "llm-model-picker-speed-name", {
        textContent: tier.name,
      }),
    );
    const track = createElement(doc, "span", "llm-model-picker-switch");
    track.setAttribute("aria-hidden", "true");
    row.append(track);
    params.container.appendChild(row);
    const notice = tier.notice
      ? createElement(doc, "span", "llm-model-picker-speed-notice", {
          textContent: tier.notice,
        })
      : null;
    if (notice) params.container.append(notice);
    return { tier, row, track, notice };
  });
  const sync = () => {
    const activeTier = speeds.getActive();
    for (const { tier, row, track, notice } of rows) {
      const on = !row.disabled && activeTier === tier.id;
      row.setAttribute("aria-checked", on ? "true" : "false");
      track.classList.toggle("llm-model-picker-switch-on", on);
      if (notice) notice.hidden = !on;
    }
  };
  for (const { tier, row } of rows) {
    if (row.disabled) continue;
    // Click only: a toggle that also ran on pointerdown would flip twice.
    // The menu stays open and the rows update in place, keeping focus.
    row.addEventListener("click", (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      speeds.setActive(speeds.getActive() === tier.id ? "" : tier.id);
      sync();
      params.onChange();
    });
  }
  sync();
}

// Keep manual choices across redraws without persisting them as model settings.
const manualEfforts = new WeakMap<HTMLElement, Map<string, string>>();

/** One effort strip per page, outside the scrolling list. */
export function appendModelLevels(
  stack: HTMLElement,
  control: EffortControl,
  {
    trigger,
    modelKey,
    onEnter,
    onChange,
  }: {
    trigger: HTMLElement;
    modelKey: string;
    onEnter: () => void;
    onChange?: () => void;
  },
): void {
  if (!control.levels.length) return;
  const doc = stack.ownerDocument;
  const block = createElement(doc, "div", "llm-model-picker-levels");
  stack.append(block);
  const heading = t("Thinking effort");
  block.append(
    createElement(doc, "div", "llm-model-picker-label", {
      textContent: t("Effort"),
    }),
  );
  const { auto, levels: choices } = control;
  const rail = createElement(doc, "div", "llm-model-picker-rail");
  const wand = auto
    ? createElement(doc, "button", "llm-model-picker-auto", { type: "button" })
    : null;
  if (wand && auto) {
    wand.dataset.effortValue = auto.value;
    wand.dataset.effortLabel = auto.label;
    wand.setAttribute("aria-label", heading + " · " + auto.label);
    rail.append(wand);
  }
  const readout = createElement(doc, "span", "llm-model-picker-readout");
  readout.setAttribute("aria-live", "polite");
  const track = createElement(doc, "div", "llm-model-picker-track");
  const stops = createElement(doc, "span", "llm-model-picker-stops");
  stops.setAttribute("aria-hidden", "true");
  for (const choice of choices) {
    const dot = createElement(doc, "span", "llm-model-picker-stop");
    dot.dataset.effortValue = choice.value;
    dot.dataset.effortLabel = choice.label;
    stops.append(dot);
  }
  const slider = createElement(doc, "input", "llm-model-picker-slider", {
    type: "range",
  });
  slider.min = "0";
  slider.max = String(choices.length - 1);
  slider.step = "1";
  slider.disabled = choices.length === 1 && !auto;
  const initial = currentEffortIndex(control);
  const saved = manualEfforts.get(trigger)?.get(modelKey);
  const restored = choices.findIndex((c) =>
    sameEffortValue(c.value, saved ?? "medium"),
  );
  slider.valueAsNumber = initial >= 0 ? initial : Math.max(0, restored);
  slider.setAttribute("aria-label", heading);
  track.append(stops, slider);
  rail.append(track);
  block.append(rail, readout);
  let automatic = isEffortAuto(control);
  let committedAuto = automatic;
  const preview = (useAuto: boolean) => {
    automatic = useAuto;
    const index = slider.valueAsNumber;
    const choice = automatic && auto ? auto : choices[index];
    readout.textContent = choice.label;
    wand?.setAttribute("aria-pressed", String(automatic));
    if (wand && auto)
      wand.title =
        auto.label +
        " · " +
        (automatic
          ? t("Return to %s").replace("%s", choices[index].label)
          : control.autoHint);
    slider.setAttribute("aria-valuetext", choice.label);
    slider.title = choice.label;
    track.toggleAttribute("data-auto", automatic);
    track.style.setProperty(
      "--progress",
      String((index * 100) / Math.max(1, choices.length - 1)) + "%",
    );
    Array.from(stops.children).forEach((dot, i) =>
      dot.toggleAttribute("data-filled", !automatic && i <= index),
    );
  };
  const commit = (useAuto: boolean) => {
    const manual = choices[slider.valueAsNumber];
    if (auto) {
      let memory = manualEfforts.get(trigger);
      if (!memory) {
        memory = new Map();
        manualEfforts.set(trigger, memory);
      }
      memory.set(modelKey, manual.value);
    }
    committedAuto = useAuto;
    preview(useAuto);
    control.select(useAuto && auto ? auto.value : manual.value);
    onChange?.();
  };
  preview(automatic);
  wand?.addEventListener("click", (event) => {
    event.stopPropagation();
    commit(!automatic);
  });
  slider.addEventListener("input", () => preview(false));
  slider.addEventListener("change", () => commit(false));
  // Clicking the remembered stop produces no native change event.
  slider.addEventListener("click", () => {
    if (committedAuto) commit(false);
  });
  slider.addEventListener("keydown", (event) => {
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (
      automatic &&
      [
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
      ].includes(event.key)
    ) {
      event.preventDefault();
      if (event.key === "Home") slider.value = slider.min;
      if (event.key === "End") slider.value = slider.max;
      commit(false);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onEnter();
    }
  });
}

export type AppendModelProvider = (
  group: { providerLabel: string; groupId?: string },
  runtime?: ReaderRuntimeKey,
) => HTMLDivElement;

export function appendModelRow(
  list: HTMLElement,
  choice: {
    name: string;
    title?: string;
    selected: boolean;
    disabled?: boolean;
    data: Record<string, string>;
    pick: () => void;
  },
): void {
  const doc = list.ownerDocument;
  const row = createElement(
    doc,
    "button",
    "llm-model-option llm-model-picker-row",
    {
      type: "button",
      title: choice.title || choice.name,
      disabled: choice.disabled ?? false,
    },
  );
  Object.assign(row.dataset, choice.data);
  row.classList.toggle(MENU_OPTION_SELECTED_CLASS, choice.selected);
  row.setAttribute("aria-pressed", String(choice.selected));
  row.append(
    createElement(doc, "span", "llm-model-picker-name", {
      textContent: choice.name,
    }),
  );
  if (choice.disabled)
    row.append(
      createElement(doc, "span", "llm-model-picker-unavailable", {
        textContent: t("Unavailable"),
      }),
    );
  row.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!row.disabled) choice.pick();
  });
  list.append(row);
}

/** Use the full name with an effort word or gauge, or just the gauge. */
export type ModelLabelMode = "full" | "gauge" | "icon";

export type ModelButtonLabel = {
  label: string;
  title?: string;
  effort?: string;
  effortLevel?: string;
  fast?: boolean;
};

/** Both the chat action row and Inline Ask measure the same unshortened label. */
export function renderModelButtonLabel(
  button: HTMLElement,
  mode: ModelLabelMode,
  line: ModelButtonLabel,
) {
  const doc = button.ownerDocument;
  button.dataset.labelMode = mode;
  button.classList.toggle("llm-model-btn-collapsed", mode === "icon");
  button.title = line.title || line.label;
  button.setAttribute("aria-label", button.title.split("\n")[0]);
  const parts: HTMLElement[] = [];
  if (mode !== "icon") {
    parts.push(
      createElement(doc, "span", "llm-model-btn-name", {
        textContent: line.label,
      }),
    );
  }
  if (line.effort || line.fast || mode === "icon") {
    const effort = createElement(doc, "span", "llm-model-btn-effort");
    if (line.fast)
      effort.append(createElement(doc, "span", "llm-model-btn-bolt"));
    if (mode === "full") {
      if (line.effort) effort.append(line.effort);
    } else {
      const gauge = createElement(doc, "span", "llm-model-btn-gauge");
      gauge.dataset.effortLevel = line.effortLevel || "auto";
      effort.append(gauge);
    }
    parts.push(effort);
  }
  button.replaceChildren(...parts);
}

/** The name and effort cannot shrink. Check their actual fit after flex layout. */
export function modelButtonLabelFits(button: HTMLElement) {
  return button.scrollWidth <= button.clientWidth;
}

/** Enter and Space activate the native button. Arrow keys also open the list. */
export function setupModelPickerTrigger(button: HTMLElement) {
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    event.stopPropagation();
    if (button.getAttribute("aria-expanded") !== "true") button.click();
  });
}

type PickerPage = "main" | "subagent" | "retry" | "inline";

/** Preserve the input, caret, scroll position and focus during a model change
 * or asynchronous catalog refresh. A fresh opening starts unfiltered. */
export function renderModelPicker(params: {
  menu: HTMLElement;
  page: PickerPage;
  populate: (
    stack: HTMLDivElement,
    list: HTMLDivElement,
    appendProvider: AppendModelProvider,
  ) => void;
  position: () => void;
  escape: () => void;
  preserveEditorFocus?: boolean;
}): void {
  const { menu, page } = params;
  const doc = menu.ownerDocument;
  const previous =
    menu.inert || menu.style.display === "none"
      ? null
      : menu.querySelector<HTMLElement>(`[data-model-picker-page="${page}"]`);
  const priorList = previous?.querySelector<HTMLElement>(
    ".llm-model-menu-list",
  );
  const scroll = priorList?.scrollTop;
  // A late catalog can insert rows ahead of the checked model or shrink the
  // list by adding effort controls. Follow it unless the user scrolled away.
  const priorArea = priorList?.getBoundingClientRect();
  const priorChoice = priorList
    ?.querySelector('.llm-model-picker-row[aria-pressed="true"]:not([hidden])')
    ?.getBoundingClientRect();
  const revealChoice =
    !priorArea ||
    !priorChoice ||
    (priorChoice.bottom > priorArea.top && priorChoice.top < priorArea.bottom);
  const priorSearch =
    previous?.querySelector<HTMLInputElement>("input[type=search]");
  const active = doc.activeElement as HTMLElement | null;
  const keyboardOpen =
    !previous && active?.matches('[aria-haspopup="dialog"]:focus-visible');
  const searching = priorSearch && active === priorSearch;
  const caret = priorSearch?.selectionStart;
  const end = priorSearch?.selectionEnd;
  const stack = createElement(doc, "div", "llm-model-menu-stack");
  stack.dataset.modelPickerPage = page;
  const theme = menu
    .closest("[data-standalone-theme]")
    ?.getAttribute("data-standalone-theme");
  stack.toggleAttribute(
    "data-dark",
    theme === "dark" ||
      (theme !== "light" &&
        !!doc.defaultView?.matchMedia?.("(prefers-color-scheme: dark)")
          ?.matches),
  );
  stack.setAttribute("role", "dialog");
  stack.setAttribute(
    "aria-label",
    page === "subagent" ? t("Subagent") : t("Model"),
  );
  const list = createElement(doc, "div", "llm-model-menu-list");
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", t("Models"));
  stack.append(list);
  // Resolve once per render, using the same provider identity as Settings.
  // Runtime catalogs have their own Settings row outside the provider list.
  let icons: Map<string, ProviderRowIconModifier> | undefined;
  const headings = new Map<HTMLElement, HTMLElement>();
  const appendProvider: AppendModelProvider = (
    { providerLabel: label, groupId },
    runtime = "agent",
  ) => {
    if (runtime === "agent") {
      icons ??= new Map(
        getModelProviderGroups().map((group) => [
          group.id,
          describeAuthFamily(group).iconModifier,
        ]),
      );
    }
    const icon = runtime === "agent" ? groupId && icons?.get(groupId) : runtime;
    const section = createElement(doc, "div", "llm-model-menu-section");
    if (icon) {
      const mark = createElement(
        doc,
        "span",
        `llm-model-provider-icon llm-pref-row-icon--${icon}`,
      );
      mark.setAttribute("aria-hidden", "true");
      section.append(mark);
    }
    section.append(
      createElement(doc, "span", "llm-model-picker-name", {
        textContent: label,
        title: label,
      }),
    );
    const models = createElement(doc, "div", "llm-model-provider-rows");
    models.setAttribute("role", "group");
    models.setAttribute("aria-label", label);
    headings.set(models, section);
    list.append(section, models);
    return models;
  };
  params.populate(stack, list, appendProvider);
  if (list.nextElementSibling)
    list.after(createElement(doc, "div", "llm-model-menu-divider"));
  const rows = Array.from(
    list.querySelectorAll(".llm-model-picker-row"),
  ) as HTMLButtonElement[];
  const search =
    rows.length >= 7 || priorSearch?.value
      ? createElement(doc, "input", "", {
          type: "search",
          value: priorSearch?.value || "",
          spellcheck: false,
        })
      : undefined;
  if (search) {
    const label = t("Find a model or provider");
    const box = createElement(doc, "div", "llm-model-picker-search");
    search.setAttribute("aria-label", label);
    search.setAttribute("autocomplete", "off");
    box.append(search);
    list.before(box);
    stack.classList.add("llm-model-searchable");
    // Filtering should never move the search field or pinned controls.
    if (page === "retry")
      stack.style.height = `${MODEL_PICKER_DEFAULT_HEIGHT}px`;
    const empty = createElement(doc, "div", "llm-model-menu-empty", {
      textContent: t("No matching models"),
    });
    empty.setAttribute("role", "status");
    const clear = createElement(doc, "button", "llm-model-picker-clear", {
      type: "button",
      textContent: t("Clear"),
    });
    empty.append(clear);
    const filter = () => {
      const term = search.value.trim().toLowerCase();
      box.toggleAttribute("data-empty", !search.value);
      let matches = 0;
      for (const row of rows) {
        const provider = headings.get(row.parentElement!)?.textContent || "";
        row.hidden =
          !!term &&
          !`${provider} ${row.firstElementChild?.textContent}`
            .toLowerCase()
            .includes(term);
        if (!row.hidden) matches++;
      }
      for (const [group, heading] of headings) {
        heading.hidden = group.hidden = !group.querySelector(
          ".llm-model-picker-row:not([hidden])",
        );
      }
      empty.hidden = !term || matches > 0;
      list.scrollTop = 0;
    };
    list.append(empty);
    clear.addEventListener("click", () => {
      search.value = "";
      filter();
      search.focus();
    });
    search.addEventListener("input", filter);
    // Arrow navigation and the pinned controls can move focus off the input.
    // Start filtering there too, without stealing Space or keyboard shortcuts.
    stack.addEventListener(
      "keydown",
      (event) => {
        if (
          event.target === search ||
          event.isComposing ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.key.length !== 1 ||
          event.key === " "
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        search.focus({ preventScroll: true });
        search.value += event.key;
        filter();
      },
      true,
    );
    filter();
  }

  // On macOS a mouse press on a native button can move focus out to the
  // Zotero item tree. Keep the search caret (or note selection) through
  // the click and subsequent redraw so Escape still reaches this picker.
  stack.addEventListener("mousedown", (event) => {
    if (event.button === 0 && (event.target as Element).closest("button"))
      event.preventDefault();
  });
  stack.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const key = event.key;
    const target = event.target as HTMLElement;
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (search?.value) {
        search.value = "";
        search.dispatchEvent(new doc.defaultView!.Event("input"));
        search.focus();
      } else params.escape();
      return;
    }
    if (target === search && key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      rows.find((row) => !row.hidden && !row.disabled)?.click();
      return;
    }
    if (
      key !== "ArrowUp" &&
      key !== "ArrowDown" &&
      (target === search || (key !== "Home" && key !== "End"))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const choices = (
      Array.from(
        stack.querySelectorAll<HTMLElement>(
          "button:enabled:not([role=slider]),input[type=range]:enabled",
        ),
      ) as HTMLElement[]
    ).filter((b) => !b.closest("[hidden]"));
    const i = choices.indexOf(target);
    const down = key === "ArrowDown";
    const n = choices.length;
    if (!n) return;
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? n - 1
          : i < 0
            ? down
              ? 0
              : n - 1
            : (i + (down ? 1 : -1) + n) % n;
    choices[next]?.focus();
  });
  const oldStack = menu.querySelector(".llm-model-menu-stack");
  if (oldStack) oldStack.replaceWith(stack);
  else menu.append(stack);
  params.position();
  // Measure real localized labels and text scaling, including custom levels.
  const summary = stack.querySelector<HTMLElement>(
    ".llm-model-picker-model-runtime .llm-model-picker-name",
  );
  const wrapSummary = summary && summary.scrollWidth > summary.clientWidth + 1;
  if (wrapSummary) summary.closest("button")?.setAttribute("data-wrap", "");
  if (wrapSummary) params.position();
  if (scroll !== undefined) list.scrollTop = scroll;
  const current = rows.find(
    (row) => row.getAttribute("aria-pressed") === "true" && !row.hidden,
  );
  if (revealChoice && current) {
    const area = list.getBoundingClientRect();
    const rect = current.getBoundingClientRect();
    if (rect.top < area.top) list.scrollTop += rect.top - area.top - 6;
    else if (rect.bottom > area.bottom)
      list.scrollTop += rect.bottom - area.bottom + 6;
  }
  if (searching && search) {
    search.focus({ preventScroll: true });
    search.setSelectionRange(caret ?? 0, end ?? 0);
  } else if (
    previous?.contains(active) &&
    active?.matches("input[type=range]") &&
    stack.querySelector("input[type=range]:enabled")
  ) {
    stack
      .querySelector<HTMLInputElement>("input[type=range]")
      ?.focus({ preventScroll: true });
  } else if (
    (!params.preserveEditorFocus || keyboardOpen) &&
    (!previous || previous.contains(active))
  ) {
    (
      search ||
      (current && !current.disabled && current) ||
      stack.querySelector<HTMLButtonElement>(
        "button:enabled:not([role=slider])",
      )
    )?.focus({ preventScroll: true });
  }
}
