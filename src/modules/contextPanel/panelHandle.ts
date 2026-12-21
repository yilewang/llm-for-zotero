import type {
  SeedConversationInput,
  SeedConversationResult,
} from "./seededConversation";
import type { StandaloneConversationSwitchDecision } from "./standaloneConversationSwitch";
import type { ComposerContextHandoff } from "./contexts/composerContextHandoff";

/**
 * The typed surface a mounted panel publishes for code outside its setup
 * closure. setupHandlers publishes one handle per setup and unpublishes it at
 * cleanup; readers look it up by panel body.
 */
export type PanelHandle = {
  /** Re-derive the auto-loaded context source for the panel's current item. */
  refreshContextSourceForCurrentItem(): void;
  /**
   * Add Zotero items as default context to the panel's current conversation
   * (no new conversation), the way Zotero's "Add as context" action does.
   */
  addItemsAsDefaultContext(items: Zotero.Item[]): Promise<void> | void;
  /**
   * Add text as a removable selected-text chip, sent with the panel's next
   * message. Returns whether a chip was added (false for empty text, a
   * duplicate, a full chip list, or a panel with no conversation).
   * `question` is set as the chip's question, also on a duplicate chip.
   */
  addTextContext(
    text: string,
    opts: {
      source: "model" | "sidechat" | "inlineask";
      focusInput?: boolean;
      question?: string;
      /** Text selected in a chat answer: see `SelectedTextContext`. */
      answerWords?: string;
    },
  ): boolean;
  /** Show the reasoning effort that the Claude runtime resolved. */
  applyResolvedClaudeEffort(effort: unknown): void;
  /**
   * Move a mounted paper chat to another paper's chat in place, after Zotero
   * rebound the panel host to that paper. Returns false, changing nothing,
   * when the panel is in a state only a full remount handles; the caller then
   * rebuilds. On true the panel draws the new conversation itself, once;
   * when it cannot, it calls `rebuild` for the host's full remount.
   */
  switchToPaperItem(
    nextItem: Zotero.Item,
    nextBasePaperItem: Zotero.Item | null,
    rebuild: () => void,
  ): boolean;
  /**
   * The standalone window's own panel: whether it can move to `nextItem`'s
   * conversation in place, or why it needs a full remount
   * (standaloneConversationSwitch.ts). Changes nothing.
   */
  resolveConversationSwitch(
    nextItem: Zotero.Item,
  ): StandaloneConversationSwitchDecision;
  /**
   * The standalone window's own panel: moves to `nextItem`'s conversation in
   * place, through the panel's own history switch, and draws it once. The
   * history reload after it does not tell the window's list (the window
   * marks the row itself). Resolves false when the panel cannot move in
   * place, a newer switch overtook this one, or the switch was refused; the
   * caller then remounts if this is still its latest switch.
   */
  switchConversationInPlace(nextItem: Zotero.Item): Promise<boolean>;
  /**
   * Opens a fresh chat of `input.kind` (for a paper chat, the panel's paper)
   * that holds `turns` as real messages and is titled by the first question:
   * a reused empty draft or a new one, in the panel's runtime. Used by
   * Inline Ask's Continue in sidebar (the first question carries the
   * selection) and the side chat's Continue as main chat (the new chat links
   * back to the main chat). In a Claude Code or Antigravity chat the turns
   * also go into the composer as a transcript chip, sent with the next
   * message (a fresh provider session gets no stored history). Refuses,
   * changing nothing, while the panel's conversation is answering (`busy`).
   */
  startConversationWithTurns(
    input: SeedConversationInput,
  ): Promise<SeedConversationResult>;
  /**
   * What the composer would send now (papers, references, folders, tags,
   * attached chats, images, files, selected text), for another panel to
   * send instead ("/btw"). The composer then clears as after a send:
   * unpinned images, files and selected text and attached chats go; papers,
   * references, folders and tags stay. Null for a panel with no
   * conversation.
   */
  takeComposerContext(): ComposerContextHandoff | null;
  /**
   * Sends `text` from this panel's composer, with `context` added to the
   * composer first (entries it already holds are not added twice). Resolves
   * false, sending nothing, for empty text or a panel with no conversation.
   */
  sendQuestion(
    text: string,
    context?: ComposerContextHandoff | null,
  ): Promise<boolean>;
  /**
   * Puts the caret in this panel's composer, with `context` added to the
   * composer first as sendQuestion adds it. Sends nothing. Resolves false
   * for a panel with no conversation.
   */
  focusComposer(context?: ComposerContextHandoff | null): Promise<boolean>;
  /**
   * Deletes the panel's current chat the way its Delete button does, with
   * Undo. Resolves false when nothing was deleted.
   */
  deleteCurrentConversation(): Promise<boolean>;
};

const panelHandles = new WeakMap<Element, PanelHandle>();

export function publishPanelHandle(body: Element, handle: PanelHandle): void {
  panelHandles.set(body, handle);
}

export function getPanelHandle(body: Element): PanelHandle | undefined {
  return panelHandles.get(body);
}

/**
 * Removes the handle only if it is still the one this publisher set, so a
 * stale cleanup cannot remove the handle of a later setup on the same body.
 */
export function unpublishPanelHandle(body: Element, handle: PanelHandle): void {
  if (panelHandles.get(body) === handle) {
    panelHandles.delete(body);
  }
}
