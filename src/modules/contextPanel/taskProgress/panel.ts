/**
 * Task progress in a mounted chat panel: binds the row and drawer that
 * `buildUI` placed, keeps each panel's view pointed at the conversation it
 * shows, and resolves the turn's scope listing from the library index.
 *
 * Also owns the request-lifecycle safety net: every request start marks the
 * conversation's run working, and a request that ends while its run is still
 * live settles it (completed, failed or cancelled) from what the turn left,
 * so the row never spins after its request is gone. Every request that ends
 * names its question (number and words) for the drawer's history.
 *
 * Nothing lowers over the chat: the row and its drawer stay out of it. Where
 * Task progress shows depends on the panel:
 *
 * - A sidebar panel shows the strip on its chat box's top edge (`strip.ts`): the
 *   running step, the to-do list and the paper map. Its Task progress button
 *   (`toggleButton.ts`) folds the strip into its chip and opens it again.
 *   A square of the map opens the standalone window on the same chat, with
 *   its Task progress list at that paper.
 * - The standalone window shows no block above its chat box. Its button, and
 *   the strip's chip in the shortcut row, open and close the Task progress
 *   list in its side panel (`registerTaskProgressDock`): the to-do list, the
 *   paper map and the paper rows.
 *
 * While the agent works, the button is a ring that fills as papers are read
 * (in the sidebar only while the strip is hidden).
 */
import {
  listTaskPaperScope,
  type TaskPaperScopeListing,
} from "../../../agent/context/taskPaperScopeListing";
import { isRuntimeConversationSystem } from "../../../core/conversations/conversationSystems";
import { libraryIndexService } from "../../../services/libraryIndexService";
import { reconcileChatScroll } from "../chatScrollSnapshots";
import {
  getTaskProgressStripShownPref,
  setTaskProgressStripShownPref,
} from "../prefHelpers";
import {
  chatHistory,
  getCancelledRequestId,
  getPendingRequestId,
  initializedConversationComposeContextKeys,
  isRequestPending,
  selectedCollectionContextCache,
  selectedPaperContextCache,
  selectedTagContextCache,
  subscribeRequestActivity,
} from "../state";
import type { Message } from "../types";
import { ensureTaskProgressHydrated } from "./history";
import { resolveMineruHint } from "./mineruHint";
import {
  beginTaskRun,
  completeTaskRun,
  isTaskRunLive,
  endTaskRun,
  getTaskProgress,
  noteTaskQuestion,
  setTaskScope,
  subscribeTaskProgress,
  syncTaskAnswerCitations,
  taskReadInDepth,
  taskTurnIndexFor,
} from "./store";
import { mountTaskProgressStrip, type TaskProgressStrip } from "./strip";
import { applyTaskProgressToggleState } from "./toggleButton";
import {
  buildTaskProgressPaperRows,
  countTaskProgress,
  mountTaskProgressView,
  TASK_PROGRESS_REPAINT_MS,
  type TaskProgressView,
  type TaskProgressViewInput,
} from "./view";
import {
  resolveTaskProgressTurnScope,
  shouldShowTaskProgress,
  type TaskProgressTurnContexts,
} from "./visibility";

