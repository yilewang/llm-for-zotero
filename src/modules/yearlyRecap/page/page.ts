/**
 * The web page behind a shared recap link. It plays the recap from the
 * numbers in the link, with a button to the plugin in its corner.
 *
 * `npm run build:recap-page` makes it one HTML file for the website.
 */
import { readRecapLink } from "../recapLink";
import {
  createGetPlugin,
  createLanguageSwitch,
  createPluginLink,
  make,
  RecapPlayer,
} from "../recapPlayer";
import { sharedRecapWords } from "../recapText";

/** The plugin's icons as data addresses, filled in by the build. */
declare const __recapIcons__: Record<string, string>;

const cut = document.getElementById("cut")!;
const panel = document.getElementById("panel")!;
let zh = /^zh\b/i.test(navigator.language);
let player: RecapPlayer | null = null;

const language = createLanguageSwitch(document, (picked) => {
  if (picked === zh) return;
  zh = picked;
  showWords();
  player?.setChinese(zh);
});

let year: number | null = null;
let corner: HTMLElement | null = null;

function showWords(): void {
  const words = sharedRecapWords(zh);
  document.documentElement.lang = zh ? "zh-CN" : "en";
  document.title = year ? words.pageTitle(year) : words.cut;
  language.show(zh, words.language);
  corner?.remove();
  corner = null;
  cut.replaceChildren();
  if (!year) {
    cut.append(
      make(document, "h1", "", words.cut),
      make(document, "p", "", words.cutHelp),
      createGetPlugin(document, zh),
    );
    return;
  }
  const logo = make(document, "img");
  logo.src = __recapIcons__["icon.svg"];
  logo.alt = "";
  corner = createPluginLink(
    document,
    zh,
    "llm-recap-corner",
    logo,
    words.getByName,
  );
  panel.append(corner);
}

function open(): void {
  const data = readRecapLink(location.hash);
  player?.dispose();
  player = null;
  year = data?.year ?? null;
  document.body.classList.toggle("is-cut", !data);
  showWords();
  if (!data) return;
  player = new RecapPlayer(
    document,
    window,
    panel,
    {
      iconUrl: (name) => __recapIcons__[name],
      openLink: (url) => window.open(url, "_blank", "noopener"),
      report: (error) => console.error(error),
      owner: null,
    },
    data,
    zh,
  );
  panel.append(language.element);
}

document.addEventListener("keydown", (event) => {
  if (player?.onKey(event)) event.preventDefault();
});
window.addEventListener("hashchange", open);
open();
