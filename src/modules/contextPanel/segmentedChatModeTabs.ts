import { createElement } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";
import { CHAT_MODE_PUSH_MS } from "./chatModePagePush";
import { resolveStandalonePaperTabLabel } from "./standaloneTabLabel";

/** Shared by the standalone sidebar and the centered Independent sidebar tabs. */
export function syncSegmentedChatModeTabs(
  paper: HTMLButtonElement,
  library: HTMLButtonElement,
  paperSelected: boolean,
  isWebChat: boolean,
): void {
  const group = paper.parentElement!;
  const selected = paperSelected ? paper : library;
  let thumb = group.querySelector<HTMLElement>(".llm-chat-mode-thumb");
  // Start at the painted position, including an interrupted slide.
  const from =
    thumb &&
    thumb.parentElement !== selected &&
    !group.ownerDocument.defaultView?.matchMedia(
      "(prefers-reduced-motion: reduce)",
    )?.matches
      ? thumb.getBoundingClientRect()
      : null;

  function updateButton(
    button: HTMLButtonElement,
    full: string,
    short: string,
  ) {
    const active = button === selected;
    const text = active ? full : short;
    let label = button.querySelector<HTMLElement>(".llm-header-mode-tab-label");
    if (!label) {
      label = createElement(
        button.ownerDocument,
        "span",
        "llm-header-mode-tab-label",
      );
      button.append(label);
    }
    if (label.textContent !== text) {
      label.textContent = text;
      if (from?.width) {
        label.getAnimations().forEach((animation) => animation.cancel());
        label.animate([{ opacity: 0.65 }, { opacity: 1 }], {
          duration: 155,
          easing: "ease-out",
        });
      }
    }
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    button.setAttribute("aria-label", full);
    button.title = full;
  }
  updateButton(
    paper,
    t(resolveStandalonePaperTabLabel({ isWebChat })),
    t(isWebChat ? "Web" : "Paper"),
  );
  updateButton(library, t("Library chat"), t("Library"));

  if (thumb?.parentElement === selected) return;
  if (!thumb) {
    thumb = createElement(group.ownerDocument, "span", "llm-chat-mode-thumb");
    thumb.setAttribute("aria-hidden", "true");
  }
  thumb.getAnimations().forEach((animation) => animation.cancel());
  selected.prepend(thumb);
  if (!from?.width) return;
  const to = thumb.getBoundingClientRect();
  if (!to.width) return;
  thumb.animate(
    [
      {
        transform: `translateX(${from.left - to.left}px) scaleX(${from.width / to.width})`,
      },
      { transform: "none" },
    ],
    { duration: CHAT_MODE_PUSH_MS * 0.76, easing: "ease-in-out" },
  );
}