type MountedPanel = {
  view: TaskProgressView;
  /**
   * The strip on the chat box's top edge (`strip.ts`). In the standalone
   * window it is only ever a chip that opens the side panel.
   */
  strip: TaskProgressStrip | null;
  /** The panel is the standalone window's: its details are in the dock. */
  inWindow: boolean;
  /** The button's ring waits to be painted again. */
  ringTimer: unknown;
  timers: {
    setTimeout: (callback: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
  };
  /** The input last resolved, before the dock hides the row. */
  input: TaskProgressViewInput | null;
  /** The row the view is bound to; a rebuilt panel has a new one. */
  row: HTMLElement;
  conversationKey: number | null;
  /** The row can show in the conversation and mode shown (`toggleApplies`). */
  toggleApplies: boolean;
};

const panels = new Map<Element, MountedPanel>();

/** The standalone window's Task progress list, in its side panel. */
export type TaskProgressDock = {
  /** The list is open. */
  isDocked: () => boolean;
  /** Open the list (the Task progress button, or a square of a map). */
  open: () => void;
  /** Close the list (the Task progress button). */
  close: () => void;
  /** The input resolved for the conversation the body shows. */
  onInput: (input: TaskProgressViewInput) => void;
};

const docks = new WeakMap<Element, TaskProgressDock>();

/**
 * Let the standalone window's side panel show this body's Task progress list.
 * Returns the unregistering; the body syncs again either way, so its button
 * follows.
 */
export function registerTaskProgressDock(
  body: Element,
  dock: TaskProgressDock,
): () => void {
  docks.set(body, dock);
  if (panels.has(body)) syncTaskProgressPanel(body);
  return () => {
    if (docks.get(body) !== dock) return;
    docks.delete(body);
    if (panels.has(body) && !isGone(body)) syncTaskProgressPanel(body);
  };
}

/** The input last resolved for the body's conversation (the dock's tab). */
export function getTaskProgressPanelInput(
  body: Element,
): TaskProgressViewInput | null {
  return panels.get(body)?.input || null;
}

/** The Task progress button, per panel body it drives. */
const toggleButtons = new WeakMap<Element, HTMLButtonElement>();

/** Whether Task progress can show at all: a conversation, not WebChat. */
function toggleApplies(input: TaskProgressViewInput): boolean {
  const { conversationKind, isWebChat } = input.visibility;
  return (
    Boolean(input.conversationKey) &&
    (conversationKind === "global" || conversationKind === "paper") &&
    !isWebChat
  );
}

/**
 * What the context bar holds for a conversation: the papers, folders and tags
 * the next question will carry. Once the composer is set up for the
 * conversation this is the Task progress scope, before and after sending;
 * until then the latest question's contexts stand in.
 */
function composerContexts(
  conversationKey: number,
): TaskProgressTurnContexts | null {
  if (!initializedConversationComposeContextKeys.has(conversationKey)) {
    return null;
  }
  return {
    paperContexts: selectedPaperContextCache.get(conversationKey) || [],
    selectedCollectionContexts:
      selectedCollectionContextCache.get(conversationKey) || [],
    selectedTagContexts: selectedTagContextCache.get(conversationKey) || [],
  };
}

function latestUserMessage(conversationKey: number): Message | undefined {
  const history = chatHistory.get(conversationKey) || [];
  for (let index = history.length - 1; index >= 0; index--) {
    if (history[index].role === "user") return history[index];
  }
  return undefined;
}

/**
 * The question a request asked, once the request ended: the latest question
 * in the history, its number and its words. A send begins its request before
 * its question is added, so only now does the history hold it.
 */
function noteRequestQuestion(conversationKey: number): void {
  const history = chatHistory.get(conversationKey) || [];
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index];
    if (message.role !== "user" || message.compactMarker) continue;
    noteTaskQuestion(conversationKey, {
      turnIndex: taskTurnIndexFor(history, message),
      text: message.text,
    });
    return;
  }
}

// ---------------------------------------------------------------------------
// Scope listing
// ---------------------------------------------------------------------------

const scopeLoads = new Map<string, Promise<void>>();
/** The index snapshot each listing was computed from. */
const listingSources = new WeakMap<TaskPaperScopeListing, object>();

/**
 * Resolve the scope's listing, and resolve it again whenever the library
 * index moved on since (a paper added to the folder, a tag applied): the
 * listing is recomputed from the attached contexts, never patched.
 */
function ensureScopeListing(
  conversationKey: number,
  signature: string,
  libraryID: number,
): void {
  const record = getTaskProgress(conversationKey);
  const scope = record?.scope;
  if (!scope || scope.signature !== signature || !libraryID) return;
  if (
    scope.listing &&
    listingSources.get(scope.listing) ===
      libraryIndexService.peekSnapshot(libraryID)
  ) {
    return;
  }
  const loadKey = `${conversationKey}\u0000${signature}`;
  if (scopeLoads.has(loadKey)) return;
  const load = (async () => {
    // Waits for pending item changes, so a paper added a moment ago is listed.
    const snapshot = await libraryIndexService.getSnapshot(libraryID);
    const current = getTaskProgress(conversationKey)?.scope;
    if (!current || current.signature !== signature) return;
    if (current.listing && listingSources.get(current.listing) === snapshot) {
      return;
    }
    const listing: TaskPaperScopeListing = listTaskPaperScope(
      snapshot,
      current.contexts,
    );
    listingSources.set(listing, snapshot);
    setTaskScope(conversationKey, { ...current, listing });
  })()
    .catch(() => undefined)
    .finally(() => {
      scopeLoads.delete(loadKey);
    });
  scopeLoads.set(loadKey, load);
}

// ---------------------------------------------------------------------------
// Request lifecycle safety net
// ---------------------------------------------------------------------------

const requestStarts = new Map<number, number>();
let lifecycleInstalled = false;

