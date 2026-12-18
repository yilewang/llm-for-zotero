/**
 * The rows of the composer's model menu: model rows, thinking levels and
 * speed switches.
 *
 * The composer has one model button. It opens the plugin's own menu: the
 * model list, grouped by provider, where the current model is open and shows
 * its thinking levels right under it (Auto or Default first, then the
 * model's levels, each with a small gauge whose needle points to that level,
 * the icon the collapsed button shows); then the speed switches; then the
 * subagent row, which opens the subagent page (readerMenuController.ts),
 * whose own levels use the same rows.
 *
 * Every runtime describes its effort the same way (`EffortControl`), so the
 * button and the menu never branch on the runtime. This module only builds
 * the DOM; the description reads and writes the runtime's own choice.
 */
import { t } from "../../../../utils/i18n";
import { createElement } from "../../../../utils/domHelpers";
import { effortGaugeLevel, type EffortGaugeLevel } from "../../effortGauge";

/** One effort choice: the value the runtime stores, and its name. */
export type EffortChoice = { value: string; label: string };

/** One speed beyond standard, such as Claude Code Fast or a Codex tier. */
export type SpeedTier = {
  id: string;
  name: string;
  description: string;
  /** Shown instead of the description while the tier is on. */
  notice?: string;
};

export type SpeedControl = {
  tiers: SpeedTier[];
  /** The tier the chat runs at; "" for standard. */
  getActive: () => string;
  /** Turns a tier on, or standard speed on for "". */
  setActive: (id: string) => void;
};

