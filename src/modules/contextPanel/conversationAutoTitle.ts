/**
 * Automatic chat titles.
 *
 * A new chat has no title of its own: its catalog row shows the first user
 * message. Once the first answer is stored, this owner asks the chat's own
 * model for a short title and writes it, once, while the row still has no
 * title of its own. A title the user typed, a seeded title, and a title
 * written earlier are therefore never replaced, and the title is not
 * revised later.
 *
 * It listens to the one "the chat list changed" notice that every
 * conversation store announces, so every writer is covered: either chat
 * surface, plain and agent turns, and all four systems. The model call goes
 * through the same tool-free completion route per runtime that paper reading
 * uses (`resolveReaderCompletion`), at the lowest thinking level.
 *
 * A failed call writes nothing and shows nothing: the row keeps the first
 * user message, and the next stored answer in that chat tries again. One
 * attempt is made per user turn.
 */
import {
  subscribeConversationCatalogChanges,
  type ConversationCatalogChange,
} from "../../core/conversations/conversationCatalogEvents";
import {
  conversationRepository,
  RECENT_MESSAGE_WINDOW,
} from "../../core/conversations/repository";
import {
  isConversationSystem,
  isRuntimeConversationSystem,
  assertNeverConversationSystem,
  type ConversationSystem,
  type RuntimeConversationSystem,
} from "../../core/conversations/conversationSystems";
import { appLogger } from "../../core/logging";
import {
  resolveReaderCompletion,
  type ReaderChoice,
} from "../../agent/reader/resolveReader";
import { isReaderApiEntry } from "../../agent/reader/readerChoiceFromSelection";
import { getRegisteredConversationScope } from "../../shared/conversationRegistry";
import { getConversationWriteGeneration } from "../../shared/conversationWriteFence";
import { getModelEntryById } from "../../utils/modelProviders";
import type { StoredChatMessage } from "../../utils/chatStore";

/** Upper bound for one title call; a late title is still written. */
const TITLE_CALL_TIMEOUT_MS = 90_000;
/** How much of the question and of the answer the title model is shown. */
const TITLE_SOURCE_CHARS = 2_000;
/** A title the model wrote longer than this is not a title. */
const TITLE_MAX_CHARS = 64;
/**
 * How long a conversation's turns must be quiet before it is checked. A turn
 * stores several rows, and a chat seeded from Inline Ask stores its turns
 * one by one (and removes them again when one fails): the check reads the
 * conversation once they are all in, and stays out of the turn's own end.
 */
const SETTLE_MS = 1_000;
/** How long a row counts as "its title just arrived", for the fade. */
const TITLE_ARRIVAL_MS = 1_500;

const TITLE_INSTRUCTIONS =
  "You name chats. Write a short title for the conversation in the message: 3 to 7 words, in the language of the user's question, naming its specific subject. Reply with the title only: one line, no quotation marks, no ending punctuation, no explanation.";

/** Conversations with a title call in flight. */
const inFlight = new Set<number>();
/** Conversations waiting for their turns to settle. */
const settleTimers = new Map<number, ReturnType<typeof setTimeout>>();
/** Conversations that changed during their check. */
const recheck = new Set<number>();
/** The user turn count each conversation was last tried at. */
const attemptedAtTurn = new Map<number, number>();
/** When each conversation's generated title was written. */
const arrivedAt = new Map<number, number>();

/** Whether the conversation's generated title was written just now. */
export function didConversationTitleJustArrive(
  conversationKey: number,
): boolean {
  const at = arrivedAt.get(conversationKey);
  if (!at) return false;
  if (Date.now() - at <= TITLE_ARRIVAL_MS) return true;
  arrivedAt.delete(conversationKey);
  return false;
}

function clip(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > TITLE_SOURCE_CHARS
    ? `${trimmed.slice(0, TITLE_SOURCE_CHARS)}…`
    : trimmed;
}

/** The answer of a turn that ended normally; "" for a failed or stopped one. */
function completedAnswerText(message: StoredChatMessage): string {
  if (message.role !== "assistant" || message.interrupted) return "";
  const text = (message.text || "").trim();
  if (!text || text === "[Cancelled]" || text.startsWith("Error: ")) return "";
  return text;
}

