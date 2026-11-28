/**
 * The composer's More ("⋯") button and its Text size menu in a chat panel.
 * The menu is the one Inline Ask and the note writing popup show
 * (buildTextSizeMenu); here it steps the panel font scale, which every open
 * panel, the Settings slider and Cmd/Ctrl + - 0 share (panelTypography).
 *
 * The menu opens above the button, right-aligned to it, inside the composer
 * box. It closes on a second click of the button, a press outside it, Escape,
 * or when another composer menu opens (the menu registry's "textSize").
 */

import { t } from "../../../../utils/i18n";
import { FONT_SCALE_DEFAULT_PERCENT } from "../../constants";
import {
  onPanelFontScaleChange,
  PANEL_FONT_SCALE_SIZES,
  stepPanelFontScale,
} from "../../panelTypography";
import { inlineAskPalette } from "../../selectionPrompt/inlineAskPalette";
import { isDarkReaderDocument } from "../../selectionPrompt/readerOverlayShared";
import {
  buildTextSizeMenu,
  type TextSizeMenu,
} from "../../selectionPrompt/textSizeMenu";
import { panelFontScalePercent } from "../../state";
import {
  MENUS_CLOSED_BY_TEXT_SIZE_MENU,
  type MenuRegistry,
} from "./menuRegistry";

export function attachComposerTextSizeController(deps: {
  panelDoc: Document;
  /** The More button; null in a panel built without one. */
  button: HTMLButtonElement | null;
  /** The box the menu is placed in (position: relative). */
  container: HTMLElement | null;
  menus: MenuRegistry;
}): void {
  const { panelDoc, button, container, menus } = deps;
  if (!button || !container) return;
  let open: {
    menu: TextSizeMenu;
    stopFollowing: () => void;
    onPointerDown: (event: Event) => void;
    onKeyDown: (event: Event) => void;
  } | null = null;

  const close = () => {
    const state = open;
    if (!state) return;
    open = null;
    state.stopFollowing();
    panelDoc.removeEventListener("pointerdown", state.onPointerDown, true);
    panelDoc.removeEventListener("keydown", state.onKeyDown, true);
    state.menu.node.remove();
    button.setAttribute("aria-expanded", "false");
  };

  const show = () => {
    menus.closeMany(MENUS_CLOSED_BY_TEXT_SIZE_MENU);
    const menu = buildTextSizeMenu({
      doc: panelDoc,
      palette: inlineAskPalette(isDarkReaderDocument(panelDoc)),
      labels: {
        textSize: t("Text size"),
        resetTextSize: t(`Reset to ${FONT_SCALE_DEFAULT_PERCENT}%`),
        defaultSize: t("default size"),
      },
      sizes: PANEL_FONT_SCALE_SIZES,
      defaultSize: FONT_SCALE_DEFAULT_PERCENT,
      markDefault: true,
      current: () => panelFontScalePercent,
      onStep: (direction) => stepPanelFontScale(direction),
      dataPrefix: "composer",
    });
    const node = menu.node;
    node.setAttribute("id", "llm-text-size-menu");
    // The menu keeps its own size: the panel scale must not move it.
    node.style.fontSize = "12px";
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null;
      if (target && (node.contains(target) || button.contains(target))) return;
      close();
    };
    const onKeyDown = (event: Event) => {
      if ((event as KeyboardEvent).key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
      button.focus();
    };
    container.appendChild(node);
    // Placed once, from the composer's bottom-right corner: a size step
    // resizes the composer, and a menu that followed the button would move
    // the A buttons under the pointer between two clicks.
    const boxRect = container.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    node.style.right = `${Math.max(0, Math.round(boxRect.right - buttonRect.right))}px`;
    node.style.bottom = `${Math.round(boxRect.bottom - buttonRect.top + 4)}px`;
    node.style.left = "auto";
    node.style.top = "auto";
    panelDoc.addEventListener("pointerdown", onPointerDown, true);
    panelDoc.addEventListener("keydown", onKeyDown, true);
    open = {
      menu,
      // Cmd/Ctrl + - 0 and the Settings slider change the size too.
      stopFollowing: onPanelFontScaleChange(() => menu.refresh()),
      onPointerDown,
      onKeyDown,
    };
    button.setAttribute("aria-expanded", "true");
  };

  menus.register("textSize", close, () => open !== null);
  button.addEventListener("click", (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    if (open) close();
    else show();
  });
}
