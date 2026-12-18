import { createElement } from "../../../../utils/domHelpers";
import {
  ACTION_LAYOUT_CONTEXT_ICON_WIDTH_PX,
  ACTION_LAYOUT_DROPDOWN_ICON_WIDTH_PX,
  SCREENSHOT_COMPACT_LABEL,
  SELECT_TEXT_COMPACT_LABEL,
  UPLOAD_FILE_COMPACT_LABEL,
  UPLOAD_FILE_EXPANDED_LABEL,
} from "../../constants";

type ActionLabelMode = "icon" | "full";
/**
 * How the model button shows: the model name then the effort word, the name
 * then the effort gauge, or the gauge alone. The name is never cut short.
 */
type ModelLabelMode = "full" | "gauge" | "icon";
type ActionLayoutMode = "icon" | "half" | "full";
/** Extra width a wider action-row state needs before it replaces a narrower one. */
const ACTION_LAYOUT_GROW_MARGIN_PX = 4;

type ActionRevealState = {
  send: ActionLabelMode;
  model: ModelLabelMode;
  /** The More (text size) button; it only shows beside full labels. */
  more: boolean;
};

/** The More button's width when it is hidden and cannot be measured. */
const TEXT_SIZE_BUTTON_FALLBACK_WIDTH_PX = 28;

type ActionLayoutControllerDeps = {
  body: Element;
  panelRoot: HTMLDivElement;
  actionsRow: HTMLDivElement | null;
  actionsLeft: HTMLDivElement | null;
  modelBtn: HTMLButtonElement | null;
  modelSlot: HTMLDivElement | null;
  uploadBtn: HTMLButtonElement | null;
  selectTextBtn: HTMLButtonElement | null;
  screenshotBtn: HTMLButtonElement | null;
  sendBtn: HTMLButtonElement;
  cancelBtn: HTMLButtonElement | null;
  textSizeBtn: HTMLButtonElement | null;
};

