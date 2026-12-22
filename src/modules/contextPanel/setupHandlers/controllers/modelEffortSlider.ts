/** The effort bar of every model picker: the Auto button, the bar, and a bolt
 * for each faster speed. The picker owns where it sits and when it updates. */
import { t } from "../../../../utils/i18n";
import { createElement } from "../../../../utils/domHelpers";
import {
  MODEL_MAKERS,
  recognizeModelMaker,
} from "../../../../modelCapabilities";
import type { ReaderRuntimeKey } from "../../../../shared/readerSelection";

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
  /** A tier advertised by other models, shown dimmed to keep its place. */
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

export type MakerTone = { fill: string; text: string };

/** For makers whose icon has no color of its own, and unknown ones. */
const CHARCOAL: MakerTone = { fill: "#6f6f6f", text: "#fff" };

/** The color of each maker's own icon, a shade deeper where text needs it.
 * GPT models take the Codex icon's blue. */
const MAKER_TONES: Record<string, MakerTone> = {
  [MODEL_MAKERS.anthropic]: { fill: "#d97757", text: "#1f1410" },
  [MODEL_MAKERS.openai]: { fill: "#526ce5", text: "#fff" },
  [MODEL_MAKERS.google]: { fill: "#2a74dd", text: "#fff" },
  [MODEL_MAKERS.deepseek]: { fill: "#4b68f8", text: "#fff" },
  [MODEL_MAKERS.kimi]: { fill: "#1474e2", text: "#fff" },
  [MODEL_MAKERS.qwen]: { fill: "#6a64ec", text: "#fff" },
  [MODEL_MAKERS.minimax]: { fill: "#da3757", text: "#fff" },
};

/** Who makes a runtime's own models, for names that do not say, like "opus". */
const RUNTIME_MAKER: Record<ReaderRuntimeKey, string> = {
  agent: MODEL_MAKERS.other,
  claude: MODEL_MAKERS.anthropic,
  codex: MODEL_MAKERS.openai,
  antigravity: MODEL_MAKERS.google,
};

export function resolveModelMaker(
  model: string,
  runtime: ReaderRuntimeKey = "agent",
): string {
  const { maker } = recognizeModelMaker(model);
  return maker === MODEL_MAKERS.other ? RUNTIME_MAKER[runtime] : maker;
}

export function makerTone(maker: string): MakerTone {
  return MAKER_TONES[maker] || CHARCOAL;
}

export type EffortSliderState = {
  control: EffortControl;
  tone: MakerTone;
  /** Names the model, to return to its last level when Auto turns off. */
  modelKey: string;
  /** Enter on the bar. */
  onEnter: () => void;
  /** A second click on the same level. */
  onDoubleClick: () => void;
  /** After a pick is stored. */
  onChange?: () => void;
};

export type EffortSlider = {
  element: HTMLElement;
  /** Shows other levels, colors or speeds. Leaves a running drag alone. */
  update: (state: EffortSliderState) => void;
};

/** Part of the way to the next stop at which a drag takes its level. */
const COMMIT = 0.7;
/** A press that moves less than this many pixels is a click. */
const CLICK_SLOP = 3;
/** Two clicks this close in time and place are a double-click. */
export const DOUBLE_CLICK_MS = 450;
const DOUBLE_CLICK_SLOP = 8;
/** Pressing this close to the fill's end drags it without a jump. */
const GRAB = 22;
/** The fill never shrinks further than this under the pointer, in percent. */
const MIN_FILL = 12;
/** The light bands' speed, in pixels per second. */
const LIGHT_SPEED = 90;

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

/** Pixels between two bands: more effort, more light. */
const lightGap = (index: number, count: number) =>
  Math.round(
    360 * Math.pow(76 / 360, count < 2 ? 0 : Math.max(0, index) / (count - 1)),
  );

// Keep manual choices across openings without storing them as settings.
const manualEfforts = new WeakMap<HTMLElement, Map<string, string>>();