function settleFromHistory(conversationKey: number, requestId: number): void {
  const record = getTaskProgress(conversationKey);
  if (!record) return;
  if (
    record.runState !== "working" &&
    record.runState !== "answering" &&
    record.runState !== "waiting"
  )
    return;
  if (requestId && getCancelledRequestId(conversationKey) >= requestId) {
    endTaskRun(conversationKey, "cancelled");
    return;
  }
  const history = chatHistory.get(conversationKey) || [];
  const latest = history[history.length - 1];
  if (!latest || latest.role !== "assistant") {
    endTaskRun(conversationKey, "failed");
    return;
  }
  if (latest.text === "[Cancelled]") {
    endTaskRun(conversationKey, "cancelled");
    return;
  }
  if (latest.interrupted) {
    endTaskRun(conversationKey, "interrupted");
    return;
  }
  if (/^Error:/.test(latest.text || "")) {
    endTaskRun(conversationKey, "failed");
    return;
  }
  // Plain chat lists the scope only; citations mark papers only for a run
  // that recorded its reads.
  completeTaskRun(conversationKey, {
    runId: record.runId,
    quoteCitations:
      latest.runMode === "agent" ? latest.quoteCitations : undefined,
  });
  if (latest.runMode === "agent")
    syncTaskAnswerCitations(
      conversationKey,
      { runId: record.runId, turn: record.turnIndex },
      latest,
    );
}

/** Idempotent; the first mounted panel installs it (tests call it directly). */
export function installTaskProgressRequestLifecycle(): void {
  if (lifecycleInstalled) return;
  lifecycleInstalled = true;
  // An action, a Codex plan or a run's outcomes make the row apply
  // mid-conversation (a one-paper chat, or a library chat with nothing
  // added, included): its panels sync once so the scope lists.
  const stepsSeen = new Set<number>();
  subscribeTaskProgress((conversationKey) => {
    for (const [body, mounted] of panels) {
      if (mounted.conversationKey === conversationKey)
        scheduleTaskProgressRing(body, mounted);
    }
    const record = getTaskProgress(conversationKey);
    if (!record) {
      stepsSeen.delete(conversationKey);
      return;
    }
    if (!record.planSeen || stepsSeen.has(conversationKey)) return;
    stepsSeen.add(conversationKey);
    syncTaskProgressPanelsForConversation(conversationKey);
  });
  subscribeRequestActivity((conversationKey) => {
    if (isRequestPending(conversationKey)) {
      requestStarts.set(conversationKey, getPendingRequestId(conversationKey));
      beginTaskRun(conversationKey, {
        turnIndex: taskTurnIndexFor(chatHistory.get(conversationKey)),
      });
    } else {
      const requestId = requestStarts.get(conversationKey) || 0;
      requestStarts.delete(conversationKey);
      noteRequestQuestion(conversationKey);
      settleFromHistory(conversationKey, requestId);
    }
    syncTaskProgressPanelsForConversation(conversationKey);
  });
}

// ---------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------

