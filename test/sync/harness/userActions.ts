/**
 * What a user does to built-in chats, through the same store and deletion
 * calls the plugin makes. Loaded by computer.ts after the Zotero stand-in.
 *
 * Each action names the plugin code it follows. The harness acts at the
 * store layer; whether every panel button reaches these calls is checked by
 * the in-Zotero workflow tests.
 */
import * as chatStore from "../../../src/utils/chatStore";
import * as codex from "../../../src/codexAppServer/store";
import {
  changeAnswerHighlight,
  type AnswerHighlightEdit,
} from "../../../src/shared/conversationStore/answerHighlightStore";
import { conversationRepository } from "../../../src/core/conversations/repository";
import {
  finalizeConversationDeletion,
  finalizeQueuedTurnDeletion,
} from "../../../src/modules/contextPanel/conversationDeletion";
import { withConversationWriteLock } from "../../../src/shared/conversationWriteFence";
import {
  getChatDeletedOn,
  keepDeletedChat,
} from "../../../src/services/sync/sections/chatSection";
import { reconcileConversationAttachmentRefs } from "../../../src/modules/contextPanel/conversationAttachmentRefs";
import { MESSAGE_REMOVALS_TABLE } from "../../../src/shared/conversationStore/messageRemovals";
import {
  newMessageSyncId,
  type MessageSyncFields,
} from "../../../src/shared/conversationStore/messageSyncFields";
import {
  storedMessageCursorOf,
  type StoredMessageCursor,
} from "../../../src/shared/conversationMessageSql";
import { keepGeneratedImageFiles } from "../../../src/services/images/generatedImageAssets";
import { normalizeGeneratedChatImages } from "../../../src/shared/generatedImages";
import {
  getStandalonePdfFigureCropCacheDirForAttachmentId,
  writePdfFigureCropCacheToDir,
} from "../../../src/services/pdf/pdfFigureCropCache";
import {
  collectAndDeleteUnreferencedBlobs,
  replaceOwnerAttachmentRefs,
} from "../../../src/utils/attachmentRefStore";

/**
 * The agent runtime's in-memory caches and trace files are not loaded in
 * the harness, so clearing them is a no-op here. The agent rows in the
 * database are still purged by the real deletion, in its transaction.
 */
const AGENT_CACHE_STAND_INS = {
  clearAgentTurnState: async () => undefined,
  clearAgentConversationState: async () => undefined,
  clearAgentToolCaches: () => undefined,
};

type Stored = Awaited<ReturnType<typeof storedMessages>>[number];

export async function storedMessages(
  key: number,
  system: "upstream" | "codex" = "upstream",
) {
  return conversationRepository.loadMessages({
    system,
    conversationKey: key,
    limit: Number.MAX_SAFE_INTEGER,
  });
}

export async function highlight({
  key,
  change,
  system = "upstream",
}: {
  key: number;
  system?: "upstream" | "codex";
  change: AnswerHighlightEdit["change"];
}) {
  const message = (await storedMessages(key, system)).at(-1);
  if (message?.role !== "assistant") throw new Error("No assistant answer");
  return changeAnswerHighlight({
    system,
    conversationKey: key,
    libraryID: 1,
    message,
    change,
  });
}

/** A saved runtime chat with an existing local provider thread. No server is started. */
export async function seedCodexThread() {
  const chat = await codex.createCodexGlobalConversation(1);
  if (!chat) throw new Error("No test chat");
  const key = chat.conversationKey;
  await codex.appendCodexMessage(key, {
    role: "user",
    text: "question",
    timestamp: Date.now(),
  });
  await codex.appendCodexMessage(key, {
    role: "assistant",
    text: "first answer",
    timestamp: Date.now() + 1,
  });
  await codex.upsertCodexConversationSummary({
    libraryID: 1,
    kind: "global",
    conversationKey: key,
    providerSessionId: "local-thread",
  });
  return key;
}

export async function readCodexThread() {
  const [chat] = await codex.listCodexGlobalConversations(1);
  if (!chat) throw new Error("No Codex chat found");
  return {
    key: chat.conversationKey,
    session: chat.providerSessionId,
    message: (await storedMessages(chat.conversationKey, "codex")).at(-1),
  };
}

/** The turns of a chat: each question with the answer after it. */
export async function turns(key: number) {
  const pairs: { user: Stored; answer?: Stored }[] = [];
  for (const message of await storedMessages(key)) {
    if (message.role === "user") pairs.push({ user: message });
    else if (pairs.length && !pairs[pairs.length - 1].answer) {
      pairs[pairs.length - 1].answer = message;
    }
  }
  return pairs;
}

export async function createGlobalChat(): Promise<number> {
  return chatStore.createGlobalConversation(1);
}

