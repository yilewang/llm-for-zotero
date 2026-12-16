import { cancelPendingChatRender } from "./progressiveChatRender";
import type { Message } from "./types";

export type MountedAssistantView = {
  dispose(): void;
  wrapper: HTMLElement;
  bubble: HTMLElement;
  trace: HTMLElement | null;
  reasoningSummary?: string;
  reasoningDetails?: string;
  runMode?: Message["runMode"];
  modelName?: string;
  modelProviderLabel?: string;
  actionSummaryHost: HTMLElement;
  user: Message | null;
  runId?: string;
  text: string;
  quoteCitations?: Message["quoteCitations"];
  quoteOverride?: Message["quoteDisplayOverride"];
  /** The web markers the answer was drawn with (see webSourceAnchorsKey). */
  webSourceAnchorsKey: string;
  /** The figures the answer was drawn with (see answerFigureIndexKey). */
  answerFiguresKey: string;
  answer?: HTMLElement;
  streaming?: boolean;
  documentId?: string;
  reasoning?: MountedReasoningPanel;
};
export const mountedAssistantViews = new WeakMap<
  HTMLElement,
  Map<Message, MountedAssistantView>
>();

export type ReasoningPart = "summary" | "details";
export type MountedReasoningPanel = {
  panel: HTMLDetailsElement;
  bodyWrap: HTMLElement;
  text: Partial<Record<ReasoningPart, HTMLElement>>;
};

/** Cancel the old draw and release only the answers the next render replaces.
 * The same box can keep a prefix of turns or switch to a different chat. */
export function disposeChatMessageViews(
  box: HTMLElement,
  kept?: ReadonlySet<Message>,
): void {
  cancelPendingChatRender(box);
  const views = mountedAssistantViews.get(box);
  if (!views) return;
  for (const [message, view] of views) {
    if (kept?.has(message)) continue;
    view.dispose();
    views.delete(message);
  }
  if (!views.size) mountedAssistantViews.delete(box);
}