function resolvePanelInput(body: Element): TaskProgressViewInput | null {
  const panelRoot = body.querySelector("#llm-main") as HTMLElement | null;
  if (!panelRoot) return null;
  const conversationKey = Math.floor(Number(panelRoot.dataset.itemId || 0));
  const kind = panelRoot.dataset.conversationKind;
  const conversationKind: "global" | "paper" | "" =
    kind === "global" || kind === "paper" ? kind : "";
  const libraryID = Math.floor(Number(panelRoot.dataset.libraryId || 0));
  const basePaperItemId = Math.floor(
    Number(panelRoot.dataset.basePaperItemId || 0),
  );
  const isWebChat = panelRoot.dataset.webchatMode === "true";
  const system = panelRoot.dataset.conversationSystem || "";
  const recordsReads =
    panelRoot.dataset.runtimeMode === "agent" ||
    isRuntimeConversationSystem(system);
  if (!(conversationKey > 0)) {
    return {
      conversationKey: null,
      recordsReads,
      composerReady: true,
      visibility: {
        conversationKind: "",
        isWebChat,
        collectionCount: 0,
        tagCount: 0,
        paperCount: 0,
      },
    };
  }
  // A conversation shown again rebuilds its record from what it persisted,
  // then its panels sync once more (the row may now apply).
  if (!isWebChat) {
    ensureTaskProgressHydrated(conversationKey, libraryID || undefined, () =>
      syncTaskProgressPanelsForConversation(conversationKey),
    );
  }
  const scope = resolveTaskProgressTurnScope({
    message:
      composerContexts(conversationKey) || latestUserMessage(conversationKey),
    conversationKind,
    libraryID,
    basePaperItemId,
  });
  const visibility = {
    conversationKind,
    isWebChat,
    collectionCount: scope.collectionCount,
    tagCount: scope.tagCount,
    paperCount: scope.paperCount,
  };
  const record = getTaskProgress(conversationKey);
  if (
    libraryID > 0 &&
    (docks.get(body)?.isDocked() ||
      shouldShowTaskProgress({
        ...visibility,
        planSeen: Boolean(record?.planSeen),
        readInDepth: taskReadInDepth(record),
      }))
  ) {
    const nothingAdded =
      !scope.paperCount && !scope.collectionCount && !scope.tagCount;
    const listed =
      record?.scope?.signature === scope.signature &&
      Boolean(record.scope.listing);
    setTaskScope(conversationKey, {
      signature: scope.signature,
      libraryID,
      contexts: scope.contexts,
      label: scope.label,
      // Nothing added to the context bar: no papers are listed (the agent
      // may still find some; those join the list as it reads them).
      ...(nothingAdded && !listed
        ? {
            listing: {
              libraryID,
              wholeLibrary: true,
              entries: [],
              totalItems: 0,
              listedItems: 0,
              truncated: false,
            },
          }
        : {}),
    });
    if (!nothingAdded) {
      ensureScopeListing(conversationKey, scope.signature, libraryID);
    }
  }
  return {
    conversationKey,
    recordsReads,
    // Until the context bar is set up for the conversation, the latest
    // question's contexts stand in: the row takes that change at once.
    composerReady:
      initializedConversationComposeContextKeys.has(conversationKey),
    visibility,
    ...(conversationKind === "paper" && basePaperItemId > 0
      ? { basePaperItemId }
      : {}),
  };
}

/** The longest of a computed `transition-duration` + `-delay` list, in ms. */
function transitionMs(style: CSSStyleDeclaration | null | undefined): number {
  const parse = (value: string | undefined) =>
    String(value || "")
      .split(",")
      .map((part) => {
        const text = part.trim();
        const number = parseFloat(text);
        if (!Number.isFinite(number)) return 0;
        return text.endsWith("ms") ? number : number * 1000;
      });
  const durations = parse(style?.transitionDuration);
  const delays = parse(style?.transitionDelay);
  let longest = 0;
  durations.forEach((duration, index) => {
    longest = Math.max(longest, duration + (delays[index] || 0));
  });
  return longest;
}

