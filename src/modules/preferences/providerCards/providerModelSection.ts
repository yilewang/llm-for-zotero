import {
  canListProviderModels,
  catalogModelEntryId,
  createCodexDirectModelRow,
  createProviderModelEntry,
  groupByMaker,
  isModelShown,
  listProviderModels,
  setMakerShown,
  setModelShown,
  type CodexDirectProviderGroup,
  type ModelProviderModel,
  type ProviderModelListing,
  type StandardModelProviderGroup,
} from "../../../utils/modelProviders";
import {
  describeResoldModel,
  matchesModelSearch,
  shortModelName,
} from "../../modelDisplayName";
import { MODEL_MAKERS } from "../../../modelCapabilities";
import { createElement } from "../../../utils/domHelpers";
import { t } from "../../../utils/i18n";
import {
  createModelAdvancedPanel,
  type ModelAdvancedPanel,
} from "./modelAdvancedPanel";
import { createMakerMark } from "./providerRowHeader";

export type ListedProviderGroup =
  | StandardModelProviderGroup
  | CodexDirectProviderGroup;

export type SaveProviders = (options?: { typing?: boolean }) => void;

/** From this many models on, a flat list gets a search field as well. */
const SEARCH_FROM = 10;

const listingId = (group: ListedProviderGroup, listing: ProviderModelListing) =>
  listing.row?.id || catalogModelEntryId(group.id, listing.id);

/** A switch with its accessible name. */
export function createSwitch(
  doc: Document,
  label: string,
  onChange: (on: boolean) => void,
): HTMLInputElement {
  const input = createElement(doc, "input", "llm-pref-switch", {
    type: "checkbox",
  });
  input.setAttribute("aria-label", label);
  input.addEventListener("change", () => onChange(input.checked));
  return input;
}

/**
 * The models of one provider: which of them the picker shows, and what is
 * tuned for each. A provider that sells several makers' models has them in
 * one group per maker, each with a switch of its own.
 */
export class ProviderModelSection {
  readonly element: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly list: HTMLElement;
  private readonly refreshButton: HTMLButtonElement;
  private readonly byHand: HTMLElement;
  /** Bring the switches and counts drawn now in line with the choices. */
  private syncs: Array<() => void> = [];
  private drawn = "";
  private maker: string | null = null;
  private advanced: { id: string; panel: ModelAdvancedPanel } | null = null;

  constructor(
    private readonly params: {
      doc: Document;
      group: ListedProviderGroup;
      save: SaveProviders;
      refresh: () => void;
    },
  ) {
    const { doc, group, refresh } = params;
    this.element = createElement(doc, "div", "llm-pref-section");
    const head = createElement(doc, "div", "llm-pref-section-head");
    this.refreshButton = createElement(doc, "button", "llm-pref-button", {
      type: "button",
      title: t("Refresh models"),
    });
    this.refreshButton.addEventListener("click", refresh);
    head.append(
      createElement(doc, "span", "llm-pref-section-title", {
        textContent: t("Models"),
      }),
      this.refreshButton,
    );
    this.search = createElement(doc, "input", "llm-pref-input", {
      type: "search",
      spellcheck: false,
    });
    this.search.setAttribute("aria-label", t("Search models"));
    this.search.addEventListener("input", () => this.draw());
    this.list = createElement(doc, "div", "llm-pref-models");
    this.list.setAttribute("role", "group");
    this.list.setAttribute("aria-label", t("Models"));
    this.byHand = createElement(doc, "div", "llm-pref-line");
    this.offerByHand();
    this.element.append(head, this.search, this.list, this.byHand);
    this.refreshButton.hidden = !canListProviderModels(group);
  }

  /** Shows the provider's models as they are now. */
  update(loading: boolean): void {
    const { doc, group } = this.params;
    this.refreshButton.hidden = !canListProviderModels(group);
    this.refreshButton.disabled = loading;
    this.refreshButton.textContent = loading ? t("Refreshing…") : t("Refresh");
    // A repaint would eat the edit in progress in the panel.
    const panel = this.advanced?.panel;
    if (panel && !panel.element.contains(doc.activeElement)) panel.refresh();
    this.draw();
  }

  private saveAndSync(): void {
    this.params.save();
    for (const sync of this.syncs) sync();
  }

