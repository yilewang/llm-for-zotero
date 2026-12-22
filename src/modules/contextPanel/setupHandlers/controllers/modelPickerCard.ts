/** Shared model list and pinned controls for chat, retry, and Inline Ask.
 * Callers own the available choices, their persistence, and menu placement. */
import { t } from "../../../../utils/i18n";
import { createElement } from "../../../../utils/domHelpers";
import { getZoteroPrefs, prefKey } from "../../../../utils/pluginPrefs";
import {
  getModelProviderGroups,
  groupByMaker,
  moveModelProviderGroup,
  type RuntimeModelEntry,
} from "../../../../utils/modelProviders";
import {
  describeResoldModel,
  matchesModelSearch,
  shortModelName,
} from "../../../modelDisplayName";
import { MODEL_MAKERS } from "../../../../modelCapabilities";
import type { ReaderRuntimeKey } from "../../../../shared/readerSelection";
import {
  createMakerMark,
  describeAuthFamily,
  providerIconClass,
} from "../../../preferences/providerCards/providerRowHeader";
import { MENU_OPTION_SELECTED_CLASS } from "./menuController";
import {
  createEffortSlider,
  DOUBLE_CLICK_MS,
  makerTone,
  resolveModelMaker,
  type EffortControl,
  type EffortSlider,
} from "./modelEffortSlider";

/** One row of the list. */
export type PickerModel = {
  /** Names the row across redraws, and in the list of recent models. */
  id: string;
  /** The model as its provider names it in requests. */
  model: string;
  name: string;
  title?: string;
  selected: boolean;
  disabled?: boolean;
  data: Record<string, string>;
  pick: () => void;
};

/** One provider, or the chat's own runtime, with the models it offers. */
export type PickerProvider = {
  id: string;
  label: string;
  /** Set for the models a runtime brings itself. */
  runtime?: Exclude<ReaderRuntimeKey, "agent">;
  webChat?: boolean;
  models: PickerModel[];
};

export type ModelPickerContent = {
  providers: PickerProvider[];
  /** Only the runtime's own models can run here: no providers to browse. */
  runtimeOnly?: boolean;
  /** Returns to the page this one was opened from. */
  back?: { label: string; title: string; go: () => void };
  /** Shown above the list. */
  note?: string;
  /** A row before every provider, such as "Same as main agent". */
  lead?: PickerModel;
  /** Ids of the models used last, latest first. */
  recent?: readonly string[];
  /** Adds the loading, error and empty rows that apply now. */
  appendStatus?: (list: HTMLDivElement) => void;
  /** Opens Settings, where providers are added. */
  addProvider?: () => void;
  effort?: {
    control: EffortControl;
    /** The model the bar takes its color from. */
    model: string;
    runtime?: ReaderRuntimeKey;
    modelKey: string;
    onChange?: () => void;
  } | null;
  footer?: HTMLElement;
};