/** Bind the row and drawer `buildUI` placed in this panel. Idempotent. */
export function mountTaskProgressPanel(body: Element): TaskProgressView | null {
  installTaskProgressRequestLifecycle();
  for (const other of Array.from(panels.keys())) {
    if (other !== body && isGone(other)) disposeTaskProgressPanel(other);
  }
  const existing = panels.get(body);
  const row = body.querySelector(
    "#llm-task-progress",
  ) as HTMLButtonElement | null;
  const drawer = body.querySelector(
    "#llm-task-progress-drawer",
  ) as HTMLElement | null;
  const shell = body.querySelector("#llm-chat-shell") as HTMLElement | null;
  const chatBox = body.querySelector("#llm-chat-box") as HTMLElement | null;
  const panelRoot = body.querySelector("#llm-main") as HTMLElement | null;
  if (!row || !drawer || !shell || !chatBox || !panelRoot) return null;
  const curtain = row.closest(
    ".llm-task-progress-curtain",
  ) as HTMLElement | null;
  if (existing?.row === row) return existing.view;
  if (existing) {
    existing.view.dispose();
    existing.strip?.dispose();
    panels.delete(body);
  }
  const win = body.ownerDocument?.defaultView;
  const timers = {
    setTimeout: (callback: () => void, ms: number) =>
      (win || globalThis).setTimeout(callback, ms),
    clearTimeout: (handle: unknown) =>
      (win || globalThis).clearTimeout(handle as number),
    now: () => win?.performance?.now?.() ?? Date.now(),
  };
  const stripHost = body.querySelector("#llm-task-strip") as HTMLElement | null;
  const inWindow = panelRoot.dataset.standalone === "true";
  const strip = stripHost
    ? mountTaskProgressStrip({
        doc: body.ownerDocument as Document,
        host: stripHost,
        shortcutRow: body.querySelector("#llm-shortcuts"),
        deps: timers,
        onOpen: inWindow ? () => toggleTaskProgressDock(body) : undefined,
        onDismiss: () => setTaskProgressPresent(false),
        onVisibilityChange: () => paintTaskProgressToggle(body),
      })
    : null;
  strip?.setPresent(getTaskProgressStripShownPref());
  const mounted: MountedPanel = {
    view: null as never,
    strip,
    inWindow,
    ringTimer: null,
    timers,
    input: null,
    row,
    conversationKey: null,
    toggleApplies: false,
  };
  mounted.view = mountTaskProgressView({
    doc: body.ownerDocument as Document,
    row,
    drawer,
    shell,
    chatBox,
    keyTarget: panelRoot,
    deps: {
      ...timers,
      resolveMineru: resolveMineruHint,
      // The row came or went without a sync (a run's steps, a paper read in
      // depth): the button follows.
      onVisibilityChange: () => paintTaskProgressToggle(body),
      layout: win
        ? {
            motionMs: () => transitionMs(win.getComputedStyle(drawer)),
            curtainMs: () =>
              curtain ? transitionMs(win.getComputedStyle(curtain)) : 0,
            chatStripPx: () =>
              parseFloat(win.getComputedStyle(chatBox)?.minHeight || "") || 0,
            observeResize: (target, onResize) => {
              const Observer = (win as any).ResizeObserver as
                | typeof ResizeObserver
                | undefined;
              if (!Observer) return () => undefined;
              const observer = new Observer(() => onResize());
              observer.observe(target);
              return () => observer.disconnect();
            },
            // Runs in the resize callback, after layout and before paint, so
            // a chat at the bottom stays there on every frame of the motion
            // and a chat being read keeps its anchor (the scroll owner's own
            // observer would correct one frame later).
            onChatResized: () => {
              const key = mounted.conversationKey;
              if (key) reconcileChatScroll(key, chatBox as HTMLDivElement);
            },
          }
        : undefined,
    },
  });
  panels.set(body, mounted);
  return mounted.view;
}

/** Re-point a panel's view at the conversation and mode it shows now. */
export function syncTaskProgressPanel(body: Element): void {
  const view = mountTaskProgressPanel(body);
  const mounted = panels.get(body);
  if (!view || !mounted) return;
  const input = resolvePanelInput(body);
  if (!input) return;
  mounted.conversationKey = input.conversationKey;
  mounted.toggleApplies = toggleApplies(input);
  mounted.input = input;
  docks.get(body)?.onInput(input);
  // The row stays out of the chat: the strip or the dock shows the run.
  view.setInput({
    ...input,
    visibility: { ...input.visibility, userChoice: "hidden" },
  });
  mounted.strip?.setInput(input);
  paintTaskProgressToggle(body);
}

/**
 * Task progress is on screen above the chat box (its chip, and in a sidebar
 * panel its block), or taken away. One choice for every panel, remembered
 * by Zotero: the chip's x takes it away, the Task progress button brings it
 * back.
 */
function setTaskProgressPresent(present: boolean): void {
  setTaskProgressStripShownPref(present);
  for (const [other, entry] of Array.from(panels)) {
    if (!entry.strip || isGone(other)) continue;
    entry.strip.setPresent(present);
    paintTaskProgressToggle(other);
  }
}

/** The standalone window's Task progress list in the side panel: open or close. */
function toggleTaskProgressDock(body: Element): void {
  const dock = docks.get(body);
  if (!dock) return;
  if (dock.isDocked()) dock.close();
  else dock.open();
  paintTaskProgressToggle(body);
}

/**
 * The Task progress button's click. In a sidebar panel it takes the chip
 * and the block away, or brings them back. In the standalone window it
 * brings a removed chip back; with the chip there, it opens or closes the
 * Task progress list in the side panel.
 */
export function toggleTaskProgressPanel(body: Element): void {
  const mounted = panels.get(body);
  const conversationKey = mounted?.conversationKey;
  if (!mounted || !conversationKey || !mounted.toggleApplies) return;
  const present = getTaskProgressStripShownPref();
  if (!mounted.inWindow) return setTaskProgressPresent(!present);
  if (!present) return setTaskProgressPresent(true);
  toggleTaskProgressDock(body);
}

/** Whether a click keeps a paper's pop-up card open in this panel. */
export function isTaskPaperCardOpen(body: Element): boolean {
  return panels.get(body)?.strip?.isCardOpen() ?? false;
}

export function closeTaskPaperCard(body: Element): void {
  panels.get(body)?.strip?.closeCard();
}

