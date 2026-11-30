import { createElement } from "../../../utils/domHelpers";
import { t } from "../../../utils/i18n";
import type { ReferenceSelectorMode, ReferenceSelectorSection } from "./model";

/** Every foldable section is a panel: Open tabs, Folders, Items, Tags. */
export type ReferenceSelectorPanelKey = ReferenceSelectorSection;

export const REFERENCE_SELECTOR_VIEWPORT_MARGIN = 12;
export const REFERENCE_SELECTOR_ANCHOR_GAP = 8;
export const REFERENCE_SELECTOR_MIN_USEFUL_HEIGHT = 120;
export const REFERENCE_SELECTOR_MAX_HEIGHT = 720;
export const REFERENCE_SELECTOR_VIEWPORT_FRACTION = 0.82;

// Open tabs is sized from its rows, so its default and minimum are computed.
type ReferenceSelectorFixedPanelKey = Exclude<
  ReferenceSelectorPanelKey,
  "openTabs"
>;
const REFERENCE_SELECTOR_PANEL_DEFAULT_HEIGHT: Record<
  ReferenceSelectorFixedPanelKey,
  number
> = {
  folders: 190,
  tags: 180,
  references: 360,
};
const REFERENCE_SELECTOR_PANEL_MIN_HEIGHT: Record<
  ReferenceSelectorFixedPanelKey,
  number
> = {
  folders: 165,
  tags: 150,
  references: 150,
};
const REFERENCE_SELECTOR_PANEL_MAX_HEIGHT: Record<
  ReferenceSelectorPanelKey,
  number
> = {
  openTabs: 420,
  folders: 420,
  tags: 300,
  references: 520,
};
// Top to bottom; a panel's resize edge trades height with the one above it.
const REFERENCE_SELECTOR_PANEL_KEYS: ReferenceSelectorPanelKey[] = [
  "openTabs",
  "folders",
  "references",
  "tags",
];
const REFERENCE_SELECTOR_AUTO_COLLAPSE_ORDER: ReferenceSelectorPanelKey[] = [
  "references",
  "folders",
  "openTabs",
  "tags",
];
export const REFERENCE_SELECTOR_PANEL_COLLAPSED_HEIGHT = 28;
const REFERENCE_SELECTOR_LIST_VERTICAL_PADDING = 12;
// An unfolded panel starts with its 9px resize edge.
const REFERENCE_SELECTOR_PANEL_SEPARATOR_HEIGHT = 9;
// Open tabs starts sized to its rows, inside 6px of bottom padding; past four
// rows it scrolls, and it can be dragged taller like the other panels. A
// row's height (with its 2px gap) depends on the font size, so it is
// measured once drawn; this is only the first estimate.
const REFERENCE_SELECTOR_OPEN_TAB_ROW_ESTIMATE = 44;
const REFERENCE_SELECTOR_OPEN_TAB_ROW_GAP = 2;
const REFERENCE_SELECTOR_OPEN_TABS_PADDING = 6;
const REFERENCE_SELECTOR_OPEN_TABS_MAX_VISIBLE_ROWS = 4;
const REFERENCE_SELECTOR_PANEL_CLASS: Record<
  ReferenceSelectorPanelKey,
  string
> = {
  openTabs: "llm-paper-picker-open-tabs-panel",
  folders: "llm-paper-picker-folder-panel",
  references: "llm-paper-picker-main",
  tags: "llm-paper-picker-tag-panel",
};

type ReferenceSelectorPanelLayoutDeps = {
  paperPicker: HTMLDivElement | null;
  paperPickerList: HTMLDivElement | null;
  getMode: () => ReferenceSelectorMode;
  /** Open tabs' row count; with none, the section is not drawn. */
  getOpenTabCount: () => number;
  /** The folded sections; the picker's state model owns them. */
  getCollapsedSections: () => ReadonlySet<ReferenceSelectorSection>;
  setCollapsedSections: (sections: Iterable<ReferenceSelectorSection>) => void;
  render: () => void;
};

