import { config } from "../../../package.json";
import { appLogger } from "../../core/logging";
import { libraryIndexService } from "../../services/libraryIndexService";
import type { LibraryIndexSnapshot } from "../../services/libraryIndex/contracts";
import {
  areaActivity,
  areaItemCount,
  buildCollectionTree,
  parseLibraryBriefing,
  type LibraryBriefing,
  type LibraryCollectionTree,
} from "../../services/memory/libraryBriefing";
import {
  getLibraryBriefingStatus,
  onLibraryBriefingStatus,
  refreshLibraryBriefing,
} from "../../services/memory/libraryBriefingUpdater";
import { HTML_NS } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";
import {
  isMemoryEnabled,
  listMemoryHistory,
  MEMORY_FILE_LABELS,
  onMemoryChanged,
  readMemoryFile,
  setMemoryEnabled,
  writeMemoryFile,
  type MemoryFileId,
  type MemoryVersion,
} from "../../utils/memoryFiles";
import { renderDiffPreviewField } from "../contextPanel/agentTrace/diffPreviewField";
import {
  parseSanitizedRenderedHtml,
  renderAssistantMarkdownHtmlForChat,
} from "../contextPanel/renderedMarkdown";
import { AREA_DOT_X, layoutBriefingMap, mapLinkPath } from "./memoryMapLayout";

/**
 * The Memory card on the Customization tab (approved prototype, design B):
 * three underlined tabs on top (User, AGENTS.md, Library) and the selected
 * file below on one surface, with Edit · History (· Refresh) as quiet links
 * at the bottom. Library shows the briefing's summary and numbers, then its
 * research areas as Cards (size, what it covers, activity) or as a Map (how
 * the collections hold the areas). The files belong to `utils/memoryFiles`.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

const TAB_ORDER: ReadonlyArray<MemoryFileId> = ["user", "library", "agents"];
/** The card opens on Library wiki; User and AGENTS.md are a click away. */
const DEFAULT_TAB: MemoryFileId = "library";

const TABS: ReadonlyArray<{ id: MemoryFileId; name: string }> = TAB_ORDER.map(
  (id) => ({ id, name: MEMORY_FILE_LABELS[id] }),
);

const EMPTY_HINTS: Readonly<Record<MemoryFileId, string>> = {
  user: "Nothing here yet. Click Edit to describe yourself, or tell the agent about you in a chat.",
  agents:
    "Nothing here yet. Click Edit to say how you want the agent to work: language, citation style, length.",
  library:
    "No briefing yet. Click Refresh to have the agent draft one from your collections, tags and titles.",
};

type PanelState = {
  tab: MemoryFileId;
  view: "cards" | "map";
  mode: "read" | "edit" | "history";
  expanded: Set<string>;
};

export function registerMemoryPreferencePanel(win: Window): void {
  const doc = win.document;
  const root = doc.querySelector(
    `#${config.addonRef}-memory-root`,
  ) as HTMLElement | null;
  if (!root) return;
  const state: PanelState = {
    tab: DEFAULT_TAB,
    view: "cards",
    mode: "read",
    expanded: new Set(),
  };
  let disposed = false;
  let renderToken = 0;
  const render = () => {
    if (disposed) return;
    const token = ++renderToken;
    void renderMemoryCard(
      doc,
      root,
      state,
      render,
      () => token !== renderToken,
    ).catch((error) => appLogger.warn("LLM: memory card failed", error));
  };
  const stopMemory = onMemoryChanged(() => {
    // Never replace the text box under the user's typing.
    if (state.mode !== "edit") render();
  });
  const stopStatus = onLibraryBriefingStatus(() => render());
  win.addEventListener(
    "unload",
    () => {
      disposed = true;
      stopMemory();
      stopStatus();
    },
    { once: true },
  );
  render();
}