/** The API models as the picker lists them, provider by provider. */
export function pickerProviders(
  groups: ReadonlyArray<{
    groupId: string;
    providerLabel: string;
    entries: readonly RuntimeModelEntry[];
  }>,
  describe: (
    entry: RuntimeModelEntry,
  ) => Pick<PickerModel, "selected" | "data" | "pick"> &
    Partial<Pick<PickerModel, "title" | "disabled">>,
  runtime: ReaderRuntimeKey = "agent",
): PickerProvider[] {
  return groups.map((group) => ({
    id: runtime === "agent" ? group.groupId : runtime,
    label: group.providerLabel,
    ...(runtime === "agent" ? {} : { runtime }),
    webChat: group.entries[0]?.authMode === "webchat",
    models: group.entries.map((entry) => ({
      id: entry.entryId,
      model: entry.model,
      name: shortModelName(entry),
      title: `${entry.providerLabel} · ${entry.model}`,
      ...describe(entry),
    })),
  }));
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

const ALL_PROVIDERS = "all";

/** Rows added at a time, so a list of a thousand models opens at once. */
const ROW_BATCH = 120;

const SVG_NS = "http://www.w3.org/2000/svg";

function createGlyph(doc: Document, path: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("llm-model-picker-glyph");
  const line = doc.createElementNS(SVG_NS, "path");
  line.setAttribute("d", path);
  svg.append(line);
  return svg;
}
const SEARCH_GLYPH =
  "M11.6 7a4.6 4.6 0 1 1-9.2 0a4.6 4.6 0 0 1 9.2 0M10.6 10.6l3.4 3.4";
const LIST_GLYPH = "M3 4h10M3 8h10M3 12h10";
const ADD_GLYPH = "M8 3.5v9M3.5 8h9";

type PickerParams = {
  menu: HTMLElement;
  /** The button that opened the picker. */
  trigger: HTMLElement;
  page: PickerPage;
  content: ModelPickerContent;
  position: () => void;
  /** Leaves this page: Escape, Enter on the effort bar, or a double-click. */
  escape: () => void;
  preserveEditorFocus?: boolean;
};

/** Set once a double-click has closed the picker: its hint has done its job. */
/** A press that moves less than this is a click, not a drag. */
const DRAG_SLOP = 4;
const DOUBLE_CLICK_USED_PREF = "modelPickerDoubleClickUsed";

const views = new WeakMap<HTMLElement, ModelPickerView>();

/** Draws the picker, or updates the open one in place: the search, the page,
 * the scroll position, focus and a drag of the effort bar all survive a pick
 * or a model list that arrives late. A fresh opening starts over. */
export function renderModelPicker(params: PickerParams): void {
  const { menu, page } = params;
  const open = !menu.inert && menu.style.display !== "none";
  let view = open ? views.get(menu) : undefined;
  if (!view || view.page !== page || !menu.contains(view.stack)) {
    // Another page of an open picker takes the keyboard along.
    const keepFocus = open && menu.contains(menu.ownerDocument.activeElement);
    menu.querySelector(".llm-model-menu-stack")?.remove();
    view = new ModelPickerView(params);
    views.set(menu, view);
    menu.append(view.stack);
    view.update(params);
    view.focusFirst(keepFocus);
  } else view.update(params);
}

class ModelPickerView {
  readonly page: PickerPage;
  readonly stack: HTMLDivElement;
  private readonly doc: Document;
  private readonly head: HTMLDivElement;
  private readonly search: HTMLInputElement;
  private readonly searchBox: HTMLLabelElement;
  private readonly body: HTMLDivElement;
  private readonly rail: HTMLDivElement;
  private readonly list: HTMLDivElement;
  private slider?: EffortSlider;
  private footer?: HTMLElement;
  private params: PickerParams;
  private provider = ALL_PROVIDERS;
  private maker: string | null = null;
  /** The order this opening started with: a pick must not move the rows. */
  private readonly recent: readonly string[];
  private railKey = "";
  private listKey = "";
  private moreRows?: IntersectionObserver;
  /** The last row clicked, for the double-click that also leaves the page. */
  private lastClick?: { row: string; at: number };
  private hint?: HTMLElement;

  constructor(params: PickerParams) {
    this.params = params;
    this.page = params.page;
    this.recent = [...(params.content.recent || [])];
    const doc = (this.doc = params.menu.ownerDocument);
    const div = (className: string) => createElement(doc, "div", className);
    this.stack = div("llm-model-menu-stack");
    this.stack.dataset.modelPickerPage = this.page;
    this.stack.setAttribute("role", "dialog");
    this.stack.setAttribute(
      "aria-label",
      this.page === "subagent" ? t("Subagent") : t("Model"),
    );
    this.head = div("llm-model-picker-head");
    this.searchBox = createElement(doc, "label", "llm-model-picker-search");
    this.search = createElement(doc, "input", "", {
      type: "search",
      placeholder: t("Search models"),
      spellcheck: false,
    });
    this.search.setAttribute("aria-label", t("Find a model or provider"));
    this.search.setAttribute("autocomplete", "off");
    this.searchBox.append(createGlyph(doc, SEARCH_GLYPH), this.search);
    this.body = div("llm-model-picker-body");
    this.rail = div("llm-model-picker-providers");
    this.rail.setAttribute("role", "group");
    this.rail.setAttribute("aria-label", t("Providers"));
    this.list = div("llm-model-menu-list");
    this.list.setAttribute("role", "group");
    this.list.setAttribute("aria-label", t("Models"));
    this.body.append(this.rail, this.list);
    this.stack.append(this.head, this.searchBox, this.body);
    this.bindEvents();
  }

  update(params: PickerParams) {
    this.params = params;
    const { content, menu, position } = params;
    const theme = menu
      .closest("[data-standalone-theme]")
      ?.getAttribute("data-standalone-theme");
    this.stack.toggleAttribute(
      "data-dark",
      theme === "dark" ||
        (theme !== "light" &&
          !!this.doc.defaultView?.matchMedia?.("(prefers-color-scheme: dark)")
            ?.matches),
    );
    const browse = !content.runtimeOnly;
    this.stack.classList.toggle("llm-model-searchable", browse);
    this.searchBox.hidden = this.rail.hidden = !browse;
    this.drawHead();
    this.placeHint();
    const rows = this.list.childElementCount;
    if (browse) this.drawRail();
    this.drawList();
    this.drawEffort();
    if (content.footer !== this.footer) {
      const focused = this.footer?.contains(this.doc.activeElement);
      this.footer?.remove();
      this.footer = content.footer;
      if (this.footer) this.stack.append(this.footer);
      if (focused)
        this.footer
          ?.querySelector<HTMLElement>("button")
          ?.focus({ preventScroll: true });
    }
    position();
    // The runtime's list arrived late: keep its checked model in sight.
    if (!browse && this.list.childElementCount !== rows) this.showChecked();
  }

  /** One click picks and the picker stays. The second click of a double-click,
   * on a model or on the effort bar, only leaves the page. */
  private confirm() {
    getZoteroPrefs()?.set?.(prefKey(DOUBLE_CLICK_USED_PREF), true, true);
    this.hint?.remove();
    this.hint = undefined;
    this.params.escape();
  }

  /** After a first pick that left the picker open, says how to close it. */
  private showHint() {
    if (
      this.hint ||
      (this.page !== "main" && this.page !== "inline") ||
      getZoteroPrefs()?.get?.(prefKey(DOUBLE_CLICK_USED_PREF), true) === true
    )
      return;
    this.hint = createElement(this.doc, "span", "llm-model-picker-hint", {
      textContent: t("Double-click to close"),
    });
    this.placeHint();
  }

  private placeHint() {
    const row = this.searchBox.hidden
      ? this.head.querySelector(".llm-model-picker-own")
      : this.searchBox;
    if (this.hint && row && this.hint.parentElement !== row)
      row.append(this.hint);
  }

  private showChecked() {
    this.list
      .querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }

  focusFirst(always: boolean) {
    const active = this.doc.activeElement as HTMLElement | null;
    if (
      !always &&
      this.params.preserveEditorFocus &&
      !active?.matches('[aria-haspopup="dialog"]:focus-visible')
    )
      return;
    (this.searchBox.hidden
      ? this.list.querySelector<HTMLElement>(
          '[aria-pressed="true"]:enabled, button:enabled',
        )
      : this.search
    )?.focus({ preventScroll: true });
    if (this.searchBox.hidden) this.showChecked();
  }

  private button(className: string, title?: string): HTMLButtonElement {
    const button = createElement(this.doc, "button", className, {
      type: "button",
    });
    if (title) button.title = title;
    return button;
  }

  private drawHead() {
    const { back, note, runtimeOnly, providers } = this.params.content;
    const parts: HTMLElement[] = [];
    if (back) {
      const button = this.button("llm-model-menu-back", back.title);
      button.textContent = back.label;
      button.dataset.modelMenuBack = this.page;
      button.setAttribute("aria-label", back.title);
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        back.go();
      });
      parts.push(button);
    }
    const own = runtimeOnly && providers[0]?.runtime;
    if (own) {
      const title = createElement(this.doc, "div", "llm-model-picker-own");
      title.append(
        this.icon(providerIconClass(own)),
        createElement(this.doc, "span", "llm-model-picker-own-name", {
          textContent: t("%s models").replace("%s", providers[0].label),
        }),
      );
      parts.push(title);
    }
    if (note) {
      const explain = createElement(this.doc, "div", "llm-model-menu-explain", {
        textContent: note,
      });
      parts.push(explain);
    }
    // Its texts are fixed while a page is open. Keep the focused button.
    if (this.head.childElementCount !== parts.length)
      this.head.replaceChildren(...parts);
  }

  private icon(className: string): HTMLElement {
    const mark = createElement(
      this.doc,
      "span",
      `llm-model-provider-icon ${className}`,
    );
    mark.setAttribute("aria-hidden", "true");
    return mark;
  }

  private icons = new Map<string, string>();
  private providerMark(provider: PickerProvider): HTMLElement {
    if (provider.runtime) return this.icon(providerIconClass(provider.runtime));
    if (!this.icons.has(provider.id)) {
      this.icons = new Map(
        getModelProviderGroups().map((group) => [
          group.id,
          providerIconClass(describeAuthFamily(group).iconModifier),
        ]),
      );
    }
    return this.icon(
      this.icons.get(provider.id) || providerIconClass("provider"),
    );
  }

  private show(provider: string) {
    this.provider = provider;
    this.maker = null;
    this.search.value = "";
    this.drawRail();
    this.drawList();
    this.params.position();
  }

  private drawRail() {
    const { providers, addProvider } = this.params.content;
    const offered = providers.filter((provider) => provider.models.length);
    if (!offered.some((provider) => provider.id === this.provider))
      this.provider = ALL_PROVIDERS;
    const railKey = JSON.stringify(offered.map(({ id, label }) => [id, label]));
    if (railKey !== this.railKey) {
      this.railKey = railKey;
      const add = (id: string, title: string, mark: Element) => {
        const button = this.button("llm-model-picker-provider", title);
        button.dataset.pickerProvider = id;
        button.setAttribute("aria-label", title);
        button.append(mark);
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          this.show(id);
        });
        return button;
      };
      const buttons = [
        add(
          ALL_PROVIDERS,
          t("All providers"),
          createGlyph(this.doc, LIST_GLYPH),
        ),
        ...offered.map((provider) => {
          const button = add(
            provider.id,
            provider.label,
            this.providerMark(provider),
          );
          // A runtime's own models stay first on its Subagent page.
          if (!provider.runtime) this.sortable(button);
          return button;
        }),
      ];
      if (addProvider) {
        const plus = this.button(
          "llm-model-picker-provider llm-model-picker-add",
          t("Add a provider"),
        );
        plus.setAttribute("aria-label", plus.title);
        plus.append(createGlyph(this.doc, ADD_GLYPH));
        plus.addEventListener("click", (event) => {
          event.stopPropagation();
          this.params.content.addProvider?.();
        });
        buttons.push(plus);
      }
      this.rail.replaceChildren(...buttons);
    }
    for (const button of Array.from(
      this.rail.querySelectorAll<HTMLElement>("[data-picker-provider]"),
    ) as HTMLElement[])
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.pickerProvider === this.provider),
      );
  }

  /** Drag a provider's icon, or press Alt and an arrow, to move it among the
   * others. The order is the one Settings lists the providers in. */
  private sortable(button: HTMLButtonElement) {
    const win = this.doc.defaultView!;
    button.dataset.pickerMovable = "";
    const peers = () =>
      Array.from(
        this.rail.querySelectorAll<HTMLElement>("[data-picker-movable]"),
      ) as HTMLElement[];
    const drop = (order: HTMLElement[]) => {
      const id = button.dataset.pickerProvider!;
      const next = order[order.indexOf(button) + 1];
      moveModelProviderGroup(id, next?.dataset.pickerProvider ?? null);
      // Shown at once; the refreshed providers then draw the same order.
      const others = order.filter((peer) => peer !== button);
      const anchor = next ?? others[others.length - 1]?.nextSibling ?? null;
      this.rail.insertBefore(button, anchor);
    };
    button.addEventListener("keydown", (event) => {
      const step =
        event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
      if (!event.altKey || !step) return;
      event.preventDefault();
      event.stopPropagation();
      const order = peers();
      const from = order.indexOf(button);
      const to = from + step;
      if (to < 0 || to >= order.length) return;
      order.splice(to, 0, ...order.splice(from, 1));
      const id = button.dataset.pickerProvider!;
      drop(order);
      this.rail
        .querySelector<HTMLElement>(
          `[data-picker-provider="${win.CSS.escape(id)}"]`,
        )
        ?.focus({ preventScroll: true });
    });
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      const { pointerId, clientY } = event;
      const order = peers();
      const from = order.indexOf(button);
      if (order.length < 2) return;
      const tops = order.map((peer) => peer.getBoundingClientRect().top);
      const step = tops[1] - tops[0];
      let to = from;
      let dragging = false;
      const move = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        const dy = Math.min(
          tops[tops.length - 1] - tops[from],
          Math.max(tops[0] - tops[from], e.clientY - clientY),
        );
        if (!dragging) {
          if (Math.abs(e.clientY - clientY) < DRAG_SLOP) return;
          dragging = true;
          try {
            button.setPointerCapture(pointerId);
          } catch {
            // A synthetic pointer cannot be captured; the listeners still work.
          }
          this.rail.classList.add("llm-model-picker-sorting");
          button.classList.add("llm-model-picker-moving");
        }
        to = from + Math.round(dy / step);
        button.style.transform = `translateY(${dy}px)`;
        order.forEach((peer, index) => {
          if (peer === button) return;
          const shift =
            index > from && index <= to
              ? -step
              : index < from && index >= to
                ? step
                : 0;
          peer.style.transform = shift ? `translateY(${shift}px)` : "";
        });
      };
      const finish = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        button.removeEventListener("pointermove", move);
        button.removeEventListener("pointerup", finish);
        button.removeEventListener("pointercancel", finish);
        if (!dragging) return;
        this.rail.classList.remove("llm-model-picker-sorting");
        button.classList.remove("llm-model-picker-moving");
        for (const peer of order) peer.style.transform = "";
        // The click that ends a drag must not open the provider.
        const swallow = (click: Event) => {
          click.preventDefault();
          click.stopPropagation();
        };
        button.addEventListener("click", swallow, {
          capture: true,
          once: true,
        });
        win.setTimeout(
          () => button.removeEventListener("click", swallow, true),
          0,
        );
        if (e.type !== "pointerup" || to === from) return;
        order.splice(to, 0, ...order.splice(from, 1));
        drop(order);
      };
      button.addEventListener("pointermove", move);
      button.addEventListener("pointerup", finish);
      button.addEventListener("pointercancel", finish);
    });
  }

  private row(
    model: PickerModel,
    options: {
      provider?: PickerProvider;
      /** Several makers in one list: say who made the unrecognized ones. */
      mixed?: boolean;
      icon?: "provider" | "maker";
      /** Also name the provider, where rows of several mix. */
      tag?: boolean;
    } = {},
  ): HTMLElement {
    const { provider, mixed, icon, tag } = options;
    const row = this.button(
      "llm-model-option llm-model-picker-row",
      model.title || model.name,
    );
    row.disabled = Boolean(model.disabled);
    row.dataset.pickerRow = model.id;
    Object.assign(row.dataset, model.data);
    row.classList.toggle(MENU_OPTION_SELECTED_CLASS, model.selected);
    row.setAttribute("aria-pressed", String(model.selected));
    if (provider && icon)
      row.append(
        icon === "maker"
          ? createMakerMark(
              this.doc,
              resolveModelMaker(model.model, provider.runtime),
            )
          : this.providerMark(provider),
      );
    const resold = mixed ? describeResoldModel(model.model, model.name) : null;
    const name = createElement(this.doc, "span", "llm-model-picker-name", {
      textContent: resold?.name || model.name,
    });
    const details = [
      // A site named "DeepSeek" beside other providers' rows says it is WebChat.
      (tag && mixed) || (icon && provider?.webChat) ? provider?.label : "",
      ...(resold?.details || []),
    ].filter(Boolean);
    if (details.length)
      name.append(
        createElement(this.doc, "small", "llm-model-picker-detail", {
          textContent: details.join(" · "),
        }),
      );
    row.append(name);
    if (model.disabled)
      row.append(
        createElement(this.doc, "span", "llm-model-picker-count", {
          textContent: t("Unavailable"),
        }),
      );
    row.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!row.disabled) model.pick();
    });
    return row;
  }

  private heading(text: string, count?: number): HTMLElement {
    const heading = createElement(this.doc, "div", "llm-model-menu-section");
    heading.append(createElement(this.doc, "span", "", { textContent: text }));
    if (count !== undefined)
      heading.append(
        createElement(this.doc, "span", "", { textContent: String(count) }),
      );
    return heading;
  }

  /** One line for many models: it opens them in place, or their provider. */
  private fold(params: {
    key: string;
    mark: HTMLElement;
    label: string;
    count: number;
    open?: boolean;
    toggle: () => void;
  }): HTMLElement {
    const { key, mark, label, count, open, toggle } = params;
    const fold = this.button("llm-model-picker-row llm-model-picker-fold");
    fold.dataset.pickerRow = key;
    if (open !== undefined) fold.setAttribute("aria-expanded", String(open));
    fold.append(
      mark,
      createElement(this.doc, "span", "llm-model-picker-name", {
        textContent: label,
      }),
      createElement(this.doc, "span", "llm-model-picker-count", {
        textContent: String(count),
      }),
    );
    fold.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggle();
    });
    return fold;
  }

  private listItems(): Array<HTMLElement | (() => HTMLElement)> {
    const { content } = this.params;
    const providers = content.providers.filter(
      (provider) => provider.models.length,
    );
    // WebChat's few sites are the choice itself, not models of several makers.
    const isMixed = (provider: PickerProvider) =>
      !provider.runtime &&
      !provider.webChat &&
      groupByMaker(provider.models, (model) => model.model) !== null;
    const mixed = new Set(providers.filter(isMixed));
    // Antigravity serves several makers under one roof.
    const ownIcon = (provider: PickerProvider) =>
      provider.runtime === "antigravity" ? "maker" : undefined;

    const search = this.search.value.trim();
    if (!content.runtimeOnly && search) {
      const found = providers.flatMap((provider) =>
        provider.models
          .filter((model) =>
            matchesModelSearch(
              `${provider.label} ${model.name} ${model.model}`,
              search,
            ),
          )
          .map((model) => ({ provider, model })),
      );
      if (!found.length) return [this.noMatches()];
      return [
        this.heading(t("Results"), found.length),
        ...found.map(
          ({ provider, model }) =>
            () =>
              this.row(model, {
                provider,
                mixed: mixed.has(provider),
                icon: mixed.has(provider)
                  ? "maker"
                  : ownIcon(provider) || "provider",
                tag: true,
              }),
        ),
      ];
    }

    if (content.runtimeOnly) {
      return providers.flatMap((provider) =>
        provider.models.map(
          (model) => () =>
            this.row(model, { provider, icon: ownIcon(provider) }),
        ),
      );
    }

    const chosen = providers.find((provider) => provider.id === this.provider);
    if (chosen) {
      const heading = this.heading(chosen.label, chosen.models.length);
      if (!mixed.has(chosen))
        return [
          heading,
          ...chosen.models.map(
            (model) => () =>
              this.row(model, { provider: chosen, icon: ownIcon(chosen) }),
          ),
        ];
      const groups = groupByMaker(chosen.models, (model) => model.model)!;
      return [
        heading,
        ...groups.flatMap(({ maker, models }) => {
          const open = this.maker === maker;
          const fold = this.fold({
            key: `maker:${maker}`,
            mark: createMakerMark(this.doc, maker),
            label: maker === MODEL_MAKERS.other ? t("Other makers") : maker,
            count: models.length,
            open,
            toggle: () => {
              this.maker = open ? null : maker;
              this.drawList();
            },
          });
          if (!open) return [fold];
          return [
            fold,
            ...models.map((model) => () => {
              const row = this.row(model, { provider: chosen, mixed: true });
              row.classList.add("llm-model-picker-nested");
              return row;
            }),
          ];
        }),
      ];
    }

    const items: Array<HTMLElement | (() => HTMLElement)> = [];
    if (content.lead) items.push(this.row(content.lead));
    const addRow = (provider: PickerProvider, model: PickerModel) =>
      items.push(() =>
        this.row(model, {
          provider,
          mixed: mixed.has(provider),
          icon: mixed.has(provider) ? "maker" : ownIcon(provider) || "provider",
        }),
      );
    const recent = this.recent.flatMap((id) => {
      for (const provider of providers) {
        const model = provider.models.find((model) => model.id === id);
        if (model) return [{ provider, model }];
      }
      return [];
    });
    if (recent.length) {
      items.push(this.heading(t("Recent")));
      for (const { provider, model } of recent) addRow(provider, model);
    }
    const shown = new Set(recent.map(({ model }) => model));
    const own = providers.filter((provider) => provider.runtime);
    for (const provider of own) {
      items.push(this.heading(provider.label));
      for (const model of provider.models) addRow(provider, model);
    }
    const others = providers.filter((provider) => !provider.runtime);
    const more: typeof items = [];
    const start = items.length;
    for (const provider of others) {
      if (mixed.has(provider)) {
        more.push(
          this.fold({
            key: `provider:${provider.id}`,
            mark: this.providerMark(provider),
            label: provider.label,
            count: provider.models.length,
            toggle: () => this.show(provider.id),
          }),
        );
      } else {
        for (const model of provider.models)
          if (!shown.has(model)) addRow(provider, model);
      }
    }
    if (items.length > start || more.length) {
      const title = own.length
        ? t("Your providers")
        : recent.length
          ? t("More models")
          : t("All models");
      items.splice(start, 0, this.heading(title));
    }
    return [...items, ...more];
  }

  private noMatches(): HTMLElement {
    const empty = createElement(this.doc, "div", "llm-model-menu-empty", {
      textContent: t("No matching models"),
    });
    empty.setAttribute("role", "status");
    const clear = this.button("llm-model-picker-clear");
    clear.textContent = t("Clear");
    clear.addEventListener("click", (event) => {
      event.stopPropagation();
      this.setSearch("");
      this.search.focus();
    });
    empty.append(clear);
    return empty;
  }

  private setSearch(text: string) {
    this.search.value = text;
    this.drawList();
    this.params.position();
  }

  private drawList() {
    const { list, doc } = this;
    const focusedRow =
      list.contains(doc.activeElement) &&
      (doc.activeElement as HTMLElement).dataset.pickerRow;
    const listKey = `${this.provider}\u0001${this.search.value.trim()}`;
    const scrollTop = listKey === this.listKey ? list.scrollTop : 0;
    this.listKey = listKey;
    this.moreRows?.disconnect();
    const items = this.listItems();
    list.replaceChildren();
    if (!this.search.value.trim()) this.params.content.appendStatus?.(list);
    let next = 0;
    const addBatch = () => {
      const batch = items.slice(next, next + ROW_BATCH);
      next += batch.length;
      list.append(
        ...batch.map((item) => (typeof item === "function" ? item() : item)),
      );
    };
    addBatch();
    while (next < items.length && list.scrollHeight < scrollTop + 1200)
      addBatch();
    if (next < items.length) {
      const end = createElement(doc, "div", "llm-model-picker-more");
      this.moreRows = new doc.defaultView!.IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          addBatch();
          if (next < items.length) list.append(end);
          else {
            end.remove();
            this.moreRows?.disconnect();
          }
        },
        { root: list, rootMargin: "600px" },
      );
      list.append(end);
      this.moreRows.observe(end);
    }
    list.scrollTop = scrollTop;
    if (focusedRow)
      (
        Array.from(
          list.querySelectorAll<HTMLElement>("[data-picker-row]"),
        ) as HTMLElement[]
      )
        .find((row) => row.dataset.pickerRow === focusedRow)
        ?.focus({ preventScroll: true });
  }

  private drawEffort() {
    const { content, trigger, escape } = this.params;
    const { effort } = content;
    if (!effort) {
      this.slider?.element.remove();
      this.slider = undefined;
      return;
    }
    if (!this.slider) {
      this.slider = createEffortSlider(trigger);
      this.body.after(this.slider.element);
    }
    this.slider.update({
      control: effort.control,
      tone: makerTone(resolveModelMaker(effort.model, effort.runtime)),
      modelKey: effort.modelKey,
      onEnter: escape,
      onDoubleClick: () => this.confirm(),
      onChange: effort.onChange,
    });
  }

  private bindEvents() {
    const { stack, search } = this;
    search.addEventListener("input", () => {
      this.drawList();
      this.params.position();
    });
    // Arrow navigation and the pinned controls can move focus off the input.
    // Start filtering there too, without stealing Space or keyboard shortcuts.
    stack.addEventListener(
      "keydown",
      (event) => {
        if (
          this.searchBox.hidden ||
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
        this.setSearch(search.value + event.key);
      },
      true,
    );
    // A pick redraws the rows, so the second click meets a new button.
    stack.addEventListener(
      "click",
      (event) => {
        const row = (event.target as Element).closest<HTMLButtonElement>(
          ".llm-model-picker-row:enabled:not(.llm-model-picker-fold)",
        )?.dataset.pickerRow;
        const again =
          !!row &&
          this.lastClick?.row === row &&
          event.timeStamp - this.lastClick.at < DOUBLE_CLICK_MS;
        this.lastClick =
          row && !again ? { row, at: event.timeStamp } : undefined;
        if (again) {
          event.preventDefault();
          event.stopPropagation();
          this.confirm();
        } else if (row) this.showHint();
      },
      true,
    );
    // On macOS a mouse press on a native button can move focus out to the
    // Zotero item tree. Keep the search caret (or note selection) through
    // the click and subsequent redraw so Escape still reaches this picker.
    stack.addEventListener("mousedown", (event) => {
      if (event.button === 0 && (event.target as Element).closest("button"))
        event.preventDefault();
    });
    stack.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      const { key } = event;
      const target = event.target as HTMLElement;
      const handled = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      if (key === "Escape") {
        handled();
        if (search.value) {
          this.setSearch("");
          search.focus();
        } else this.params.escape();
        return;
      }
      if (target === search && key === "Enter") {
        handled();
        this.list
          .querySelector<HTMLElement>(".llm-model-picker-row:enabled")
          ?.click();
        return;
      }
      if (
        key !== "ArrowUp" &&
        key !== "ArrowDown" &&
        (target === search || (key !== "Home" && key !== "End"))
      )
        return;
      handled();
      // The arrows walk the column the focus is in; Tab changes column.
      const inRail = this.rail.contains(target);
      const choices = (
        Array.from(
          stack.querySelectorAll<HTMLElement>(
            "button:enabled:not([role=slider]), input[type=range]:enabled",
          ),
        ) as HTMLElement[]
      ).filter(
        (choice) =>
          !choice.closest("[hidden]") && this.rail.contains(choice) === inRail,
      );
      const count = choices.length;
      if (!count) return;
      const index = choices.indexOf(target);
      const step = key === "ArrowDown" ? 1 : -1;
      const inList = choices.findIndex((choice) => this.list.contains(choice));
      const next =
        key === "Home"
          ? 0
          : key === "End"
            ? count - 1
            : index < 0
              ? step > 0
                ? Math.max(0, inList)
                : count - 1
              : (index + step + count) % count;
      choices[next]?.focus();
    });
  }
}
