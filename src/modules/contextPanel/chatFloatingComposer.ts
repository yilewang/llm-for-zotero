// The shortcut chips and the composer float over the bottom of the chat, and
// the chat runs on behind them. CSS reads their heights from these properties
// to pull them up over the chat, to fade the text that goes behind them, and
// to keep the last message and the jump button clear of them. The sidebar
// also reads how far the composer text box has grown past one line, and
// shortens the chat by that much so the panel keeps its height. A shortcut row
// the user has hidden gives its height to the chat for the same reason.
const SHORTCUTS_PROPERTY = "--llm-shortcuts-overlay";
const HIDDEN_SHORTCUTS_PROPERTY = "--llm-hidden-shortcuts";
const COMPOSER_PROPERTY = "--llm-composer-overlay";
const GROWTH_PROPERTY = "--llm-composer-growth";

export function bindFloatingComposer({
  panel,
  shortcuts,
  composer,
}: {
  panel: HTMLElement;
  shortcuts: HTMLElement;
  composer: HTMLElement;
}): { sync: () => void; dispose: () => void } {
  const win = panel.ownerDocument.defaultView as
    | (Window & typeof globalThis)
    | null;
  const write = (name: string, value: string) => {
    if (panel.style.getPropertyValue(name) !== value)
      panel.style.setProperty(name, value);
  };
  // Measure everything before writing so each read can reuse the same layout.
  const sync = () => {
    // An empty shortcuts row is hidden and measures 0. Inline editing moves
    // the composer into a message; then nothing floats over the chat.
    const height = (node: HTMLElement) =>
      node.parentElement === panel
        ? Math.round(node.getBoundingClientRect().height)
        : 0;
    // A row the user has hidden keeps its height but floats over nothing.
    const rowHeight = height(shortcuts);
    const hiddenByUser = panel.dataset.shortcutsHidden === "true";
    const shortcutsHeight = hiddenByUser ? 0 : rowHeight;
    const composerHeight = height(composer);
    // Text box height above its one-line min-height; 0 when it does not float.
    const input = composer.querySelector<HTMLElement>(".llm-input");
    let growth = 0;
    if (input && composer.parentElement === panel) {
      const minHeight = Number.parseFloat(
        win?.getComputedStyle(input)?.minHeight ?? "",
      );
      if (Number.isFinite(minHeight))
        growth = Math.max(
          0,
          Math.round(input.getBoundingClientRect().height - minHeight),
        );
    }
    const hasRow = String(shortcutsHeight > 0);
    if (panel.dataset.shortcutsFloating !== hasRow)
      panel.dataset.shortcutsFloating = hasRow;
    write(SHORTCUTS_PROPERTY, `${shortcutsHeight}px`);
    write(HIDDEN_SHORTCUTS_PROPERTY, `${hiddenByUser ? rowHeight : 0}px`);
    write(COMPOSER_PROPERTY, `${composerHeight}px`);
    write(GROWTH_PROPERTY, `${growth}px`);
  };
  const resizeObserver = win?.ResizeObserver
    ? new win.ResizeObserver(sync)
    : null;
  resizeObserver?.observe(shortcuts);
  resizeObserver?.observe(composer);
  const inputBox = composer.querySelector<HTMLElement>(".llm-input");
  if (inputBox) resizeObserver?.observe(inputBox);
  const mutationObserver = win?.MutationObserver
    ? new win.MutationObserver(sync)
    : null;
  mutationObserver?.observe(panel, { childList: true });
  sync();
  return {
    sync,
    dispose: () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      delete panel.dataset.shortcutsFloating;
      panel.style.removeProperty(SHORTCUTS_PROPERTY);
      panel.style.removeProperty(HIDDEN_SHORTCUTS_PROPERTY);
      panel.style.removeProperty(COMPOSER_PROPERTY);
      panel.style.removeProperty(GROWTH_PROPERTY);
    },
  };
}
