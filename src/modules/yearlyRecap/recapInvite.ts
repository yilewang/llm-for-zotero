/**
 * How people reach the yearly recap: a card on every new-chat page in December
 * and January, until they close it, and a row in Settings > Usage all year.
 */
import { appLogger } from "../../core/logging";
import { isChineseLocale } from "../../utils/i18n";
import {
  countRecapQuestions,
  dismissRecapCard,
  isRecapCardDue,
  loadRecapHeadline,
  recapYear,
} from "./recapData";
import { drawDots } from "./recapDots";
import { htmlCanvas, layRecapFlower } from "./recapScenes";
import { recapInvitation } from "./recapText";
import { RECAP_MIN_QUESTIONS } from "./recapTypes";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const FLOWER_SIZE = 84;
const FRAME_MS = 33;

type RecapOpener = (year: number, source: Document) => void;

let opener: RecapOpener | null = null;
let clock = () => new Date();
let headline: { year: number; at: number; load: Promise<Headline> } | null =
  null;

const START_PAGE = ".llm-start-page, .llm-standalone-start-page";

type Headline = Awaited<ReturnType<typeof loadRecapHeadline>>;

const HEADLINE_MS = 10 * 60 * 1000;

/** The chat window registers itself as the place the recap plays in. */
export function setYearlyRecapOpener(open: RecapOpener | null): void {
  opener = open;
}

/** Lets a test choose the date. */
export function setYearlyRecapClockForTest(now: (() => Date) | null): void {
  clock = now || (() => new Date());
  headline = null;
}

function loadHeadline(year: number): Promise<Headline> {
  if (
    !headline ||
    headline.year !== year ||
    Date.now() - headline.at > HEADLINE_MS
  )
    headline = { year, at: Date.now(), load: loadRecapHeadline(year) };
  return headline.load;
}

function growFlower(canvas: HTMLCanvasElement): void {
  const doc = canvas.ownerDocument;
  const win = doc?.defaultView;
  const g = canvas.getContext("2d");
  if (!doc || !win || !g) return;
  const ratio = Math.min(3, win.devicePixelRatio || 1);
  const side = Math.round(FLOWER_SIZE * ratio);
  canvas.width = side;
  canvas.height = side;
  const units = 200;
  const dots = layRecapFlower(units);
  const paint = (t: number) => {
    const scale = canvas.width / units;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.clearRect(0, 0, units, units);
    drawDots(g, dots, t, 1);
  };
  paint(1);
  if (win.matchMedia("(prefers-reduced-motion: reduce)")?.matches) return;
  let last = 0;
  const tick = (now: number) => {
    // The start page is replaced by the first message; the flower ends then.
    if (!canvas.isConnected) return;
    if (now - last > FRAME_MS) {
      last = now;
      paint(now / 1000);
    }
    win.requestAnimationFrame(tick);
  };
  win.requestAnimationFrame(tick);
}

function buildCard(doc: Document, year: number, counts: Headline): HTMLElement {
  const words = recapInvitation(year, isChineseLocale());
  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    text = "",
  ) => {
    const node = doc.createElementNS(HTML_NS, tag) as HTMLElementTagNameMap[K];
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const card = make("div", "llm-recap-card");
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", words.ready);
  const canvas = htmlCanvas(doc);
  canvas.setAttribute("aria-hidden", "true");
  const watch = make("button", "llm-recap-card-watch", words.watch);
  watch.type = "button";
  const hide = make("button", "llm-recap-card-hide");
  hide.type = "button";
  hide.setAttribute("aria-label", words.hide);
  const text = make("div", "llm-recap-card-text");
  text.append(
    make("b", "", words.ready),
    make("span", "", words.counts(counts)),
    watch,
  );
  card.append(canvas, text, hide);
  hide.addEventListener("click", () => {
    dismissRecapCard(year);
    // The same card can be showing beside a PDF and in a chat window.
    for (const node of Array.from(doc.querySelectorAll(".llm-recap-card")))
      (node as Element).remove();
    for (const page of Array.from(doc.querySelectorAll(".llm-recap-invited")))
      (page as Element).classList.remove("llm-recap-invited");
  });
  watch.addEventListener("click", () => openYearlyRecap(year, doc));
  return card;
}

export function openYearlyRecap(year: number, source: Document): void {
  opener?.(year, source);
}

/** Puts the card above the tips of the start page in `chatBox`, if it is due. */
export function mountYearlyRecapCard(chatBox: Element): void {
  const now = clock();
  if (!isRecapCardDue(now)) return;
  const page = chatBox.querySelector(START_PAGE);
  if (page) invite(page, now);
}

/**
 * Counts again after rows were added to the usage ledger, and corrects the
 * cards already showing. A page that had too few questions gets its card.
 */
export function refreshYearlyRecapCards(): void {
  headline = null;
  const now = clock();
  if (!isRecapCardDue(now)) return;
  // Main windows, the chat window and chats torn out of it.
  const windows = Services.wm.getEnumerator("");
  while (windows.hasMoreElements()) {
    const { document } = windows.getNext() as unknown as Window;
    for (const page of Array.from(document.querySelectorAll(START_PAGE)))
      invite(page as Element, now);
  }
}

function invite(page: Element, now: Date): void {
  const year = recapYear(now);
  const load = loadHeadline(year);
  void load
    .then((counts) => {
      // Rows were added while this was counting; the newer count follows.
      if (headline?.load !== load) return;
      if (counts.questions < RECAP_MIN_QUESTIONS) return;
      if (!page.isConnected || !isRecapCardDue(now)) return;
      const shown = page.querySelector(".llm-recap-card-text > span");
      if (shown) {
        shown.textContent = recapInvitation(year, isChineseLocale()).counts(
          counts,
        );
        return;
      }
      const card = buildCard(page.ownerDocument!, year, counts);
      const tips = page.querySelector(".llm-start-page-tips");
      page.classList.add("llm-recap-invited");
      if (tips) tips.before(card);
      else page.append(card);
      growFlower(card.querySelector("canvas") as HTMLCanvasElement);
    })
    .catch((err) => appLogger.warn("LLM: yearly recap card failed", err));
}

/** The year Settings > Usage offers, or null when there is nothing in it. */
export async function loadOfferedRecapYear(): Promise<number | null> {
  const year = recapYear(clock());
  return (await countRecapQuestions(year)) > 0 ? year : null;
}
