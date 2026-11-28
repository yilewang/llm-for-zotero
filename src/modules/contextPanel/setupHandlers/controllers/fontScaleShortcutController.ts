import { stepPanelFontScale } from "../../panelTypography";

export function attachFontScaleShortcutController(panelDoc: Document): void {
  if (
    (panelDoc as unknown as { __llmFontScaleShortcut?: boolean })
      .__llmFontScaleShortcut
  ) {
    return;
  }

  const isEventWithinActivePanel = (event: Event) => {
    const panel = panelDoc.querySelector("#llm-main") as HTMLElement | null;
    if (!panel) return null;
    const standaloneRoot = panelDoc.getElementById(
      "llmforzotero-standalone-chat-root",
    ) as HTMLElement | null;
    if (standaloneRoot) return panel;
    const target = event.target as Node | null;
    const activeEl = panelDoc.activeElement;
    const inPanel = Boolean(
      (target && panel.contains(target)) ||
      (activeEl && panel.contains(activeEl)),
    );
    return inPanel ? panel : null;
  };

  /** 1 larger, -1 smaller, 0 back to the default; every panel follows. */
  const applyStep = (event: Event, direction: number) => {
    if (!isEventWithinActivePanel(event)) return;
    event.preventDefault();
    event.stopPropagation();
    stepPanelFontScale(direction);
  };

  panelDoc.addEventListener(
    "keydown",
    (event: Event) => {
      const keyboardEvent = event as KeyboardEvent;
      if (
        !(keyboardEvent.metaKey || keyboardEvent.ctrlKey) ||
        keyboardEvent.altKey
      ) {
        return;
      }

      if (
        keyboardEvent.key === "+" ||
        keyboardEvent.key === "=" ||
        keyboardEvent.code === "Equal" ||
        keyboardEvent.code === "NumpadAdd"
      ) {
        applyStep(keyboardEvent, 1);
      } else if (
        keyboardEvent.key === "-" ||
        keyboardEvent.key === "_" ||
        keyboardEvent.code === "Minus" ||
        keyboardEvent.code === "NumpadSubtract"
      ) {
        applyStep(keyboardEvent, -1);
      } else if (
        keyboardEvent.key === "0" ||
        keyboardEvent.code === "Digit0" ||
        keyboardEvent.code === "Numpad0"
      ) {
        applyStep(keyboardEvent, 0);
      }
    },
    true,
  );

  panelDoc.addEventListener(
    "command",
    (event: Event) => {
      const target = event.target as Element | null;
      const commandId = target?.id || "";
      if (
        commandId === "cmd_fullZoomEnlarge" ||
        commandId === "cmd_textZoomEnlarge"
      ) {
        applyStep(event, 1);
      } else if (
        commandId === "cmd_fullZoomReduce" ||
        commandId === "cmd_textZoomReduce"
      ) {
        applyStep(event, -1);
      } else if (
        commandId === "cmd_fullZoomReset" ||
        commandId === "cmd_textZoomReset"
      ) {
        applyStep(event, 0);
      }
    },
    true,
  );

  (
    panelDoc as unknown as { __llmFontScaleShortcut?: boolean }
  ).__llmFontScaleShortcut = true;
}
