/**
 * The recap itself, page by page: the words of a page are ordinary text, and
 * the picture is a canvas of moving dots.
 *
 * It plays in the chat window and on the web page behind a shared link, so
 * everything that needs Zotero comes in through `RecapHost`.
 */
import {
  RECAP_COFFEE_LABEL,
  RECAP_COFFEE_URL,
  RECAP_CONTRIBUTORS,
  RECAP_MAKER,
  RECAP_SUPPORTERS,
  RECAP_WITHOUT_PROFILE,
} from "./recapCredits";
import type { RecapData, RecapPaper } from "./recapTypes";
import { newPlacedDot, placeDot, RECAP_PALE, TAU } from "./recapDots";
import {
  createRecapDots,
  createRecapPicture,
  describeRecapPicture,
  htmlCanvas,
  layRecapScene,
  RECAP_BACKGROUND,
  RECAP_PICTURE,
  recapDotUnit,
  recapPages,
  type RecapDots,
  type RecapScene,
} from "./recapScenes";
import { drawRecapShapes, type RecapShapes } from "./recapShapes";
import {
  RECAP_WEBSITE_LABEL,
  RECAP_WEBSITE_URL,
  sharedRecapWords,
  type RecapPageId,
} from "./recapText";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const PAGE_MS = 7500;
const TRAVEL_MS = 1700;
/** About 30 pictures a second once a page has settled. */
const FRAME_MS = 30;
/** How close a hint may come to the edge of the recap. */
const HINT_EDGE = 8;
const TOAST_MS = 2800;

/** The shapes of the play before, so that the next one looks different. */
let lastShapes: RecapShapes | null = null;
const HOT = "#ff9a6b";

const ICONS = {
  pause: "M7 5v10M13 5v10",
  play: "M7 4.5v11l8.5-5.5z",
  previous: "M12.5 4.5 7 10l5.5 5.5",
  next: "M7.5 4.5 13 10l-5.5 5.5",
  close: "M5 5l10 10M15 5 5 15",
};

/** What the recap needs from where it plays. */
export type RecapHost = {
  iconUrl: (name: string) => string;
  openLink: (url: string) => void;
  report: (error: unknown) => void;
  /** What the owner can do with it; null for a friend with the link. */
  owner: {
    openPaper: (itemID: number) => Promise<boolean>;
    copyLink: (data: RecapData, near: HTMLElement) => Promise<void>;
    copyPicture: (png: Uint8Array) => Promise<void>;
    /** False when the user changed their mind. */
    savePicture: (
      png: Uint8Array,
      name: string,
      title: string,
    ) => Promise<boolean>;
  } | null;
};

type Child = Node | string | null | false | undefined;

export function make<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className = "",
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as HTMLElementTagNameMap[K];
  if (className) node.className = className;
  node.append(...children.filter((child): child is Node | string => !!child));
  return node;
}

export function icon(doc: Document, name: keyof typeof ICONS): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg") as SVGElement;
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", ICONS[name]);
  if (name === "play") path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}

/** A link that leads a friend to the plugin's website. */
export function createPluginLink(
  doc: Document,
  zh: boolean,
  className: string,
  ...children: Child[]
): HTMLAnchorElement {
  const link = make(doc, "a", className, ...children);
  link.href = sharedRecapWords(zh).url;
  link.target = "_blank";
  link.rel = "noopener";
  return link;
}

/** The yellow button to the plugin; a phone cannot install it. */
export function createGetPlugin(doc: Document, zh: boolean): HTMLAnchorElement {
  const words = sharedRecapWords(zh);
  return createPluginLink(
    doc,
    zh,
    "llm-recap-get",
    make(doc, "span", "llm-recap-get-computer", words.get),
    make(doc, "span", "llm-recap-get-phone", words.see),
  );
}

type Dot = { x: number; y: number; r: number; a: number; c: string };

const ease = (k: number) =>
  k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;

/** Pages whose dots move in order, so figures stay readable on the way. */
const IN_ORDER = new Set<RecapPageId>(["year", "cover", "share", "first"]);
const STARRY = new Set<RecapPageId>(["first", "runtimes"]);