/**
 * Many chats with many turns at once, for the speed test: each message's
 * text is `size` characters long. With `citations`, each answer cites that
 * many papers (as the chat stores the papers an answer cites), all the
 * paper of `citedItemID`.
 */
export async function fillChats(args: {
  chats: number;
  turns: number;
  size: number;
  at: number;
  citations?: number;
  citedItemID?: number;
  /**
   * Text as real answers have it: Markdown with line breaks, quotes,
   * LaTeX backslashes and non-English characters, which JSON escapes or
   * writes the slow way. Plain filler otherwise.
   */
  mixed?: boolean;
}): Promise<number[]> {
  const cited = Array.from({ length: args.citations || 0 }, (_, index) => ({
    itemId: args.citedItemID || 0,
    contextItemId: args.citedItemID || 0,
    title: `Cited paper ${index}`,
    citationKey: `cited${index}`,
    firstCreator: "Author",
    year: "2024",
  }));
  const keys: number[] = [];
  const sample = args.mixed
    ? '## Result\n\nThe "effect size" is $\\beta_{i} = 0.42$ (p < .05).\n- 结果显著\t'
    : "lorem ipsum dolor sit amet ";
  const filler = sample.repeat(Math.ceil(args.size / sample.length));
  let at = args.at;
  for (let chat = 0; chat < args.chats; chat++) {
    const key = await chatStore.createGlobalConversation(1);
    keys.push(key);
    // Only the speed tests use this fixture. Seed each fresh chat through
    // the store in one transaction, so setup refreshes the catalog and
    // search index once. The timed reads, edits and syncs are unchanged.
    const messages: {
      message: chatStore.StoredChatMessage;
      fields: MessageSyncFields;
    }[] = [];
    let parentSyncId = "";
    for (let turn = 0; turn < args.turns; turn++) {
      for (const role of ["user", "assistant"] as const) {
        // Timestamps increase by one, so each append would use its own
        // timestamp for the order and edit stamp, and the last row as parent.
        const syncId = newMessageSyncId();
        const timestamp = at++;
        messages.push({
          message: {
            role,
            text: `${role} ${chat}.${turn} ${filler}`
              .slice(0, args.size)
              .trimEnd(),
            timestamp,
            ...(role === "assistant" && cited.length
              ? { citationPaperContexts: cited }
              : {}),
          },
          fields: {
            syncId,
            parentSyncId,
            orderAt: timestamp,
            editStamp: timestamp,
          },
        });
        parentSyncId = syncId;
      }
    }
    if (messages.length) {
      await chatStore.writeSyncedMessages(key, { removeSyncIds: [], messages });
    }
  }
  return keys;
}

/** A new chat about a paper of the library; returns its local key. */
export async function createPaperChat(args: {
  paperItemID: number;
}): Promise<number> {
  const summary = await chatStore.createPaperConversation(1, args.paperItemID);
  if (!summary)
    throw new Error(`could not make a chat for item ${args.paperItemID}`);
  return summary.conversationKey;
}

/**
 * A turn as the built-in chat stores it (chat.ts persistConversationMessage):
 * each message appended, then the chat trimmed to the stored limit.
 */
export async function sendTurn(args: {
  key: number;
  question: string;
  answer: string;
  at: number;
}): Promise<void> {
  const { key } = args;
  await withConversationWriteLock(key, async () => {
    await chatStore.appendMessage(key, {
      role: "user",
      text: args.question,
      timestamp: args.at,
    } as never);
    await chatStore.appendMessage(key, {
      role: "assistant",
      text: args.answer,
      timestamp: args.at + 1,
    } as never);
    // As persistConversationMessage does after each write: the chat's
    // file references are renewed from what it now holds.
    await renewFileRefs(key);
  });
}

/**
 * Retry of the last answer, as the agent engine does it: the answer is
 * rewritten in place and stamped with the current time
 * (agentEngine.ts refreshAssistantMessageTimestampForPersistence).
 */
export async function retryLastAnswer(args: {
  key: number;
  answer: string;
}): Promise<void> {
  const pairs = await turns(args.key);
  const last = pairs[pairs.length - 1];
  if (!last?.answer) throw new Error("no answer to retry");
  const timestamp = Math.max(
    Math.floor(Number(last.answer.timestamp)),
    Math.floor(Number(last.user.timestamp)) + 1,
    Date.now(),
  );
  await chatStore.updateLatestAssistantMessage(args.key, {
    text: args.answer,
    timestamp,
  } as never);
}

/**
 * The user's "fork from here" at an answer: a new chat with the messages up
 * to that answer. Returns the new chat's message texts, in order.
 */
