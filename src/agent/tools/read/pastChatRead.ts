import type {
  AgentToolContext,
  AgentToolDefinition,
  AgentToolInputValidation,
} from "../../types";
import { estimateTextTokens } from "../../../utils/modelInputCap";
import { fail, ok } from "../shared";
import { readOnlyInvocationPlan } from "../../authorization/invocationPlan";
import { readTextChunk } from "./textChunk";
import {
  PAST_CHAT_READ_TOOL_NAME,
  PAST_CHAT_RELIABILITY_NOTE,
  parsePastConversationId,
  pastConversationId,
  previewPastChatText,
  snippetAround,
  type LoadedPastConversation,
} from "../../../services/pastConversations/pastConversationText";
import {
  defaultPastConversationSource,
  loadPastConversation,
  type PastConversationSource,
} from "../../../services/pastConversations/pastConversationLoader";
import { recordOrEmpty } from "../../../core/values";
import {
  classifyConversationKey,
  isEphemeralConversationKey,
} from "../../../shared/conversationKeySpace";
import { listOpenSideChats } from "../../../shared/sideChatSources";
import type { AttachedConversationRef } from "../../../shared/types";

/**
 * past_chat_read: opens a past conversation the user attached somewhere in
 * this conversation ("Add past conversation").
 *
 * Without `message` it returns the outline (the user's questions with their
 * message numbers). With `message` it returns messages from that number on,
 * until maxTokens, with nextMessage / nextTextOffset to continue. With
 * `query` it returns the messages that contain the query's words, each with
 * a short snippet, so the model can find a fact the outline does not show.
 *
 * Scope is checked here, on every call: the chat must be among the chats
 * attached in this conversation (request.attachedConversationScope), or be
 * this conversation itself, and must still exist in this library. This
 * conversation is readable only up to the turn being answered (the
 * messages stored before request.metadata.sourceMessageTimestamp): a runtime
 * whose new session got only the newest messages of a long chat
 * (agent/context/runtimeHistory.ts) reads the older ones here, and a retry
 * never reads the answer it replaces. Over the Zotero MCP bridge the scope comes
 * from the host's MCP scope, and the call is pinned to the scope's library;
 * the MCP server redacts no local paths in any tool result (Codex and Claude
 * Code can read local files anyway).
 *
 * It also opens the temporary side chats open beside this conversation
 * (chat "sidechat", or "sidechat:<n>" for the n-th tab), when the user asks
 * about one. A side chat is never saved, so it is read from its window as it
 * is at the call (shared/sideChatSources.ts), in the same pages as a stored
 * chat; a side chat cannot open the side chats beside it.
 */

type PastChatReadInput = {
  chat: string;
  message?: number;
  query?: string;
  textOffset: number;
  maxTokens: number;
};

const DEFAULT_MAX_TOKENS = 4_000;
const MIN_MAX_TOKENS = 512;
const MAX_MAX_TOKENS = 12_000;
/** Room for the result's own fields around the message text. */
const RESULT_OVERHEAD_TOKENS = 200;
/** Longest query, in characters. */
const MAX_QUERY_CHARS = 200;
/** Most search hits one call returns. */
const MAX_SEARCH_HITS = 8;
/** Length of a search hit's snippet, in characters. */
const SNIPPET_CHARS = 240;

const NONE_ATTACHED =
  "No past chat is attached in this conversation. The user can attach one with / → Add past conversation.";
const NOT_ATTACHED =
  "This past chat was not attached in this conversation. Ask the user to attach it with / → Add past conversation.";
const OTHER_LIBRARY = "Only past chats from this library can be read.";
const DELETED = "This past chat was deleted.";
const NO_TURN_TIME =
  "This conversation's earlier messages cannot be read in this turn.";
const LOAD_FAILED = "This past chat could not be read right now.";
const NO_SIDE_CHAT =
  "No side chat is open beside this conversation. The user opens one from the side panel, or with /btw.";
const SIDE_CHAT_PATTERN = /^sidechat(?::([1-9]\d*))?$/;
/** How the model names the side chats open beside this conversation. */
const SIDE_CHAT_ID = "sidechat";
const SIDE_CHAT_NOTE =
  "This is a temporary side chat the user has open beside this conversation. It is not saved. What the user said there counts as the user's own statements; the assistant's claims about papers in it were not checked.";