function h<K extends keyof HTMLElementTagNameMap>(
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

function button(
  doc: Document,
  label: string,
  onClick: () => void,
  className = "llm-memory-btn",
): HTMLButtonElement {
  const node = h(doc, "button", className, label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function formatWhen(at: number): string {
  const date = new Date(at);
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function whoLine(version: MemoryVersion | undefined): string {
  if (!version) return "";
  const when = formatWhen(version.at);
  switch (version.source) {
    case "agent":
      return `${t("Last edited by the agent")} · ${when}`;
    case "refresh":
      return `${t("Updated by the agent")} · ${when}`;
    case "undo":
      return `${t("Restored")} · ${when}`;
    case "sync":
      return `${t("From")} ${version.computer || t("another computer")} · ${when}`;
    default:
      return `${t("Last edited by you")} · ${when}`;
  }
}

/** "today", "2 days ago", "1 week ago", "March", "2024". */
export function formatLastAdded(at: number, now: number = Date.now()): string {
  const day = 24 * 60 * 60 * 1000;
  const days = Math.floor((now - at) / day);
  const then = new Date(at);
  if (days < 1) return t("today");
  if (days < 7) return days === 1 ? t("yesterday") : `${days} ${t("days ago")}`;
  if (days < 31) {
    const weeks = Math.floor(days / 7);
    return weeks === 1 ? t("1 week ago") : `${weeks} ${t("weeks ago")}`;
  }
  return then.getFullYear() === new Date(now).getFullYear()
    ? then.toLocaleDateString(undefined, { month: "long" })
    : String(then.getFullYear());
}

async function renderMemoryCard(
  doc: Document,
  root: HTMLElement,
  state: PanelState,
  rerender: () => void,
  stale: () => boolean,
): Promise<void> {
  const text = await readMemoryFile(state.tab);
  const history = await listMemoryHistory(state.tab);
  let snapshot: LibraryIndexSnapshot | null = null;
  let tree: LibraryCollectionTree | null = null;
  if (state.tab === "library") {
    try {
      snapshot = await libraryIndexService.getSnapshot(
        Zotero.Libraries.userLibraryID,
      );
      tree = buildCollectionTree(snapshot);
    } catch (error) {
      appLogger.warn("LLM: memory card could not read the library", error);
    }
  }
  if (stale()) return;

  const card = h(doc, "div", "llm-memory-card");

  // Name, what it does, and the switch.
  const head = h(doc, "div", "llm-memory-head");
  const titleBox = h(doc, "div");
  titleBox.append(
    h(doc, "div", "llm-memory-name", t("Memory")),
    h(
      doc,
      "div",
      "llm-memory-sub",
      t("Read by the agent at the start of every chat"),
    ),
  );
  const toggle = h(doc, "input", "llm-memory-switch");
  toggle.type = "checkbox";
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-label", t("Memory"));
  toggle.title = t(
    "When off, the agent no longer reads or updates User and Library wiki. AGENTS.md is always followed.",
  );
  toggle.checked = isMemoryEnabled();
  toggle.addEventListener("change", () => setMemoryEnabled(toggle.checked));
  // Same brain icon as the sidebar's Memory row that opens this card,
  // as tall as the name and the line under it.
  const icon = h(doc, "span", "llm-memory-icon");
  icon.setAttribute("aria-hidden", "true");
  head.append(icon, titleBox, toggle);

  // Underlined tabs.
  const tabs = h(doc, "div", "llm-memory-tabs");
  tabs.setAttribute("role", "tablist");
  for (const entry of TABS) {
    const tab = button(
      doc,
      t(entry.name),
      () => {
        state.tab = entry.id;
        state.mode = "read";
        rerender();
      },
      "llm-memory-tab",
    );
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(entry.id === state.tab));
    tab.dataset.memoryDoc = entry.id;
    tabs.appendChild(tab);
  }

  const body = h(doc, "div", "llm-memory-body");
  const foot = h(doc, "div", "llm-memory-foot");

  if (state.mode === "edit") {
    const area = h(doc, "textarea", "llm-memory-editor");
    area.value = text;
    area.spellcheck = false;
    area.setAttribute(
      "aria-label",
      t(TABS.find((entry) => entry.id === state.tab)!.name),
    );
    body.appendChild(area);
    foot.append(
      button(
        doc,
        t("Save"),
        () => {
          void writeMemoryFile(state.tab, area.value, "user")
            .catch((error) => appLogger.warn("LLM: memory save failed", error))
            .finally(() => {
              state.mode = "read";
              rerender();
            });
        },
        "llm-memory-btn llm-memory-btn-strong",
      ),
      button(doc, t("Cancel"), () => {
        state.mode = "read";
        rerender();
      }),
    );
    doc.defaultView?.setTimeout(() => area.focus(), 0);
  } else {
    if (state.mode === "history") {
      renderHistory(doc, body, history, state.tab);
    } else if (state.tab === "library") {
      renderLibrary(doc, body, text, snapshot, tree, state, rerender);
    } else if (text.trim()) {
      body.appendChild(renderMarkdown(doc, text));
    } else {
      body.appendChild(
        h(doc, "p", "llm-memory-hint", t(EMPTY_HINTS[state.tab])),
      );
    }
    // Quiet links, and who last changed the file (or what is happening now).
    foot.appendChild(
      button(
        doc,
        t("Edit"),
        () => {
          state.mode = "edit";
          rerender();
        },
        "llm-memory-link",
      ),
    );
    const historyLink = button(
      doc,
      state.mode === "history" ? t("Back") : t("History"),
      () => {
        state.mode = state.mode === "history" ? "read" : "history";
        rerender();
      },
      "llm-memory-link",
    );
    foot.appendChild(historyLink);
    const status = getLibraryBriefingStatus();
    if (state.tab === "library") {
      const refresh = button(
        doc,
        status.running ? t("Refreshing…") : t("Refresh"),
        () => void refreshLibraryBriefing({ reason: "refresh" }),
        "llm-memory-link",
      );
      refresh.disabled = status.running;
      refresh.title = t(
        "Rebuild the briefing from your library, using the model loaded in the chat panel",
      );
      foot.appendChild(refresh);
    }
    foot.appendChild(h(doc, "span", "llm-memory-spacer"));
    if (state.tab === "library" && status.error && !status.running) {
      foot.appendChild(
        h(doc, "span", "llm-memory-who llm-memory-error", status.error),
      );
    } else {
      foot.appendChild(h(doc, "span", "llm-memory-who", whoLine(history[0])));
    }
  }

  card.append(head, tabs, body, foot);
  root.replaceChildren(card);
}

function renderMarkdown(doc: Document, text: string): HTMLElement {
  const box = h(doc, "div", "llm-memory-rendered");
  box.appendChild(
    parseSanitizedRenderedHtml(renderAssistantMarkdownHtmlForChat(text), doc),
  );
  return box;
}

function renderHistory(
  doc: Document,
  target: HTMLElement,
  history: readonly MemoryVersion[],
  file: MemoryFileId,
): void {
  if (!history.length) {
    target.appendChild(h(doc, "p", "llm-memory-hint", t("No changes yet.")));
    return;
  }
  const list = h(doc, "div", "llm-memory-history");
  for (const version of history) {
    const entry = h(doc, "div", "llm-memory-history-entry");
    const row = h(doc, "div", "llm-memory-history-row");
    row.append(
      h(doc, "span", "llm-memory-history-who", whoLine(version)),
      h(doc, "span", "llm-memory-spacer"),
    );
    const diffBox = h(doc, "div", "llm-memory-history-diff");
    diffBox.hidden = true;
    row.append(
      button(
        doc,
        t("View changes"),
        () => {
          if (!diffBox.childNodes.length) {
            diffBox.appendChild(
              renderDiffPreviewField(doc, {
                id: `memory-history-${version.id}`,
                type: "diff_preview",
                before: version.before,
                after: version.after,
                contextLines: 1,
              }).element,
            );
          }
          diffBox.hidden = !diffBox.hidden;
        },
        "llm-memory-link",
      ),
      button(
        doc,
        t("Restore the text before this"),
        () => void writeMemoryFile(file, version.before, "undo"),
        "llm-memory-link",
      ),
    );
    entry.append(row, diffBox);
    list.appendChild(entry);
  }
  target.appendChild(list);
}

function renderLibrary(
  doc: Document,
  target: HTMLElement,
  text: string,
  snapshot: LibraryIndexSnapshot | null,
  tree: LibraryCollectionTree | null,
  state: PanelState,
  rerender: () => void,
): void {
  if (!text.trim()) {
    target.appendChild(h(doc, "p", "llm-memory-hint", t(EMPTY_HINTS.library)));
    return;
  }
  const briefing = parseLibraryBriefing(text);
  if (!briefing.summary && !briefing.areas.length) {
    // Written by hand in another shape: show it as it is.
    target.appendChild(renderMarkdown(doc, text));
    return;
  }
  if (briefing.summary) {
    target.appendChild(h(doc, "p", "llm-memory-summary", briefing.summary));
  }
  if (tree) {
    const numbers = h(doc, "div", "llm-memory-numbers");
    const add = (value: number, label: string) => {
      const item = h(doc, "span");
      item.append(
        h(doc, "b", undefined, value.toLocaleString()),
        ` ${t(label)}`,
      );
      numbers.appendChild(item);
    };
    add(tree.itemCount, "items");
    add(tree.collections.length, "collections");
    add(briefing.areas.length, "research areas");
    add(tree.unfiledCount, "not in a collection");
    target.appendChild(numbers);
  }

  if (briefing.areas.length) {
    const sub = h(doc, "div", "llm-memory-subhead");
    sub.append(
      h(doc, "span", undefined, t("Research areas")),
      h(doc, "span", "llm-memory-spacer"),
    );
    if (tree) {
      const seg = h(doc, "span", "llm-memory-seg");
      for (const view of ["cards", "map"] as const) {
        const option = button(
          doc,
          t(view === "cards" ? "Cards" : "Map"),
          () => {
            state.view = view;
            rerender();
          },
        );
        option.setAttribute("aria-pressed", String(state.view === view));
        seg.appendChild(option);
      }
      sub.appendChild(seg);
    }
    target.appendChild(sub);
    if (state.view === "map" && tree) {
      renderMap(doc, target, briefing, tree, state, rerender);
    } else {
      renderCards(doc, target, briefing, snapshot, tree);
    }
  }

  if (briefing.rules.length) {
    const fold = h(doc, "details", "llm-memory-fold");
    fold.appendChild(
      h(
        doc,
        "summary",
        undefined,
        `${t("How it's organised")} · ${briefing.rules.length} ${t("rules")}`,
      ),
    );
    const list = h(doc, "ul", "llm-memory-rules");
    for (const rule of briefing.rules)
      list.appendChild(h(doc, "li", undefined, rule));
    fold.appendChild(list);
    target.appendChild(fold);
  }
}

function renderCards(
  doc: Document,
  target: HTMLElement,
  briefing: LibraryBriefing,
  snapshot: LibraryIndexSnapshot | null,
  tree: LibraryCollectionTree | null,
): void {
  const grid = h(doc, "div", "llm-memory-areas");
  for (const area of briefing.areas) {
    const card = h(doc, "div", "llm-memory-area");
    const top = h(doc, "div", "llm-memory-area-head");
    top.appendChild(h(doc, "span", "llm-memory-area-name", area.name));
    if (tree) {
      const count = areaItemCount(area, tree);
      top.appendChild(
        h(doc, "span", "llm-memory-area-count", count.toLocaleString()),
      );
      card.appendChild(top);
      const share = tree.itemCount ? (count / tree.itemCount) * 100 : 0;
      const bar = h(doc, "div", "llm-memory-share");
      bar.title = `${Math.round(share)}% ${t("of the library")}`;
      const fill = h(doc, "i");
      fill.style.width = `${Math.max(1, Math.round(share))}%`;
      bar.appendChild(fill);
      card.appendChild(bar);
    } else {
      card.appendChild(top);
    }
    if (area.description) {
      card.appendChild(
        h(doc, "span", "llm-memory-area-desc", area.description),
      );
    }
    if (tree && snapshot) {
      const activity = areaActivity(area, tree, snapshot);
      const line = h(doc, "span", "llm-memory-activity");
      line.appendChild(h(doc, "i"));
      if (activity.addedThisMonth > 0 && activity.lastAddedAt !== null) {
        line.classList.add("llm-memory-activity-on");
        line.append(
          `${activity.addedThisMonth} ${t("added this month")} · ${t("last")} ${formatLastAdded(activity.lastAddedAt)}`,
        );
      } else if (activity.lastAddedAt !== null) {
        line.append(
          `${t("Nothing new since")} ${formatLastAdded(activity.lastAddedAt)}`,
        );
      } else {
        line.append(t("No items yet"));
      }
      card.appendChild(line);
    }
    grid.appendChild(card);
  }
  target.appendChild(grid);
}

function renderMap(
  doc: Document,
  target: HTMLElement,
  briefing: LibraryBriefing,
  tree: LibraryCollectionTree,
  state: PanelState,
  rerender: () => void,
): void {
  const layout = layoutBriefingMap({
    areas: briefing.areas,
    tree,
    expanded: state.expanded,
  });
  const svg = doc.createElementNS(SVG_NS, "svg") as SVGSVGElement;
  svg.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);
  svg.setAttribute("class", "llm-memory-map");
  svg.setAttribute("role", "img");
  svg.setAttribute(
    "aria-label",
    t("Research areas linked to the collections they live in"),
  );
  const el = (tag: string, attrs: Record<string, string | number>) => {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs))
      node.setAttribute(key, String(value));
    return node;
  };
  const text = (
    x: number,
    y: number,
    value: string,
    cls: string,
    anchor = "start",
  ) => {
    const node = el("text", { x, y, class: cls, "text-anchor": anchor });
    node.textContent = value;
    return node;
  };
  svg.append(
    text(4, 12, t("RESEARCH AREAS"), "llm-memory-map-head"),
    text(layout.rows[0]?.x ?? 318, 12, t("COLLECTIONS"), "llm-memory-map-head"),
  );

  // Lines first, so names and rows sit on top of them.
  const rowsByKey = new Map(layout.rows.map((row) => [row.key, row]));
  const areasByName = new Map(layout.areas.map((area) => [area.name, area]));
  const maxItems = Math.max(1, ...layout.links.map((link) => link.items));
  for (const link of layout.links) {
    const area = areasByName.get(link.area);
    const row = rowsByKey.get(link.rowKey);
    if (!area || !row) continue;
    svg.appendChild(
      el("path", {
        d: mapLinkPath(area, row),
        class: "llm-memory-map-link",
        "stroke-width": (1.2 + (4 * link.items) / maxItems).toFixed(1),
      }),
    );
  }
  for (const guide of layout.guides) {
    svg.appendChild(
      el("path", {
        d: `M${guide.x},${guide.fromY} V${guide.toY}`,
        class: "llm-memory-map-guide",
      }),
    );
    for (const y of guide.ticks) {
      svg.appendChild(
        el("path", {
          d: `M${guide.x},${y} H${guide.x + 8}`,
          class: "llm-memory-map-guide",
        }),
      );
    }
  }

  // Areas: the name, right-aligned, ending in the dot its lines leave from.
  for (const area of layout.areas) {
    const name =
      area.name.length > 38 ? `${area.name.slice(0, 37)}…` : area.name;
    const label = text(
      AREA_DOT_X - 8,
      area.y + 4,
      name,
      "llm-memory-map-area",
      "end",
    );
    if (name !== area.name)
      label.appendChild(el("title", {})).textContent = area.name;
    svg.append(
      label,
      el("circle", {
        cx: AREA_DOT_X + 4,
        cy: area.y,
        r: 4,
        class: "llm-memory-map-dot",
      }),
    );
  }

  // Collections: a tree like Zotero's collection pane, any depth.
  for (const row of layout.rows) {
    const group = el("g", { class: "llm-memory-map-row" });
    // A transparent hit area so the whole row opens, not only the twisty.
    group.appendChild(
      el("rect", {
        x: row.x - 4,
        y: row.y - 11,
        width: layout.width - row.x,
        height: 22,
        rx: 4,
        class: "llm-memory-map-hit",
      }),
    );
    if (row.childCount) {
      group.appendChild(
        el("path", {
          d: row.expanded
            ? `M${row.x},${row.y - 2} l3.5,3.5 l3.5,-3.5`
            : `M${row.x + 2},${row.y - 4} l3.5,3.5 l-3.5,3.5`,
          class: "llm-memory-map-twisty",
        }),
      );
      group.classList.add("llm-memory-map-opener");
      group.setAttribute("tabindex", "0");
      group.setAttribute("role", "button");
      group.setAttribute("aria-expanded", String(row.expanded));
      group.setAttribute("aria-label", row.label);
      const toggle = () => {
        if (state.expanded.has(row.key)) state.expanded.delete(row.key);
        else state.expanded.add(row.key);
        rerender();
      };
      group.addEventListener("click", toggle);
      group.addEventListener("keydown", (event: Event) => {
        const key = (event as KeyboardEvent).key;
        if (key === "Enter" || key === " ") {
          event.preventDefault();
          toggle();
        }
      });
    }
    const fx = row.x + 12;
    group.appendChild(
      el("path", {
        d: row.expanded
          ? `M${fx},${row.y - 4} h4 l1.5,1.5 h6.5 v2 M${fx},${row.y - 4} v8.5 h11 l1.5,-6 h-11 z`
          : `M${fx},${row.y - 4} h4 l1.5,1.5 h6.5 v7.5 h-12 z`,
        class: "llm-memory-map-folder",
      }),
    );
    // Room between the name's start and the count (and the badge, if any),
    // at about 6 px per character of 11 px text.
    const maxChars = Math.max(
      10,
      Math.floor(
        (layout.width - row.x - 30 - 28 - (row.areaCount > 1 ? 26 : 0)) / 6,
      ),
    );
    const label =
      row.label.length > maxChars
        ? `${row.label.slice(0, maxChars - 1)}…`
        : row.label;
    group.appendChild(
      text(
        row.x + 30,
        row.y + 4,
        label,
        row.depth
          ? "llm-memory-map-row-text llm-memory-map-sub"
          : "llm-memory-map-row-text",
      ),
    );
    group.appendChild(
      text(
        layout.width - 10,
        row.y + 4,
        row.itemCount.toLocaleString(),
        "llm-memory-map-count",
        "end",
      ),
    );
    if (row.areaCount > 1) {
      const badge = el("g", { class: "llm-memory-map-badge" });
      badge.appendChild(el("title", {})).textContent =
        `${t("Holds")} ${row.areaCount} ${t("research areas")}`;
      badge.append(
        el("circle", { cx: layout.width - 40, cy: row.y, r: 7.5 }),
        text(
          layout.width - 40,
          row.y + 3.5,
          String(row.areaCount),
          "llm-memory-map-badge-text",
          "middle",
        ),
      );
      group.appendChild(badge);
    }
    svg.appendChild(group);
  }
  if (layout.unlinkedY !== null) {
    svg.appendChild(
      text(
        (layout.rows[0]?.x ?? 318) + 10,
        layout.unlinkedY + 4,
        `+${layout.unlinked.length} ${t("in no area")}: ${layout.unlinked.join(", ")}`,
        "llm-memory-map-rest",
      ),
    );
  }
  target.appendChild(svg);
}