  private draw(): void {
    const { doc, group } = this.params;
    const models = listProviderModels(group);
    const makers = groupByMaker(models, (model) => model.id);
    const search = this.search.value.trim();
    const searchable = Boolean(makers) || models.length >= SEARCH_FROM;
    this.search.hidden = !searchable;
    this.search.placeholder = t("Search %n models").replace(
      "%n",
      String(models.length),
    );
    this.list.hidden = !models.length;

    const drawn = JSON.stringify([
      search,
      this.maker,
      this.advanced?.id,
      models.map((model) => [
        listingId(group, model),
        model.id,
        model.displayName,
      ]),
    ]);
    if (drawn === this.drawn) {
      for (const sync of this.syncs) sync();
      return;
    }
    this.drawn = drawn;

    const { scrollTop } = this.list;
    const active = doc.activeElement as HTMLElement | null;
    const focused =
      active && this.list.contains(active)
        ? active.closest<HTMLElement>("[data-focus-key]")?.dataset.focusKey
        : undefined;
    this.syncs = [];
    const found = (listed: ProviderModelListing[]) =>
      search && searchable
        ? listed.filter(({ id, displayName }) =>
            matchesModelSearch(`${displayName || ""} ${id}`, search),
          )
        : listed;
    const rows = makers
      ? makers.flatMap(({ maker, models }) => {
          const matches = found(models);
          if (!matches.length) return [];
          const open = Boolean(search) || this.maker === maker;
          return [
            this.makerRow(maker, matches, open),
            ...(open ? matches.map((model) => this.modelRow(model, true)) : []),
          ];
        })
      : found(models).map((model) => this.modelRow(model, false));
    this.list.replaceChildren(
      ...(rows.length
        ? rows
        : [
            createElement(doc, "div", "llm-pref-model-line", {
              textContent: t("No matching models"),
            }),
          ]),
    );
    this.list.scrollTop = scrollTop;
    if (focused) this.focus(focused);
    if (
      this.advanced &&
      !models.some((model) => listingId(group, model) === this.advanced!.id)
    )
      this.closeAdvanced();
  }

  /** Redrawn rows are new elements; the focus goes by what a row stands for. */
  private focus(key: string): void {
    for (const node of Array.from(
      this.list.querySelectorAll<HTMLElement>("[data-focus-key]"),
    ) as HTMLElement[])
      if (node.dataset.focusKey === key) node.focus({ preventScroll: true });
  }

  private makerRow(
    maker: string,
    models: ProviderModelListing[],
    open: boolean,
  ): HTMLElement {
    const { doc, group } = this.params;
    const label = maker === MODEL_MAKERS.other ? t("Other makers") : maker;
    const row = createElement(
      doc,
      "div",
      "llm-pref-model-line llm-pref-model-maker",
    );
    row.dataset.maker = maker;
    const toggle = createElement(doc, "button", "llm-pref-model-toggle", {
      type: "button",
    });
    toggle.dataset.focusKey = `maker:${maker}`;
    toggle.setAttribute("aria-expanded", String(open));
    const count = createElement(doc, "span", "llm-pref-model-id");
    toggle.append(
      createMakerMark(doc, maker),
      createElement(doc, "b", undefined, { textContent: label }),
      count,
      createElement(doc, "span", "llm-pref-row-chevron", { textContent: "›" }),
    );
    toggle.addEventListener("click", () => {
      this.maker = this.maker === maker ? null : maker;
      this.draw();
    });
    const shownCount = () =>
      models.filter(({ id }) => isModelShown(group, id)).length;
    const control = createSwitch(
      doc,
      t("Show %s models").replace("%s", label),
      (on) => {
        // A search narrows the switch to the models it found.
        if (this.search.value.trim())
          for (const { id } of models) setModelShown(group, id, on);
        else setMakerShown(group, maker, on);
        this.saveAndSync();
      },
    );
    control.dataset.focusKey = `maker-switch:${maker}`;
    const sync = () => {
      const shown = shownCount();
      count.textContent = t("%n of %m")
        .replace("%n", String(shown))
        .replace("%m", String(models.length));
      control.checked = shown > 0;
    };
    this.syncs.push(sync);
    sync();
    row.append(toggle, control);
    return row;
  }