/** The model's reply as a title; "" when it is not usable as one. */
export function cleanGeneratedTitle(raw: string): string {
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) || "";
  const title = firstLine
    .replace(/^#+\s*/, "")
    .replace(/^title\s*[:：]\s*/i, "")
    .replace(/^["'“”‘’«»「『*_`]+|["'“”‘’«»」』*_`]+$/g, "")
    .replace(/[.。]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!title || title.length > TITLE_MAX_CHARS) return "";
  return title;
}

function runtimeChoice(
  system: RuntimeConversationSystem,
  model: string,
): ReaderChoice {
  switch (system) {
    case "claude_code":
      return { route: "claude_bridge", model };
    case "codex":
      return { route: "codex_responses", model };
    case "antigravity":
      return { route: "antigravity_session", model };
    default:
      return assertNeverConversationSystem(system);
  }
}

/** The chat's own model as a tool-free completion; undefined when it has none. */
function titleChoice(
  system: ConversationSystem,
  answer: StoredChatMessage,
  catalogModel: string | undefined,
): ReaderChoice | undefined {
  if (isRuntimeConversationSystem(system)) {
    return runtimeChoice(
      system,
      (answer.modelName || catalogModel || "").trim(),
    );
  }
  const entry = answer.modelEntryId
    ? getModelEntryById(answer.modelEntryId)
    : null;
  if (!entry || !isReaderApiEntry(entry) || !entry.model.trim()) {
    return undefined;
  }
  return {
    route: "turn_model",
    model: entry.model.trim(),
    apiBase: entry.apiBase,
    apiKey: entry.apiKey,
    authMode: entry.authMode,
    providerProtocol: entry.providerProtocol,
    profileOverride: entry.advanced?.profileOverride,
  };
}

async function titleConversation(conversationKey: number): Promise<void> {
  const scope = await getRegisteredConversationScope(conversationKey);
  if (!scope?.valid || !isConversationSystem(scope.system)) return;
  const system = scope.system;
  const kind = scope.kind === "paper" ? "paper" : "global";
  const target = { system, kind, conversationKey } as const;

  const entry = await conversationRepository.getCatalogEntry(target);
  if (!entry || entry.webchatSession || entry.userTurnCount < 1) return;
  if (attemptedAtTurn.get(conversationKey) === entry.userTurnCount) return;
  if (await conversationRepository.hasStoredCatalogTitle(target)) return;

  // The title describes how the chat began, so read its first messages.
  const messages = await conversationRepository.loadMessages({
    ...target,
    fromStart: true,
  });
  const questionIndex = messages.findIndex(
    (message) => message.role === "user" && message.text.trim(),
  );
  if (questionIndex < 0) return;
  const answers = messages
    .slice(questionIndex + 1)
    .filter((message) => completedAnswerText(message));
  // No finished answer yet: the turn is still running, or it failed.
  if (!answers.length) return;
  const answer = answers[0];

  // The newest answer names the model the chat runs on now: a chat continued
  // from Inline Ask starts with answers another model wrote.
  // In a chat longer than one page that answer is on the newest page.
  const newestAnswer =
    messages.length < RECENT_MESSAGE_WINDOW
      ? answers[answers.length - 1]
      : (await conversationRepository.loadMessages(target))
          .filter((message) => completedAnswerText(message))
          .pop() || answers[answers.length - 1];
  const choice = titleChoice(system, newestAnswer, entry.model);
  if (!choice) return;
  const resolution = resolveReaderCompletion({
    request: { readerLevel: "low" },
    choice,
  });
  if (!resolution.ok) return;

  attemptedAtTurn.set(conversationKey, entry.userTurnCount);
  const generation = getConversationWriteGeneration(conversationKey);
  const startedAt = Date.now();
  const result = await resolution.reader.complete(
    `User's question:\n${clip(messages[questionIndex].text)}\n\nAssistant's answer:\n${clip(completedAnswerText(answer))}`,
    {
      model: resolution.reader.model,
      timeoutMs: TITLE_CALL_TIMEOUT_MS,
      systemMessages: [TITLE_INSTRUCTIONS],
    },
  );
  const title = cleanGeneratedTitle(result.text);
  if (!title) return;
  // The turns may have been deleted while the model wrote: an empty chat
  // gets no title.
  const current = await conversationRepository.getCatalogEntry(target);
  if (!current || current.userTurnCount < 1) return;
  await conversationRepository.touchCatalogTitle({
    ...target,
    title,
    expectedGeneration: generation,
  });
  if (await conversationRepository.hasStoredCatalogTitle(target)) {
    arrivedAt.set(conversationKey, Date.now());
  }
  appLogger.info(
    `LLM: Chat title generated in ${Date.now() - startedAt} ms (${system}, ${resolution.reader.model})`,
  );
}

function onCatalogChanges(changes: readonly ConversationCatalogChange[]): void {
  const keys = new Set<number>();
  for (const change of changes) {
    if (change.reason === "turns" && change.conversationKey) {
      keys.add(change.conversationKey);
    }
    if (change.reason === "deleted" && change.conversationKey) {
      attemptedAtTurn.delete(change.conversationKey);
      arrivedAt.delete(change.conversationKey);
    }
  }
  for (const conversationKey of keys) {
    const pending = settleTimers.get(conversationKey);
    if (pending !== undefined) clearTimeout(pending);
    settleTimers.set(
      conversationKey,
      setTimeout(() => {
        settleTimers.delete(conversationKey);
        run(conversationKey);
      }, SETTLE_MS),
    );
  }
}

/**
 * One check per conversation at a time. A change that arrives during a
 * check (the answer's row, stored while the question's check still runs)
 * runs one more check afterwards, so no stored answer is missed.
 */
function run(conversationKey: number): void {
  if (inFlight.has(conversationKey)) {
    recheck.add(conversationKey);
    return;
  }
  inFlight.add(conversationKey);
  void titleConversation(conversationKey)
    .catch((error) => {
      appLogger.warn("LLM: Chat title was not generated", error);
    })
    .finally(() => {
      inFlight.delete(conversationKey);
      if (recheck.delete(conversationKey)) run(conversationKey);
    });
}

/** Starts titling new chats; the returned function stops it. */
export function startConversationAutoTitle(): () => void {
  const unsubscribe = subscribeConversationCatalogChanges(onCatalogChanges);
  return () => {
    unsubscribe();
    for (const timer of settleTimers.values()) clearTimeout(timer);
    settleTimers.clear();
  };
}
