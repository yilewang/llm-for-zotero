import { HTML_NS } from "../../utils/domHelpers";
import { isChineseLocale } from "../../utils/i18n";
import {
  pluginRepoSlug,
  releasePageUrl,
  type PluginUpdateController,
  type PluginUpdateState,
  type ReleaseNotes,
} from "../pluginUpdate";
import { tidyReleaseNotesMarkdown } from "../releaseNotesFormat";
import { renderRenderedMarkdownInto } from "./renderedMarkdown";
import { openStandaloneViewerWindow } from "./standaloneMermaidWindow";

const SVG_NS = "http://www.w3.org/2000/svg";

type PopoverKind = "notes" | "confirm";

export type StandaloneUpdateControl = {
  button: HTMLButtonElement;
  dispose: () => void;
};

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as HTMLElementTagNameMap[K];
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function downloadIcon(doc: Document): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M8 2.5v7.5M4.8 7.2 8 10.4l3.2-3.2M3 13h10");
  svg.append(path);
  return svg;
}

function strokeIcon(
  doc: Document,
  d: string,
  viewBox: number,
  size: number,
): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${viewBox} ${viewBox}`);
  svg.setAttribute("width", `${size}`);
  svg.setAttribute("height", `${size}`);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

const EXTERNAL_ICON_PATH = "M4.5 2.5h5v5M9.5 2.5 3 9";
const CLOSE_ICON_PATH = "M4 4l8 8M12 4l-8 8";

function fill(template: string, version: string): string {
  return template.replace("{version}", version);
}

function formatDate(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  try {
    return new Date(time).toLocaleDateString(
      isChineseLocale() ? "zh-CN" : "en-US",
      { year: "numeric", month: "short", day: "numeric" },
    );
  } catch {
    return "";
  }
}

/**
 * The update button at the right end of the sidebar footer row, and the
 * release notes panel and confirm popover it opens. State decisions live in
 * the controller; this file only draws and routes clicks.
 */
export function createStandaloneUpdateControl(args: {
  doc: Document;
  win: Window;
  slot: HTMLElement;
  anchorRow: HTMLElement;
  controller: PluginUpdateController;
  translate: (value: string) => string;
  openUrl: (url: string) => void;
}): StandaloneUpdateControl {
  const { doc, win, slot, anchorRow, controller, translate, openUrl } = args;
  const button = el(doc, "button", "llm-standalone-update-btn");
  button.type = "button";
  button.id = "llm-standalone-update-btn";
  slot.append(button);

  let popover: HTMLDivElement | null = null;
  let popoverKind: PopoverKind | null = null;
  let renderedKey = "";
  let notesToken = 0;
  /** Set while "What's new" is open, to keep its beta switch current. */
  let syncBetaSwitch: ((on: boolean) => void) | null = null;

  const closePopover = () => {
    notesToken++;
    syncBetaSwitch = null;
    const hadNotes = popoverKind === "notes";
    popover?.remove();
    popover = null;
    popoverKind = null;
    button.setAttribute("aria-expanded", "false");
    if (hadNotes && button.isConnected) button.focus();
  };

  const render = (state: PluginUpdateState) => {
    const next = state.nextVersion || "";
    syncBetaSwitch?.(state.betaEnabled);
    const key = `${state.kind}|${state.runningVersion}|${next}|${state.installFailed}`;
    if (key === renderedKey) return;
    renderedKey = key;
    button.dataset.state = state.kind;
    button.replaceChildren();
    button.disabled = state.kind === "updating";
    let title: string;
    if (state.kind === "available") {
      button.append(downloadIcon(doc));
      title = state.installFailed
        ? translate("Update failed. Try again.")
        : fill(translate("Update to v{version}"), next);
    } else if (state.kind === "beta") {
      button.append(
        downloadIcon(doc),
        el(doc, "span", "llm-standalone-update-beta-label", translate("Beta")),
      );
      title = state.installFailed
        ? translate("Update failed. Try again.")
        : fill(translate("Try beta v{version}"), next);
    } else if (state.kind === "updating") {
      button.append(el(doc, "span", "llm-standalone-update-spinner"));
      title = fill(translate("Updating to v{version}…"), next);
    } else if (state.kind === "updated") {
      button.append(
        el(doc, "span", "llm-standalone-update-dot"),
        el(
          doc,
          "span",
          "llm-standalone-update-long",
          fill(translate("Updated to v{version}"), state.runningVersion),
        ),
        el(
          doc,
          "span",
          "llm-standalone-update-short",
          `v${state.runningVersion}`,
        ),
      );
      title = fill(
        translate("See what's new in v{version}"),
        state.runningVersion,
      );
    } else {
      button.append(
        el(
          doc,
          "span",
          "llm-standalone-update-version",
          `v${state.runningVersion}`,
        ),
      );
      title = fill(translate("What's new in v{version}"), state.runningVersion);
    }
    button.title = title;
    button.setAttribute("aria-label", title);
    // A popover for a state that no longer exists would mislead.
    if (
      (popoverKind === "confirm" &&
        state.kind !== "available" &&
        state.kind !== "beta") ||
      (popoverKind === "notes" && state.kind === "updating")
    ) {
      closePopover();
    }
  };

  const openPopover = (kind: PopoverKind): HTMLDivElement => {
    closePopover();
    const card = el(
      doc,
      "div",
      `llm-standalone-update-popover llm-standalone-update-${kind}`,
    );
    card.setAttribute("role", "dialog");
    const rect = anchorRow.getBoundingClientRect();
    const viewportWidth = win.innerWidth || 600;
    const viewportHeight = win.innerHeight || 600;
    card.style.left = `${Math.max(8, Math.round(rect.left))}px`;
    const bottom = Math.max(8, Math.round(viewportHeight - rect.top + 6));
    card.style.bottom = `${bottom}px`;
    // As tall as its text at any text size; scrolls only when the window is
    // too short for it.
    card.style.maxHeight = `calc(100vh - ${bottom + 8}px)`;
    card.style.width = `${Math.min(300, viewportWidth - 48)}px`;
    // The font-scale variables live on the standalone root, not the window.
    (
      doc.getElementById("llmforzotero-standalone-chat-root") ||
      doc.documentElement
    )?.append(card);
    popover = card;
    popoverKind = kind;
    button.setAttribute("aria-expanded", "true");
    return card;
  };

  /**
   * "What's new": a centred window over the dimmed chat with one block per
   * release, newest first. Esc, the close button, or a click on the dimmed
   * area closes it.
   */
  const openWhatsNew = (runningVersion: string) => {
    closePopover();
    const scrim = el(doc, "div", "llm-standalone-release-notes");
    const panel = el(doc, "div", "llm-standalone-release-notes-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.tabIndex = -1;
    scrim.append(panel);

    const header = el(doc, "div", "llm-standalone-release-notes-header");
    const titleText = translate("What's new");
    const title = el(
      doc,
      "div",
      "llm-standalone-release-notes-title",
      titleText,
    );
    panel.setAttribute("aria-label", titleText);
    const closeButton = el(doc, "button", "llm-standalone-release-notes-close");
    closeButton.type = "button";
    closeButton.dataset.releaseNotesAction = "close";
    closeButton.setAttribute("aria-label", translate("Close (Esc)"));
    closeButton.append(strokeIcon(doc, CLOSE_ICON_PATH, 16, 16));
    header.append(title, closeButton);

    const scroller = el(doc, "div", "llm-standalone-release-notes-scroll");
    const list = el(doc, "div", "llm-standalone-release-notes-list");
    const status = el(
      doc,
      "div",
      "llm-standalone-release-notes-status",
      translate("Loading…"),
    );
    const more = el(
      doc,
      "button",
      "llm-standalone-release-notes-more",
      translate("Show earlier releases"),
    );
    more.type = "button";
    more.hidden = true;
    scroller.append(list, status, more);

    // "Get beta versions": the pill then offers each new beta.
    const betaRow = el(doc, "button", "llm-standalone-beta-row");
    betaRow.type = "button";
    betaRow.setAttribute("role", "switch");
    betaRow.dataset.releaseNotesAction = "beta";
    const betaText = el(doc, "span", "llm-standalone-beta-text");
    betaText.append(
      el(
        doc,
        "span",
        "llm-standalone-beta-name",
        translate("Get beta versions"),
      ),
      el(
        doc,
        "span",
        "llm-standalone-beta-description",
        translate("Try new features early. Betas may have bugs."),
      ),
    );
    const betaTrack = el(doc, "span", "llm-standalone-beta-switch");
    betaTrack.setAttribute("aria-hidden", "true");
    betaRow.append(betaText, betaTrack);
    const footer = el(doc, "div", "llm-standalone-release-notes-footer");
    footer.append(betaRow);
    syncBetaSwitch = (on: boolean) => {
      betaRow.setAttribute("aria-checked", on ? "true" : "false");
      betaTrack.classList.toggle("llm-standalone-beta-switch-on", on);
    };
    syncBetaSwitch(controller.getState().betaEnabled);
    betaRow.addEventListener("click", () => {
      controller.setBetaEnabled(!controller.getState().betaEnabled);
      syncBetaSwitch?.(controller.getState().betaEnabled);
    });

    panel.append(header, scroller, footer);

    closeButton.addEventListener("click", closePopover);
    scrim.addEventListener("mousedown", (event: Event) => {
      if (event.target === scrim) closePopover();
    });
    list.addEventListener("click", (event: Event) => {
      const target = event.target as Element | null;
      const anchor = target?.closest?.("a[href]");
      if (anchor) {
        event.preventDefault();
        const href = anchor.getAttribute("href") || "";
        if (/^https?:\/\//i.test(href)) openUrl(href);
        return;
      }
      const img = target?.closest?.(
        ".llm-standalone-update-notes img",
      ) as HTMLImageElement | null;
      if (img?.src) {
        const alt = img.getAttribute("alt") || "";
        openStandaloneViewerWindow(doc, {
          kind: "image",
          src: img.src,
          alt,
          caption: alt,
        });
      }
    });

    const renderRelease = (release: ReleaseNotes): HTMLElement => {
      const block = el(doc, "section", "llm-standalone-release-notes-release");
      block.dataset.version = release.version;
      const head = el(doc, "div", "llm-standalone-release-notes-release-head");
      const date = el(
        doc,
        "div",
        "llm-standalone-release-notes-date",
        formatDate(release.publishedAt) || `v${release.version}`,
      );
      head.append(date);
      if (release.version === runningVersion) {
        head.append(
          el(
            doc,
            "span",
            "llm-standalone-release-notes-installed",
            translate("Installed"),
          ),
        );
      }
      const pill = el(
        doc,
        "button",
        "llm-standalone-release-notes-version",
        `v${release.version}`,
      );
      pill.type = "button";
      pill.setAttribute("aria-label", translate("Open on GitHub"));
      pill.append(strokeIcon(doc, EXTERNAL_ICON_PATH, 12, 11));
      pill.addEventListener("click", () => {
        if (/^https?:\/\//i.test(release.htmlUrl)) openUrl(release.htmlUrl);
      });
      head.append(pill);
      const rendered = el(doc, "div", "llm-standalone-update-notes");
      renderRenderedMarkdownInto(
        rendered,
        tidyReleaseNotesMarkdown(release.body, release.version),
        doc,
        { deferEnrichment: true },
      );
      block.append(head, rendered);
      return block;
    };

    let page = 0;
    const loadPage = () => {
      const token = notesToken;
      page += 1;
      more.hidden = true;
      status.hidden = false;
      status.replaceChildren(translate("Loading…"));
      void controller.loadReleases(page).then((result) => {
        if (token !== notesToken || popover !== scrim) return;
        if (result.status === "failed") {
          page -= 1;
          const link = el(
            doc,
            "button",
            "llm-standalone-update-link",
            `${translate("Open on GitHub")} ↗`,
          );
          link.type = "button";
          link.disabled = !result.htmlUrl;
          link.addEventListener("click", () => {
            if (/^https?:\/\//i.test(result.htmlUrl)) openUrl(result.htmlUrl);
          });
          status.replaceChildren(
            translate(
              "Could not load the release notes. Check your connection, or open them on GitHub.",
            ),
            " ",
            link,
          );
          return;
        }
        for (const release of result.releases) {
          list.append(renderRelease(release));
        }
        status.hidden = true;
        if (!list.childElementCount) {
          status.hidden = false;
          status.replaceChildren(translate("No release notes yet."));
        }
        more.hidden = !result.hasMore;
      });
    };
    more.addEventListener("click", loadPage);

    // The font-scale variables live on the standalone root, not the window.
    (
      doc.getElementById("llmforzotero-standalone-chat-root") ||
      doc.documentElement
    )?.append(scrim);
    popover = scrim;
    popoverKind = "notes";
    button.setAttribute("aria-expanded", "true");
    panel.focus();
    loadPage();
  };

  const openConfirm = (state: PluginUpdateState) => {
    const card = openPopover("confirm");
    const next = state.nextVersion || "";
    const beta = state.kind === "beta";
    card.append(
      el(
        doc,
        "div",
        "llm-standalone-update-card-title",
        fill(
          translate(beta ? "Try beta v{version}?" : "Update to v{version}?"),
          next,
        ),
      ),
      el(
        doc,
        "div",
        "llm-standalone-update-text",
        translate(
          beta
            ? "Betas get new features first and may have bugs. The plugin reloads and this window opens again on the same chat."
            : "The plugin reloads. This window closes and opens again on the same chat.",
        ),
      ),
    );
    if (beta) {
      card.append(
        el(
          doc,
          "div",
          "llm-standalone-update-muted",
          translate(
            "You stay on betas until you turn them off. Then you go back to stable when the next stable version comes out.",
          ),
        ),
      );
      const linkRow = el(doc, "div", "llm-standalone-update-link-row");
      const slug = pluginRepoSlug();
      if (slug) {
        const notesLink = el(
          doc,
          "button",
          "llm-standalone-update-link",
          `${translate("What's in this beta")} ↗`,
        );
        notesLink.type = "button";
        notesLink.dataset.updateAction = "beta-notes";
        notesLink.addEventListener("click", () =>
          openUrl(releasePageUrl(slug, next)),
        );
        linkRow.append(notesLink);
      }
      // While a beta is offered the pill opens this card, not "What's new",
      // so the switch must be reachable from here too.
      const offLink = el(
        doc,
        "button",
        "llm-standalone-update-link",
        translate("Turn off betas"),
      );
      offLink.type = "button";
      offLink.dataset.updateAction = "beta-off";
      offLink.addEventListener("click", () => {
        closePopover();
        controller.setBetaEnabled(false);
      });
      linkRow.append(offLink);
      card.append(linkRow);
    }
    if (controller.isReplyInFlight()) {
      card.append(
        el(
          doc,
          "div",
          "llm-standalone-update-muted",
          translate("The reply being written now will stop."),
        ),
      );
    }
    const actions = el(doc, "div", "llm-standalone-update-actions");
    const notNow = el(
      doc,
      "button",
      "llm-standalone-update-secondary",
      translate("Not now"),
    );
    notNow.type = "button";
    notNow.dataset.updateAction = "cancel";
    notNow.addEventListener("click", closePopover);
    const confirm = el(
      doc,
      "button",
      "llm-standalone-update-primary",
      translate(beta ? "Install beta" : "Update"),
    );
    confirm.type = "button";
    confirm.dataset.updateAction = "confirm";
    confirm.addEventListener("click", () => {
      closePopover();
      controller.applyUpdate();
    });
    actions.append(notNow, confirm);
    card.append(actions);
  };

  button.addEventListener("click", (event: Event) => {
    // In the collapsed-sidebar flyout a click that reaches the panel closes
    // the flyout and leaves the card floating alone.
    event.stopPropagation();
    const state = controller.getState();
    if (state.kind === "updating") return;
    if (popover) {
      // The button toggles whatever it opened.
      closePopover();
      return;
    }
    if (state.kind === "available" || state.kind === "beta") {
      openConfirm(state);
      return;
    }
    if (state.kind === "updated") controller.acknowledgeUpdated();
    openWhatsNew(state.runningVersion);
  });

  const onPointerDown = (event: Event) => {
    // The release notes close on a click on their own dimmed area.
    if (!popover || popoverKind === "notes") return;
    const target = event.target as Node | null;
    if (target && (popover.contains(target) || button.contains(target))) return;
    closePopover();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!popover) return;
    if (event.key === "Tab" && popoverKind === "notes") {
      // Keep keyboard focus inside the release notes while they are open.
      const focusable = Array.from(
        popover.querySelectorAll(
          "button:not(:disabled):not([hidden]), a[href]",
        ),
      ) as HTMLElement[];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = doc.activeElement;
      if (event.shiftKey && (active === first || !popover.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (active === last || !popover.contains(active))
      ) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closePopover();
  };
  doc.addEventListener("mousedown", onPointerDown, true);
  doc.addEventListener("keydown", onKeyDown, true);

  const unsubscribe = controller.subscribe(render);
  render(controller.getState());

  return {
    button,
    dispose() {
      unsubscribe();
      doc.removeEventListener("mousedown", onPointerDown, true);
      doc.removeEventListener("keydown", onKeyDown, true);
      closePopover();
      button.remove();
    },
  };
}