/** `owner` outlives the picker (its button): it remembers the last levels. */
export function createEffortSlider(owner: HTMLElement): EffortSlider {
  const doc = owner.ownerDocument;
  const view = doc.defaultView!;
  const element = createElement(
    doc,
    "div",
    "llm-model-picker-levels llm-model-picker-rail",
  );
  const wand = createElement(doc, "button", "llm-model-picker-auto", {
    type: "button",
  });
  const track = createElement(doc, "div", "llm-model-picker-track");
  const stops = createElement(doc, "div", "llm-model-picker-stops");
  const fill = createElement(doc, "div", "llm-model-picker-fill");
  const light = createElement(doc, "div", "llm-model-picker-light");
  // One label on the bar and one on the fill, which cuts it at its edge.
  const label = createElement(doc, "span", "llm-model-picker-readout");
  const filledLabel = createElement(doc, "span", "llm-model-picker-readout");
  for (const decoration of [stops, fill, label])
    decoration.setAttribute("aria-hidden", "true");
  const slider = createElement(doc, "input", "llm-model-picker-slider", {
    type: "range",
  });
  slider.min = "0";
  slider.step = "1";
  slider.setAttribute("aria-label", t("Thinking effort"));
  fill.append(light, filledLabel);
  track.append(stops, label, fill, slider);
  element.append(wand, track);

  let state: EffortSliderState;
  /** The level shown; -1 for Auto. */
  let shown: number | null = null;
  let shownLevels = "";
  let dragging = false;
  let glow: Animation | null = null;

  const levels = () => state.control.levels;

  const showLight = (index: number) => {
    const gap = lightGap(index, levels().length);
    // Keep the bands where they are when only their distance changes.
    const travelled = ((Number(glow?.currentTime) || 0) / 1000) * LIGHT_SPEED;
    glow?.cancel();
    glow = null;
    element.style.setProperty("--gap", `${gap}px`);
    if (view.matchMedia("(prefers-reduced-motion: reduce)")?.matches) return;
    glow = light.animate(
      [{ transform: "translateX(0)" }, { transform: `translateX(${gap}px)` }],
      { duration: (gap / LIGHT_SPEED) * 1000, iterations: Infinity },
    );
    glow.currentTime = ((travelled % gap) / LIGHT_SPEED) * 1000;
  };

  const showLevel = (index: number) => {
    if (index === shown) return;
    shown = index;
    const { auto } = state.control;
    const text = index < 0 ? auto?.label || "" : levels()[index].label;
    label.textContent = filledLabel.textContent = text;
    element.toggleAttribute("data-auto", index < 0);
    wand.setAttribute("aria-pressed", String(index < 0));
    if (index >= 0) slider.value = String(index);
    slider.setAttribute("aria-valuetext", text);
    showLight(index);
  };
  const showFill = (percent: number) => {
    fill.style.clipPath = `inset(0 ${100 - percent}% 0 0 round 99px)`;
  };
  const showStored = () => {
    const index = currentEffortIndex(state.control);
    showLevel(index);
    showFill(index < 0 ? 100 : ((index + 1) / levels().length) * 100);
  };

  /** The level Auto returns to: the last one picked for this model. */
  const rememberedLevel = () => {
    const saved = manualEfforts.get(owner)?.get(state.modelKey);
    const index = levels().findIndex(
      (level) => saved !== undefined && sameEffortValue(level.value, saved),
    );
    return index >= 0 ? index : Math.min(2, levels().length - 1);
  };
  const commit = (index: number) => {
    const { control, modelKey, onChange } = state;
    const choice = index < 0 ? control.auto : levels()[index];
    if (!choice) return;
    if (index >= 0) {
      const memory = manualEfforts.get(owner) || new Map<string, string>();
      memory.set(modelKey, choice.value);
      manualEfforts.set(owner, memory);
    }
    control.current = choice.value;
    control.select(choice.value);
    showStored();
    onChange?.();
  };

  wand.addEventListener("click", (event) => {
    event.stopPropagation();
    commit(shown === -1 ? rememberedLevel() : -1);
  });
  slider.addEventListener("input", () => commit(slider.valueAsNumber));
  slider.addEventListener("keydown", (event) => {
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      state.onEnter();
      return;
    }
    // From Auto, the first press only returns to the level it hides.
    const start = { Home: 0, End: levels().length - 1 }[event.key];
    if (shown === -1 && (start !== undefined || /^Arrow/.test(event.key))) {
      event.preventDefault();
      commit(start ?? rememberedLevel());
    }
  });

  // The fill follows the pointer. Its level changes only most of the way to
  // the next stop, so a release before that slides back.
  let lastClick: { x: number; at: number } | undefined;
  track.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary || slider.disabled) return;
    event.preventDefault();
    slider.focus({ preventScroll: true });
    const { pointerId, clientX: startX } = event;
    const count = levels().length;
    const box = track.getBoundingClientRect();
    const at = (x: number) => clamp((x - box.left) / box.width, 0, 1);
    // Each level owns the stretch of the bar that its fill adds.
    const pressed = clamp(
      Math.ceil(at(startX) * count - 0.1) - 1,
      0,
      count - 1,
    );
    let index = shown ?? -1;
    const reach = (index + 1) / count - at(startX);
    const offset = index >= 0 && Math.abs(reach) * box.width < GRAB ? reach : 0;
    try {
      track.setPointerCapture(pointerId);
    } catch {
      // A synthetic pointer cannot be captured; the listeners still work.
    }
    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== pointerId) return;
      if (!dragging) {
        if (Math.abs(moved.clientX - startX) < CLICK_SLOP) return;
        dragging = true;
        element.toggleAttribute("data-drag", true);
        if (index < 0) index = pressed;
      }
      const place = clamp(at(moved.clientX) + offset, 0, 1);
      const stop = place * count - 1;
      while (index < count - 1 && stop >= index + COMMIT) index++;
      while (index > 0 && stop <= index - COMMIT) index--;
      showLevel(index);
      showFill(Math.max(MIN_FILL, place * 100));
    };
    const finish = (ended: PointerEvent) => {
      if (ended.pointerId !== pointerId) return;
      track.removeEventListener("pointermove", move);
      track.removeEventListener("pointerup", finish);
      track.removeEventListener("pointercancel", finish);
      const dragged = dragging;
      dragging = false;
      element.removeAttribute("data-drag");
      // Let the fill slide from where the pointer left it.
      void fill.offsetWidth;
      const again =
        !dragged &&
        !!lastClick &&
        ended.timeStamp - lastClick.at < DOUBLE_CLICK_MS &&
        Math.abs(startX - lastClick.x) < DOUBLE_CLICK_SLOP;
      lastClick =
        dragged || again ? undefined : { x: startX, at: ended.timeStamp };
      if (ended.type === "pointercancel" || count !== levels().length)
        showStored();
      else {
        commit(dragged ? index : pressed);
        if (again) state.onDoubleClick();
      }
    };
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", finish);
    track.addEventListener("pointercancel", finish);
  });

  let shownTiers = "";
  const speedButtons = () =>
    Array.from(
      element.querySelectorAll<HTMLElement>(".llm-model-picker-speed"),
    ) as HTMLElement[];
  const showSpeeds = () => {
    const { speeds } = state.control;
    const available = Boolean(speeds?.tiers.length);
    const tiers: SpeedTier[] = available
      ? speeds!.tiers
      : speeds?.unavailable
        ? [
            {
              id: "",
              name: speeds.unavailable,
              description: t("Unavailable for this model"),
            },
          ]
        : [];
    const tiersKey = JSON.stringify(
      tiers.map(({ id, name, description }) => [id, name, description]),
    );
    if (tiersKey !== shownTiers) {
      shownTiers = tiersKey;
      speedButtons().forEach((node) => node.remove());
      element.append(
        ...tiers.map((tier) => {
          const bolt = createElement(
            doc,
            "button",
            "llm-model-picker-auto llm-model-picker-speed",
            { type: "button", title: `${tier.name}: ${tier.description}` },
          );
          bolt.dataset.speedTier = tier.id;
          bolt.setAttribute("aria-label", bolt.title);
          bolt.addEventListener("click", (event: Event) => {
            event.stopPropagation();
            const speeds = state.control.speeds;
            // Not `disabled`, which would hide the reason in the tooltip.
            if (!speeds || bolt.hasAttribute("aria-disabled")) return;
            speeds.setActive(speeds.getActive() === tier.id ? "" : tier.id);
            showSpeeds();
            state.onChange?.();
          });
          return bolt;
        }),
      );
    }
    const active = available ? speeds!.getActive() : "";
    for (const bolt of speedButtons()) {
      if (available) bolt.removeAttribute("aria-disabled");
      else bolt.setAttribute("aria-disabled", "true");
      bolt.setAttribute(
        "aria-pressed",
        String(available && bolt.dataset.speedTier === active),
      );
    }
    element.querySelector(".llm-model-picker-notice")?.remove();
    const notice =
      available && tiers.find((tier) => tier.id === active)?.notice;
    if (notice)
      element.append(
        createElement(doc, "span", "llm-model-picker-notice", {
          textContent: notice,
        }),
      );
  };

  return {
    element,
    update(next) {
      state = next;
      const { control, tone } = next;
      element.style.setProperty("--maker", tone.fill);
      element.style.setProperty("--on-maker", tone.text);
      const { auto } = control;
      wand.hidden = !auto || !control.levels.length;
      if (auto) {
        wand.dataset.effortValue = auto.value;
        wand.dataset.effortLabel = auto.label;
        wand.title = `${auto.label}: ${control.autoHint}`;
        wand.setAttribute("aria-label", wand.title);
      }
      track.hidden = !control.levels.length;
      const levelsKey = JSON.stringify([auto, control.levels]);
      if (levelsKey !== shownLevels) {
        shownLevels = levelsKey;
        shown = null;
        slider.max = String(Math.max(0, control.levels.length - 1));
        slider.disabled = control.levels.length < 2 && !auto;
        stops.replaceChildren(
          ...control.levels.map((level) => {
            const stop = createElement(doc, "i", "llm-model-picker-stop");
            stop.dataset.effortValue = level.value;
            stop.dataset.effortLabel = level.label;
            return stop;
          }),
        );
      }
      if (control.levels.length && !dragging) showStored();
      showSpeeds();
      element.hidden =
        !control.levels.length &&
        !element.querySelector(".llm-model-picker-speed");
    },
  };
}
