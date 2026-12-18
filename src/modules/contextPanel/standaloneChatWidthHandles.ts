/**
 * The two stretch handles on the edges of a standalone window's chat column.
 * Each runs the column's whole height, and while the pointer is anywhere on
 * that edge it shows a short line in the middle of it. While one is held, both lines darken and a
 * tinted frame over the column shows the width. The column follows the
 * pointer: outwards widens it, inwards narrows it, both edges moving
 * together so it stays centred. The width is saved when the drag ends. A
 * double-click goes back to the default.
 */

import { t } from "../../utils/i18n";
import {
  CHAT_WIDTH_DEFAULT_PX,
  formatChatWidth,
  chatWidthForDrag,
  getStandaloneChatWidth,
  setStandaloneChatWidth,
  showStandaloneChatWidth,
} from "./standaloneChatWidth";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const ROOT_ID = "llmforzotero-standalone-chat-root";

/**
 * Adds the handles to `host`, the column's cqw container. Not the chat
 * body itself: switching chats empties that.
 */
export function attachChatWidthHandles(host: HTMLElement): void {
  const doc = host.ownerDocument;
  const frame = doc.createElementNS(HTML_NS, "div") as HTMLDivElement;
  frame.className = "llm-standalone-width-frame";
  const label = doc.createElementNS(HTML_NS, "span") as HTMLSpanElement;
  label.className = "llm-standalone-width-label";
  frame.append(label);
  host.append(frame);
  for (const side of ["left", "right"] as const) {
    const handle = doc.createElementNS(HTML_NS, "div") as HTMLDivElement;
    handle.className = `llm-standalone-width-handle llm-standalone-width-handle-${side}`;
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    handle.setAttribute("aria-label", t("Chat width"));
    handle.title = t("Drag to change the chat width. Double-click to reset.");
    host.append(handle);

    handle.addEventListener("dblclick", (event: MouseEvent) => {
      event.preventDefault();
      setStandaloneChatWidth(CHAT_WIDTH_DEFAULT_PX);
    });
    handle.addEventListener("pointerdown", (event: PointerEvent) => {
      if (event.button !== 0) return;
      const panel = host.querySelector(
        '[data-standalone="true"].llm-panel',
      ) as HTMLElement | null;
      const root = host.closest(`#${ROOT_ID}`) as HTMLElement | null;
      if (!panel || !root) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const startX = event.clientX;
      const startWidth = panel.getBoundingClientRect().width;
      // 100cqw: the wrapper's width inside its padding.
      const style = host.ownerDocument.defaultView!.getComputedStyle(host)!;
      const fullWidth =
        host.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      let width = getStandaloneChatWidth();
      label.textContent = formatChatWidth(width);
      host.classList.add("llm-standalone-width-dragging");
      const onMove = (move: PointerEvent) => {
        const outwards = (move.clientX - startX) * (side === "right" ? 1 : -1);
        width = chatWidthForDrag(startWidth + 2 * outwards, fullWidth);
        showStandaloneChatWidth(root, width);
        label.textContent = formatChatWidth(width);
      };
      const onEnd = () => {
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onEnd);
        handle.removeEventListener("pointercancel", onEnd);
        host.classList.remove("llm-standalone-width-dragging");
        setStandaloneChatWidth(width);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onEnd);
      handle.addEventListener("pointercancel", onEnd);
    });
  }
}