export type ReferenceSelectorPanelLayout = {
  reset: () => void;
  isCollapsed: (key: ReferenceSelectorPanelKey) => boolean;
  toggleCollapsed: (key: ReferenceSelectorPanelKey) => void;
  capturePanelHeights: () => void;
  captureRenderedPanelHeights: () => Map<ReferenceSelectorPanelKey, number>;
  fitPanelsToAvailableHeight: (
    preferredOpenPanel?: ReferenceSelectorPanelKey,
  ) => void;
  applyPanelHeight: (
    panel: HTMLElement,
    key: ReferenceSelectorPanelKey,
  ) => void;
  createPanelSeparator: (
    ownerDoc: Document,
    key: ReferenceSelectorPanelKey,
    panel: HTMLElement,
  ) => HTMLElement;
  createPanelToggle: (
    ownerDoc: Document,
    key: ReferenceSelectorPanelKey,
  ) => HTMLButtonElement;
  attachPanelHeaderToggle: (
    header: HTMLElement,
    key: ReferenceSelectorPanelKey,
  ) => void;
  animatePanelHeights: (
    shell: HTMLElement,
    previousHeights: Map<ReferenceSelectorPanelKey, number>,
  ) => void;
  /**
   * A drag handle on the picker's top edge, for when the top section is
   * folded: it resizes the first unfolded panel, so the picker's top edge
   * can always be dragged. Null when the top section has its own edge.
   */
  createTopEdgeHandle: (ownerDoc: Document) => HTMLElement | null;
  /**
   * Measures the drawn open-tab rows. Returns true when the row height
   * differs from the one the section was sized with, so the picker redraws.
   */
  measureOpenTabRows: (section: HTMLElement) => boolean;
};