export async function forkAt(args: {
  key: number;
  answer: string;
}): Promise<string[]> {
  const anchor = (await storedMessages(args.key)).find(
    (message) => message.role === "assistant" && message.text === args.answer,
  );
  if (!anchor) throw new Error(`no answer "${args.answer}"`);
  const target = await chatStore.createGlobalConversation(1);
  await chatStore.forkUpstreamConversationMessages({
    sourceConversationKey: args.key,
    targetConversationKey: target,
    throughAssistantTimestamp: Number(anchor.timestamp),
  });
  return (await storedMessages(target)).map((message) => message.text);
}

/**
 * Writes a skill folder here, each file with the change time given (ms),
 * as an editor saving it then would. Returns nothing.
 */
export async function writeSkill(args: {
  name: string;
  files: Record<string, { text: string; at: number }>;
}): Promise<void> {
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const { getUserSkillsDir } =
    await import("../../../src/agent/skills/userSkills");
  const folder = nodePath.join(getUserSkillsDir(), args.name);
  for (const [relative, file] of Object.entries(args.files)) {
    const path = nodePath.join(folder, ...relative.split("/"));
    fs.mkdirSync(nodePath.dirname(path), { recursive: true });
    fs.writeFileSync(path, file.text);
    fs.utimesSync(path, file.at / 1000, file.at / 1000);
  }
}

/** Sets a file of a skill folder here executable, or not. */
export async function setSkillFileExecutable(args: {
  name: string;
  file: string;
  executable: boolean;
}): Promise<void> {
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const { getUserSkillsDir } =
    await import("../../../src/agent/skills/userSkills");
  const path = nodePath.join(getUserSkillsDir(), args.name, args.file);
  fs.chmodSync(path, args.executable ? 0o755 : 0o644);
}

/** Which files of a skill folder here are executable, by relative path. */
export async function skillExecutables(args: {
  name: string;
}): Promise<string[]> {
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const { getUserSkillsDir } =
    await import("../../../src/agent/skills/userSkills");
  const folder = nodePath.join(getUserSkillsDir(), args.name);
  return (fs.readdirSync(folder, { recursive: true }) as string[])
    .map((relative) => relative.split(nodePath.sep).join("/"))
    .filter((relative) => {
      const info = fs.statSync(nodePath.join(folder, relative));
      return info.isFile() && (info.mode & 0o111) !== 0;
    })
    .sort();
}

/** The text of one file of a skill folder here, or null. */
export async function readSkill(args: {
  name: string;
  file: string;
}): Promise<string | null> {
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const { getUserSkillsDir } =
    await import("../../../src/agent/skills/userSkills");
  const path = nodePath.join(getUserSkillsDir(), args.name, args.file);
  return fs.existsSync(path) ? fs.readFileSync(path, "utf8") : null;
}

/** When sync dates each skill folder here (its readLocal change time). */
export async function skillChangedAt(): Promise<Record<string, number>> {
  const { skillsSyncSection } =
    await import("../../../src/agent/skills/skillSync");
  const snapshot = await skillsSyncSection.readLocal({} as never);
  const out: Record<string, number> = {};
  for (const [id, item] of snapshot.items) out[id] = item.changedAt ?? 0;
  return out;
}

/**
 * A turn whose answer places a figure, as persistConversationMessage writes
 * it: the answer carries the figure's recipe (answerFigureRecipes.ts).
 */
export async function sendFigureAnswer(args: {
  key: number;
  question: string;
  answer: string;
  at: number;
  recipe: Record<string, unknown>;
}): Promise<void> {
  await chatStore.appendMessage(args.key, {
    role: "user",
    text: args.question,
    timestamp: args.at,
  } as never);
  await chatStore.appendMessage(args.key, {
    role: "assistant",
    text: args.answer,
    timestamp: args.at + 1,
    figureRecipes: [args.recipe],
  } as never);
}

/** The figure recipes the stored answers of every chat hold, by text. */
export async function figureRecipes(): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const chat of await listChats()) {
    for (const message of await storedMessages(chat.key)) {
      const recipes = (message as { figureRecipes?: unknown[] }).figureRecipes;
      // A text in more than one chat (a fork) lists each chat's.
      if (recipes?.length)
        out[message.text] = [...(out[message.text] || []), ...recipes];
    }
  }
  return out;
}

