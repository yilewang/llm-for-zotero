/**
 * "Data from <computer> found" on the chat start page.
 *
 * Shown on a computer where the user never decided about sync, Zotero sync
 * is set up, and another computer's sync file is already in the library.
 * "Sync this computer" turns sync on with the usual choices; API keys only
 * if the user ticks the box, which says where they would be stored (the
 * same choice as Settings > Sync). "Don't sync" hides it for good. Either
 * answer is remembered, so the notice appears at most until the user
 * answers it.
 */
import { appLogger } from "../../core/logging";
import {
  findOtherComputersData,
  isSyncEnabled,
  markJoinNoticeAnswered,
  syncNeverDecided,
  turnSyncOn,
} from "../../services/sync/syncEngine";
import { getZoteroSyncReadiness } from "../../services/sync/zoteroSyncFiles";
import { t } from "../../utils/i18n";
import { openPluginPreferencesTab } from "../../utils/preferencesStartTab";
import { PREFERENCES_PANE_ID } from "./constants";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const RECHECK_MS = 10 * 60 * 1000;

let found: { at: number; names: Promise<string[]> } | null = null;

function shouldOffer(): boolean {
  return (
    !isSyncEnabled() && syncNeverDecided() && getZoteroSyncReadiness().ready
  );
}

/** Other computers' names, looked up at most every ten minutes. */
function otherComputers(): Promise<string[]> {
  if (!found || Date.now() - found.at > RECHECK_MS) {
    found = {
      at: Date.now(),
      names: findOtherComputersData().catch((err) => {
        appLogger.warn("LLM sync: looking for other computers failed", err);
        return [];
      }),
    };
  }
  return found.names;
}

function make<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as HTMLElementTagNameMap[K];
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildNotice(doc: Document, name: string): HTMLElement {
  const notice = make(doc, "div", "llm-sync-join-notice");
  notice.setAttribute("role", "status");
  const title = make(
    doc,
    "b",
    "",
    t('Data from "{name}" found').replace("{name}", name),
  );
  const text = make(
    doc,
    "span",
    "llm-sync-join-notice-text",
    t(
      "Chats, skills, memory and settings from your other computer are in your Zotero library. Sync this computer too?",
    ),
  );
  const keys = make(doc, "div", "llm-sync-join-notice-keys");
  const keysLabel = make(doc, "label");
  const keysBox = make(doc, "input");
  keysBox.type = "checkbox";
  keysLabel.append(keysBox, doc.createTextNode(t("Also sync API keys")));
  keys.append(
    keysLabel,
    make(
      doc,
      "span",
      "llm-sync-join-notice-hint",
      t("Stored in your Zotero storage or WebDAV, next to your PDFs."),
    ),
  );
  const actions = make(doc, "div", "llm-sync-join-notice-actions");
  const yes = make(doc, "button", "", t("Sync this computer"));
  yes.type = "button";
  yes.dataset.primary = "true";
  const no = make(doc, "button", "", t("Don't sync"));
  no.type = "button";
  yes.addEventListener("click", () => {
    markJoinNoticeAnswered();
    yes.disabled = true;
    no.disabled = true;
    keysBox.disabled = true;
    const apiKeys = keysBox.checked;
    void turnSyncOn({ data: true, mineru: true, apiKeys })
      .catch((err) => appLogger.error("LLM sync: turning on failed", err))
      .finally(() => {
        keys.remove();
        text.textContent = [
          t("Sync is on."),
          apiKeys
            ? t("API keys sync too.")
            : t("API keys stay on this computer."),
          t("You can change what syncs in the Sync settings."),
        ].join(" ");
        const open = make(doc, "button", "", t("Open sync settings"));
        open.type = "button";
        open.addEventListener("click", () =>
          openPluginPreferencesTab(PREFERENCES_PANE_ID, "sync"),
        );
        actions.replaceChildren(open);
      });
  });
  no.addEventListener("click", () => {
    markJoinNoticeAnswered();
    notice.remove();
  });
  actions.append(yes, no);
  notice.append(title, text, keys, actions);
  return notice;
}

/**
 * Puts the notice at the top of the start page in `chatBox`, if it applies.
 * The lookup is asynchronous; the notice is added only if the same start
 * page is still showing when it finishes.
 */
export function mountSyncJoinNotice(chatBox: Element): void {
  try {
    if (!shouldOffer()) return;
  } catch {
    return;
  }
  const page = chatBox.querySelector(
    ".llm-start-page, .llm-standalone-start-page",
  );
  if (!page) return;
  void otherComputers().then((names) => {
    if (!names.length || !page.isConnected || !shouldOffer()) return;
    if (page.querySelector(".llm-sync-join-notice")) return;
    const doc = page.ownerDocument;
    if (!doc) return;
    page.insertBefore(buildNotice(doc, names[0]), page.firstChild);
  });
}