export function createReferenceSelectorPanelLayout(
  deps: ReferenceSelectorPanelLayoutDeps,
): ReferenceSelectorPanelLayout {
  let panelHeights = new Map<ReferenceSelectorPanelKey, number>();
  let openTabRowHeight = REFERENCE_SELECTOR_OPEN_TAB_ROW_ESTIMATE;

  const reset = (): void => {
    panelHeights = new Map<ReferenceSelectorPanelKey, number>();
  };

  /** Open tabs is drawn only with rows; the others only while browsing. */
  const isPanelPresent = (key: ReferenceSelectorPanelKey): boolean =>
    key === "openTabs"
      ? deps.getOpenTabCount() > 0
      : deps.getMode() === "browse";

  const getOpenTabsHeightForRows = (rows: number): number =>
    REFERENCE_SELECTOR_PANEL_SEPARATOR_HEIGHT +
    REFERENCE_SELECTOR_PANEL_COLLAPSED_HEIGHT +
    REFERENCE_SELECTOR_OPEN_TABS_PADDING +
    rows * openTabRowHeight;

  const getPanelDefaultHeight = (key: ReferenceSelectorPanelKey): number =>
    key === "openTabs"
      ? getOpenTabsHeightForRows(
          Math.min(
            deps.getOpenTabCount(),
            REFERENCE_SELECTOR_OPEN_TABS_MAX_VISIBLE_ROWS,
          ),
        )
      : REFERENCE_SELECTOR_PANEL_DEFAULT_HEIGHT[key];

  const getPanelMinHeight = (key: ReferenceSelectorPanelKey): number =>
    key === "openTabs"
      ? getOpenTabsHeightForRows(1)
      : REFERENCE_SELECTOR_PANEL_MIN_HEIGHT[key];

  const measureOpenTabRows = (section: HTMLElement): boolean => {
    const row = section.querySelector(
      ".llm-paper-picker-open-tab-row",
    ) as HTMLElement | null;
    if (!row || typeof row.getBoundingClientRect !== "function") return false;
    const height =
      row.getBoundingClientRect().height + REFERENCE_SELECTOR_OPEN_TAB_ROW_GAP;
    if (
      !Number.isFinite(height) ||
      height <= REFERENCE_SELECTOR_OPEN_TAB_ROW_GAP
    )
      return false;
    const measured = Math.ceil(height);
    if (measured === openTabRowHeight) return false;
    openTabRowHeight = measured;
    return true;
  };

  const getPanelStackBudget = (): number => {
    const rawMaxHeight =
      deps.paperPicker?.style.getPropertyValue(
        "--llm-paper-picker-max-height",
      ) || "";
    const maxHeight = Number.parseFloat(rawMaxHeight);
    const safeMaxHeight =
      Number.isFinite(maxHeight) && maxHeight > 0
        ? maxHeight
        : REFERENCE_SELECTOR_MAX_HEIGHT;
    return Math.max(
      0,
      safeMaxHeight - REFERENCE_SELECTOR_LIST_VERTICAL_PADDING,
    );
  };

  const getPanelBudgetHeight = (
    key: ReferenceSelectorPanelKey,
    panels: ReadonlySet<ReferenceSelectorSection> = deps.getCollapsedSections(),
  ): number => {
    if (!isPanelPresent(key)) return 0;
    if (panels.has(key)) return REFERENCE_SELECTOR_PANEL_COLLAPSED_HEIGHT;
    const height = panelHeights.get(key) ?? getPanelDefaultHeight(key);
    return Math.max(
      getPanelMinHeight(key),
      Math.min(REFERENCE_SELECTOR_PANEL_MAX_HEIGHT[key], Math.floor(height)),
    );
  };

  const clampPanelStoredHeight = (
    key: ReferenceSelectorPanelKey,
    height: number,
  ): number =>
    Math.max(
      getPanelMinHeight(key),
      Math.min(REFERENCE_SELECTOR_PANEL_MAX_HEIGHT[key], Math.floor(height)),
    );

  const getPanelAvailableMaxHeight = (
    key: ReferenceSelectorPanelKey,
  ): number => {
    const reservedHeight = REFERENCE_SELECTOR_PANEL_KEYS.filter(
      (panelKey) => panelKey !== key,
    ).reduce((total, panelKey) => total + getPanelBudgetHeight(panelKey), 0);
    const availableHeight = getPanelStackBudget() - reservedHeight;
    return Math.max(
      getPanelMinHeight(key),
      Math.min(REFERENCE_SELECTOR_PANEL_MAX_HEIGHT[key], availableHeight),
    );
  };

  const clampPanelHeight = (
    key: ReferenceSelectorPanelKey,
    height: number,
  ): number =>
    Math.max(
      getPanelMinHeight(key),
      Math.min(getPanelAvailableMaxHeight(key), Math.floor(height)),
    );

  const getPreviousPanelKey = (
    key: ReferenceSelectorPanelKey,
  ): ReferenceSelectorPanelKey | null => {
    const index = REFERENCE_SELECTOR_PANEL_KEYS.indexOf(key);
    for (let previous = index - 1; previous >= 0; previous -= 1) {
      const previousKey = REFERENCE_SELECTOR_PANEL_KEYS[previous];
      if (isPanelPresent(previousKey)) return previousKey;
    }
    return null;
  };

  const getMinimumPanelStackHeight = (
    panels: ReadonlySet<ReferenceSelectorSection>,
  ): number =>
    REFERENCE_SELECTOR_PANEL_KEYS.reduce(
      (total, key) =>
        total +
        (!isPanelPresent(key)
          ? 0
          : panels.has(key)
            ? REFERENCE_SELECTOR_PANEL_COLLAPSED_HEIGHT
            : getPanelMinHeight(key)),
      0,
    );

  const collapsePanelsToFit = (
    panels: ReadonlySet<ReferenceSelectorSection>,
    preferredOpenPanel?: ReferenceSelectorPanelKey,
  ): ReadonlySet<ReferenceSelectorSection> => {
    const budget = getPanelStackBudget();
    if (getMinimumPanelStackHeight(panels) <= budget) return panels;

    const next = new Set(panels);
    const collapseOrder = REFERENCE_SELECTOR_AUTO_COLLAPSE_ORDER.filter(
      (key) => key !== preferredOpenPanel,
    );
    if (preferredOpenPanel) collapseOrder.push(preferredOpenPanel);

    for (const key of collapseOrder) {
      if (next.has(key)) continue;
      next.add(key);
      if (getMinimumPanelStackHeight(next) <= budget) break;
    }
    return next;
  };

  const fitPanelsToAvailableHeight = (
    preferredOpenPanel?: ReferenceSelectorPanelKey,
  ): void => {
    const current = deps.getCollapsedSections();
    const next = collapsePanelsToFit(current, preferredOpenPanel);
    if (next !== current) deps.setCollapsedSections(next);
  };

  const getRenderedPanels = (): Array<
    [ReferenceSelectorPanelKey, HTMLElement | undefined]
  > => {
    if (!deps.paperPickerList) return [];
    const shell = deps.paperPickerList.children[0] as HTMLElement | undefined;
    if (!shell) return [];
    // While searching, only Open tabs is a panel; the result list is not.
    return REFERENCE_SELECTOR_PANEL_KEYS.filter(
      (key) => deps.getMode() === "browse" || key === "openTabs",
    ).map((key) => [key, findShellPanel(shell, key)]);
  };

  const getRenderedPanel = (
    key: ReferenceSelectorPanelKey,
  ): HTMLElement | undefined => {
    for (const [panelKey, panel] of getRenderedPanels()) {
      if (panelKey === key) return panel;
    }
    return undefined;
  };

  const capturePanelHeights = (): void => {
    for (const [key, panel] of getRenderedPanels()) {
      if (!panel) continue;
      // Open tabs follows its row count until dragged; a drag stores its
      // height directly (see beginPanelResize).
      if (key === "openTabs") continue;
      if (panel.classList.contains("llm-paper-picker-panel-collapsed"))
        continue;
      const rect =
        typeof panel.getBoundingClientRect === "function"
          ? panel.getBoundingClientRect()
          : null;
      const cssHeight = Number.parseFloat(
        panel.style.getPropertyValue("height") || "",
      );
      const height =
        rect && Number.isFinite(rect.height) && rect.height > 0
          ? rect.height
          : cssHeight;
      if (!Number.isFinite(height) || height <= 0) continue;
      panelHeights.set(key, clampPanelHeight(key, height));
    }
  };

  const getPanelRenderedHeight = (
    panel: HTMLElement | undefined,
    key: ReferenceSelectorPanelKey,
  ): number => {
    if (!panel) return 0;
    if (panel.classList.contains("llm-paper-picker-panel-collapsed")) {
      return REFERENCE_SELECTOR_PANEL_COLLAPSED_HEIGHT;
    }
    const rect =
      typeof panel.getBoundingClientRect === "function"
        ? panel.getBoundingClientRect()
        : null;
    if (rect && Number.isFinite(rect.height) && rect.height > 0) {
      return rect.height;
    }
    const cssHeight = Number.parseFloat(
      panel.style.getPropertyValue("height") || "",
    );
    if (Number.isFinite(cssHeight) && cssHeight > 0) return cssHeight;
    return getPanelDefaultHeight(key);
  };

  const captureRenderedPanelHeights = (): Map<
    ReferenceSelectorPanelKey,
    number
  > => {
    const heights = new Map<ReferenceSelectorPanelKey, number>();
    for (const [key, panel] of getRenderedPanels()) {
      const height = getPanelRenderedHeight(panel, key);
      if (Number.isFinite(height) && height > 0) heights.set(key, height);
    }
    return heights;
  };

  const applyPanelHeight = (
    panel: HTMLElement,
    key: ReferenceSelectorPanelKey,
  ): void => {
    if (deps.getCollapsedSections().has(key)) return;
    const height = panelHeights.get(key) ?? getPanelDefaultHeight(key);
    panel.style.height = `${clampPanelHeight(key, height)}px`;
  };

  const beginPanelResize = (
    key: ReferenceSelectorPanelKey,
    panel: HTMLElement,
    event: MouseEvent,
  ): void => {
    const ownerWin = panel.ownerDocument?.defaultView;
    if (!ownerWin || deps.getCollapsedSections().has(key)) return;
    const startY = event.clientY;
    const startHeight = getPanelRenderedHeight(panel, key);
    const neighborKey = getPreviousPanelKey(key);
    const neighborPanel =
      neighborKey && !deps.getCollapsedSections().has(neighborKey)
        ? getRenderedPanel(neighborKey)
        : undefined;
    const startNeighborHeight =
      neighborKey && neighborPanel
        ? getPanelRenderedHeight(neighborPanel, neighborKey)
        : 0;
    panel.classList.add("llm-paper-picker-panel-resizing");
    neighborPanel?.classList.add("llm-paper-picker-panel-resizing");
    const onMove = (moveEvent: MouseEvent) => {
      moveEvent.preventDefault();
      const requestedDelta = startY - moveEvent.clientY;
      if (neighborKey && neighborPanel && startNeighborHeight > 0) {
        const maxGrow = Math.max(
          0,
          Math.min(
            REFERENCE_SELECTOR_PANEL_MAX_HEIGHT[key] - startHeight,
            startNeighborHeight - getPanelMinHeight(neighborKey),
          ),
        );
        const maxShrink = Math.max(
          0,
          Math.min(
            startHeight - getPanelMinHeight(key),
            REFERENCE_SELECTOR_PANEL_MAX_HEIGHT[neighborKey] -
              startNeighborHeight,
          ),
        );
        const appliedDelta = Math.max(
          -maxShrink,
          Math.min(maxGrow, requestedDelta),
        );
        const nextHeight = clampPanelStoredHeight(
          key,
          startHeight + appliedDelta,
        );
        const nextNeighborHeight = clampPanelStoredHeight(
          neighborKey,
          startNeighborHeight - appliedDelta,
        );
        panelHeights.set(key, nextHeight);
        panelHeights.set(neighborKey, nextNeighborHeight);
        panel.style.height = `${nextHeight}px`;
        neighborPanel.style.height = `${nextNeighborHeight}px`;
        return;
      }
      const nextHeight = clampPanelHeight(key, startHeight + requestedDelta);
      panelHeights.set(key, nextHeight);
      panel.style.height = `${nextHeight}px`;
    };
    const onUp = () => {
      ownerWin.removeEventListener("mousemove", onMove);
      ownerWin.removeEventListener("mouseup", onUp);
      panel.classList.remove("llm-paper-picker-panel-resizing");
      neighborPanel?.classList.remove("llm-paper-picker-panel-resizing");
      capturePanelHeights();
    };
    ownerWin.addEventListener("mousemove", onMove);
    ownerWin.addEventListener("mouseup", onUp);
  };

  const createPanelSeparator = (
    ownerDoc: Document,
    key: ReferenceSelectorPanelKey,
    panel: HTMLElement,
  ): HTMLElement => {
    const separator = createElement(
      ownerDoc,
      "div",
      "llm-paper-picker-panel-separator",
      { title: t("Resize panel") },
    );
    separator.setAttribute("role", "separator");
    separator.setAttribute("aria-orientation", "horizontal");
    separator.setAttribute("aria-label", t("Resize panel"));
    separator.addEventListener("mousedown", (event: Event) => {
      const mouse = event as MouseEvent;
      if (typeof mouse.button === "number" && mouse.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      beginPanelResize(key, panel, mouse);
    });
    separator.addEventListener("click", (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    return separator;
  };

  const createTopEdgeHandle = (ownerDoc: Document): HTMLElement | null => {
    if (deps.getMode() !== "browse") return null;
    const collapsed = deps.getCollapsedSections();
    const presentKeys = REFERENCE_SELECTOR_PANEL_KEYS.filter(isPanelPresent);
    // An unfolded top section already starts with its own resize edge.
    if (!presentKeys.length || !collapsed.has(presentKeys[0])) return null;
    const targetKey = presentKeys.find((key) => !collapsed.has(key));
    if (!targetKey) return null;
    const handle = createElement(
      ownerDoc,
      "div",
      "llm-paper-picker-top-resize",
      { title: t("Resize panel") },
    );
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "horizontal");
    handle.setAttribute("aria-label", t("Resize panel"));
    handle.addEventListener("mousedown", (event: Event) => {
      const mouse = event as MouseEvent;
      if (typeof mouse.button === "number" && mouse.button !== 0) return;
      const panel = getRenderedPanel(targetKey);
      if (!panel) return;
      event.preventDefault();
      event.stopPropagation();
      beginPanelResize(targetKey, panel, mouse);
    });
    handle.addEventListener("click", (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    return handle;
  };

  const animatePanelHeight = (
    panel: HTMLElement,
    key: ReferenceSelectorPanelKey,
    fromHeight: number | undefined,
  ): void => {
    const ownerWin = panel.ownerDocument?.defaultView;
    if (
      !ownerWin ||
      typeof ownerWin.requestAnimationFrame !== "function" ||
      !fromHeight ||
      !Number.isFinite(fromHeight) ||
      fromHeight <= 0
    ) {
      return;
    }
    const targetHeight = getPanelRenderedHeight(panel, key);
    if (
      !Number.isFinite(targetHeight) ||
      Math.abs(targetHeight - fromHeight) < 1
    )
      return;
    const media = ownerWin.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (media?.matches) return;
    const target = `${targetHeight}px`;
    panel.style.transition = "none";
    panel.style.height = `${fromHeight}px`;
    void panel.offsetHeight;
    ownerWin.requestAnimationFrame?.(() => {
      panel.style.removeProperty("transition");
      panel.style.height = target;
    });
  };

  const animatePanelHeights = (
    shell: HTMLElement,
    previousHeights: Map<ReferenceSelectorPanelKey, number>,
  ): void => {
    for (const key of REFERENCE_SELECTOR_PANEL_KEYS) {
      const panel = findShellPanel(shell, key);
      if (!panel) continue;
      animatePanelHeight(panel, key, previousHeights.get(key));
    }
  };

  const isCollapsed = (key: ReferenceSelectorPanelKey): boolean =>
    deps.getCollapsedSections().has(key);

  const toggleCollapsed = (key: ReferenceSelectorPanelKey): void => {
    const expanding = deps.getCollapsedSections().has(key);
    const next = new Set(deps.getCollapsedSections());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    deps.setCollapsedSections(
      expanding ? collapsePanelsToFit(next, key) : next,
    );
    deps.render();
  };

  const createPanelToggle = (
    ownerDoc: Document,
    key: ReferenceSelectorPanelKey,
  ): HTMLButtonElement => {
    const collapsed = isCollapsed(key);
    const button = createElement(
      ownerDoc,
      "button",
      "llm-paper-picker-panel-toggle",
      {
        textContent: collapsed ? "›" : "▾",
        title: collapsed ? t("Expand panel") : t("Collapse panel"),
      },
    );
    button.type = "button";
    button.setAttribute("aria-expanded", collapsed ? "false" : "true");
    button.addEventListener("mousedown", (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleCollapsed(key);
    });
    button.addEventListener("click", (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    return button;
  };

  const attachPanelHeaderToggle = (
    header: HTMLElement,
    key: ReferenceSelectorPanelKey,
  ): void => {
    header.addEventListener("mousedown", (event: Event) => {
      const mouse = event as MouseEvent;
      if (typeof mouse.button === "number" && mouse.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      toggleCollapsed(key);
    });
    header.addEventListener("click", (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    });
  };

  return {
    reset,
    isCollapsed,
    toggleCollapsed,
    capturePanelHeights,
    captureRenderedPanelHeights,
    fitPanelsToAvailableHeight,
    applyPanelHeight,
    createPanelSeparator,
    createPanelToggle,
    attachPanelHeaderToggle,
    animatePanelHeights,
    createTopEdgeHandle,
    measureOpenTabRows,
  };
}

/** A panel is found by its class: the Open tabs section may come first. */
function findShellPanel(
  shell: HTMLElement,
  key: ReferenceSelectorPanelKey,
): HTMLElement | undefined {
  const className = REFERENCE_SELECTOR_PANEL_CLASS[key];
  for (const child of Array.from(shell.children) as HTMLElement[]) {
    if (child.classList.contains(className)) return child;
  }
  return undefined;
}