  private modelRow(listing: ProviderModelListing, resold: boolean) {
    const { doc, group } = this.params;
    const id = listingId(group, listing);
    const short = shortModelName({
      model: listing.id,
      displayModelLabel: listing.displayName,
    });
    const described = resold
      ? describeResoldModel(listing.id, short)
      : { name: short, details: short === listing.id ? [] : [listing.id] };
    const name =
      listing.copy > 1 ? `${described.name} #${listing.copy}` : described.name;
    const row = createElement(doc, "div", "llm-pref-model-line", {
      title: listing.id,
    });
    row.dataset.model = listing.id;
    row.classList.toggle("llm-pref-model-nested", resold);

    const gear = createElement(doc, "button", "llm-pref-icon-button", {
      type: "button",
      title: t("Advanced: temperature, output limit, input cap, protocol"),
    });
    gear.classList.add("llm-pref-icon-button--settings");
    gear.dataset.focusKey = `gear:${id}`;
    gear.setAttribute(
      "aria-label",
      t("Advanced options for %s").replace("%s", name),
    );
    gear.setAttribute("aria-expanded", String(this.advanced?.id === id));
    gear.addEventListener("click", () => {
      if (this.advanced?.id === id) this.closeAdvanced();
      else this.openAdvanced(listing, id, name);
      this.draw();
    });

    const control = createSwitch(
      doc,
      t("Show %s").replace("%s", name),
      (on) => {
        setModelShown(group, listing.id, on);
        this.saveAndSync();
      },
    );
    control.dataset.focusKey = `switch:${id}`;
    const sync = () => {
      control.checked = isModelShown(group, listing.id);
      row.dataset.shown = String(control.checked);
    };
    this.syncs.push(sync);
    sync();
    row.append(
      createElement(doc, "span", "llm-pref-model-name", { textContent: name }),
      createElement(doc, "span", "llm-pref-model-id", {
        textContent: described.details.join(" · "),
      }),
      gear,
      control,
    );
    return row;
  }

  private openAdvanced(
    listing: ProviderModelListing,
    id: string,
    title: string,
  ): void {
    const { doc, group, save } = this.params;
    this.advanced?.panel.element.remove();
    const { row } = listing;
    // The provider's own list keeps the rest: removing those does nothing.
    const listed = listProviderModels({ ...group, models: [] } as typeof group);
    const removable =
      row &&
      (listing.copy > 1 ||
        !listed.some(
          (model) => model.id.toLowerCase() === listing.id.toLowerCase(),
        ));
    const panel = createModelAdvancedPanel({
      doc,
      group,
      listing,
      entryId: id,
      title,
      save: (saved, options) => {
        const rows = group.models as ModelProviderModel[];
        if (!rows.includes(saved)) rows.push(saved);
        save(options);
      },
      ...(removable
        ? {
            remove: () => {
              group.models = (group.models as (typeof row)[]).filter(
                (entry) => entry !== row,
              ) as typeof group.models;
              save();
              this.closeAdvanced();
              this.draw();
            },
          }
        : {}),
      close: () => {
        this.closeAdvanced();
        this.draw();
        this.focus(`gear:${id}`);
      },
    });
    this.advanced = { id, panel };
    this.list.after(panel.element);
  }

  private closeAdvanced(): void {
    this.advanced?.panel.element.remove();
    this.advanced = null;
  }

  private offerByHand(): void {
    const { doc } = this.params;
    const open = createElement(doc, "button", "llm-pref-text-button", {
      type: "button",
      textContent: t("Add a model ID by hand"),
    });
    open.addEventListener("click", () => {
      const input = createElement(doc, "input", "llm-pref-input", {
        type: "text",
        placeholder: t("Model ID, then Enter"),
        spellcheck: false,
      });
      input.setAttribute("aria-label", t("Model ID"));
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Enter") this.addByHand(input.value.trim());
        input.value = "";
        this.offerByHand();
        this.byHand.querySelector("button")?.focus();
      });
      // Leaving the field keeps what was typed, like every other field here.
      input.addEventListener("change", () =>
        this.addByHand(input.value.trim()),
      );
      input.addEventListener("blur", () => {
        if (input.isConnected) this.offerByHand();
      });
      this.byHand.replaceChildren(input);
      input.focus();
    });
    this.byHand.replaceChildren(open);
  }

  private addByHand(model: string): void {
    const { group, save } = this.params;
    if (!model) return;
    const known = listProviderModels(group).some(
      ({ id }) => id.toLowerCase() === model.toLowerCase(),
    );
    if (!known) {
      if (group.authMode === "codex_auth")
        group.models.push(createCodexDirectModelRow(model));
      else group.models.push(createProviderModelEntry(model));
    }
    setModelShown(group, model, true);
    save();
    // Open the group the model went to, so that adding it is seen.
    this.search.value = "";
    this.maker =
      groupByMaker(listProviderModels(group), ({ id }) => id)?.find(
        ({ models }) =>
          models.some(({ id }) => id.toLowerCase() === model.toLowerCase()),
      )?.maker || null;
    this.draw();
    (
      Array.from(
        this.list.querySelectorAll<HTMLElement>("[data-model]"),
      ) as HTMLElement[]
    )
      .find((row) => row.dataset.model!.toLowerCase() === model.toLowerCase())
      ?.scrollIntoView({ block: "nearest" });
  }
}
