/**
 * The composer's More ("⋯") button and its menu in a chat panel. The Text
 * size block is the one Inline Ask and the note writing popup show
 * (buildTextSizeMenu); here it steps the panel font scale, which every open
 * panel, the Settings slider and Cmd/Ctrl + - 0 share (panelTypography).
 * In a standalone window's main chat, a Chat width block follows: the same
 * width the column's stretch handles change (standaloneChatWidth). Below
 * it, the folded Advanced section changes the message typography
 * (messageTypographyMenu), which only chat panels have.
 *
 * The menu opens above the button, right-aligned to it, inside the composer
 * box. It closes on a second click of the button, a press outside it, Escape,
 * or when another composer menu opens (the menu registry's "textSize").
 */

import { t } from "../../../../utils/i18n";
import { openPluginPreferencesTab } from "../../../../utils/preferencesStartTab";
import {
  FONT_SCALE_DEFAULT_PERCENT,
  PREFERENCES_PANE_ID,
} from "../../constants";
import { appendMessageTypographySection } from "../../messageTypographyMenu";
import {
  onPanelTypographyChange,
  PANEL_FONT_SCALE_SIZES,
  stepPanelFontScale,
} from "../../panelTypography";
import { inlineAskPalette } from "../../selectionPrompt/inlineAskPalette";
import { isDarkReaderDocument } from "../../selectionPrompt/readerOverlayShared";
import {
  buildStepperSection,
  buildTextSizeMenu,
  type TextSizeMenu,
} from "../../selectionPrompt/textSizeMenu";
import {
  CHAT_WIDTH_DEFAULT,
  CHAT_WIDTH_STEPS,
  effectiveChatWidth,
  formatChatWidth,
  getStandaloneChatWidth,
  onStandaloneChatWidthChange,
  stepStandaloneChatWidth,
} from "../../standaloneChatWidth";
import { panelFontScalePercent } from "../../state";
import {
  MENUS_CLOSED_BY_TEXT_SIZE_MENU,
  type MenuRegistry,
} from "./menuRegistry";

/** The window's popup that shows an open <select>'s options. */
const SELECT_POPUP_ID = "ContentSelectDropdown";

export function attachComposerTextSizeController(deps: {
  panelDoc: Document;
  /** The More button; null in a panel built without one. */
  button: HTMLButtonElement | null;
  /** The box the menu is placed in (position: relative). */
  container: HTMLElement | null;
  menus: MenuRegistry;
  /** Adds the Chat width block: the standalone window's main chat only. */
  chatWidth?: boolean;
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
    const palette = inlineAskPalette(isDarkReaderDocument(panelDoc));
    const menu = buildTextSizeMenu({
      doc: panelDoc,
      palette,
      labels: {
        textSize: t("Text size"),
        resetTextSize: t(`Reset to ${FONT_SCALE_DEFAULT_PERCENT}%`),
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
    // The window's chat column, whose shown width the steps start from.
    const column = deps.chatWidth
      ? (button.closest(
          '[data-standalone="true"].llm-panel',
        ) as HTMLElement | null)
      : null;
    const chatWidth = column
      ? buildStepperSection({
          doc: panelDoc,
          palette,
          heading: t("Chat width"),
          resetLabel: t("Reset to default"),
          sizes: CHAT_WIDTH_STEPS,
          // The default is the window's reading column, not a step.
          defaultSize: CHAT_WIDTH_DEFAULT,
          current: () => effectiveChatWidth(column),
          atDefault: () => getStandaloneChatWidth() === CHAT_WIDTH_DEFAULT,
          onStep: (direction) => stepStandaloneChatWidth(direction, column),
          format: formatChatWidth,
          // Three lines, short for narrower and long for wider.
          glyph: (step, stepButton) => {
            const lines = panelDoc.createElementNS(
              "http://www.w3.org/1999/xhtml",
              "span",
            ) as HTMLSpanElement;
            lines.style.cssText = `display:grid;gap:2px;width:${step === "smaller" ? 10 : 18}px`;
            for (let line = 0; line < 3; line++) {
              const bar = panelDoc.createElementNS(
                "http://www.w3.org/1999/xhtml",
                "span",
              ) as HTMLSpanElement;
              bar.style.cssText =
                "display:block;height:2px;border-radius:1px;background:currentColor";
              lines.append(bar);
            }
            stepButton.append(lines);
            return step === "smaller" ? t("Narrower") : t("Wider");
          },
          sectionAttr: "data-llm-composer-menu-section",
          stepAttr: "data-llm-composer-chat-width-step",
          valueAttr: "data-llm-composer-chat-width-value",
        })
      : null;
    if (chatWidth) {
      const separator = panelDoc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "div",
      ) as HTMLDivElement;
      separator.style.cssText = `height:1px;margin:3px 4px;background:${palette.menuBorder}`;
      node.append(separator, ...chatWidth.nodes);
    }
    const typography = appendMessageTypographySection({
      doc: panelDoc,
      menu: node,
      palette,
      labels: {
        advanced: t("Advanced"),
        changed: t("Some settings differ from their defaults"),
        presets: {
          Compact: t("Compact"),
          Default: t("Default"),
          Airy: t("Airy"),
        },
        settings: {
          lineSpacing: t("Line spacing"),
          paragraphSpacing: t("Paragraph spacing"),
          wordSpacing: t("Word spacing"),
        },
        increase: t("Increase"),
        decrease: t("Decrease"),
        font: t("Font"),
        fonts: {
          system: t("System default"),
          serif: t("Serif"),
          sansSerif: t("Sans-serif"),
          mono: t("Monospace"),
        },
        resetAll: t("Reset all"),
        allSettings: t("All settings…"),
      },
      openSettings: () => {
        close();
        openPluginPreferencesTab(PREFERENCES_PANE_ID, "customization");
      },
    });
    // The menu keeps its own size: the panel scale must not move it.
    node.style.fontSize = "12px";
    // The Font list of the Advanced section opens in the window's own
    // select popup, outside the menu; while it is open, presses and keys in
    // it belong to the menu. Closing the menu then would drop the list
    // before it picked its option.
    const fontListOpen = () => {
      const active = panelDoc.activeElement;
      return Boolean(
        active &&
        active.localName === "select" &&
        node.contains(active) &&
        panelDoc.getElementById(SELECT_POPUP_ID),
      );
    };
    const onPointerDown = (event: Event) => {
      const target = event.target as Element | null;
      if (target && (node.contains(target) || button.contains(target))) return;
      if (target?.closest?.(`#${SELECT_POPUP_ID}`) && fontListOpen()) return;
      close();
    };
    const onKeyDown = (event: Event) => {
      if ((event as KeyboardEvent).key !== "Escape") return;
      const popup = panelDoc.getElementById(SELECT_POPUP_ID) as
        | (Element & { open?: boolean })
        | null;
      // Escape in the open Font list closes only the list.
      if (fontListOpen() && popup?.open) return;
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
      // Cmd/Ctrl + - 0 and Settings change these settings too.
      stopFollowing: (() => {
        const stopTypography = onPanelTypographyChange(() => {
          menu.refresh();
          typography.refresh();
        });
        // A drag of the column's edge changes the width too.
        const stopWidth = chatWidth
          ? onStandaloneChatWidthChange(chatWidth.refresh)
          : () => undefined;
        return () => {
          stopTypography();
          stopWidth();
        };
      })(),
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
