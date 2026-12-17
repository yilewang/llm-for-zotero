import { stepPanelFontScale } from "../../panelTypography";
import { isDefaultShortcut, matchesShortcut } from "../../../keyboardShortcuts";
import { holdDocumentHandlers } from "./documentHandlers";

/** Attaches the zoom keys to `panelDoc`; returns the panel's release. */
export function attachFontScaleShortcutController(
  panelDoc: Document,
): () => void {
  return holdDocumentHandlers(panelDoc, "fontScaleShortcut", () =>
    attachToDocument(panelDoc),
  );
}

function attachToDocument(panelDoc: Document): () => void {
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

  // Zoom in, zoom out and reset: the keys set in Settings (Cmd/Ctrl + - 0
  // by default; keyboardShortcuts.ts).
  const onKeyDown = (event: Event) => {
    const keyboardEvent = event as KeyboardEvent;
    if (matchesShortcut("zoomIn", keyboardEvent)) {
      applyStep(keyboardEvent, 1);
    } else if (matchesShortcut("zoomOut", keyboardEvent)) {
      applyStep(keyboardEvent, -1);
    } else if (matchesShortcut("zoomReset", keyboardEvent)) {
      applyStep(keyboardEvent, 0);
    }
  };
  panelDoc.addEventListener("keydown", onKeyDown, true);

  // Zotero's View › Zoom commands (its own Cmd/Ctrl + - 0 keys) zoom the
  // panel too, but only while that zoom shortcut is the default: a changed
  // shortcut means the user wants those keys for something else.
  const onCommand = (event: Event) => {
    const target = event.target as Element | null;
    const commandId = target?.id || "";
    if (
      (commandId === "cmd_fullZoomEnlarge" ||
        commandId === "cmd_textZoomEnlarge") &&
      isDefaultShortcut("zoomIn")
    ) {
      applyStep(event, 1);
    } else if (
      (commandId === "cmd_fullZoomReduce" ||
        commandId === "cmd_textZoomReduce") &&
      isDefaultShortcut("zoomOut")
    ) {
      applyStep(event, -1);
    } else if (
      (commandId === "cmd_fullZoomReset" ||
        commandId === "cmd_textZoomReset") &&
      isDefaultShortcut("zoomReset")
    ) {
      applyStep(event, 0);
    }
  };
  panelDoc.addEventListener("command", onCommand, true);

  return () => {
    panelDoc.removeEventListener("keydown", onKeyDown, true);
    panelDoc.removeEventListener("command", onCommand, true);
  };
}
