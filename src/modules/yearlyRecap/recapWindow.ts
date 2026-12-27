/**
 * Opens the yearly recap over the chat window, like "What's new": the window
 * behind it dims, and Escape, the ✕ or a click beside it closes it.
 */
import { config } from "../../../package.json";
import { appLogger } from "../../core/logging";
import { isChineseLocale } from "../../utils/i18n";
import { copyTextToClipboard } from "../contextPanel/clipboard";
import {
  copyImageBytesToClipboard,
  pickGeneratedImageSavePath,
} from "../contextPanel/generatedImageRender";
import { openReaderForItem } from "../contextPanel/quoteNavigator";
import { loadRecapData } from "./recapData";
import { createRecapLink } from "./recapLink";
import {
  createLanguageSwitch,
  icon,
  make,
  RecapPlayer,
  type RecapHost,
} from "./recapPlayer";
import { createRecapDots } from "./recapScenes";
import { recapInvitation } from "./recapText";
import { RECAP_MIN_QUESTIONS } from "./recapTypes";

function createHost(doc: Document, win: Window): RecapHost {
  return {
    iconUrl: (name) => `chrome://${config.addonRef}/content/icons/${name}`,
    openLink: (url) => Zotero.launchURL(url),
    report: (err) => appLogger.warn("LLM: yearly recap action failed", err),
    owner: {
      openPaper: async (itemID) => {
        if (!(await openReaderForItem(itemID))) return false;
        (Zotero.getMainWindow() as Window | null)?.focus();
        return true;
      },
      copyLink: (data, near) =>
        copyTextToClipboard(near, createRecapLink(data)),
      copyPicture: async (png) => {
        if (!(await copyImageBytesToClipboard(win, png, "image/png")))
          throw new Error("The clipboard did not take the picture");
      },
      savePicture: async (png, name, title) => {
        const target = await pickGeneratedImageSavePath(doc, name, {
          title,
          filter: { label: "PNG", pattern: "*.png" },
        });
        if (target.status === "cancelled") return false;
        if (target.status !== "selected")
          throw new Error("The save dialog is unavailable");
        await IOUtils.write(target.path, png);
        return true;
      },
    },
  };
}

/** The language picked in a recap, until Zotero closes; else the plugin's. */
let pickedChinese: boolean | null = null;

/** The recap that is open, per chat window. */
const open = new WeakMap<Document, () => void>();

/** Plays the recap of `year` over the chat window `root` belongs to. */
export function playYearlyRecap(root: HTMLElement, year: number): void {
  const doc = root.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win) return;
  open.get(doc)?.();
  let zh = pickedChinese ?? isChineseLocale();
  const words = recapInvitation(year, zh);
  const returnFocus = doc.activeElement as HTMLElement | null;

  const close = make(
    doc,
    "button",
    "llm-recap-icon-button llm-recap-close",
    icon(doc, "close"),
  );
  close.type = "button";
  const message = make(doc, "div", "llm-recap-message", words.loading);
  message.setAttribute("role", "status");
  const panel = make(doc, "div", "llm-recap-panel", message, close);
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.tabIndex = -1;
  const scrim = make(doc, "div", "llm-recap", panel);

  let player: RecapPlayer | null = null;
  const language = createLanguageSwitch(doc, (picked) => {
    if (picked === zh) return;
    zh = pickedChinese = picked;
    showLanguage();
    player?.setChinese(zh);
  });
  const showLanguage = () => {
    const {
      close: closeLabel,
      name,
      language: label,
    } = recapInvitation(year, zh);
    scrim.lang = zh ? "zh-CN" : "en";
    close.setAttribute("aria-label", closeLabel);
    panel.setAttribute("aria-label", name);
    language.show(zh, label);
  };
  showLanguage();
  const dispose = () => {
    if (open.get(doc) !== dispose) return;
    open.delete(doc);
    player?.dispose();
    doc.removeEventListener("keydown", onKeyDown, true);
    win.removeEventListener("unload", dispose);
    scrim.remove();
    if (returnFocus?.isConnected) returnFocus.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") dispose();
    else if (event.key === "Tab") {
      const buttons = (
        Array.from(
          panel.querySelectorAll(
            'button:not(:disabled), a[href]:not([tabindex="-1"])',
          ),
        ) as HTMLElement[]
      ).filter((node) => node.getClientRects().length > 0);
      const active = buttons.indexOf(doc.activeElement as HTMLElement);
      const next = active + (event.shiftKey ? -1 : 1);
      buttons[(next + buttons.length) % buttons.length]?.focus();
    } else if (!player?.onKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  open.set(doc, dispose);
  close.addEventListener("click", dispose);
  scrim.addEventListener("click", (event) => {
    if (event.target === scrim) dispose();
  });
  doc.addEventListener("keydown", onKeyDown, true);
  win.addEventListener("unload", dispose);
  root.append(scrim);
  panel.focus();

  loadRecapData(year)
    .then((data) => {
      if (open.get(doc) !== dispose) return;
      if (data.questions < RECAP_MIN_QUESTIONS) {
        const { few } = createRecapDots(doc, data, zh).text;
        message.replaceChildren(
          make(doc, "h2", "", few.title),
          make(doc, "p", "", few.body),
        );
        return;
      }
      message.remove();
      player = new RecapPlayer(doc, win, panel, createHost(doc, win), data, zh);
      panel.append(language.element, close);
    })
    .catch((err) => {
      appLogger.error("LLM: yearly recap failed", err);
      message.textContent = words.failed;
    });
}