export class RecapPlayer {
  private readonly stage: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D;
  private readonly head: HTMLElement;
  private readonly extra: HTMLElement;
  private readonly foot: HTMLElement;
  private readonly brand: HTMLElement;
  private readonly count: HTMLElement;
  private readonly toast: HTMLElement;
  private readonly back: HTMLButtonElement;
  private readonly forward: HTMLButtonElement;
  private readonly playPause: HTMLButtonElement;
  private dots: RecapDots;
  private readonly pages: RecapPageId[];
  private readonly still: boolean;
  private readonly resize: ResizeObserver;

  private at = 0;
  private width = 0;
  private height = 0;
  private live: Dot[] = [];
  private order: number[] = [];
  private stars: number[][] = [];
  private frame = 0;
  private toastTimer = 0;
  private shownFor = 0;
  private lastTick = 0;
  private paused: boolean;
  private paint: (progress: number, seconds: number) => void = () => undefined;
  private startedAt = 0;
  private lastPaint = 0;
  private seed = 9;

  constructor(
    private readonly doc: Document,
    private readonly win: Window,
    parent: HTMLElement,
    private readonly host: RecapHost,
    data: RecapData,
    private zh: boolean,
  ) {
    lastShapes = drawRecapShapes(lastShapes);
    this.dots = createRecapDots(doc, data, zh, lastShapes, !host.owner);
    this.pages = recapPages(data);
    this.still = !!win.matchMedia("(prefers-reduced-motion: reduce)")?.matches;
    this.paused = this.still;

    this.canvas = htmlCanvas(doc);
    this.canvas.setAttribute("aria-hidden", "true");
    this.g = this.canvas.getContext("2d")!;
    this.head = make(doc, "div", "llm-recap-head");
    this.head.setAttribute("aria-live", "polite");
    this.extra = make(doc, "div", "llm-recap-extra");
    this.foot = make(doc, "div", "llm-recap-foot");
    this.brand = make(doc, "div", "llm-recap-brand", this.createBrand());
    this.count = make(doc, "span", "llm-recap-count");
    this.toast = make(doc, "div", "llm-recap-toast");
    this.toast.setAttribute("role", "status");
    this.toast.hidden = true;
    const { text } = this.dots;
    this.back = this.createButton("previous", text.previous, () =>
      this.show(this.at - 1),
    );
    this.playPause = this.createButton("pause", text.pause, () =>
      this.setPaused(!this.paused),
    );
    this.forward = this.createButton("next", text.next, () =>
      this.show(this.at + 1),
    );
    this.stage = make(
      doc,
      "div",
      "llm-recap-stage",
      this.canvas,
      this.head,
      this.extra,
      this.foot,
      this.brand,
      make(
        doc,
        "div",
        "llm-recap-nav",
        this.count,
        this.back,
        this.playPause,
        this.forward,
      ),
      this.toast,
    );
    this.stage.addEventListener("click", (event) => this.onClick(event));
    parent.append(this.stage);
    this.setPaused(this.paused);
    this.measure();
    this.show(0);

    const { ResizeObserver: Observer } = win as unknown as {
      ResizeObserver: typeof ResizeObserver;
    };
    this.resize = new Observer(() => {
      if (
        this.stage.clientWidth === this.width &&
        this.stage.clientHeight === this.height
      )
        return;
      this.measure();
      this.show(this.at, true);
    });
    this.resize.observe(this.stage);
  }

  dispose(): void {
    this.win.cancelAnimationFrame(this.frame);
    this.win.clearTimeout(this.toastTimer);
    this.resize.disconnect();
    this.stage.remove();
  }

  /** The same page, in the other language. */
  setChinese(zh: boolean): void {
    this.zh = zh;
    this.dots = createRecapDots(
      this.doc,
      this.dots.data,
      zh,
      this.dots.shapes,
      !this.host.owner,
    );
    const { text } = this.dots;
    this.back.setAttribute("aria-label", text.previous);
    this.forward.setAttribute("aria-label", text.next);
    this.setPaused(this.paused);
    this.show(this.at, true);
  }

  /** True when the key was one of the recap's own. */
  onKey(event: KeyboardEvent): boolean {
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    if (event.key === "ArrowRight") this.show(this.at + 1);
    else if (event.key === "ArrowLeft") this.show(this.at - 1);
    else if (
      event.key === " " &&
      !(event.target as Element | null)?.closest?.("button, a")
    )
      this.setPaused(!this.paused);
    else return false;
    return true;
  }

  // ----------------------------------------------------------- the stage