/**
 * Let a Task progress button (the standalone title bar's or the sidebar
 * header's) drive this panel body's Task progress, and keep it pressed while
 * Task progress shows. Returns the unbinding, for the panel's close (before
 * its teardown).
 */
export function bindTaskProgressToggle(
  body: Element,
  button: HTMLButtonElement,
): () => void {
  const onClick = (event: Event) => {
    event.preventDefault?.();
    toggleTaskProgressPanel(body);
  };
  button.addEventListener("click", onClick);
  toggleButtons.set(body, button);
  paintTaskProgressToggle(body);
  return () => {
    button.removeEventListener("click", onClick);
    if (toggleButtons.get(body) === button) toggleButtons.delete(body);
  };
}

function paintTaskProgressToggle(body: Element): void {
  const button = toggleButtons.get(body);
  // A closed window's button is never seen again.
  if (!button || isGone(body)) return;
  const mounted = panels.get(body);
  const applies = Boolean(mounted?.toggleApplies);
  const shown =
    applies &&
    (mounted && !mounted.inWindow
      ? getTaskProgressStripShownPref()
      : Boolean(docks.get(body)?.isDocked()));
  // The ring: while the agent works, how many of the papers are read. A
  // sidebar panel's strip says so itself while it shows.
  let progress: { read: number; total: number } | null = null;
  const record =
    applies && mounted?.conversationKey && !(!mounted.inWindow && shown)
      ? getTaskProgress(mounted.conversationKey)
      : null;
  if (record && isTaskRunLive(record)) {
    const rows = buildTaskProgressPaperRows(record);
    if (rows.length) {
      const counts = countTaskProgress(record, rows);
      progress = {
        read: counts.read,
        total: Math.max(counts.total, rows.length),
      };
    }
  }
  applyTaskProgressToggleState(button, { applies, shown, progress });
}

/** The run moved on: the button's ring follows, at most four times a second. */
function scheduleTaskProgressRing(body: Element, mounted: MountedPanel): void {
  if (mounted.ringTimer !== null || !toggleButtons.has(body)) return;
  try {
    mounted.ringTimer = mounted.timers.setTimeout(() => {
      mounted.ringTimer = null;
      if (panels.get(body) === mounted) paintTaskProgressToggle(body);
    }, TASK_PROGRESS_REPAINT_MS);
  } catch {
    // The window is gone; its button is never seen again.
  }
}

/**
 * A panel that left its document, or whose window closed. A closed window's
 * elements still report `isConnected` (to the dead document), so the window
 * is checked too.
 */
function isGone(body: Element): boolean {
  const view = body.ownerDocument?.defaultView;
  return !body.isConnected || !view || view.closed;
}

export function syncTaskProgressPanelsForConversation(
  conversationKey: number,
): void {
  for (const [body, mounted] of Array.from(panels)) {
    if (isGone(body)) {
      disposeTaskProgressPanel(body);
      continue;
    }
    if (mounted.conversationKey === conversationKey)
      syncTaskProgressPanel(body);
  }
}

/**
 * Re-sync every mounted panel and repaint it now (workflow harness): the
 * scope listing is re-resolved if the library index moved on.
 */
export function flushTaskProgressPanels(): void {
  for (const [body, mounted] of Array.from(panels)) {
    if (isGone(body)) {
      disposeTaskProgressPanel(body);
      continue;
    }
    syncTaskProgressPanel(body);
    mounted.view.flush();
    mounted.strip?.flush();
  }
}

/** Called by the panel's own teardown, so a closed panel stops syncing. */
export function disposeTaskProgressPanel(body: Element): void {
  const mounted = panels.get(body);
  if (!mounted) return;
  mounted.view.dispose();
  mounted.strip?.dispose();
  if (mounted.ringTimer !== null) {
    try {
      mounted.timers.clearTimeout(mounted.ringTimer);
    } catch {
      // The window is gone, and its timers with it.
    }
    mounted.ringTimer = null;
  }
  panels.delete(body);
  // No panel, nothing to show or hide.
  paintTaskProgressToggle(body);
}

/** Mounted panels and the conversations they show (workflow harness). */
export function listMountedTaskProgressPanelsForTests(): Array<{
  conversationKey: number | null;
  gone: boolean;
  documentURI: string;
}> {
  return Array.from(panels, ([body, mounted]) => ({
    conversationKey: mounted.conversationKey,
    gone: isGone(body),
    documentURI: body.ownerDocument?.documentURI || "",
  }));
}
