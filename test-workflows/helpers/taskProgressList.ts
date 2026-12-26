/**
 * The Task progress list, where a person reads it: the standalone window's
 * side panel, opened from the title bar's Task progress button. (The sidebar
 * shows a run as a chip, a block and a paper's pop-up card, never the list.)
 */
import type { WorkflowTestApi } from "../../src/modules/contextPanel/workflowTestTypes";

declare const Zotero: any;

export type TaskProgressListWindow = {
  win: any;
  doc: Document;
  /** The window's whole content: the chat and the side panel. */
  root: HTMLElement;
  /** The chat's own panel. */
  main: () => HTMLElement;
  /** The side panel's Task progress tab, once it is open. */
  tab: () => HTMLElement | null;
  /** The list's heading row and its body, in the tab. */
  row: () => HTMLButtonElement;
  drawer: () => HTMLElement;
  /** Open the tab (a no-op when it shows) and wait for its list. */
  openList: () => Promise<HTMLElement>;
};

async function poll(
  check: () => boolean,
  message: string | (() => string),
  timeoutMs = 20000,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (check()) return;
    await Zotero.Promise.delay(50);
  }
  if (check()) return;
  throw new Error(
    `Timed out: ${typeof message === "function" ? message() : message}`,
  );
}

/** Show `itemId`'s chat ("paper") or the Library chat ("open") in the window. */
export async function openTaskProgressWindow(
  api: WorkflowTestApi,
  itemId: number,
  chat: "paper" | "open",
): Promise<TaskProgressListWindow> {
  await api.openStandaloneForItem(itemId);
  await api.clickStandaloneTab(chat);
  const win = Zotero.LLMForZotero.data.standaloneWindow as any;
  const doc = win.document as Document;
  const main = () =>
    doc.querySelector(".llm-standalone-content #llm-main") as HTMLElement;
  await poll(
    () =>
      main()?.dataset.conversationKind ===
      (chat === "paper" ? "paper" : "global"),
    () =>
      `the window shows the ${chat} chat (${main()?.dataset.conversationKind})`,
  );
  return {
    win,
    doc,
    root: doc.documentElement as HTMLElement,
    main,
    ...taskProgressTabOf(api, win),
  };
}

/** The Task progress tab of an open standalone window's side panel. */
export function taskProgressTabOf(
  api: WorkflowTestApi,
  win: any,
): Pick<TaskProgressListWindow, "tab" | "row" | "drawer" | "openList"> {
  const doc = win.document as Document;
  const tab = () =>
    doc.querySelector(
      ".llm-standalone-side-panel-task-progress",
    ) as HTMLElement | null;
  const shown = () =>
    Boolean(tab()) && tab()!.getBoundingClientRect().width > 0;
  const row = () =>
    tab()?.querySelector(".llm-task-progress") as HTMLButtonElement;
  const drawer = () =>
    tab()?.querySelector(".llm-task-progress-drawer") as HTMLElement;
  const openList = async () => {
    const button = () =>
      doc.querySelector(
        ".llm-standalone-content-title-actions .llm-standalone-icon-task-progress",
      ) as HTMLButtonElement | null;
    await poll(
      () => {
        api.flushTaskProgress();
        return Boolean(button()) && !button()!.hidden && !button()!.disabled;
      },
      () =>
        `the title bar offers Task progress (${button()?.outerHTML.slice(0, 300)})`,
    );
    // As a person clicks it: in the window in front, which gets its frames.
    win.focus();
    if (!shown()) button()!.click();
    await poll(
      () => {
        api.flushTaskProgress();
        return shown() && Boolean(drawer());
      },
      () => `Task progress shows in the side panel (${shown()})`,
    );
    // The window widens for the panel one frame at a time.
    await poll(
      () => tab()!.getBoundingClientRect().right <= win.innerWidth + 1,
      () =>
        `the window grows to hold the side panel (${Math.round(tab()!.getBoundingClientRect().right)} > ${win.innerWidth})`,
      15000,
    );
    return tab()!;
  };
  return { tab, row, drawer, openList };
}