  private createButton(
    name: keyof typeof ICONS,
    label: string,
    run: () => void,
  ): HTMLButtonElement {
    const button = make(
      this.doc,
      "button",
      "llm-recap-icon-button",
      icon(this.doc, name),
    );
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.addEventListener("click", run);
    return button;
  }

  private createPill(
    label: string,
    run: () => void | Promise<void>,
    quiet = false,
    /** For where the label has no room. */
    short = "",
  ): HTMLButtonElement {
    const button = make(
      this.doc,
      "button",
      `llm-recap-pill${quiet ? " llm-recap-pill-quiet" : ""}`,
      ...(short
        ? [
            make(this.doc, "span", "llm-recap-long", label),
            make(this.doc, "span", "llm-recap-short", short),
          ]
        : [label]),
    );
    if (short) button.setAttribute("aria-label", label);
    button.type = "button";
    button.addEventListener("click", () => {
      // The page stays while the user is doing something on it.
      this.setPaused(true);
      void Promise.resolve()
        .then(run)
        .catch((err) => {
          this.host.report(err);
          this.say(this.dots.text.failed);
        });
    });
    return button;
  }

  private createLogo(name: string, alt: string): HTMLImageElement {
    const image = make(this.doc, "img");
    image.src = this.host.iconUrl(name);
    image.alt = alt;
    return image;
  }

  /** The start page's jumping title, with the website under it. */
  private createBrand(): DocumentFragment {
    const { doc } = this;
    const fragment = doc.createDocumentFragment();
    const name = make(doc, "b");
    name.setAttribute("aria-label", "LLM-for-Zotero");
    [..."LLM-for-Zotero"].forEach((letter, i) => {
      const span = make(doc, "span", "llm-recap-letter", letter);
      span.style.setProperty("--i", String(i));
      span.setAttribute("aria-hidden", "true");
      name.append(span);
    });
    fragment.append(
      this.createLogo("icon.svg", ""),
      name,
      this.createLink(RECAP_WEBSITE_URL, "", RECAP_WEBSITE_LABEL),
    );
    return fragment;
  }