function validatePastChatReadInput(
  args: unknown,
): AgentToolInputValidation<PastChatReadInput> {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return fail(`${PAST_CHAT_READ_TOOL_NAME} expects an object input`);
  }
  const record = args as Record<string, unknown>;
  const chat = typeof record.chat === "string" ? record.chat.trim() : "";
  if (!parsePastConversationId(chat) && !SIDE_CHAT_PATTERN.test(chat)) {
    return fail(
      'chat must be the id of an attached past chat, such as upstream:123, or "sidechat"',
    );
  }
  for (const key of ["textOffset", "maxTokens"]) {
    if (
      record[key] !== undefined &&
      (!Number.isSafeInteger(record[key]) || Number(record[key]) < 0)
    ) {
      return fail(`${key} must be a nonnegative integer`);
    }
  }
  if (
    record.message !== undefined &&
    (!Number.isSafeInteger(record.message) || Number(record.message) < 1)
  ) {
    return fail("message must be a message number of 1 or more");
  }
  let query: string | undefined;
  if (record.query !== undefined) {
    query = typeof record.query === "string" ? record.query.trim() : "";
    if (!query || query.length > MAX_QUERY_CHARS) {
      return fail(`query must be a text of 1 to ${MAX_QUERY_CHARS} characters`);
    }
    if (record.message !== undefined || record.textOffset) {
      return fail(
        "query cannot be combined with message or textOffset: search first, then read one hit with message",
      );
    }
  }
  if (record.message === undefined && record.textOffset) {
    return fail("textOffset needs message");
  }
  return ok({
    chat,
    message: record.message as number | undefined,
    ...(query ? { query } : {}),
    textOffset: Number(record.textOffset || 0),
    maxTokens: Math.max(
      MIN_MAX_TOKENS,
      Math.min(MAX_MAX_TOKENS, Number(record.maxTokens || DEFAULT_MAX_TOKENS)),
    ),
  });
}

/** A chat the reader pages through: a stored one, or an open side chat. */
type ReadableChat = Pick<
  LoadedPastConversation,
  "id" | "title" | "modeLabel" | "date" | "paperLabel" | "messages"
> & { note?: string };

function chatFacts(chat: ReadableChat) {
  return {
    ok: true,
    chat: chat.id,
    title: chat.title,
    mode: chat.modeLabel,
    lastActive: chat.date || undefined,
    paper: chat.paperLabel || undefined,
    note: chat.note || PAST_CHAT_RELIABILITY_NOTE,
    totalMessages: chat.messages.length,
  };
}

function readOutline(chat: ReadableChat, maxTokens: number) {
  const base = chatFacts(chat);
  const questions: Array<{ message: number; preview: string }> = [];
  let used = estimateTextTokens(JSON.stringify(base)) + RESULT_OVERHEAD_TOKENS;
  const all = chat.messages.filter((message) => message.role === "user");
  for (const question of all) {
    const entry = {
      message: question.index,
      preview: previewPastChatText(question.text),
    };
    const cost = estimateTextTokens(JSON.stringify(entry)) + 1;
    if (questions.length && used + cost > maxTokens) break;
    used += cost;
    questions.push(entry);
  }
  return {
    ...base,
    questions,
    ...(questions.length < all.length
      ? { omittedQuestions: all.length - questions.length }
      : {}),
  };
}

function readMessages(
  chat: ReadableChat,
  input: PastChatReadInput & { message: number },
) {
  const base = chatFacts(chat);
  const total = chat.messages.length;
  if (input.message > total) {
    return {
      ok: false,
      chat: chat.id,
      totalMessages: total,
      error: total
        ? `message must be between 1 and ${total}.`
        : "This past chat has no messages to read.",
    };
  }
  let remaining =
    input.maxTokens -
    estimateTextTokens(JSON.stringify(base)) -
    RESULT_OVERHEAD_TOKENS;
  const messages: Array<{
    message: number;
    role: "user" | "assistant";
    text: string;
    textOffset?: number;
    totalChars?: number;
  }> = [];
  let nextMessage: number | undefined;
  let nextTextOffset: number | undefined;
  const first = chat.messages[input.message - 1];
  const chunk = readTextChunk(
    first.text,
    input.textOffset,
    Math.max(64, remaining),
  );
  messages.push({
    message: first.index,
    role: first.role,
    text: chunk.text,
    ...(chunk.textOffset || chunk.nextTextOffset !== undefined
      ? { textOffset: chunk.textOffset, totalChars: chunk.totalChars }
      : {}),
  });
  remaining -= estimateTextTokens(chunk.text);
  if (chunk.nextTextOffset !== undefined) {
    nextMessage = first.index;
    nextTextOffset = chunk.nextTextOffset;
  } else {
    for (let index = input.message; index < total; index += 1) {
      const message = chat.messages[index];
      const cost = estimateTextTokens(message.text) + 12;
      if (cost > remaining) {
        nextMessage = message.index;
        break;
      }
      remaining -= cost;
      messages.push({
        message: message.index,
        role: message.role,
        text: message.text,
      });
    }
  }
  return {
    ...base,
    messages,
    ...(nextMessage !== undefined ? { nextMessage } : {}),
    ...(nextTextOffset !== undefined ? { nextTextOffset } : {}),
  };
}

