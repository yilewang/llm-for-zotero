import { createElement } from "../../utils/domHelpers";

export const CHAT_MODE_PUSH_MS = 400;
const active = new WeakMap<Element, () => void>();

/**
 * Keep only the visible outgoing pixels. The incoming transcript stays live,
 * including its own scroll position, streaming text, and interactive controls.
 */
function capturePage(box: HTMLElement | null, win: Window) {
  const shell = box?.parentElement;
  if (!box || !shell) return null;
  const rect = box.getBoundingClientRect();
  const edge = shell.getBoundingClientRect();
  const panel = box.matches(".llm-messages") ? box.closest(".llm-panel") : null;
  const footer = panel?.querySelector<HTMLElement>(".llm-input-section");
  const shortcuts = panel?.querySelector<HTMLElement>(".llm-shortcuts");
  const header = panel?.querySelector<HTMLElement>(".llm-header");
  const top = Math.max(
    0,
    rect.top,
    edge.top,
    header?.getBoundingClientRect().bottom ?? 0,
  );
  const left = Math.max(0, edge.left);
  const width = Math.min(win.innerWidth, edge.right) - left;
  let bottom = Math.min(win.innerHeight, rect.bottom, edge.bottom);
  for (const element of [shortcuts, footer]) {
    const bounds = element?.getBoundingClientRect();
    if (bounds?.height) bottom = Math.min(bottom, bounds.top);
  }
  const height = bottom - top;
  if (width < 1 || height < 1) return null;

  const canvas = createElement(
    box.ownerDocument,
    "canvas",
    "llm-chat-page-outgoing",
  );
  const scale = Math.min(win.devicePixelRatio || 1, 2);
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext("2d") as
    | (CanvasRenderingContext2D & {
        drawWindow?: (
          w: Window,
          x: number,
          y: number,
          width: number,
          height: number,
          bg: string,
        ) => void;
      })
    | null;
  if (!ctx?.drawWindow) return null;
  ctx.scale(scale, scale);
  // The expanded Stacked pill overlaps the transcript. Keep it in the
  // header instead of also painting a copy into the outgoing page.
  const pill = panel?.querySelector<HTMLElement>(
    '.llm-mode-switch[data-expanded="true"]',
  );
  const visibility = pill?.style.visibility;
  if (pill) pill.style.visibility = "hidden";
  try {
    ctx.drawWindow(
      win,
      left + win.scrollX,
      top + win.scrollY,
      width,
      height,
      "transparent",
    );
  } finally {
    if (pill) pill.style.visibility = visibility || "";
  }
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.width = width + "px";
  canvas.style.height = height + "px";
  const place = (parent: HTMLElement) => {
    const bounds = parent.getBoundingClientRect();
    canvas.style.left = left - bounds.left + "px";
    canvas.style.top = top - bounds.top + "px";
    if (canvas.parentElement !== parent) parent.append(canvas);
  };
  // Keep the old page in place while navigation loads the new messages.
  place(shell);
  return { canvas, place };
}

/** Push the visible history and transcript together after a successful mode change. */
export async function switchWithChatPagePush(
  host: Element,
  button: HTMLButtonElement,
  toLibrary: boolean,
  navigate: () => Promise<void>,
  history?: { list: HTMLElement; rowsReady: () => Promise<void> },
): Promise<void> {
  const win = host.ownerDocument.defaultView;
  if (
    !win ||
    button.getAttribute("aria-pressed") === "true" ||
    !button.getBoundingClientRect().width ||
    win.matchMedia("(prefers-reduced-motion: reduce)")?.matches
  ) {
    return navigate();
  }
  const transcript = () => host.querySelector<HTMLElement>(".llm-messages");
  const pages: {
    canvas: HTMLCanvasElement;
    place: (parent: HTMLElement) => void;
    getPage: () => HTMLElement | null;
  }[] = [];
  for (const getPage of history
    ? [transcript, () => history.list]
    : [transcript]) {
    try {
      const snapshot = capturePage(getPage(), win);
      if (snapshot) pages.push({ ...snapshot, getPage });
    } catch {
      // Navigation still works when Gecko cannot capture a visible page.
    }
  }
  active.get(host)?.();
  if (!pages.length) return navigate();
  const animations: Animation[] = [];
  const clear = () => {
    for (const page of pages) page.canvas.remove();
    for (const animation of animations) animation.cancel();
    if (active.get(host) === clear) active.delete(host);
  };
  active.set(host, clear);
  let playing = false;
  const selected = () =>
    host.isConnected &&
    active.get(host) === clear &&
    button.getAttribute("aria-pressed") === "true" &&
    transcript()?.closest<HTMLElement>(".llm-panel")?.dataset
      .conversationKind === (toLibrary ? "global" : "paper");
  try {
    await navigate();
    if (!selected()) return;
    // A standalone mode change can remount the transcript before its history loads.
    for (const page of pages) {
      const shell = page.getPage()?.parentElement;
      if (shell) page.place(shell);
    }
    if (history) {
      await history.rowsReady();
      if (!selected()) return;
    }
    const timing = {
      duration: CHAT_MODE_PUSH_MS,
      easing: "cubic-bezier(0.42, 0, 0.58, 1)",
    };
    for (const { canvas, getPage } of pages) {
      const box = getPage();
      if (!box || !box.isConnected) continue;
      const distance = Math.round(box.offsetWidth) * (toLibrary ? 1 : -1);
      if (!distance) continue;
      animations.push(
        canvas.animate(
          [{ transform: "none" }, { transform: `translateX(${-distance}px)` }],
          timing,
        ),
        box.animate(
          [{ transform: `translateX(${distance}px)` }, { transform: "none" }],
          timing,
        ),
      );
    }
    playing = true;
    void Promise.all(animations.map((animation) => animation.finished)).then(
      clear,
      clear,
    );
  } finally {
    if (!playing) clear();
  }
}