  /** A link that opens in the browser. */
  private createLink(
    url: string,
    className: string,
    ...children: Child[]
  ): HTMLAnchorElement {
    const link = make(this.doc, "a", className, ...children);
    link.href = url;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      this.setPaused(true);
      this.host.openLink(url);
    });
    return link;
  }

  /** `anchor` with a hint centred above it, moved in where it would be cut. */
  private createHinted(
    anchor: HTMLElement,
    className: string,
    ...hint: Child[]
  ): HTMLElement {
    const bubble = make(this.doc, "span", "llm-recap-hint", ...hint);
    const hinted = make(
      this.doc,
      "span",
      `llm-recap-hinted ${className}`,
      anchor,
      bubble,
    );
    const place = () => {
      bubble.style.removeProperty("--shift");
      const { left, right } = bubble.getBoundingClientRect();
      const stage = this.stage.getBoundingClientRect();
      const shift =
        Math.max(0, stage.left + HINT_EDGE - left) -
        Math.max(0, right - stage.right + HINT_EDGE);
      bubble.style.setProperty("--shift", `${shift}px`);
    };
    hinted.addEventListener("mouseenter", place);
    hinted.addEventListener("focusin", place);
    return hinted;
  }

  private random(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  /** Fits the canvas to the stage; the dots start below its edge. */
  private measure(): void {
    this.width = this.stage.clientWidth;
    this.height = this.stage.clientHeight;
    const ratio = Math.min(3, this.win.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.round(this.width * ratio));
    this.canvas.height = Math.max(1, Math.round(this.height * ratio));
    this.g.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.seed = 9;
    this.live = Array.from({ length: this.dots.capacity }, () => ({
      x: this.random() * this.width,
      y: this.height + 20 + this.random() * 80,
      r: 1.5,
      a: 0,
      c: RECAP_PALE,
    }));
    this.stars = Array.from({ length: 70 }, () => [
      this.random(),
      this.random(),
      this.random(),
      0.5 + this.random() * 1.4,
    ]);
    this.order = this.live
      .map((_, i) => ({ i, key: this.random() }))
      .sort((a, b) => a.key - b.key)
      .map(({ i }) => i);
  }

  private setPaused(paused: boolean): void {
    this.paused = paused;
    const { text } = this.dots;
    this.playPause.replaceChildren(icon(this.doc, paused ? "play" : "pause"));
    this.playPause.setAttribute("aria-label", paused ? text.play : text.pause);
  }

  private say(message: string): void {
    this.win.clearTimeout(this.toastTimer);
    this.toast.textContent = message;
    this.toast.hidden = false;
    this.toastTimer = this.win.setTimeout(() => {
      this.toast.hidden = true;
    }, TOAST_MS);
  }

  private onClick(event: MouseEvent): void {
    const target = event.target as Element | null;
    if (target?.closest?.("button, a, .llm-recap-brand, .llm-recap-hinted"))
      return;
    // Selecting a title to copy it is not a page turn.
    if (String(this.win.getSelection() || "")) return;
    const rect = this.stage.getBoundingClientRect();
    const back = (event.clientX - rect.left) / rect.width < 0.3;
    this.show(this.at + (back ? -1 : 1));
  }

  // ----------------------------------------------------------- the pages

  private show(index: number, settled = false): void {
    this.at = Math.max(0, Math.min(this.pages.length - 1, index));
    this.shownFor = 0;
    const id = this.pages[this.at];
    const { text } = this.dots;
    this.stage.dataset.page = id;
    this.count.textContent = text.of(this.at + 1, this.pages.length);
    this.back.disabled = this.at === 0;
    this.forward.disabled = this.at === this.pages.length - 1;
    this.toast.hidden = true;

    const words = text.page(id, recapDotUnit(this.dots, id));
    this.head.replaceChildren(
      ...(id === "cover" ? [this.createLogos()] : []),
      make(this.doc, "h2", "", words.title),
      make(
        this.doc,
        "p",
        id === "first" ? "llm-recap-question" : "",
        words.body,
      ),
    );
    if (id === "share") {
      this.head.append(this.createCredits());
      this.foot.replaceChildren(
        make(this.doc, "span", "llm-recap-note", words.note),
        ...(this.host.owner ? [this.createSupport()] : []),
      );
    } else this.foot.textContent = words.note;
    this.extra.replaceChildren(...this.createExtra(id));

    const wide = this.width >= this.height;
    const extra = this.extra.offsetHeight;
    const below = this.head.offsetTop + this.head.offsetHeight + 20;
    // The share picture has the right side to itself, from the language switch
    // down to the page buttons.
    const top = id === "share" ? 48 : 44;
    const under = id === "share" ? 56 : extra ? extra + 100 : 84;
    const box = wide
      ? {
          x: this.width * 0.46,
          y: top,
          w: this.width * 0.54 - 48,
          h: this.height - top - under,
        }
      : {
          x: 24,
          y: below,
          w: this.width - 48,
          h: this.height - below - (extra ? extra + 92 : 76),
        };
    box.w = Math.max(80, box.w);
    box.h = Math.max(80, box.h);
    const scene = layRecapScene(this.dots, id, box, wide);
    this.brand.hidden = !scene.picture;
    if (scene.picture) {
      const { x, y, scale } = scene.picture;
      this.brand.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      this.stage.style.setProperty(
        "--picture",
        `${RECAP_PICTURE.width * scale}px`,
      );
    }
    this.play(id, scene, settled);
  }

  private createLogos(): HTMLElement {
    const { doc } = this;
    const plus = make(doc, "i", "", "+");
    plus.setAttribute("aria-hidden", "true");
    return make(
      doc,
      "div",
      "llm-recap-logos",
      this.createLogo("zotero.png", "Zotero"),
      plus,
      this.createLogo("icon.svg", "LLM-for-Zotero"),
    );
  }

  private createCredits(): HTMLElement {
    const { doc } = this;
    const { credits } = this.dots.text;
    const person = (login: string, name: string, className: string) => {
      const picture = this.createLogo(`contributors/${login}.jpg`, name);
      if (RECAP_WITHOUT_PROFILE.has(login))
        return this.createHinted(picture, className, name);
      const link = this.createLink(`https://github.com/${login}`, "", picture);
      // Thirty stops on the way to the buttons would be too many.
      link.tabIndex = -1;
      return this.createHinted(link, className, name);
    };
    const { login, name } = RECAP_MAKER;
    return make(
      doc,
      "div",
      "llm-recap-credits",
      make(
        doc,
        "div",
        "llm-recap-maker",
        person(login, name, "llm-recap-person"),
        make(
          doc,
          "div",
          "",
          credits.before && make(doc, "p", "", credits.before),
          make(doc, "b", "", name),
          make(doc, "p", "", credits.after),
        ),
      ),
      make(
        doc,
        "div",
        "llm-recap-people",
        ...RECAP_CONTRIBUTORS.map((one) =>
          person(one, one, "llm-recap-person"),
        ),
      ),
      make(
        doc,
        "p",
        "llm-recap-thanks",
        credits.thanks,
        ...RECAP_SUPPORTERS.flatMap((one, i) => [
          i > 0 && credits.between,
          make(doc, "span", "", one),
        ]),
        credits.others,
      ),
    );
  }

  private createSupport(): HTMLElement {
    const { doc } = this;
    const { credits } = this.dots.text;
    const alipay = make(doc, "button", "llm-recap-give", credits.alipay);
    alipay.type = "button";
    return make(
      doc,
      "span",
      "llm-recap-support",
      make(doc, "span", "llm-recap-note", credits.support),
      this.createHinted(
        this.createLink(RECAP_COFFEE_URL, "llm-recap-give", credits.coffee),
        "",
        RECAP_COFFEE_LABEL,
      ),
      this.createHinted(
        alipay,
        "llm-recap-alipay",
        this.createLogo("recap-alipay.svg", ""),
        credits.scan,
      ),
    );
  }

  private createExtra(id: RecapPageId): HTMLElement[] {
    const { data, text } = this.dots;
    const { facts } = text;
    if (id === "first" && data.first) {
      const { at, model, later, paper } = data.first;
      const asked: Array<[string, string]> = [
        [text.when(at), facts.asked],
        [model, facts.answeredBy],
        [later ? text.count(later) : "", facts.later(later)],
      ];
      return [
        paper
          ? this.createPaper(paper, [
              ...asked,
              [text.count(paper.highlights), facts.marks(paper.highlights)],
            ])
          : this.createFacts(asked),
      ];
    }
    if (id === "paper" && data.topPaper && !this.host.owner)
      return [
        this.createFacts([
          [
            text.count(data.topPaper.questions),
            facts.questions(data.topPaper.questions),
          ],
          [text.count(data.topPaper.chats), facts.chats(data.topPaper.chats)],
        ]),
      ];
    if (id === "paper" && data.topPaper)
      return [
        this.createPaper(data.topPaper, [
          [
            text.count(data.topPaper.questions),
            facts.questions(data.topPaper.questions),
          ],
          [text.count(data.topPaper.chats), facts.chats(data.topPaper.chats)],
        ]),
      ];
    if (id === "library")
      return data.library.picks.map((paper) => this.createPick(paper));
    if (id === "share" && !this.host.owner)
      return [
        make(
          this.doc,
          "div",
          "llm-recap-actions",
          createGetPlugin(this.doc, this.zh),
          this.createPill(
            text.again,
            () => {
              this.setPaused(this.still);
              this.show(0);
            },
            true,
          ),
        ),
      ];
    if (id === "share") {
      const says = make(
        this.doc,
        "p",
        "llm-recap-sr",
        describeRecapPicture(this.dots),
      );
      return [
        says,
        make(
          this.doc,
          "div",
          "llm-recap-actions",
          this.createPill(
            text.copyPicture,
            () => this.copyPicture(),
            false,
            text.copyShort,
          ),
          this.createPill(
            text.savePicture,
            () => this.savePicture(),
            true,
            text.saveShort,
          ),
          this.createHinted(
            this.createPill(text.copyLink, () => this.copyLink(), true),
            "llm-recap-link",
            text.linkHolds,
          ),
        ),
      ];
    }
    return [];
  }

  private createFacts(facts: Array<[string, string]>): HTMLElement {
    const { doc } = this;
    return make(
      doc,
      "dl",
      "llm-recap-facts",
      ...facts
        .filter(([value]) => value)
        .map(([value, name]) =>
          make(
            doc,
            "div",
            "",
            make(doc, "dt", "", name),
            make(doc, "dd", "", value),
          ),
        ),
    );
  }

  private createPaper(
    paper: RecapPaper,
    facts: Array<[string, string]>,
  ): HTMLElement {
    const { doc } = this;
    return make(
      doc,
      "div",
      "llm-recap-paper",
      make(doc, "h3", "", make(doc, "mark", "", paper.title)),
      paper.byline ? make(doc, "p", "", paper.byline) : null,
      this.createFacts(facts),
    );
  }

  private createPick(paper: RecapPaper): HTMLElement {
    const { doc } = this;
    const { text } = this.dots;
    const open = this.createPill(text.open, async () => {
      if (!(await this.host.owner?.openPaper(paper.itemID)))
        this.say(text.paperGone);
    });
    open.setAttribute("aria-label", `${text.open}: ${paper.title}`);
    return make(
      doc,
      "div",
      "llm-recap-pick",
      make(
        doc,
        "div",
        "",
        make(doc, "span", "", paper.title),
        make(doc, "small", "", paper.byline),
      ),
      open,
    );
  }

  // ---------------------------------------------------------- the picture

  private play(id: RecapPageId, scene: RecapScene, settled: boolean): void {
    const { width, height, live, g } = this;
    const targets = scene.dots.slice(0, live.length);
    while (targets.length < live.length) {
      const i = targets.length;
      targets.push({
        x: live[i].x,
        y: height + 14 + ((i * 7) % 60),
        r: 1.5,
        c: RECAP_PALE,
        a: 0,
        m: { k: "off" },
      });
    }
    const from = live.map((dot) => ({ ...dot }));
    const placed = newPlacedDot();
    const starry = STARRY.has(id);
    const inOrder = IN_ORDER.has(id);
    const circle = (x: number, y: number, r: number) => {
      g.beginPath();
      g.arc(x, y, Math.max(0.1, r), 0, TAU);
      g.fill();
    };
    this.paint = (progress, t) => {
      const late = Math.max(0, (progress - 0.6) / 0.4);
      g.globalAlpha = 1;
      g.fillStyle = RECAP_BACKGROUND;
      g.fillRect(0, 0, width, height);
      if (starry) {
        g.fillStyle = "#fff";
        for (const [x, y, size, speed] of this.stars) {
          g.globalAlpha =
            late * (0.1 + 0.22 * (0.5 + 0.5 * Math.sin(t * speed + size * 9)));
          circle(x * width, y * height, 0.5 + size * 0.8);
        }
      }
      if (scene.orbits.length) {
        g.strokeStyle = RECAP_PALE;
        g.lineWidth = 1;
        g.globalAlpha = late * 0.2;
        for (const orbit of scene.orbits) {
          g.beginPath();
          g.ellipse(
            orbit.cx,
            orbit.cy,
            orbit.r,
            orbit.r * orbit.ky,
            orbit.rot,
            0,
            TAU,
          );
          g.stroke();
        }
        const sun = targets[0];
        const reach = sun.r * 2.3 * (1 + 0.06 * Math.sin(t * 1.3));
        const glow = g.createRadialGradient(
          sun.x,
          sun.y,
          sun.r * 0.8,
          sun.x,
          sun.y,
          reach,
        );
        glow.addColorStop(0, `${HOT}88`);
        glow.addColorStop(1, `${HOT}00`);
        g.globalAlpha = late;
        g.fillStyle = glow;
        circle(sun.x, sun.y, reach);
      }
      if (scene.deco) {
        g.save();
        g.globalAlpha = late;
        scene.deco(g, t);
        g.restore();
      }
      const layers: Dot[][] = [[], [], []];
      for (let i = 0; i < live.length; i++) {
        const j = inOrder ? i : this.order[i];
        const start = from[j];
        const dot = live[j];
        placeDot(targets[i], t, placed);
        const delay = ((i % 97) / 97) * 0.35;
        const e = ease(Math.min(1, Math.max(0, (progress - delay) / 0.65)));
        const bend = Math.sin(e * Math.PI) * ((j % 13) - 6) * 4;
        dot.x = start.x + (placed.x - start.x) * e + bend;
        dot.y = start.y + (placed.y - start.y) * e;
        dot.r = start.r + (placed.r - start.r) * e;
        dot.a = start.a + (placed.a - start.a) * e;
        dot.c = e > 0.5 ? targets[i].c : start.c;
        if (dot.a >= 0.01) layers[placed.z + 1].push(dot);
      }
      for (const layer of layers)
        for (const dot of layer) {
          g.globalAlpha = Math.min(1, dot.a);
          g.fillStyle = dot.c;
          circle(dot.x, dot.y, dot.r);
        }
      g.fillStyle = RECAP_PALE;
      g.globalAlpha = late;
      g.textBaseline = "alphabetic";
      for (const label of scene.labels) {
        g.font = `500 ${label.size}px ui-rounded, -apple-system, "Segoe UI", system-ui, sans-serif`;
        g.textAlign = label.align;
        g.fillText(label.text, label.x, label.y);
      }
      g.globalAlpha = 1;
    };
    this.win.cancelAnimationFrame(this.frame);
    // Reduced motion: one still picture per page.
    if (this.still) {
      this.paint(1, 0);
      return;
    }
    // Animation frames count from the window's own start, not Zotero's.
    const now = this.win.performance!.now();
    this.startedAt = settled ? now - TRAVEL_MS : now;
    this.lastTick = now;
    this.lastPaint = 0;
    if (settled) this.paint(1, now / 1000);
    this.frame = this.win.requestAnimationFrame((t) => this.tick(t));
  }

  private tick(now: number): void {
    const passed = Math.min(100, now - this.lastTick);
    this.lastTick = now;
    if (!this.paused && this.at < this.pages.length - 1) {
      this.shownFor += passed;
      if (this.shownFor >= PAGE_MS) {
        this.show(this.at + 1);
        return;
      }
    }
    const progress = Math.min(
      1,
      Math.max(0, (now - this.startedAt) / TRAVEL_MS),
    );
    if (progress < 1 || now - this.lastPaint > FRAME_MS) {
      this.paint(progress, now / 1000);
      this.lastPaint = now;
    }
    this.frame = this.win.requestAnimationFrame((t) => this.tick(t));
  }

  // --------------------------------------------------- the share picture

  /** The picture as it is shared: still, sharp, with the name and address. */
  private async renderPicture(): Promise<Uint8Array> {
    const { doc, dots } = this;
    const scale = 3;
    const canvas = htmlCanvas(doc);
    canvas.width = RECAP_PICTURE.width * scale;
    canvas.height = RECAP_PICTURE.height * scale;
    const g = canvas.getContext("2d")!;
    g.scale(scale, scale);
    g.fillStyle = "#124a47";
    g.fillRect(0, 0, RECAP_PICTURE.width, RECAP_PICTURE.height);
    createRecapPicture(dots)(g, 1, { still: true });
    const image = this.brand.querySelector("img") as HTMLImageElement;
    await image.decode();
    g.fillStyle = "#f4faf7";
    g.beginPath();
    g.roundRect(24, 363, 34, 34, 8);
    g.fill();
    g.drawImage(image, 24, 363, 34, 34);
    g.fillStyle = RECAP_PALE;
    g.textAlign = "left";
    g.textBaseline = "alphabetic";
    g.font = '600 18px -apple-system, "Segoe UI", system-ui, sans-serif';
    g.fillText("LLM-for-Zotero", 67, 386);
    g.font = '500 12.5px -apple-system, "Segoe UI", system-ui, sans-serif';
    g.fillText(RECAP_WEBSITE_LABEL, 24, 417);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!blob) throw new Error("The recap picture could not be drawn");
    return new Uint8Array(await blob.arrayBuffer());
  }

  private async copyPicture(): Promise<void> {
    await this.host.owner?.copyPicture(await this.renderPicture());
    this.say(this.dots.text.pictureCopied);
  }

  private async savePicture(): Promise<void> {
    const { text, data } = this.dots;
    const saved = await this.host.owner?.savePicture(
      await this.renderPicture(),
      `llm-for-zotero-${data.year}.png`,
      text.savePicture,
    );
    if (saved) this.say(text.pictureSaved);
  }

  private async copyLink(): Promise<void> {
    await this.host.owner?.copyLink(this.dots.data, this.stage);
    this.say(this.dots.text.linkCopied);
  }
}

/** 中文 and EN side by side, the one in use filled. */
export function createLanguageSwitch(
  doc: Document,
  pick: (zh: boolean) => void,
): { element: HTMLElement; show: (zh: boolean, label: string) => void } {
  const options = [true, false].map((zh) => {
    const button = make(
      doc,
      "button",
      "llm-recap-language-option",
      zh ? "中文" : "EN",
    );
    button.type = "button";
    button.lang = zh ? "zh-CN" : "en";
    button.addEventListener("click", () => pick(zh));
    return { zh, button };
  });
  const element = make(
    doc,
    "div",
    "llm-recap-language",
    ...options.map(({ button }) => button),
  );
  element.setAttribute("role", "group");
  return {
    element,
    show: (zh, label) => {
      element.setAttribute("aria-label", label);
      for (const option of options)
        option.button.setAttribute("aria-pressed", String(option.zh === zh));
    },
  };
}
