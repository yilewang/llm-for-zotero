import { config } from "../../package.json";

/**
 * Lets other code open the plugin preferences on a chosen tab, optionally
 * scrolled to one section of it. A request made before the pane loads is
 * read once by the pane's init and cleared; if the pane is already open, its
 * tab button is clicked and the section revealed there instead.
 */
const REQUEST_TTL_MS = 10000;
const SECTION_HIGHLIGHT_MS = 1600;

/** Tells a section it is about to be shown, so it can open its content. */
export const PREFERENCES_REVEAL_EVENT = "llm-pref-reveal";

export type PreferencesTarget = {
  tab: string;
  /** Element id, without the addon prefix, of the section to scroll to. */
  section?: string;
};

let requested: (PreferencesTarget & { at: number }) | null = null;

export function consumeRequestedPreferencesTarget(): PreferencesTarget | null {
  const request = requested;
  requested = null;
  if (!request || Date.now() - request.at > REQUEST_TTL_MS) return null;
  return { tab: request.tab, section: request.section };
}

/**
 * Scrolls the section into view and rings it briefly. A section whose content
 * renders after the pane opens (the Memory card) is revealed once it has
 * content, so the scroll lands on the finished card.
 */
export function revealPreferencesSection(doc: Document, section: string): void {
  const element = doc.getElementById(`${config.addonRef}-${section}`);
  const win = doc.defaultView;
  if (!element || !win) return;
  const reveal = () => {
    element.dispatchEvent(new win.CustomEvent(PREFERENCES_REVEAL_EVENT));
    // The tab bar stays pinned at the top while the pane scrolls; stop the
    // section below it, not under it.
    const tabBar = doc.getElementById(`${config.addonRef}-pref-tab-bar`);
    const barHeight = tabBar?.getBoundingClientRect().height ?? 0;
    element.style.scrollMarginTop = `${Math.ceil(barHeight) + 12}px`;
    element.scrollIntoView({ block: "start", behavior: "smooth" });
    element.setAttribute("data-pref-highlight", "true");
    win.setTimeout(
      () => element.removeAttribute("data-pref-highlight"),
      SECTION_HIGHLIGHT_MS,
    );
  };
  if (element.childElementCount > 0) {
    reveal();
    return;
  }
  const observer = new win.MutationObserver(() => {
    if (element.childElementCount === 0) return;
    observer.disconnect();
    reveal();
  });
  observer.observe(element, { childList: true });
}

function openPreferencesWindowDocuments(): Document[] {
  const docs: Document[] = [];
  try {
    const wm = (
      globalThis as unknown as {
        Services?: {
          wm?: { getEnumerator(type: string): Iterable<Window> & object };
        };
      }
    ).Services?.wm;
    if (!wm) return docs;
    const windows = wm.getEnumerator("zotero:pref") as unknown as {
      hasMoreElements(): boolean;
      getNext(): Window;
    };
    while (windows.hasMoreElements()) docs.push(windows.getNext().document);
  } catch (_err) {
    void _err;
  }
  return docs;
}

function showInOpenPreferences(target: PreferencesTarget): boolean {
  for (const doc of openPreferencesWindowDocuments()) {
    const bar = doc.getElementById(`${config.addonRef}-pref-tab-bar`);
    const button = bar?.querySelector(
      `[data-pref-tab="${target.tab}"]`,
    ) as HTMLElement | null;
    if (!button) continue;
    button.click();
    if (target.section) revealPreferencesSection(doc, target.section);
    return true;
  }
  return false;
}

export function openPluginPreferencesTab(
  paneId: string,
  tab: string,
  section?: string,
): void {
  requested = { tab, section, at: Date.now() };
  Zotero.Utilities.Internal.openPreferences(paneId);
  if (showInOpenPreferences({ tab, section })) requested = null;
}