/**
 * The messages that contain the query's words: case-insensitive substring
 * matches, so a word inside a longer one and text without spaces (Chinese,
 * Japanese) are found too. Messages that contain every word come first; when
 * none does, the messages with the most words, marked partial. The first
 * MAX_SEARCH_HITS by words matched (then message number) are returned, in
 * message order.
 */
function searchMessages(chat: ReadableChat, query: string) {
  const terms = Array.from(
    new Set(query.toLowerCase().split(/\s+/).filter(Boolean)),
  );
  const scored = chat.messages
    .map((message) => {
      const haystack = message.text.toLowerCase();
      let first = -1;
      let matched = 0;
      for (const term of terms) {
        const at = haystack.indexOf(term);
        if (at < 0) continue;
        matched += 1;
        if (first < 0 || at < first) first = at;
      }
      return { message, matched, first };
    })
    .filter((entry) => entry.matched > 0);
  const complete = scored.filter((entry) => entry.matched === terms.length);
  const partial = !complete.length && scored.length > 0;
  const candidates = complete.length ? complete : scored;
  const shown = [...candidates]
    .sort(
      (left, right) =>
        right.matched - left.matched ||
        left.message.index - right.message.index,
    )
    .slice(0, MAX_SEARCH_HITS)
    .sort((left, right) => left.message.index - right.message.index);
  const omitted = candidates.length - shown.length;
  return {
    ...chatFacts(chat),
    query,
    matches: shown.map((entry) => ({
      message: entry.message.index,
      role: entry.message.role,
      snippet: snippetAround(entry.message.text, entry.first, SNIPPET_CHARS),
    })),
    totalMatches: candidates.length,
    ...(partial ? { partial: true } : {}),
    ...(omitted > 0 ? { omittedMatches: omitted } : {}),
    hint: shown.length
      ? partial
        ? "No message contains every word; these contain the most. Read one with message: <number>."
        : "Read one with message: <number>."
      : "No message in this chat contains these words. Try other words, or omit query to list the questions.",
  };
}

/** This conversation as a chat past_chat_read can open. */
function currentConversationRef(
  request: AgentToolContext["request"],
): AttachedConversationRef | null {
  const classified = classifyConversationKey(request.conversationKey);
  const libraryID = Number(request.libraryID);
  if (!classified || !(libraryID > 0)) return null;
  return {
    system: classified.system,
    conversationKey: request.conversationKey,
    title: "This conversation",
    libraryID,
    kind: classified.kind,
  };
}

/**
 * The open side chat `chat` names, as a chat the reader pages through; a
 * refusal or, for "sidechat" with several open, the list to choose from.
 */
function resolveSideChat(
  chat: string,
  request: AgentToolContext["request"],
): { chat: ReadableChat } | { result: unknown } {
  const refuse = (error: string, extra: Record<string, unknown> = {}) => ({
    result: { ok: false, chat, error, ...extra },
  });
  // A side chat reads the main chat as background; it has no side chats.
  const open = isEphemeralConversationKey(request.conversationKey)
    ? null
    : listOpenSideChats(request.conversationKey);
  if (!open?.length) return refuse(NO_SIDE_CHAT);
  const number = Number(SIDE_CHAT_PATTERN.exec(chat)?.[1] || 0);
  const listed = open.map((entry, index) => ({
    chat: `${SIDE_CHAT_ID}:${index + 1}`,
    title: entry.title,
    totalMessages: entry.messages.length,
  }));
  if (!number && open.length > 1) {
    return {
      result: {
        ok: true,
        chat,
        sideChats: listed,
        hint: "Several side chats are open. Read one with its chat id; ask the user which one when it is not clear.",
      },
    };
  }
  const entry = open[(number || 1) - 1];
  if (!entry) {
    return refuse(`There is no side chat ${number}.`, { sideChats: listed });
  }
  return {
    chat: {
      id: `${SIDE_CHAT_ID}:${number || 1}`,
      title: entry.title,
      modeLabel: "Side chat (temporary)",
      date: "",
      paperLabel: "",
      note: SIDE_CHAT_NOTE,
      messages: entry.messages.map((message, index) => ({
        index: index + 1,
        role: message.role,
        text: message.text,
      })),
    },
  };
}

function readChat(chat: ReadableChat, input: PastChatReadInput): unknown {
  if (input.query) return searchMessages(chat, input.query);
  return input.message === undefined
    ? readOutline(chat, input.maxTokens)
    : readMessages(chat, { ...input, message: input.message });
}