async function sha256Of(bytes: Uint8Array): Promise<string> {
  const { createHash } = await import("node:crypto");
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/** A PDF attached to a paper; returns its item and its content hash. */
export async function addPdf(args: {
  parentItemID: number;
  seed: string;
}): Promise<{ id: number; key: string; hash: string }> {
  const fs = await import("node:fs");
  const bytes = pictureBytes(args.seed, 4096);
  const folder = `${Zotero.DataDirectory.dir}/incoming-pdfs`;
  fs.mkdirSync(folder, { recursive: true });
  const file = `${folder}/${args.seed}.pdf`;
  fs.writeFileSync(file, bytes);
  const item = await Zotero.Attachments.importFromFile({
    file,
    parentItemID: args.parentItemID,
    title: "Full Text PDF",
    fileBaseName: "paper",
    contentType: "application/pdf",
  });
  return { id: item.id, key: item.key, hash: await sha256Of(bytes) };
}

/**
 * A crop this computer's own figure extraction made for a PDF (no MinerU):
 * the crop file and the paper's figure index. Returns the crop's hash.
 */
export async function addLocalCrop(args: {
  attachmentId: number;
  label: string;
  pageNumber: number;
  seed: string;
}): Promise<string> {
  const fs = await import("node:fs");
  const dir = getStandalonePdfFigureCropCacheDirForAttachmentId(
    args.attachmentId,
  );
  const bytes = pictureBytes(args.seed, 2048);
  const cropPath = `${dir}/figure_crops/${args.seed}.png`;
  fs.mkdirSync(`${dir}/figure_crops`, { recursive: true });
  fs.writeFileSync(cropPath, bytes);
  await writePdfFigureCropCacheToDir(dir, {
    version: 1,
    attachmentId: args.attachmentId,
    manifestHash: "",
    pdfFingerprint: "",
    renderScale: 1,
    entries: [
      {
        id: args.seed,
        label: args.label,
        baseLabel: args.label,
        pageNumber: args.pageNumber,
        cropPath,
        rect: { left: 0, top: 0, width: 1, height: 1 },
        confidence: 1,
        source: "caption",
        warnings: [],
        mineruImagePaths: [],
      },
    ],
  } as never);
  return sha256Of(bytes);
}

/**
 * A later extraction here writes another picture over a crop that
 * addLocalCrop added: the same file, as a new extraction names it.
 */
export async function overwriteLocalCrop(args: {
  attachmentId: number;
  seed: string;
  newSeed: string;
}): Promise<string> {
  const fs = await import("node:fs");
  const dir = getStandalonePdfFigureCropCacheDirForAttachmentId(
    args.attachmentId,
  );
  const bytes = pictureBytes(args.newSeed, 2048);
  fs.writeFileSync(`${dir}/figure_crops/${args.seed}.png`, bytes);
  return sha256Of(bytes);
}

/** Cuts made by the stand-in for pdftoppm, since the last reset. */
let regionCuts = 0;

/**
 * Shows the figures the stored answer with this text places, as the chat
 * does, and waits until each is found or cannot be. Regions are cut by a
 * stand-in for pdftoppm that returns bytes made from the region.
 */
export async function showFigures(args: {
  text: string;
  reset?: boolean;
  /** Also waits for figures that were shown before to be checked again. */
  settled?: boolean;
}): Promise<{ state: string; hash: string; cuts: number }[]> {
  const fs = await import("node:fs");
  const resolver =
    await import("../../../src/agent/figures/answerFigureResolver");
  if (args.reset) {
    regionCuts = 0;
    resolver.resetAnswerFigureResolverForTests(async (params) => {
      regionCuts++;
      return {
        bytes: pictureBytes(JSON.stringify(params.crop), 1024),
      } as never;
    });
  }
  let recipes: never[] = [];
  for (const chat of await listChats()) {
    for (const message of await storedMessages(chat.key)) {
      const found = (message as { figureRecipes?: never[] }).figureRecipes;
      if (message.text === args.text && found?.length) recipes = found;
    }
  }
  for (let round = 0; round < 50; round++) {
    let figures = recipes.map((recipe) =>
      resolver.resolveAnswerFigureRecipe(recipe),
    );
    if (args.settled) {
      const index = new Map(
        figures.map((figure, at) => [String(at), figure] as const),
      );
      figures = [...(await resolver.settleAnswerFigures(index)).values()];
    }
    if (figures.every((figure) => figure.unresolved !== "finding")) {
      return Promise.all(
        figures.map(async (figure) => ({
          state: figure.unresolved || "ready",
          hash: figure.storedPath
            ? await sha256Of(fs.readFileSync(figure.storedPath))
            : "",
          cuts: regionCuts,
        })),
      );
    }
    await new Promise<void>((resolve) => {
      const off = resolver.onAnswerFigureResolved(() => {
        off();
        resolve();
      });
      setTimeout(() => {
        off();
        resolve();
      }, 200);
    });
  }
  throw new Error("figures never settled");
}

/**
 * The figures the stored answer with this text places, asked for once and
 * awaited, as saving the answer to a note or copying it does: on a computer
 * that never showed the answer, nothing has looked for them yet.
 */
export async function noteFigures(args: {
  text: string;
  reset?: boolean;
  /**
   * This computer's own run cut the figure too, at this left edge of the
   * answer's region (the conversation's figure, from its trace).
   */
  localLeft?: number;
}): Promise<{ state: string; hash: string; cuts: number }[]> {
  const fs = await import("node:fs");
  const resolver =
    await import("../../../src/agent/figures/answerFigureResolver");
  if (args.reset) {
    regionCuts = 0;
    resolver.resetAnswerFigureResolverForTests(async (params) => {
      regionCuts++;
      return {
        bytes: pictureBytes(JSON.stringify(params.crop), 1024),
      } as never;
    });
  }
  let message: { figureRecipes?: never[] } | null = null;
  for (const chat of await listChats()) {
    for (const stored of await storedMessages(chat.key)) {
      const found = (stored as { figureRecipes?: never[] }).figureRecipes;
      if (stored.text === args.text && found?.length) message = stored as never;
    }
  }
  const conversation = new Map();
  const recipe = (
    message?.figureRecipes as unknown as AnswerFigureRecipe[] | undefined
  )?.[0];
  if (args.localLeft !== undefined && recipe?.crop) {
    const path = PathUtils.join(
      Zotero.getTempDirectory().path,
      `local-crop-${args.localLeft}.png`,
    );
    fs.writeFileSync(path, pictureBytes(`local crop ${args.localLeft}`, 1024));
    conversation.set(recipe.figureId, {
      figureId: recipe.figureId,
      storedPath: path,
      mimeType: "image/png",
      title: recipe.label,
      pageIndex: recipe.pageIndex,
      paperContext: recipe.paper,
      sourceHash: recipe.sourceHash,
      crop: {
        ...recipe.crop,
        rect: { ...recipe.crop.rect, left: args.localLeft },
      },
    });
  }
  const figures = await resolver.settledAnswerFiguresForMessage(
    message,
    conversation,
  );
  return Promise.all(
    [...figures.values()].map(async (figure) => ({
      state: figure.unresolved || "ready",
      hash: figure.storedPath
        ? await sha256Of(fs.readFileSync(figure.storedPath))
        : "",
      cuts: regionCuts,
    })),
  );
}

/**
 * As the answer's footer actions do: the figures are taken while still
 * being found, the figures are found meanwhile (the chat redraws), and
 * only then is the answer copied or saved from what was taken.
 */
export async function saveFromEarlierFigures(args: {
  text: string;
}): Promise<{ before: string[]; after: string[] }> {
  const resolver =
    await import("../../../src/agent/figures/answerFigureResolver");
  regionCuts = 0;
  resolver.resetAnswerFigureResolverForTests(async (params) => {
    regionCuts++;
    return {
      bytes: pictureBytes(JSON.stringify(params.crop), 1024),
    } as never;
  });
  let message: { figureRecipes?: never[] } | null = null;
  for (const chat of await listChats()) {
    for (const stored of await storedMessages(chat.key)) {
      const found = (stored as { figureRecipes?: never[] }).figureRecipes;
      if (stored.text === args.text && found?.length) message = stored as never;
    }
  }
  const taken = resolver.answerFiguresForMessage(message, new Map());
  const before = [...taken.values()].map((f) => f.unresolved || "ready");
  // Found meanwhile, as the chat shows them.
  await resolver.settledAnswerFiguresForMessage(message, new Map());
  const saved = await resolver.settleAnswerFigures(taken);
  return {
    before,
    after: [...saved.values()].map((f) => f.unresolved || "ready"),
  };
}

/** Bytes that do not compress, made from a seed text (the same every run). */
export function pictureBytes(seed: string, size: number): Buffer {
  const out = Buffer.alloc(size);
  let state = 2166136261;
  for (const char of seed)
    state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  for (let i = 0; i < size; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    out[i] = state & 0xff;
  }
  return out;
}

/**
 * A turn whose question carries a screenshot stored inside the message (a
 * data URL), as the built-in chat stores pasted pictures.
 */
export async function sendPicture(args: {
  key: number;
  question: string;
  answer: string;
  at: number;
  /** Size in bytes; with it the picture does not compress, like a real one. */
  bytes?: number;
}): Promise<void> {
  const pixels = (
    args.bytes
      ? pictureBytes(args.question, args.bytes)
      : Buffer.alloc(4096, args.question)
  ).toString("base64");
  await chatStore.appendMessage(args.key, {
    role: "user",
    text: args.question,
    timestamp: args.at,
    screenshotImages: [`data:image/png;base64,${pixels}`],
  } as never);
  await chatStore.appendMessage(args.key, {
    role: "assistant",
    text: args.answer,
    timestamp: args.at + 1,
  } as never);
}

/**
 * A turn whose answer has an image an agent generated and saved to disk,
 * as Codex does (nativeActivityStages getCodexNativeGeneratedImage): the
 * message names the image by its path only.
 */
export async function sendGeneratedImage(args: {
  key: number;
  question: string;
  answer: string;
  at: number;
  bytes?: number;
  kept?: boolean;
}): Promise<string> {
  const fs = await import("node:fs");
  const folder = `${Zotero.DataDirectory.dir}/codex-generated`;
  fs.mkdirSync(folder, { recursive: true });
  const path = `${folder}/ig_${args.at}.png`;
  fs.writeFileSync(path, pictureBytes(args.answer, args.bytes || 8192));
  await chatStore.appendMessage(args.key, {
    role: "user",
    text: args.question,
    timestamp: args.at,
  } as never);
  const generatedImages = [{ id: `ig_${args.at}`, label: "image.png", path }];
  // As persistConversationMessage writes an answer today: the image is
  // kept in the file store first, and the chat's references are renewed.
  // Without `kept`, the row is one an older version wrote: a path only.
  await chatStore.appendMessage(args.key, {
    role: "assistant",
    text: args.answer,
    timestamp: args.at + 1,
    generatedImages: args.kept
      ? await keepGeneratedImageFiles(generatedImages)
      : generatedImages,
  } as never);
  if (args.kept) await renewFileRefs(args.key);
  return path;
}

async function renewFileRefs(key: number): Promise<void> {
  await reconcileConversationAttachmentRefs({
    system: "upstream",
    conversationKey: key,
  });
}

/**
 * A question with a file uploaded by an older version, which named the
 * file by its path only, and its answer.
 */
export async function sendOldUpload(args: {
  key: number;
  question: string;
  answer: string;
  at: number;
  bytes?: number;
}): Promise<void> {
  const fs = await import("node:fs");
  const folder = `${Zotero.DataDirectory.dir}/old-uploads/${args.at}`;
  fs.mkdirSync(folder, { recursive: true });
  const path = `${folder}/notes.pdf`;
  const bytes = pictureBytes(args.question, args.bytes || 8192);
  fs.writeFileSync(path, bytes);
  await chatStore.appendMessage(args.key, {
    role: "user",
    text: args.question,
    timestamp: args.at,
    attachments: [
      {
        id: `upload-${args.at}`,
        name: "notes.pdf",
        mimeType: "application/pdf",
        sizeBytes: bytes.length,
        category: "pdf",
        storedPath: path,
      },
    ],
  } as never);
  await chatStore.appendMessage(args.key, {
    role: "assistant",
    text: args.answer,
    timestamp: args.at + 1,
  } as never);
}

/** Deletes a file, as the user or another program may. */
export async function removeFile(args: { path: string }): Promise<void> {
  const fs = await import("node:fs");
  fs.rmSync(args.path, { force: true });
}

/**
 * The plugin's clean-up of files no chat or note names (run at start-up
 * for files older than a day; here for all of them).
 */
export async function cleanUpFiles(): Promise<void> {
  await collectAndDeleteUnreferencedBlobs(0);
}

/**
 * The pictures of every built-in chat here: for each message that has any,
 * its text and the SHA-256 of each picture's bytes ("missing" for one whose
 * bytes are not here). Pasted pictures, generated images and uploaded
 * files all count.
 */
export async function pictures(): Promise<Record<string, string[]>> {
  const { createHash } = await import("node:crypto");
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  // All the simulated computers share a disk. Only files under this
  // computer's data directory would exist on a real second computer.
  const root = nodePath.resolve(Zotero.DataDirectory.dir) + nodePath.sep;
  function existsHere(file: unknown): file is string {
    return (
      typeof file === "string" &&
      nodePath.isAbsolute(file) &&
      nodePath.resolve(file).startsWith(root) &&
      fs.existsSync(file)
    );
  }
  const out: Record<string, string[]> = {};
  for (const chat of await listChats()) {
    for (const message of await storedMessages(chat.key)) {
      const images = (message as { screenshotImages?: unknown })
        .screenshotImages;
      const generated = (message as { generatedImages?: unknown })
        .generatedImages;
      const found: string[] = [];
      for (const image of Array.isArray(images) ? images : []) {
        const match = /^data:[^;]+;base64,(.*)$/s.exec(String(image));
        found.push(
          match
            ? createHash("sha256")
                .update(Buffer.from(match[1], "base64"))
                .digest("hex")
            : "missing",
        );
      }
      for (const image of Array.isArray(generated) ? generated : []) {
        const path = (image as { path?: unknown }).path;
        found.push(
          existsHere(path)
            ? createHash("sha256").update(fs.readFileSync(path)).digest("hex")
            : "missing",
        );
      }
      const files = (message as { attachments?: unknown }).attachments;
      for (const file of Array.isArray(files) ? files : []) {
        const { category, storedPath } = file as {
          category?: unknown;
          storedPath?: unknown;
        };
        if (category === "image") continue;
        found.push(
          existsHere(storedPath)
            ? createHash("sha256")
                .update(fs.readFileSync(storedPath))
                .digest("hex")
            : "missing",
        );
      }
      if (found.length) out[message.text] = found;
    }
  }
  return out;
}

/**
 * The caption line each generated image shows under it here, by the text of
 * its message.
 */
export async function pictureCaptions(): Promise<Record<string, string[]>> {
  const { buildFlatFigureCaption } =
    await import("../../../src/modules/contextPanel/generatedImageRender");
  const out: Record<string, string[]> = {};
  for (const chat of await listChats()) {
    for (const message of await storedMessages(chat.key)) {
      const generated = normalizeGeneratedChatImages(
        (message as { generatedImages?: unknown }).generatedImages,
      );
      if (generated.length) {
        out[message.text] = generated.map(
          (image) => buildFlatFigureCaption(image).text,
        );
      }
    }
  }
  return out;
}

/** Edit of the last question and a new answer. */
export async function editLastQuestion(args: {
  key: number;
  question: string;
  answer: string;
}): Promise<void> {
  const pairs = await turns(args.key);
  const last = pairs[pairs.length - 1];
  if (!last) throw new Error("no question to edit");
  await chatStore.updateLatestUserMessage(args.key, {
    text: args.question,
    timestamp: last.user.timestamp,
  } as never);
  await retryLastAnswer({ key: args.key, answer: args.answer });
}

/** The user deletes one turn (the panel's delete, once its undo time ends). */
export async function deleteTurn(args: {
  key: number;
  index: number;
}): Promise<void> {
  const pair = (await turns(args.key))[args.index];
  if (!pair?.answer) throw new Error(`no whole turn ${args.index}`);
  const entry = await conversationRepository.getCatalogEntry({
    system: "upstream",
    conversationKey: args.key,
  });
  const outcome = await finalizeQueuedTurnDeletion(
    {
      id: `turn-${args.key}-${args.index}-${Date.now()}`,
      kind: "turn",
      conversationKey: args.key,
      system: "upstream",
      conversationKind: entry?.kind || "global",
      libraryID: 1,
      paperItemID: entry?.paperItemID,
      userTimestamp: pair.user.timestamp,
      assistantTimestamp: pair.answer.timestamp,
      userMessageID: (pair.user as { id?: number }).id,
      assistantMessageID: (pair.answer as { id?: number }).id,
      queuedAt: Date.now(),
      expiresAt: Date.now(),
      attempts: 0,
    },
    AGENT_CACHE_STAND_INS,
  );
  if (outcome !== true) {
    throw new Error(`turn deletion did not finish: ${JSON.stringify(outcome)}`);
  }
}

/**
 * Edit of an earlier question: the turns after it are removed first, last
 * one first, as editTruncation.ts does.
 */
export async function truncateAfter(args: {
  key: number;
  index: number;
}): Promise<void> {
  for (;;) {
    const pairs = await turns(args.key);
    if (pairs.length <= args.index + 1) return;
    await deleteTurn({ key: args.key, index: pairs.length - 1 });
  }
}

/** The user deletes the whole chat (after its undo time ends). */
export async function deleteChat(args: { key: number }): Promise<void> {
  const entry = await conversationRepository.getCatalogEntry({
    system: "upstream",
    conversationKey: args.key,
  });
  if (!entry) throw new Error(`no chat ${args.key}`);
  const result = await finalizeConversationDeletion(
    {
      instanceID: entry.instanceID,
      conversationID: entry.conversationID,
      conversationKey: args.key,
      kind: entry.kind,
      conversationSystem: "upstream",
      libraryID: entry.libraryID,
      paperItemID: entry.paperItemID,
    },
    AGENT_CACHE_STAND_INS,
  );
  const errors = (result as { errors?: unknown[] }).errors || [];
  if (errors.length)
    throw new Error(`chat deletion: ${JSON.stringify(errors)}`);
}

/**
 * A chat read as the panel reads it: its newest `size` messages, then one
 * older page at a time from the oldest message shown, until the start.
 * Returns each message's text, oldest first.
 */
export async function readByPages(args: {
  key: number;
  size: number;
}): Promise<string[]> {
  const pages: string[][] = [];
  let before: StoredMessageCursor | undefined;
  for (;;) {
    const page = await conversationRepository.loadMessages({
      system: "upstream",
      conversationKey: args.key,
      limit: args.size,
      before,
    });
    if (page.length) pages.unshift(page.map((message) => message.text));
    const cursor = page.length ? storedMessageCursorOf(page[0]) : null;
    if (page.length < args.size || !cursor) break;
    before = cursor;
  }
  return pages.flat();
}

/** Every message's text, oldest first, read in one go. */
export async function readWhole(args: { key: number }): Promise<string[]> {
  return (await storedMessages(args.key)).map((message) => message.text);
}

/**
 * How long the panel's reads of a long chat take, and the longest time
 * either holds the thread without a turn for anything else: its newest
 * page, and an older page from the middle of the chat.
 */
export async function timedPageReads(args: {
  key: number;
  size: number;
}): Promise<{ ms: number; longestStallMs: number; count: number }[]> {
  const target = { system: "upstream" as const, conversationKey: args.key };
  const whole = await storedMessages(args.key);
  const middle = storedMessageCursorOf(whole[Math.floor(whole.length / 2)]);
  if (!middle) throw new Error("no cursor");
  const out: { ms: number; longestStallMs: number; count: number }[] = [];
  for (const before of [undefined, middle]) {
    let last = performance.now();
    let longest = 0;
    let watching = true;
    const watch = () => {
      const at = performance.now();
      longest = Math.max(longest, at - last);
      last = at;
      if (watching) setTimeout(watch, 1);
    };
    setTimeout(watch, 1);
    const started = performance.now();
    const page = await conversationRepository.loadMessages({
      ...target,
      limit: args.size,
      before,
    });
    const ms = performance.now() - started;
    watching = false;
    longest = Math.max(longest, performance.now() - last);
    out.push({ ms, longestStallMs: longest, count: page.length });
  }
  return out;
}

/**
 * What a plugin version before every message was kept did to a long chat:
 * all but the newest `keep` messages leave the chat's rows and are kept
 * aside ("carried", messageRemovals.ts), as stored.
 */
export async function trimLikeOlderVersion(args: {
  key: number;
  keep: number;
}): Promise<void> {
  const messages = await storedMessages(args.key);
  const trimmed = messages.slice(0, Math.max(0, messages.length - args.keep));
  await Zotero.DB.executeTransaction(async () => {
    for (const message of trimmed) {
      await Zotero.DB.queryAsync(
        `INSERT INTO ${MESSAGE_REMOVALS_TABLE}
           (store, conversation_key, sync_id, kind, edit_stamp, turn_id,
            order_at, stored_json, removed_at)
         VALUES ('upstream', ?, ?, 'carried', ?, NULL, ?, ?, ?)`,
        [
          args.key,
          message.syncId,
          message.editStamp || 0,
          message.orderAt || 0,
          JSON.stringify(message),
          Date.now(),
        ],
      );
      await Zotero.DB.queryAsync(
        `DELETE FROM llm_for_zotero_chat_messages WHERE id = ?`,
        [message.id],
      );
    }
  });
}

/** The "deleted on another computer" question shown for a chat, if any. */
export async function chatDeletedOn(args: {
  key: number;
}): Promise<{ by: string; at: number } | null> {
  return getChatDeletedOn("upstream", args.key);
}

/** The user answers that question with Keep. */
export async function keepChat(args: { key: number }): Promise<void> {
  await keepDeletedChat("upstream", args.key);
}

export async function renameChat(args: {
  key: number;
  title: string;
}): Promise<void> {
  await chatStore.setGlobalConversationTitle(args.key, args.title);
}

/**
 * The user renames the chat while a sync cycle is merging it: the rename
 * lands once, just before that cycle writes the chat's synced title (or
 * clears it), after the merge has read the title.
 */
export async function renameBeforeSyncTitle(args: {
  key: number;
  title: string;
}): Promise<void> {
  const repository = conversationRepository as unknown as Record<
    "setCatalogTitle" | "clearCatalogTitle",
    (target: { conversationKey: number }) => Promise<void>
  >;
  const originals = {
    setCatalogTitle: repository.setCatalogTitle,
    clearCatalogTitle: repository.clearCatalogTitle,
  };
  for (const name of ["setCatalogTitle", "clearCatalogTitle"] as const) {
    repository[name] = async function (target) {
      if (target.conversationKey === args.key) {
        Object.assign(repository, originals);
        await renameChat(args);
      }
      return originals[name].call(conversationRepository, target);
    };
  }
}

/**
 * An automatic title (the generated title after the first answer, or the
 * first question): written only while the chat has none.
 */
export async function autoTitleChat(args: {
  key: number;
  title: string;
}): Promise<void> {
  await chatStore.touchGlobalConversationTitle(args.key, args.title);
}

export type ChatView = {
  key: number;
  title: string;
  messages: { role: string; text: string; timestamp: number }[];
};

/** Every built-in chat here, with all its messages. */
export async function listChats(): Promise<ChatView[]> {
  const entries = await conversationRepository.listAllCatalogEntries({
    system: "upstream",
    libraryID: 1,
    limit: null,
    includeEmpty: true,
  });
  const chats: ChatView[] = [];
  for (const entry of entries) {
    const messages = await storedMessages(entry.conversationKey);
    chats.push({
      key: entry.conversationKey,
      title: entry.title || "",
      messages: messages.map((message) => ({
        role: message.role,
        text: message.text,
        timestamp: message.timestamp,
      })),
    });
  }
  return chats;
}