/** How the selected model's effort is chosen, whatever the runtime. */
export type EffortControl = {
  /** "Auto" or "Default": the model picks; null when the model has none. */
  auto: EffortChoice | null;
  /** What Auto (or Default) does: the Auto row's tooltip. */
  autoHint: string;
  /** The levels the user can pick, least effort first. */
  levels: EffortChoice[];
  /** The stored value; compared without case. */
  current: string;
  select: (value: string) => void;
  /** The speed switches; null when the model offers none. */
  speeds: SpeedControl | null;
  /** The line shown when `levels` is empty. */
  emptyNote: string;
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

/** The gauge positions a level can take, least effort first. */
const GAUGE_STEPS: EffortGaugeLevel[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/**
 * The gauge a level's row shows: the same position the composer button
 * gives that value. A level the gauge does not name (Gemini's Off and On)
 * takes its place in the model's list, spread over the five positions.
 */
function levelGauge(levels: EffortChoice[], stop: number): EffortGaugeLevel {
  const known = effortGaugeLevel(levels[stop].value);
  if (known !== "auto") return known;
  const fraction = levels.length > 1 ? stop / (levels.length - 1) : 0.5;
  return GAUGE_STEPS[Math.round(fraction * (GAUGE_STEPS.length - 1))];
}

/**
 * The speed switches, as the effort menu has always shown them: one row per
 * speed beyond standard, its name over its description, and a switch. Off is
 * standard speed. A model that offers none shows none.
 */
export function appendSpeedToggles(params: {
  doc: Document;
  container: HTMLElement;
  speeds: SpeedControl;
  isPrimaryPointerEvent: (event: Event) => boolean;
  onChange: () => void;
}): void {
  const { doc, speeds } = params;
  if (!speeds.tiers.length) return;
  const rows = speeds.tiers.map((tier) => {
    const row = createElement(
      doc,
      "button",
      "llm-response-menu-item llm-model-option llm-model-picker-speed",
      { type: "button" },
    );
    row.setAttribute("role", "switch");
    const text = createElement(doc, "span", "llm-model-picker-speed-text");
    text.appendChild(
      createElement(doc, "span", "llm-model-picker-speed-name", {
        textContent: tier.name,
      }),
    );
    const description = createElement(
      doc,
      "span",
      "llm-model-picker-speed-description",
    );
    text.appendChild(description);
    const track = createElement(doc, "span", "llm-model-picker-switch");
    track.setAttribute("aria-hidden", "true");
    row.append(text, track);
    params.container.appendChild(row);
    return { tier, row, track, description };
  });
  const sync = () => {
    const activeTier = speeds.getActive();
    for (const { tier, row, track, description } of rows) {
      const on = activeTier === tier.id;
      row.setAttribute("aria-checked", on ? "true" : "false");
      track.classList.toggle("llm-model-picker-switch-on", on);
      // A tier that is on but did not serve the last turn says why in place
      // of its description (Claude Code: "Not used: ...").
      const notice = on ? tier.notice : undefined;
      description.textContent = notice || tier.description;
      description.hidden = !description.textContent;
      description.classList.toggle(
        "llm-model-picker-speed-notice",
        Boolean(notice),
      );
    }
  };
  for (const { tier, row } of rows) {
    // Click only: a toggle that also ran on pointerdown would flip twice.
    // The menu stays open and the rows update in place, keeping focus.
    row.addEventListener("click", (event: Event) => {
      if (!params.isPrimaryPointerEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      speeds.setActive(speeds.getActive() === tier.id ? "" : tier.id);
      sync();
      params.onChange();
    });
  }
  sync();
}

/** Builds a level choice's rows into `container`: Auto or Default first,
 *  each with its gauge and the selected one with a check. */
function appendLevelChoiceRows(params: {
  doc: Document;
  container: HTMLElement;
  control: EffortControl;
  isPrimaryPointerEvent: (event: Event) => boolean;
  onPick: () => void;
}): void {
  const { doc, control } = params;
  const levels = control.levels;
  const current = currentEffortIndex(control);
  const choices: Array<{
    stop: number;
    choice: EffortChoice;
    gauge: EffortGaugeLevel;
  }> = [];
  if (control.auto)
    choices.push({ stop: -1, choice: control.auto, gauge: "auto" });
  levels.forEach((choice, stop) =>
    choices.push({ stop, choice, gauge: levelGauge(levels, stop) }),
  );
  for (const { stop, choice, gauge } of choices) {
    const selected = stop === current;
    const row = createElement(
      doc,
      "button",
      "llm-response-menu-item llm-model-option llm-model-picker-level",
      { type: "button" },
    );
    row.setAttribute("role", "menuitemradio");
    row.setAttribute("aria-checked", selected ? "true" : "false");
    row.classList.toggle("llm-model-picker-level-on", selected);
    row.dataset.effortValue = choice.value;
    if (stop < 0) row.title = control.autoHint;
    const icon = createElement(doc, "span", "llm-model-picker-gauge");
    icon.dataset.effortLevel = gauge;
    icon.setAttribute("aria-hidden", "true");
    const name = createElement(doc, "span", "llm-model-picker-level-name", {
      textContent: choice.label,
    });
    const check = createElement(doc, "span", "llm-model-picker-check");
    check.setAttribute("aria-hidden", "true");
    row.append(icon, name, check);
    row.addEventListener("click", (event: Event) => {
      if (!params.isPrimaryPointerEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!selected) control.select(choice.value);
      params.onPick();
    });
    params.container.appendChild(row);
  }
}

/**
 * The open model's levels, right under its row in the model list: a block
 * set in under the model's name, with a thin line down its left side, one
 * row per choice; or one muted note when the model has none.
 */
export function appendModelLevels(params: {
  doc: Document;
  container: HTMLElement;
  control: EffortControl;
  isPrimaryPointerEvent: (event: Event) => boolean;
  onPick: () => void;
}): HTMLDivElement {
  const { doc, control } = params;
  const block = createElement(
    doc,
    "div",
    "llm-model-picker-levels",
  ) as HTMLDivElement;
  block.setAttribute("role", "group");
  params.container.appendChild(block);
  if (!control.levels.length) {
    block.appendChild(
      createElement(doc, "div", "llm-model-picker-none", {
        textContent: control.emptyNote,
      }),
    );
    return block;
  }
  appendLevelChoiceRows({ ...params, container: block });
  return block;
}

/**
 * A model row of the list: its name, then (for the current model while it
 * is closed) its level in grey, then a chevron if the model has levels,
 * which points down while the model is open.
 */
export function fillModelRow(
  doc: Document,
  row: HTMLElement,
  params: { name: string; value?: string; hasLevels: boolean; open: boolean },
): void {
  row.classList.add("llm-model-picker-row");
  row.classList.toggle("llm-model-picker-row-open", params.open);
  row.textContent = "";
  row.appendChild(
    createElement(doc, "span", "llm-model-picker-row-name", {
      textContent: params.name,
    }),
  );
  if (params.value)
    row.appendChild(
      createElement(doc, "span", "llm-model-picker-row-value", {
        textContent: params.value,
      }),
    );
  if (params.hasLevels) {
    row.setAttribute("aria-expanded", params.open ? "true" : "false");
    const chevron = createElement(doc, "span", "llm-model-picker-chevron");
    chevron.setAttribute("aria-hidden", "true");
    row.appendChild(chevron);
  }
}