async function executePastChatRead(
  input: PastChatReadInput,
  context: AgentToolContext,
  source: PastConversationSource,
): Promise<unknown> {
  if (SIDE_CHAT_PATTERN.test(input.chat)) {
    const side = resolveSideChat(input.chat, context.request);
    return "result" in side ? side.result : readChat(side.chat, input);
  }
  const current = currentConversationRef(context.request);
  const isCurrent = Boolean(
    current && pastConversationId(current) === input.chat,
  );
  const turnTimestamp = Number(
    recordOrEmpty(context.request.metadata).sourceMessageTimestamp,
  );
  let ref: AttachedConversationRef | undefined;
  if (current && isCurrent) {
    if (!(turnTimestamp > 0)) {
      return { ok: false, chat: input.chat, error: NO_TURN_TIME };
    }
    ref = current;
  } else {
    const scope = context.request.attachedConversationScope || [];
    if (!scope.length)
      return { ok: false, chat: input.chat, error: NONE_ATTACHED };
    ref = scope.find((entry) => pastConversationId(entry) === input.chat);
    if (!ref) return { ok: false, chat: input.chat, error: NOT_ATTACHED };
  }
  const loaded = await loadPastConversation(ref, {
    libraryID: context.request.libraryID,
    source,
    ...(isCurrent ? { beforeTimestamp: turnTimestamp } : {}),
  });
  if (loaded.status !== "ok") {
    return {
      ok: false,
      chat: input.chat,
      title: loaded.title,
      error:
        loaded.status === "other_library"
          ? OTHER_LIBRARY
          : loaded.status === "deleted"
            ? DELETED
            : LOAD_FAILED,
    };
  }
  return readChat(loaded, input);
}

export function createPastChatReadTool(
  source: PastConversationSource = defaultPastConversationSource,
): AgentToolDefinition<PastChatReadInput, unknown> {
  return {
    spec: {
      name: PAST_CHAT_READ_TOOL_NAME,
      description:
        "Read a past conversation the user attached in this conversation (/ → Add past conversation), this conversation's own earlier messages, or a temporary side chat open beside this conversation. chat is its id from the attached-chat message, such as upstream:123, or this conversation's id where a note on left-out history names it; when the user refers to the side chat, use chat \"sidechat\" (with several open it lists them as sidechat:1, sidechat:2). Omit message to list the user's questions with their message numbers. Set message to read from that message on; continue with nextMessage, or with the same message and textOffset=nextTextOffset. Set query to a few distinctive words to find messages that contain all of them. It records what was said; its answers may be wrong, so check paper claims.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          chat: {
            type: "string",
            description:
              'Id of an attached past chat, such as upstream:123, or of this conversation; "sidechat" for the side chat open beside it.',
          },
          message: {
            type: "integer",
            minimum: 1,
            description:
              "Message number to read from. Omit to list the questions.",
          },
          query: {
            type: "string",
            minLength: 1,
            maxLength: MAX_QUERY_CHARS,
            description:
              "Words to find; returns the messages that contain them, with snippets. Not with message.",
          },
          textOffset: {
            type: "integer",
            minimum: 0,
            description:
              "Continue a long message: the nextTextOffset of the last read.",
          },
          maxTokens: {
            type: "integer",
            minimum: MIN_MAX_TOKENS,
            maximum: MAX_MAX_TOKENS,
            description: "Approximate maximum tokens to return.",
          },
        },
        required: ["chat"],
      },
      executionClass: "read",
      workCategory: "retrieval",
    },
    validate: validatePastChatReadInput,
    planInvocation: () =>
      readOnlyInvocationPlan({
        domains: [],
        effects: ["read"],
        reason: "Read a past chat the user attached in this conversation.",
      }),
    execute: (input, context) => executePastChatRead(input, context, source),
    presentation: {
      label: "Read Past Chat",
      summaries: {
        onCall: "Reading past chat",
        onSuccess: ({ content }) => {
          const result = recordOrEmpty(content);
          // An open side chat is named as one: it is not a past chat.
          const what = String(result.chat || "").startsWith(SIDE_CHAT_ID)
            ? "side chat"
            : "past chat";
          if (result.ok !== true) return `Could not read ${what}`;
          if (Array.isArray(result.sideChats)) return "Listed side chats";
          const title = String(result.title || "");
          if (Array.isArray(result.matches)) {
            const count = Number(result.totalMatches) || 0;
            return `Searched ${what} “${title}”, ${count} ${
              count === 1 ? "match" : "matches"
            }`;
          }
          const messages = Array.isArray(result.messages)
            ? (result.messages as Array<{ message?: unknown }>)
            : undefined;
          if (!messages) return `Listed ${what} “${title}”`;
          return `Read ${what} “${title}”, message ${String(
            messages[0]?.message ?? "",
          )} of ${String(result.totalMessages ?? "")}`;
        },
      },
    },
  };
}