export function createActionLayoutController(
  deps: ActionLayoutControllerDeps,
): {
  setActionButtonLabel: (
    button: HTMLButtonElement | null,
    expandedLabel: string,
    compactLabel: string,
    mode: ActionLabelMode,
  ) => void;
  setSendButtonLabel: (mode: ActionLabelMode) => void;
  applyResponsiveActionButtonsLayout: () => void;
} {
  const {
    body,
    panelRoot,
    actionsRow,
    actionsLeft,
    modelBtn,
    modelSlot,
    uploadBtn,
    selectTextBtn,
    screenshotBtn,
    sendBtn,
    cancelBtn,
    textSizeBtn,
  } = deps;
  const textSizeSlot = textSizeBtn?.parentElement as HTMLElement | null;
  /** Measured while shown, so a hidden button still has its real width. */
  let textSizeSlotWidth = 0;

  const setActionButtonLabel = (
    button: HTMLButtonElement | null,
    expandedLabel: string,
    compactLabel: string,
    mode: ActionLabelMode,
  ) => {
    if (!button) return;
    const nextLabel = mode === "icon" ? compactLabel : expandedLabel;
    if (button.textContent !== nextLabel) {
      button.textContent = nextLabel;
    }
    button.classList.toggle("llm-action-icon-only", mode === "icon");
  };

  // Send and Cancel are always round icon buttons (arrow / stop square);
  // the name lives in title + aria-label, so every width mode is the same.
  const setSendButtonLabel = (_mode: ActionLabelMode) => {
    setActionButtonLabel(sendBtn, "", "", "icon");
    sendBtn.title = "Send";
    setActionButtonLabel(cancelBtn, "", "", "icon");
    if (cancelBtn) {
      cancelBtn.title = "Cancel";
    }
  };

  const setPanelActionLayoutMode = (mode: ActionLayoutMode) => {
    if (panelRoot.dataset.llmActionLayoutMode !== mode) {
      panelRoot.dataset.llmActionLayoutMode = mode;
    }
  };

  // The last applied layout: what it was computed from and what it wrote.
  // updateImagePreview and every layout flush call this; most calls change
  // nothing, and the full pass writes then measures up to four states.
  let lastLayout: {
    inputs: string;
    modelMode: string | undefined;
    mode: string | undefined;
  } | null = null;
  // The state the last pass applied, as "send/model/more".
  let appliedStateKey: string | null = null;

  const applyResponsiveActionButtonsLayout = () => {
    if (
      !body.isConnected ||
      !panelRoot.isConnected ||
      !modelBtn ||
      !actionsLeft
    )
      return;
    const modelLabel = modelBtn.dataset.modelLabel || "default";
    const modelHint = modelBtn.dataset.modelHint || modelLabel;
    const effortLabel = modelBtn.dataset.effortLabel || "";
    const effortLevel = modelBtn.dataset.effortLevel || "auto";
    const fast = modelBtn.dataset.fast === "true";
    const hasEffort = Boolean(effortLabel);

    const immediateAvailableWidth = (() => {
      const rowWidth = actionsRow?.clientWidth || 0;
      if (rowWidth > 0) return rowWidth;
      const leftWidth = actionsLeft.clientWidth || 0;
      if (leftWidth > 0) return leftWidth;
      return panelRoot?.clientWidth || 0;
    })();
    // Retained native tabs can stay hidden indefinitely. Their ResizeObserver
    // requests layout when they become measurable again; do not poll frames.
    if (immediateAvailableWidth <= 0) return;

    const layoutInputs = [
      modelLabel,
      modelHint,
      effortLabel,
      effortLevel,
      fast,
      immediateAvailableWidth,
      panelRoot.clientWidth || 0,
      Math.ceil(
        (body as HTMLElement | null)?.getBoundingClientRect?.().width || 0,
      ),
      Math.ceil(
        (uploadBtn?.parentElement || uploadBtn)?.getBoundingClientRect?.()
          .width || 0,
      ),
      // Font changes (Zotero font size, the panel's font scale) change the
      // measured label widths without changing the row width.
      body.ownerDocument?.defaultView?.getComputedStyle(modelBtn)?.font || "",
    ].join("\u0001");
    if (
      lastLayout &&
      lastLayout.inputs === layoutInputs &&
      lastLayout.modelMode === modelBtn.dataset.labelMode &&
      lastLayout.mode === panelRoot.dataset.llmActionLayoutMode
    ) {
      return;
    }
    const rememberLayout = () => {
      lastLayout = {
        inputs: layoutInputs,
        modelMode: modelBtn.dataset.labelMode,
        mode: panelRoot.dataset.llmActionLayoutMode,
      };
    };

    const getComputedSizePx = (
      style: CSSStyleDeclaration | null | undefined,
      property: string,
      fallback = 0,
    ) => {
      if (!style) return fallback;
      const value = Number.parseFloat(style.getPropertyValue(property));
      return Number.isFinite(value) ? value : fallback;
    };

    const getElementGapPx = (element: HTMLElement | null) => {
      if (!element) return 0;
      const view = body.ownerDocument?.defaultView;
      const style = view?.getComputedStyle(element);
      const columnGap = getComputedSizePx(style, "column-gap", NaN);
      if (Number.isFinite(columnGap)) return columnGap;
      return getComputedSizePx(style, "gap", 0);
    };

    const getSlotMaxWidth = (slot: HTMLElement | null) => {
      const view = body.ownerDocument?.defaultView;
      const style = slot ? view?.getComputedStyle(slot) : null;
      const maxRaw = getComputedSizePx(
        style,
        "max-width",
        Number.POSITIVE_INFINITY,
      );
      return Number.isFinite(maxRaw) ? maxRaw : Number.POSITIVE_INFINITY;
    };

    const getRenderedWidthPx = (
      element: HTMLElement | null,
      fallback: number,
    ) => {
      const width = element?.getBoundingClientRect?.().width || 0;
      return width > 0 ? Math.ceil(width) : fallback;
    };

    const getAvailableRowWidth = () => {
      const hostWidth = Math.ceil(
        (body as HTMLElement | null)?.getBoundingClientRect?.().width || 0,
      );
      const rowWidth = actionsRow?.clientWidth || 0;
      if (rowWidth > 0)
        return hostWidth > 0 ? Math.min(rowWidth, hostWidth) : rowWidth;
      const panelWidth = panelRoot?.clientWidth || 0;
      if (panelWidth > 0)
        return hostWidth > 0 ? Math.min(panelWidth, hostWidth) : panelWidth;
      const leftWidth = actionsLeft.clientWidth || 0;
      if (leftWidth > 0)
        return hostWidth > 0 ? Math.min(leftWidth, hostWidth) : leftWidth;
      return hostWidth;
    };

    const uploadSlot = uploadBtn?.parentElement as HTMLElement | null;

    // The button's content for one mode. Name, effort word, gauge and bolt
    // are spans the stylesheet draws; the mode is a data attribute.
    const doc = body.ownerDocument as Document;
    const renderModelButton = (mode: ModelLabelMode) => {
      const shown: ModelLabelMode =
        hasEffort || mode !== "gauge" ? mode : "full";
      modelBtn.dataset.labelMode = shown;
      modelBtn.classList.toggle("llm-model-btn-collapsed", shown === "icon");
      modelSlot?.classList.toggle(
        "llm-model-dropdown-collapsed",
        shown === "icon",
      );
      modelBtn.dataset.hasEffort = hasEffort ? "true" : "false";
      const parts: HTMLElement[] = [];
      if (shown !== "icon") {
        parts.push(
          createElement(doc, "span", "llm-model-btn-name", {
            textContent: modelLabel,
          }),
        );
      }
      if (hasEffort || fast || shown === "icon") {
        const effort = createElement(doc, "span", "llm-model-btn-effort");
        if (fast)
          effort.appendChild(createElement(doc, "span", "llm-model-btn-bolt"));
        if (shown === "full") {
          if (effortLabel) effort.appendChild(doc.createTextNode(effortLabel));
        } else {
          // The gauge's needle marks the level (effortGauge.ts); a model
          // without levels shows the model chip instead.
          const icon = createElement(
            doc,
            "span",
            hasEffort ? "llm-model-btn-gauge" : "llm-model-btn-chip",
          );
          if (hasEffort) icon.dataset.effortLevel = effortLevel;
          effort.appendChild(icon);
        }
        parts.push(effort);
      }
      modelBtn.replaceChildren(...parts);
      modelBtn.title = modelHint;
      modelBtn.setAttribute("aria-label", modelHint.split("\n")[0]);
    };

    // The width each mode needs, measured as drawn: render it, read its
    // content width. scrollWidth drops the fraction, so add a pixel.
    const slotMaxWidth = getSlotMaxWidth(modelSlot);
    const measureModelMode = (mode: ModelLabelMode) => {
      renderModelButton(mode);
      const style = body.ownerDocument?.defaultView?.getComputedStyle(modelBtn);
      const border =
        getComputedSizePx(style, "border-left-width") +
        getComputedSizePx(style, "border-right-width");
      return Math.min(
        slotMaxWidth,
        Math.ceil((modelBtn.scrollWidth || 0) + border) + 1,
      );
    };
    const modelWidths: Record<ModelLabelMode, number> = {
      full: measureModelMode("full"),
      gauge: hasEffort ? measureModelMode("gauge") : 0,
      icon: ACTION_LAYOUT_DROPDOWN_ICON_WIDTH_PX,
    };
    if (!hasEffort) modelWidths.gauge = modelWidths.full;
    // The effort word's own width: the context cards go to two columns
    // when the row fits the gauge plus this word, as they did when the
    // effort was a button of its own.
    const effortWordWidth = hasEffort
      ? Math.max(0, modelWidths.full - modelWidths.gauge) +
        ACTION_LAYOUT_DROPDOWN_ICON_WIDTH_PX
      : 0;

    const getSendWidth = (_mode: ActionLabelMode) =>
      sendBtn
        ? getRenderedWidthPx(
            sendBtn.parentElement as HTMLElement | null,
            ACTION_LAYOUT_CONTEXT_ICON_WIDTH_PX,
          )
        : 0;

    const getTextSizeWidth = (state: ActionRevealState) => {
      if (!textSizeSlot || !state.more) return 0;
      const width = Math.ceil(
        textSizeSlot.getBoundingClientRect?.().width || 0,
      );
      if (width > 0) textSizeSlotWidth = width;
      const rightGap = getElementGapPx(
        textSizeSlot.parentElement as HTMLElement | null,
      );
      return (
        (textSizeSlotWidth || TEXT_SIZE_BUTTON_FALLBACK_WIDTH_PX) + rightGap
      );
    };

    const getRequiredWidth = (state: ActionRevealState, extra = 0) => {
      const leftSlotWidths = [
        uploadBtn
          ? getRenderedWidthPx(
              uploadSlot || uploadBtn,
              Math.max(
                uploadBtn.scrollWidth || 0,
                ACTION_LAYOUT_CONTEXT_ICON_WIDTH_PX,
              ),
            )
          : 0,
        selectTextBtn ? ACTION_LAYOUT_CONTEXT_ICON_WIDTH_PX : 0,
        screenshotBtn ? ACTION_LAYOUT_CONTEXT_ICON_WIDTH_PX : 0,
        modelWidths[state.model] + extra,
      ].filter((width) => width > 0);
      const leftGap = getElementGapPx(actionsLeft);
      const leftRequiredWidth =
        leftSlotWidths.reduce((sum, width) => sum + width, 0) +
        Math.max(0, leftSlotWidths.length - 1) * leftGap;
      const rightRequiredWidth =
        getSendWidth(state.send) + getTextSizeWidth(state);
      const rowGap = getElementGapPx(actionsRow);
      return leftRequiredWidth + rightRequiredWidth + rowGap;
    };

    const applyContextButtons = () => {
      setActionButtonLabel(
        uploadBtn,
        UPLOAD_FILE_EXPANDED_LABEL,
        UPLOAD_FILE_COMPACT_LABEL,
        "icon",
      );
      setActionButtonLabel(
        selectTextBtn,
        SELECT_TEXT_COMPACT_LABEL,
        SELECT_TEXT_COMPACT_LABEL,
        "icon",
      );
      setActionButtonLabel(
        screenshotBtn,
        SCREENSHOT_COMPACT_LABEL,
        SCREENSHOT_COMPACT_LABEL,
        "icon",
      );
    };

    const applyMeasurementBaseline = () => {
      applyContextButtons();
      setSendButtonLabel("full");
      if (textSizeSlot) textSizeSlot.style.display = "";
    };

    const applyState = (
      state: ActionRevealState,
      layoutMode: ActionLayoutMode,
    ) => {
      applyContextButtons();
      setSendButtonLabel(state.send);
      if (textSizeSlot) textSizeSlot.style.display = state.more ? "" : "none";
      renderModelButton(state.model);
      setPanelActionLayoutMode(layoutMode);
    };

    const fullWithMoreState: ActionRevealState = {
      send: "full",
      model: "full",
      more: true,
    };
    const fullState: ActionRevealState = {
      send: "full",
      model: "full",
      more: false,
    };
    const gaugeState: ActionRevealState = {
      send: "full",
      model: "gauge",
      more: false,
    };
    const iconOnlyState: ActionRevealState = {
      send: "icon",
      model: "icon",
      more: false,
    };

    // Name and effort word, then name and gauge, then the gauge alone. The
    // More button goes first when the row runs short.
    const candidateStates: ActionRevealState[] = hasEffort
      ? [fullWithMoreState, fullState, gaugeState, iconOnlyState]
      : [fullWithMoreState, fullState, iconOnlyState];

    const stateKey = (state: ActionRevealState) =>
      `${state.send}/${state.model}/${state.more}`;
    const appliedIndex = candidateStates.findIndex(
      (state) => stateKey(state) === appliedStateKey,
    );
    const applyChosenState = (state: ActionRevealState) => {
      const layoutMode: ActionLayoutMode =
        state.model === "full"
          ? "full"
          : getAvailableRowWidth() + 1 >=
              getRequiredWidth(iconOnlyState, effortWordWidth)
            ? "half"
            : "icon";
      applyState(state, layoutMode);
      appliedStateKey = stateKey(state);
      rememberLayout();
    };

    /**
     * Whether the applied button cuts off its content. The width estimate
     * reads some controls as the squeezed row draws them (Send drew 24px of
     * its 28px), so it can call a row that does not fit a fit; the button
     * as drawn is the final word, and a name that does not fit shows as the
     * gauge alone.
     */
    const labelCutOff = () => modelBtn.scrollWidth > modelBtn.clientWidth + 1;

    applyMeasurementBaseline();
    for (const [index, state] of candidateStates.entries()) {
      // A wider state than the applied one must fit with room to spare.
      // Switching states can move the row's width by a pixel; with no margin
      // the two states took turns on every frame, and each switch made the
      // whole panel lay out and measure again.
      const margin =
        appliedIndex >= 0 && index < appliedIndex
          ? ACTION_LAYOUT_GROW_MARGIN_PX
          : 0;
      if (getAvailableRowWidth() + 1 < getRequiredWidth(state) + margin)
        continue;
      applyChosenState(state);
      if (state.model !== "icon" && labelCutOff()) continue;
      return;
    }

    applyChosenState(iconOnlyState);
  };

  return {
    setActionButtonLabel,
    setSendButtonLabel,
    applyResponsiveActionButtonsLayout,
  };
}
