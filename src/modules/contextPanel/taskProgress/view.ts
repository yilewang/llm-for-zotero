/**
 * The Task progress list: what the standalone window's side panel shows in its
 * Task progress tab (`standaloneSidePanel.ts`), under the tab's title. The
 * chat itself shows a run as a chip, a block and a paper's pop-up card
 * (`strip.ts`, `paperMap.ts`), never this list.
 *
 * The conversation's questions are listed newest first, each as one block:
 * its words, how it ended and its counts. The current question is unrolled
 * unless folded, an earlier one folded unless unrolled. Unrolled, a question
 * is a column of cards: its steps (a built-in action's, Codex's own plan's or
 * a run's declared outcomes), the paper map, its library papers, and the
 * scholarly papers and web pages it searched. A paper shows only what that
 * question read and cited, so a paper two questions read is listed under
 * both. Before the first question the papers in scope are listed alone.
 *
 * How the user left the list (what is unrolled, folded and expanded, and its
 * place) is kept for the session, so another view of the conversation takes
 * it up.
 *
 * Repaints are coalesced to at most four a second. The rows are windowed, an
 * earlier question's rows are built only while it is unrolled, and a paper's
 * details only while expanded.
 *
 * The models the chip, the block and the pop-up card share are here too.
 */
import {
  TASK_PAPER_DIGEST_LABEL_MAX_CHARS,
  latestTaskPaperDecision,
  type TaskPaperDecision,
  type TaskPaperLedgerEntry,
  type TaskPaperReadEvent,
  type TaskPaperState,
  type TaskPaperTextSource,
} from "../../../agent/context/taskPaperLedger";
import { requestedPartNames } from "../../../agent/digests/readScope";
import type { TaskPaperScopeEntry } from "../../../agent/context/taskPaperScopeListing";
import type { RunEndState } from "../../../agent/execution/types";
import { t } from "../../../utils/i18n";
import {
  taskPaperReadReach,
  type TaskPaperPassageTarget,
} from "./passageSource";
import {
  checklistTodoSteps,
  renderChecklistSteps,
  resolveTaskPaperLabel,
} from "./planSteps";
import { createTaskTodoList, renderTaskTodoSteps } from "./todoSteps";
import {
  TASK_PROGRESS_OFFER_EVENT,
  TASK_PROGRESS_OPEN_SOURCE_EVENT,
  TASK_PROGRESS_SHOW_IN_ANSWER_EVENT,
  buildTaskOutsideGroups,
  countTaskOutside,
  createTaskCard,
  createTaskOffer,
  createTaskShowAll,
  createTaskSourceIcon,
  createTaskSourceRow,
  createTaskUnusedFold,
  createTaskWhyOutside,
  buildTaskCitedModel,
  createTaskCitedBlocks,
  createTaskReadEarlierBlock,
  earlierTaskPaperReads,
  findNamedInAnswer,
  formatTaskCitedLabel,
  formatTaskGroupCounts,
  formatTaskPaperReach,
  hasTaskCitedContent,
  isTaskPaperHeadingOnlyRead,
  patchTaskCard,
  questionCitationIds,
  taskSourceRowOpens,
  type TaskCardRefs,
  type TaskCitedHandlers,
  type TaskCitedModel,
  type TaskOutsideGroups,
  type TaskSourceGroup,
  type TaskProgressOfferDetail,
  type TaskProgressOpenSourceDetail,
  type TaskProgressShowInAnswerDetail,
  type TaskSourceRow,
  el,
} from "./outsideView";
import type { TaskOutsideQuote } from "./outside";
import type { TaskAnswerCitation } from "./answerCitations";
import { copyTextToClipboard } from "../clipboard";
import { launchInDefaultBrowser } from "../webSourcesSidePanel";
import {
  displayedTaskRunState,
  getTaskProgress,
  getTaskProgressViewMemo,
  isInDepthRead,
  rememberTaskProgressView,
  subscribeTaskProgress,
  taskQuestionChecklist,
  taskQuestionState,
  type TaskProgressChecklist,
  type TaskProgressViewMemo,
  type TaskProgressQuestion,
  type TaskProgressRecord,
  type TaskRunState,
} from "./store";
import type { TaskProgressVisibilityInput } from "./visibility";

/** Paper rows built at a time; more are added as the list scrolls. */
export const TASK_PROGRESS_WINDOW = 80;
/** Minimum spacing of store-driven repaints: at most four a second. */
export const TASK_PROGRESS_REPAINT_MS = 250;
/**
 * Dispatched (bubbling) when the user removes a paper from the list; the
 * panel that owns the context bar removes or excludes it.
 */
export const TASK_PROGRESS_REMOVE_PAPER_EVENT =
  "llm-task-progress-remove-paper";

/** Dispatched (bubbling) when the user puts a removed paper back. */
export const TASK_PROGRESS_RESTORE_PAPER_EVENT =
  "llm-task-progress-restore-paper";
/**
 * Dispatched (bubbling) when the user asks to see a passage in its paper
 * ("Source" on a read, or a citation of the paper); the detail is a
 * `TaskPaperPassageTarget`. The panel opens the reader.
 */
export const TASK_PROGRESS_OPEN_PASSAGE_EVENT =
  "llm-task-progress-open-passage";
function format(template: string, values: Record<string, string | number>) {
  return t(template).replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

export type TaskProgressPaperRow = {
  key: string;
  /** 1-based position in scope order. */
  index: number;
  libraryID: number;
  itemId: number;
  title: string;
  creator: string;
  year: string;
  folders: string[];
  tags: string[];
  scopeText: TaskPaperScopeEntry["text"] | "unknown";
  /** False for a paper the ledger holds but the scope listing does not. */
  inScope: boolean;
  entry?: TaskPaperLedgerEntry;
  /** Strongest state over every question in the conversation. */
  state: TaskPaperState;
  /** State in the latest question alone: what the counts add up. */
  turnState: TaskPaperState;
  /**
   * Where the answer names the paper without citing a passage (docked):
   * the sentence or table row. The row is tagged "Named".
   */
  named?: string;
  /** The question whose answer names it. */
  namedTurn?: number;
};

/** The turn a row summarizes: the latest run's, or every turn before any. */
function summaryTurn(record: TaskProgressRecord | null): number {
  return record?.turnIndex || 0;
}

export function paperStateForTurn(
  entry: TaskPaperLedgerEntry | undefined,
  turn: number,
): TaskPaperState {
  if (!entry) return "listed";
  if (!turn) return entry.state;
  return entry.turns[turn]?.state || "listed";
}

/** Whether question `turn` read, cited, found or decided on the paper. */
function touchedInTurn(entry: TaskPaperLedgerEntry, turn: number): boolean {
  const own = entry.turns[turn];
  return Boolean(
    own &&
    (own.state !== "listed" ||
      own.reads.length ||
      own.citations.length ||
      own.decision),
  );
}

/** The paper as one question saw it: that question's reads and citations only. */
function entryForTurn(
  entry: TaskPaperLedgerEntry,
  turn: number,
): TaskPaperLedgerEntry {
  const own = entry.turns[turn];
  return {
    ...entry,
    state: own?.state || "listed",
    latestTurn: turn,
    turns: own ? { [turn]: own } : {},
  };
}

/**
 * The drawer's rows: the scope in order, then any paper the ledger holds
 * that the scope listing does not (read outside the attached scope, or past
 * the whole-library cap).
 *
 * Given `turn`, the rows are that question's: each paper shows only what
 * that question read and cited, and a paper outside the scope lists only
 * when that question touched it.
 */
export function buildTaskProgressPaperRows(
  record: TaskProgressRecord | null,
  options: { turn?: number } = {},
): TaskProgressPaperRow[] {
  if (!record) return [];
  const only = options.turn;
  const turn = summaryTurn(record);
  const own = (entry: TaskPaperLedgerEntry | undefined) =>
    entry && only !== undefined ? entryForTurn(entry, only) : entry;
  const rows: TaskProgressPaperRow[] = [];
  const seen = new Set<string>();
  for (const scope of record.scope?.listing?.entries || []) {
    if (seen.has(scope.key)) continue;
    seen.add(scope.key);
    const full = record.ledger.papers[scope.key];
    const entry = own(full);
    rows.push({
      key: scope.key,
      index: rows.length + 1,
      libraryID: scope.libraryID,
      itemId: scope.itemId,
      title: scope.title || entry?.title || `#${scope.itemId}`,
      creator: scope.firstCreator || entry?.creator || "",
      year: scope.year || entry?.year || "",
      folders: scope.collectionPaths,
      tags: scope.tags,
      scopeText: scope.text,
      inScope: true,
      entry,
      state: entry?.state || "listed",
      turnState:
        only === undefined
          ? paperStateForTurn(full, turn)
          : entry?.state || "listed",
    });
  }
  for (const key of record.ledger.order) {
    if (seen.has(key)) continue;
    const full = record.ledger.papers[key];
    if (!full || (only !== undefined && !touchedInTurn(full, only))) continue;
    const entry = own(full)!;
    seen.add(key);
    rows.push({
      key,
      index: rows.length + 1,
      libraryID: entry.libraryID,
      itemId: entry.itemId,
      title: entry.title || `#${entry.itemId}`,
      creator: entry.creator || "",
      year: entry.year || "",
      folders: [],
      tags: [],
      scopeText: "unknown",
      inScope: false,
      entry,
      state: entry.state,
      turnState:
        only === undefined ? paperStateForTurn(entry, turn) : entry.state,
    });
  }
  return rows;
}

/** Counts for the latest question. */
export type TaskProgressCounts = {
  total: number;
  matched: number;
  read: number;
  cited: number;
  /** Papers whose text a read took in (`isInDepthRead`), of `matched`. */
  inDepth: number;
  /** Papers the agent decided to exclude in the latest question. */
  excluded: number;
};

/**
 * The paper's decision in question `turn`, or its latest one over every
 * question before any (`turn` 0): the scope its read state uses.
 */
function decisionForTurn(
  entry: TaskPaperLedgerEntry | undefined,
  turn: number,
): TaskPaperDecision | undefined {
  if (!entry) return undefined;
  return turn ? entry.turns[turn]?.decision : latestTaskPaperDecision(entry);
}

const STATE_RANK: Record<TaskPaperState, number> = {
  listed: 0,
  matched: 1,
  skimmed: 2,
  read: 3,
  cited: 4,
};

/** Whether the turn `turn` (every turn, before any) read `entry` in depth. */
function readInDepth(
  entry: TaskPaperLedgerEntry | undefined,
  turn: number,
): boolean {
  if (!entry) return false;
  const turns = turn ? [entry.turns[turn]] : Object.values(entry.turns || {});
  return turns.some((record) => record?.reads.some(isInDepthRead));
}

export function countTaskProgress(
  record: TaskProgressRecord | null,
  rows: TaskProgressPaperRow[] = buildTaskProgressPaperRows(record),
): TaskProgressCounts {
  const turn = summaryTurn(record);
  const counts: TaskProgressCounts = {
    total: Math.max(
      rows.length,
      (record?.scope?.listing?.totalItems || 0) +
        rows.filter((row) => !row.inScope).length,
    ),
    matched: 0,
    read: 0,
    cited: 0,
    inDepth: 0,
    excluded: 0,
  };
  for (const row of rows) {
    if (decisionForTurn(row.entry, turn)?.value === "exclude")
      counts.excluded += 1;
    const rank = STATE_RANK[row.turnState];
    if (rank >= STATE_RANK.matched) counts.matched += 1;
    if (rank >= STATE_RANK.skimmed) counts.read += 1;
    if (rank >= STATE_RANK.cited) counts.cited += 1;
    if (rank >= STATE_RANK.matched && readInDepth(row.entry, turn))
      counts.inDepth += 1;
  }
  return counts;
}

/** The steps the row counts: the checklist's. */
function currentSteps(record: TaskProgressRecord | null) {
  const checklist = record?.checklist;
  if (checklist && checklist.total > 0) {
    return { completed: checklist.done, total: checklist.total };
  }
  return null;
}

/** What a built-in action is doing, or how it ended. */
function actionText(record: TaskProgressRecord | null): string {
  const checklist = record?.checklist;
  if (checklist?.source !== "action") return "";
  const current = checklist.steps.find((step) => step.status === "in_progress");
  return (
    checklist.detail ||
    checklist.summary ||
    current?.label ||
    (checklist.outcome ? "" : checklist.title)
  );
}

/**
 * The row's status pill for a shown state, or empty while the run works.
 * Short, so the count beside it keeps its room; the Steps header says the
 * full phrase.
 */
export function taskRunStatePill(state: TaskRunState | RunEndState): string {
  switch (state) {
    case "completed":
      return t("Completed");
    case "failed":
      return t("Failed");
    case "cancelled":
      return t("Cancelled");
    case "completed_with_exceptions":
      return t("Partly done");
    case "blocked":
    case "waiting":
      return t("Needs input");
    case "interrupted":
      return t("Interrupted");
  }
  return "";
}

/**
 * "8 of 10 done": what a run that completed with exceptions reports when its
 * one outcome is a write over named targets. Empty otherwise.
 */
function targetedWriteText(record: TaskProgressRecord | null): string {
  const checklist = record?.checklist;
  if (
    checklist?.source !== "outcomes" ||
    displayedTaskRunState(record) !== "completed_with_exceptions" ||
    checklist.steps.length !== 1
  )
    return "";
  const outcome = checklist.steps[0].outcome;
  if (!outcome?.write || !outcome.targets) return "";
  return format("{done} of {total} done", {
    done: outcome.doneTargets,
    total: outcome.targets,
  });
}

/** Papers the run's parts over the whole scope cover; 0 without one. */
function scopeWidePapers(record: TaskProgressRecord | null): number {
  const checklist = record?.checklist;
  return checklist?.source === "outcomes" ? checklist.scopePapers || 0 : 0;
}

function papersInScopeText(count: number): string {
  return count === 1
    ? t("1 paper in scope")
    : format("{count} papers in scope", { count });
}

/**
 * Whether a finished follow-up was answered without reading any paper: the
 * agent answered from what earlier questions read. Every paper would show as
 * unread, so the row says "No new reads" and the drawer says why in one line.
 */
export function answeredWithoutReads(
  record: TaskProgressRecord | null,
  recordsReads: boolean,
  counts: TaskProgressCounts = countTaskProgress(record),
): boolean {
  if (!record || !recordsReads || (record.questions?.length || 0) < 2)
    return false;
  if (record.runState !== "completed") return false;
  if (record.checklist?.source === "action" || scopeWidePapers(record))
    return false;
  // A scholarly paper or web page it opened or found is a new read.
  if (countTaskOutside(record, record.turnIndex).total) return false;
  if (counts.total <= 0 || counts.matched !== 0) return false;
  // A question that only screened papers did work: it decided them.
  const turn = summaryTurn(record);
  return !buildTaskProgressPaperRows(record).some((row) =>
    decisionForTurn(row.entry, turn),
  );
}

/**
 * The row's count text, e.g. "37 of 200 read · 12 cited". A run with a part
 * over every paper of its scope counts those papers on the part's own row,
 * so this names the scope the part froze: "2/4 steps · 212 papers in scope".
 * With nothing attached, the papers read in depth and those only found are
 * counted apart, a zero left out: "2/2 steps · 3 read in depth · 15 found ·
 * 2 cited". The papers the agent decided to exclude close the line, a zero
 * left out: "... · 290 excluded".
 */
export function formatTaskProgressCount(
  record: TaskProgressRecord | null,
  recordsReads: boolean,
  counts: TaskProgressCounts = countTaskProgress(record),
): string {
  const state: TaskRunState = record?.runState || "idle";
  const steps = currentSteps(record);
  const stepsText =
    targetedWriteText(record) ||
    (steps
      ? format("{done}/{total} steps", {
          done: steps.completed,
          total: steps.total,
        })
      : "");
  // A built-in action records no reads: the row says what it is doing.
  if (record?.checklist?.source === "action") {
    const parts = [stepsText, actionText(record)].filter(Boolean);
    return parts.join(" · ");
  }
  const scopePapers = scopeWidePapers(record);
  if (scopePapers) {
    const parts = state === "answering" ? [t("Answering…")] : [];
    if (stepsText) parts.push(stepsText);
    parts.push(papersInScopeText(scopePapers));
    if (counts.excluded)
      parts.push(format("{count} excluded", { count: counts.excluded }));
    return parts.join(" · ");
  }
  // The question's scholarly papers and web pages count with its papers.
  const outside = countTaskOutside(record, record?.turnIndex || 0);
  const papersKnown = counts.total > 0 || outside.total > 0;
  if (!papersKnown && !outside.cited) {
    return stepsText;
  }
  if (!recordsReads || state === "idle") {
    const inScope = papersInScopeText(counts.total);
    return stepsText ? `${stepsText} · ${inScope}` : inScope;
  }
  if (
    answeredWithoutReads(record, recordsReads, counts) ||
    (!papersKnown && outside.cited)
  ) {
    const none = [
      t("No new reads"),
      outside.cited ? format("{count} cited", { count: outside.cited }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return stepsText ? `${stepsText} · ${none}` : none;
  }
  const parts: string[] = [];
  if (state === "answering") parts.push(t("Answering…"));
  if (stepsText) parts.push(stepsText);
  if (record?.scope?.listing?.wholeLibrary) {
    // Nothing attached: the agent chose its papers, so the row tells the
    // papers it read in depth from those its searches only found.
    const inDepth = counts.inDepth + outside.read;
    const found = counts.matched - counts.inDepth + outside.found;
    if (inDepth)
      parts.push(format("{count} read in depth", { count: inDepth }));
    if (found) parts.push(format("{count} found", { count: found }));
  } else {
    parts.push(
      format("{read} of {total} read", {
        read: counts.read + outside.read,
        total: counts.total + outside.total,
      }),
    );
  }
  const cited = counts.cited + outside.cited;
  if (cited) parts.push(format("{count} cited", { count: cited }));
  if (counts.excluded)
    parts.push(format("{count} excluded", { count: counts.excluded }));
  return parts.join(" · ");
}

const GRANULARITY_LABELS: Record<TaskPaperReadEvent["granularity"], string> = {
  metadata: "Title/abstract match",
  notes: "Notes",
  abstract: "Abstract",
  outline: "Outline",
  section: "Passage",
  passage: "Passage",
  full: "Full text",
  figure: "Figure",
  page: "Page",
  digest: "Summary",
};

function looseText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Where in the paper a read came from: its section ("Methods §2.3",
 * "Abstract", "p. 4"), or the kind of read when no section is known. A label
 * that only repeats the paper's title says nothing and is dropped.
 */
export function formatTaskPaperPassageLabel(
  read: TaskPaperReadEvent,
  paperTitle = "",
): string {
  // A paper_read of the paper as a whole says how far it went, not "Full text".
  const reach = taskPaperReadReach(read);
  if (reach) return formatTaskPaperReach(reach);
  const kind = t(GRANULARITY_LABELS[read.granularity] || "Passage");
  const label = (read.label || "").trim();
  const title = looseText(paperTitle);
  const loose = looseText(label);
  const repeatsTitle =
    Boolean(title && loose) &&
    (loose === title || title.startsWith(loose) || loose.startsWith(title));
  if (read.granularity === "digest") {
    return read.snippet ? kind : t("Summary failed");
  }
  if (!label || repeatsTitle || read.granularity === "full") return kind;
  if (read.granularity === "outline") return `${kind}: ${label}`;
  return label;
}

/** A scoped digest's depth, for one saved before its scope was named. */
const SCOPED_DIGEST_DEPTH_LABELS: Partial<
  Record<TaskPaperReadEvent["granularity"], string>
> = {
  abstract: "Abstract",
  section: "Sections",
  page: "Pages",
  notes: "Notes",
  metadata: "Record",
  full: "Full",
};

/** The covered names that are depths, shown in the plugin's language. */
const SCOPE_TOKEN_LABELS: Record<string, string> = {
  abstract: "Abstract",
  notes: "Notes",
  metadata: "Record",
};

/** A pages read's covered name: "pages 3–5" (`selectPageScope`). */
const PAGES_TOKEN = /^(pages?) (\S+)$/i;

/** The labels of a scope, split at ", " outside parentheses. */
function splitScopeLabel(scopeLabel: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < scopeLabel.length; at += 1) {
    const char = scopeLabel[at];
    if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === "," && depth === 0 && scopeLabel[at + 1] === " ") {
      tokens.push(scopeLabel.slice(start, at));
      start = at + 2;
    }
  }
  tokens.push(scopeLabel.slice(start));
  return tokens;
}

/**
 * A scope as the user reads it: the parts they asked for ("Abstract,
 * Results"), not the headings, pages or places found for them. A scope saved
 * with "(for: name)" suffixes is reduced to those names here; a pages read's
 * range stays, in the plugin's language.
 */
function translateScopeLabel(scopeLabel: string): string {
  return requestedPartNames(splitScopeLabel(scopeLabel))
    .map((token) => {
      const label = SCOPE_TOKEN_LABELS[token.trim().toLowerCase()];
      if (label) return t(label);
      const pages = PAGES_TOKEN.exec(token.trim());
      return pages
        ? t(
            pages[1].toLowerCase() === "page"
              ? "page {range}"
              : "pages {range}",
          ).replace("{range}", pages[2])
        : token;
    })
    .join(", ");
}

/**
 * How much of the paper a digest read, beside its heading: "Full" when the
 * reader read every character of its text, "Part" when it read less of
 * it, and what it read for a read of named parts ("Abstract, Results"),
 * never "Full". Empty for a failed digest and a read saved before it was
 * recorded.
 */
export function formatTaskPaperDigestDepth(read: TaskPaperReadEvent): string {
  if (read.granularity !== "digest" || !read.snippet) return "";
  if (read.scopeLabel) return translateScopeLabel(read.scopeLabel);
  if (read.depth) return t(SCOPED_DIGEST_DEPTH_LABELS[read.depth] || "Part");
  if (read.complete === true) return t("Full");
  if (read.complete === false) return t("Part");
  return "";
}

/**
 * Whether a cited quote is only the paper's title: there is no passage to
 * find, and the title stands on the paper's first page.
 */
export function isTaskPaperTitleQuote(quote: string, title: string): boolean {
  const words = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const shown = words(quote);
  return shown !== "" && shown === words(title);
}

/**
 * A snippet as prose: no chunk markers, no Markdown heading marks (also one a
 * collapsed snippet carries mid-line), no TeX, one line.
 */
export function cleanTaskPaperSnippet(snippet: string): string {
  return snippet
    .replace(/\[chunk \d+[^\]]*\]\s*/g, "")
    .replace(/(^|\s)#{1,6}[ \t]+/g, "$1")
    .replace(/\$\$[\s\S]*?\$\$|\$[^$\n]*\$/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A host digest of the paper: a `digest` read of the digest worker, not a
 * full paper_read that stopped short (which records its reach the same
 * way).
 */
function isHostDigestRead(read: TaskPaperReadEvent): boolean {
  return read.granularity === "digest" && read.toolName !== "paper_read";
}

/**
 * The reads worth listing: what was actually read, once each, and not a
 * bare heading. A host digest shows in its part's own block
 * (`paperDigests`), not as a read.
 */
function visibleReads(reads: readonly TaskPaperReadEvent[]) {
  const seen = new Set<string>();
  return reads.filter((read) => {
    if (read.granularity === "metadata" || isHostDigestRead(read)) return false;
    if (isTaskPaperHeadingOnlyRead(read)) return false;
    const key = `${read.granularity}\u0000${read.label || ""}\u0000${read.snippet || ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sourceLabel(row: TaskProgressPaperRow, mineruKnown: boolean): string {
  const text: TaskPaperTextSource = row.entry?.text || "unknown";
  if (text === "mineru" || mineruKnown) return "MinerU";
  if (text === "pdf_text" || text === "indexed") return t("PDF text");
  if (text === "pdf") return "PDF";
  if (text === "none") return t("No text");
  if (row.scopeText === "pdf") return "PDF";
  if (row.scopeText === "none") return t("No text");
  return "";
}

function metaText(row: TaskProgressPaperRow): string {
  const who = [row.creator, row.year].filter(Boolean).join(" ");
  return [who, row.folders.join(", "), row.tags.join(", ")]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The paper's newest host digest over every part: the latest one with an
 * answer, else the latest failure (no answer; `whyMatched` holds the host's
 * reason), else null.
 */
function paperDigest(
  reads: readonly TaskPaperReadEvent[],
): TaskPaperReadEvent | null {
  let failed: TaskPaperReadEvent | null = null;
  let done: TaskPaperReadEvent | null = null;
  for (const read of reads) {
    if (!isHostDigestRead(read)) continue;
    if (read.snippet) done = read;
    else failed = read;
  }
  return done || failed;
}

/**
 * The paper's host digests, one per part, in the order the parts first
 * appeared: each part's latest result with an answer, else its latest
 * failure. Reads saved before parts were recorded have no `partId`; they
 * are one part, shown as "Summary".
 */
function paperDigests(
  reads: readonly TaskPaperReadEvent[],
): TaskPaperReadEvent[] {
  const parts = new Map<string, TaskPaperReadEvent[]>();
  for (const read of reads) {
    if (!isHostDigestRead(read)) continue;
    const part = parts.get(read.partId || "");
    if (part) part.push(read);
    else parts.set(read.partId || "", [read]);
  }
  return [...parts.values()].map((part) => paperDigest(part)!);
}

/**
 * A digest's part label, as the host cut it (at most 60 characters; a
 * longer saved one is clipped); empty on a read saved before parts were
 * recorded.
 */
function digestPartLabel(read: TaskPaperReadEvent): string {
  const label = (read.label || "").trim();
  const max = TASK_PAPER_DIGEST_LABEL_MAX_CHARS;
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

/** A failed digest's words: "<label> failed", or "Summary failed". */
function digestFailedText(read: TaskPaperReadEvent): string {
  const label = digestPartLabel(read);
  return label ? format("{label} failed", { label }) : t("Summary failed");
}

const RELEVANCE_WORDS = new Map<string, string>([
  ["direct", "Directly relevant"],
  ["partial", "Partly relevant"],
  ["none", "Not relevant"],
  ["unclear", "Relevance unclear"],
]);

const STANCE_WORDS = new Map<string, string>([
  ["supports", "Supports"],
  ["challenges", "Challenges"],
  ["mixed", "Mixed"],
  ["unclear", "Stance unclear"],
]);

/**
 * A digest's judgment as a line, "Directly relevant — <reason>"; empty for
 * a value this version does not know.
 */
function digestJudgmentText(
  word: string | undefined,
  reason: string | undefined,
): string {
  if (!word) return "";
  const why = `${reason || ""}`.replace(/\s+/g, " ").trim();
  return why ? `${t(word)} — ${why}` : t(word);
}

/**
 * What question `turn` did with a paper, for its square on the paper map
 * (`strip.ts`): whether it left the paper out, whether a reader summarized
 * it or failed to, whether the agent also read its text itself, and the
 * reader's summary.
 */
export function taskPaperTurnFacts(
  row: TaskProgressPaperRow,
  turn: number,
): {
  excluded: boolean;
  digested: boolean;
  digestFailed: boolean;
  readDirectly: boolean;
  summary: string;
} {
  const entry = row.entry;
  const turns = !entry
    ? []
    : turn
      ? [entry.turns[turn]].filter(Boolean)
      : Object.values(entry.turns);
  const reads = turns.flatMap((record) => record.reads);
  const digest = paperDigest(reads);
  return {
    excluded: decisionForTurn(entry, turn)?.value === "exclude",
    digested: Boolean(digest?.snippet),
    digestFailed: Boolean(digest && !digest.snippet),
    readDirectly: reads.some(
      (read) => !isHostDigestRead(read) && isInDepthRead(read),
    ),
    summary: digest?.snippet ? cleanTaskPaperSnippet(digest.snippet) : "",
  };
}

/** What "Source" on a read opens: the read's passage (the panel does the work). */
export function taskReadPassageTarget(
  read: TaskPaperReadEvent,
): Omit<TaskPaperPassageTarget, "itemId" | "libraryID"> {
  return {
    rawSnippet: read.snippet || "",
    cleanedSnippet: read.snippet ? cleanTaskPaperSnippet(read.snippet) : "",
    label: read.label || "",
    ...(read.pageIndex !== undefined ? { pageIndex: read.pageIndex } : {}),
    // A read of the paper as a whole, even a partial one, opens the paper.
    granularity: taskPaperReadReach(read) ? "full" : read.granularity,
  };
}

/**
 * What "Source" on a cited passage opens: the passage in its own
 * attachment, falling back to its recorded page; one recorded without its
 * words, or with only the paper's title, opens the paper at its start.
 */
export function taskCitedPassageTarget(
  passage: TaskAnswerCitation,
  title: string,
): Omit<TaskPaperPassageTarget, "itemId" | "libraryID"> {
  const wholePaper =
    !passage.quote || isTaskPaperTitleQuote(passage.quote, title);
  return {
    rawSnippet: passage.quote,
    cleanedSnippet: passage.quote,
    label: formatTaskCitedLabel(passage),
    ...(passage.pageLabel ? { pageLabel: passage.pageLabel } : {}),
    ...(passage.pageIndex !== undefined
      ? { pageIndex: passage.pageIndex }
      : {}),
    ...(passage.contextItemId ? { contextItemId: passage.contextItemId } : {}),
    granularity: wholePaper ? "full" : "passage",
  };
}

/** Ask the panel to open a passage of a paper ("Source"). */
export function dispatchTaskPaperPassage(
  from: HTMLElement,
  model: Pick<TaskProgressPaperRow, "itemId" | "libraryID"> & {
    entry?: Pick<TaskPaperLedgerEntry, "contextItemIds">;
  },
  detail: Omit<TaskPaperPassageTarget, "itemId" | "libraryID">,
): void {
  const View = (from.ownerDocument?.defaultView as any)?.CustomEvent;
  if (typeof View !== "function") return;
  const target: TaskPaperPassageTarget = {
    itemId: model.itemId,
    libraryID: model.libraryID,
    ...detail,
  };
  // The passage's own attachment when known; else the paper's first.
  const contextItemId =
    detail.contextItemId || model.entry?.contextItemIds?.[0];
  if (contextItemId) target.contextItemId = contextItemId;
  from.dispatchEvent(
    new View(TASK_PROGRESS_OPEN_PASSAGE_EVENT, {
      bubbles: true,
      detail: target,
    }),
  );
}

/** One thing a paper's pop-up card says about it (`paperMap.ts`). */
export type TaskPaperCardEntry = {
  /**
   * A reader's summary of a part, a passage the answer cites, a sentence of
   * the answer naming the paper, or a passage read and not cited. "failed"
   * is not content: it says a summary of the paper could not be made.
   */
  kind: "summary" | "cited" | "named" | "read" | "failed";
  /** The part's or the passage's label; empty where it has none. */
  label: string;
  text: string;
  /** What "Source" opens, where there is a passage to open. */
  source?: Omit<TaskPaperPassageTarget, "itemId" | "libraryID">;
  /** What "Show in answer" lights, where the answer uses it. */
  show?: TaskProgressShowInAnswerDetail;
};

/**
 * Everything question `turn` has to say about one paper, for its pop-up
 * card: each part's summary, each passage the answer cites, each sentence
 * of the answer that only names the paper, and each passage read and not
 * cited. Every one of them: a paper with many is listed in full.
 */
export function buildTaskPaperCardEntries(
  record: TaskProgressRecord | null,
  row: TaskProgressPaperRow,
  turn: number,
): TaskPaperCardEntry[] {
  const entry = row.entry;
  if (!entry) return [];
  const turns = (
    turn
      ? [turn]
      : Object.keys(entry.turns)
          .map(Number)
          .filter((value) => Number.isFinite(value))
          .sort((a, b) => a - b)
  ).filter((value) => entry.turns[value]);
  const entries: TaskPaperCardEntry[] = [];
  let failed = false;
  for (const digest of paperDigests(
    turns.flatMap((value) => entry.turns[value].reads),
  )) {
    // A summary that failed has nothing to show: it is said once, last.
    if (!digest.snippet) {
      failed = true;
      continue;
    }
    const text = cleanTaskPaperSnippet(digest.snippet);
    if (text)
      entries.push({ kind: "summary", label: digestPartLabel(digest), text });
  }
  for (const value of turns) {
    const question = record?.questions.find((q) => q.turn === value);
    const own = entry.turns[value];
    const model = buildTaskCitedModel({
      answerCitations: question?.answerCitations,
      ledgerCitations: own.citations || [],
      questionCitationIds: record ? questionCitationIds(record, value) : [],
      reads: visibleReads(own.reads),
      droppedReads: own.droppedReads || 0,
      answer: record?.outside?.[value]?.answer || "",
      paper: {
        itemId: row.itemId,
        contextItemIds: entry.contextItemIds || [],
        creator: row.creator,
        year: row.year,
        title: row.title,
      },
    });
    const show = (): TaskProgressShowInAnswerDetail => ({
      ...(question?.runId ? { runId: question.runId } : {}),
      key: row.key,
      ...(row.itemId > 0 ? { itemId: row.itemId } : {}),
    });
    for (const passage of model.cited) {
      const whole =
        !passage.quote || isTaskPaperTitleQuote(passage.quote, row.title);
      entries.push({
        kind: "cited",
        label: formatTaskCitedLabel(passage),
        text: whole ? "" : passage.quote,
        source: taskCitedPassageTarget(passage, row.title),
        show: {
          ...show(),
          citationId: passage.id,
          texts: [...passage.sentences],
        },
      });
    }
    for (const quote of model.named) {
      entries.push({
        kind: "named",
        label: "",
        text: quote.text,
        show: { ...show(), text: quote.text },
      });
    }
    for (const read of model.uncited) {
      const text = read.snippet ? cleanTaskPaperSnippet(read.snippet) : "";
      if (!text) continue;
      entries.push({
        kind: "read",
        label: formatTaskPaperPassageLabel(read, row.title),
        text,
        source: taskReadPassageTarget(read),
      });
    }
  }
  if (failed)
    entries.push({ kind: "failed", label: "", text: t("Summary failed") });
  return entries;
}

/**
 * The few grey words at a paper row's end: "found" for a search hit,
 * "skimmed" for a skim, a failed digest's reason, and nothing once the paper
 * was read, so the title keeps the room. What was read lists under the
 * opened row; a cited paper says so with its "Cited" tag.
 */
export function formatTaskPaperTail(row: TaskProgressPaperRow): string {
  if (row.state === "matched") {
    const reads = Object.values(row.entry?.turns || {}).flatMap(
      (entry) => entry.reads,
    );
    const digest = paperDigest(reads);
    return digest && !digest.snippet ? digestFailedText(digest) : t("found");
  }
  return row.state === "skimmed" ? t("skimmed") : "";
}

/**
 * A row whose summarized question only had `paper_read` find no text for it
 * (metadata reads alone) and cited nothing. Such rows fold into the count
 * instead of listing; a search listing's matched rows still list.
 */
export function isMetadataOnlyRow(
  row: TaskProgressPaperRow,
  turn: number,
): boolean {
  const entry = row.entry;
  if (!entry || STATE_RANK[row.state] >= STATE_RANK.skimmed) return false;
  const turns = turn
    ? [entry.turns[turn]].filter(Boolean)
    : Object.values(entry.turns);
  const reads = turns.flatMap((record) => record.reads);
  if (!reads.length) return false;
  if (turns.some((record) => record.citations.length)) return false;
  return reads.every(
    (read) => read.granularity === "metadata" && read.toolName === "paper_read",
  );
}

/**
 * The rows the drawer lists: every row but the metadata-only ones, numbered
 * in the order they list. Rows of one question (`buildTaskProgressPaperRows`
 * given a turn) hold that question alone, so `turn` 0 (every turn) folds
 * them by it.
 */
export function listedTaskProgressPaperRows(
  record: TaskProgressRecord | null,
  rows: TaskProgressPaperRow[] = buildTaskProgressPaperRows(record),
  turn: number = summaryTurn(record),
): TaskProgressPaperRow[] {
  return rows
    .filter((row) => !isMetadataOnlyRow(row, turn))
    .map((row, index) =>
      row.index === index + 1 ? row : { ...row, index: index + 1 },
    );
}

// ---------------------------------------------------------------------------
// Questions: the drawer's history
// ---------------------------------------------------------------------------

/** Characters of the user's words a question's header shows. */
export const TASK_PROGRESS_QUESTION_WORDS_MAX_CHARS = 60;

/**
 * The user's words as a question's header shows them: one line, at most 60
 * characters, cut at a word (with "…") when longer.
 */
export function clipTaskQuestionWords(text: string | undefined): string {
  const clean = `${text ?? ""}`.replace(/\s+/g, " ").trim();
  const max = TASK_PROGRESS_QUESTION_WORDS_MAX_CHARS;
  if (clean.length <= max) return clean;
  const head = clean.slice(0, max - 1);
  const space = head.lastIndexOf(" ");
  // An unspaced script (Han, kana) has no word to cut at.
  const cut = space > max / 2 ? head.slice(0, space) : head;
  return `${cut.replace(/[\s,;:.]+$/u, "")}…`;
}

/**
 * A section's name: "Question 2 · “<the user's words>”"; a built-in action
 * is named by its title, and the request typed with it when there was one.
 */
export function formatTaskQuestionLabel(
  question: TaskProgressQuestion,
): string {
  return splitTaskQuestionLabel(question).join("");
}

/**
 * A question's label in two parts: its name ("Question 2", or an action's
 * name) and its words (" · “…”", or "“…”" without a name).
 */
export function splitTaskQuestionLabel(
  question: TaskProgressQuestion,
): [string, string] {
  const name =
    question.turn > 0
      ? format("Question {number}", { number: question.turn })
      : question.title || "";
  const words = clipTaskQuestionWords(question.text);
  if (!words) return [name, ""];
  return [name, name ? ` · “${words}”` : `“${words}”`];
}

/**
 * One question (or built-in action) in the drawer. The current one's steps
 * and papers are the drawer's own block and list; an earlier one's unroll
 * under its header.
 */
export type TaskProgressSection = {
  /** Its key in the view memo: "question:<number>", or "action:<run id>". */
  id: string;
  question: TaskProgressQuestion;
  /** The one the row describes. */
  current: boolean;
  label: string;
  state: TaskRunState | RunEndState;
  /** Its steps, when there are steps to show. */
  checklist: TaskProgressChecklist | null;
  /** An earlier question's papers; the current one lists the drawer's own. */
  rows: TaskProgressPaperRow[];
};

/** A ledger that only recorded its ending has no steps to show. */
function shownChecklist(
  checklist: TaskProgressChecklist | null | undefined,
): TaskProgressChecklist | null {
  return checklist &&
    (checklist.source !== "outcomes" || checklist.steps.length)
    ? checklist
    : null;
}

function sectionId(question: TaskProgressQuestion): string {
  return question.turn > 0
    ? `question:${question.turn}`
    : `action:${question.runId || ""}`;
}

/**
 * The papers an earlier question read, cited or found, in the order the
 * ledger first saw them, each with that question's reads only. A paper in
 * the scope keeps the scope's details, but only the current question's rows
 * can be removed.
 */
function questionRows(
  record: TaskProgressRecord,
  turn: number,
  keys: readonly string[],
  scopeEntries: ReadonlyMap<string, TaskPaperScopeEntry>,
): TaskProgressPaperRow[] {
  const rows: TaskProgressPaperRow[] = [];
  for (const key of keys) {
    const full = record.ledger.papers[key];
    if (!full) continue;
    const entry = entryForTurn(full, turn);
    const scope = scopeEntries.get(key);
    const row: TaskProgressPaperRow = {
      key,
      index: rows.length + 1,
      libraryID: entry.libraryID,
      itemId: entry.itemId,
      title: scope?.title || entry.title || `#${entry.itemId}`,
      creator: scope?.firstCreator || entry.creator || "",
      year: scope?.year || entry.year || "",
      folders: scope?.collectionPaths || [],
      tags: scope?.tags || [],
      scopeText: scope?.text || "unknown",
      inScope: false,
      entry,
      state: entry.state,
      turnState: entry.state,
    };
    if (!isMetadataOnlyRow(row, 0)) rows.push(row);
  }
  return rows;
}

/**
 * The drawer's history, newest first: the current question (or action),
 * then each earlier one that has steps or papers to show. With one section
 * the drawer shows no history, as before there was one.
 */
export function buildTaskProgressSections(
  record: TaskProgressRecord | null,
  options: {
    /** Keep an earlier question with no steps and no papers (docked). */
    keepEmpty?: boolean;
  } = {},
): TaskProgressSection[] {
  const questions = record?.questions || [];
  if (!record || !questions.length) return [];
  // Every paper each earlier question touched, in one pass over the ledger;
  // with one question there is none to look for.
  const keysByTurn = new Map<number, string[]>();
  const scopeEntries = new Map<string, TaskPaperScopeEntry>();
  if (questions.length > 1) {
    for (const key of record.ledger.order) {
      const entry = record.ledger.papers[key];
      if (!entry) continue;
      for (const turn of Object.keys(entry.turns).map(Number)) {
        if (!(turn > 0) || !touchedInTurn(entry, turn)) continue;
        const keys = keysByTurn.get(turn);
        if (keys) keys.push(key);
        else keysByTurn.set(turn, [key]);
      }
    }
    for (const entry of record.scope?.listing?.entries || [])
      scopeEntries.set(entry.key, entry);
  }
  const sections: TaskProgressSection[] = [];
  for (let index = questions.length - 1; index >= 0; index--) {
    const question = questions[index];
    const current = index === questions.length - 1;
    const checklist = shownChecklist(taskQuestionChecklist(record, question));
    const rows =
      current || !(question.turn > 0)
        ? []
        : questionRows(
            record,
            question.turn,
            keysByTurn.get(question.turn) || [],
            scopeEntries,
          );
    if (
      !current &&
      !checklist &&
      !rows.length &&
      !options.keepEmpty &&
      !record.outside?.[question.turn]
    )
      continue;
    sections.push({
      id: sectionId(question),
      question,
      current,
      label: formatTaskQuestionLabel(question),
      state: taskQuestionState(record, question),
      checklist,
      rows,
    });
  }
  return sections;
}

/**
 * A paper chat's question counts: "4 cited", the passages its answer cites
 * (the ledger's answer citations on a record kept before they were listed);
 * empty when it cites none.
 */
export function formatTaskPaperChatCounts(
  record: TaskProgressRecord | null,
  question: TaskProgressQuestion,
): string {
  const count =
    question.answerCitations?.length ??
    (record ? questionCitationIds(record, question.turn).length : 0);
  return count ? format("{count} cited", { count }) : "";
}

/**
 * The decision words: the row's tag and the opened row's line. Both name only
 * a paper left out or put off; an included paper shows neither.
 */
const DECISION_WORDS: Record<
  Exclude<TaskPaperDecision["value"], "include">,
  string
> = {
  exclude: "Excluded",
  defer: "Deferred",
};

/** The row's decision tag: "Excluded" or "Deferred", none for "include". */
function decisionTag(row: TaskProgressPaperRow): string {
  const value = latestTaskPaperDecision(row.entry)?.value;
  return value === "exclude" || value === "defer"
    ? t(DECISION_WORDS[value])
    : "";
}

const STATE_LABELS: Record<TaskPaperState, string> = {
  listed: "listed",
  matched: "matched",
  skimmed: "skimmed",
  read: "read",
  cited: "cited",
};

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const SVG_NS = "http://www.w3.org/2000/svg";

function svg(
  doc: Document,
  tag: string,
  attrs: Record<string, string>,
  children: Element[] = [],
): Element {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs))
    node.setAttribute(name, value);
  node.append(...children);
  return node;
}

/** A 20px status ring: a spinning arc while working, a badge once settled. */
function createStatusRing(doc: Document): HTMLElement {
  const ring = el(doc, "span", "llm-task-progress-ring");
  ring.setAttribute("aria-hidden", "true");
  const circle = (className: string, extra: Record<string, string> = {}) =>
    svg(doc, "circle", {
      class: className,
      cx: "10",
      cy: "10",
      r: "8.5",
      fill: "none",
      "stroke-width": "2",
      ...extra,
    });
  ring.append(
    svg(
      doc,
      "svg",
      {
        class: "llm-task-progress-ring-track",
        width: "20",
        height: "20",
        viewBox: "0 0 20 20",
      },
      [
        circle("llm-task-progress-ring-base"),
        circle("llm-task-progress-ring-arc", {
          "stroke-linecap": "round",
          "stroke-dasharray": "15 38.4",
        }),
      ],
    ),
  );
  const badge = (className: string, path: string) => {
    const node = el(doc, "span", `llm-task-progress-badge ${className}`);
    node.append(
      svg(
        doc,
        "svg",
        {
          width: "11",
          height: "11",
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "3.5",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        },
        [svg(doc, "path", { d: path })],
      ),
    );
    return node;
  };
  ring.append(
    badge("llm-task-progress-badge-done", "M20 6L9 17l-5-5"),
    badge("llm-task-progress-badge-failed", "M18 6L6 18M6 6l12 12"),
  );
  return ring;
}

/** The tab's title: "Task progress". */
export function createTaskProgressRow(doc: Document): HTMLButtonElement {
  const row = el(doc, "button", "llm-task-progress");
  row.type = "button";
  row.tabIndex = -1;
  row.dataset.state = "idle";
  row.append(el(doc, "strong", "llm-task-progress-label", t("Task progress")));
  return row;
}

/** The tab's one container: its title and, under it, the list. */
export function createTaskProgressCard(doc: Document): HTMLElement {
  const card = el(
    doc,
    "section",
    "llm-task-progress-card llm-task-progress-docked",
  );
  card.append(createTaskProgressRow(doc), createTaskProgressDrawer(doc));
  return card;
}

/** The list's scrolling body. */
export function createTaskProgressDrawer(doc: Document): HTMLElement {
  const drawer = el(doc, "div", "llm-task-progress-drawer");
  drawer.setAttribute("role", "region");
  drawer.setAttribute("aria-label", t("Task progress details"));
  const body = el(doc, "div", "llm-task-progress-drawer-body");
  const head = el(doc, "div", "llm-task-progress-head");
  const note = el(
    doc,
    "div",
    "llm-task-progress-note",
    t("Reads are recorded in Agent mode. This list shows the papers in scope."),
  );
  note.hidden = true;
  const steps = el(doc, "section", "llm-task-progress-steps");
  steps.hidden = true;
  steps.setAttribute("aria-label", t("Steps"));
  const list = el(doc, "ol", "llm-task-progress-list");
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", t("Papers in scope"));
  const quiet = el(doc, "div", "llm-task-progress-quiet");
  quiet.hidden = true;
  const more = el(doc, "div", "llm-task-progress-more");
  more.hidden = true;
  body.append(head, note, steps, list, quiet, more);
  drawer.append(body);
  return drawer;
}

/** A list of paper rows: the drawer's own, or an earlier question's. */
type PaperList = {
  host: HTMLElement;
  rowsByKey: Map<string, PaperRowRefs>;
  ordered: PaperRowRefs[];
  /** Before its rows' keys in the expanded set: none for the drawer's own. */
  scope: string;
};

type PaperRowRefs = {
  li: HTMLElement;
  remove: HTMLButtonElement;
  summary: HTMLButtonElement;
  index: HTMLElement;
  title: HTMLElement;
  /** "Cited": shown once the answer cites the paper. */
  cite: HTMLElement;
  tail: HTMLElement;
  meta: HTMLElement;
  source: HTMLElement;
  details: HTMLElement;
  row: TaskProgressPaperRow;
  list: PaperList;
};

/** A question's header: its name, how it ended and, folded, its counts. */
type QuestionHeadRefs = {
  head: HTMLElement;
  label: HTMLElement;
  /** "Question 2", or an action's name: never cut. */
  name: HTMLElement;
  /** " · “the user's words”": cut first when the drawer is narrow. */
  words: HTMLElement;
  pill: HTMLElement;
  counts: HTMLElement | null;
};

/** An earlier question in the drawer's history; its body exists while unrolled. */
type SectionRefs = QuestionHeadRefs & {
  id: string;
  root: HTMLElement;
  head: HTMLButtonElement;
  /** Docked: this is the question the row describes (shown unrolled). */
  current: boolean;
  body: {
    root: HTMLElement;
    steps: HTMLElement;
    papersTitle: HTMLElement;
    list: PaperList;
    quiet: HTMLElement;
    /** Docked: the question's sections as cards. */
    cards: DockedCards | null;
  } | null;
};

/** A source group's card, rebuilt when what it shows changes. */
type OutsideCard = TaskCardRefs & { signature: string };

/**
 * Docked, a question's body is a column of soft cards: its steps, then its
 * library papers, scholarly papers and web pages, the groups the answer used
 * most first. Each card folds; in each group the rows the answer did not use
 * fold into one line.
 */
type DockedCards = {
  steps: TaskCardRefs;
  /** The current question's steps, as a to-do list. */
  todo: HTMLElement;
  /** The current question's paper map. */
  papers: TaskCardRefs;
  map: TaskPaperMapHandle | null;
  /** Paper chat: the chat's own paper's "Cited" list. */
  cited: TaskCardRefs;
  citedSignature: string;
  library: TaskCardRefs;
  /** Library papers cited from an earlier question's reading. */
  reused: HTMLElement;
  reusedSignature: string;
  fold: HTMLElement;
  unused: PaperList;
  more: HTMLElement;
  paper: OutsideCard;
  web: OutsideCard;
  offer: HTMLElement;
  offerSignature: string;
};

/** A docked question's library rows: those the answer used first. */
type DockedLibrary = {
  /** The answer is in: rows split by whether it used them. */
  settled: boolean;
  used: TaskProgressPaperRow[];
  unused: TaskProgressPaperRow[];
  reused: TaskSourceRow[];
};

/** How many of a group the answer used, and how many there are. */
type DockedGroupStat = {
  key: "library" | "paper" | "web";
  used: number;
  total: number;
};

/** Rows an opened fold shows before "Show all". */
const FOLD_FIRST_ROWS = 25;

export type TaskProgressViewDeps = {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
  /** Whether a paper has MinerU text; asked only for rows on screen. */
  resolveMineru?: (paper: {
    libraryID: number;
    itemId: number;
  }) => Promise<boolean>;
  /** A paper's "(creator, year)" label; defaults to reading it from Zotero. */
  resolvePaperLabel?: (itemId: number) => string | null;
  /**
   * Builds the paper map of the current question's "Papers" card
   * (`paperMap.ts`, which reads this module and so is handed in).
   */
  createPaperMap?: (params: TaskPaperMapParams) => TaskPaperMapHandle;
};

/** What a painted paper map counted. */
export type TaskPaperMapFacts = {
  read: number;
  total: number;
  /** Papers being read right now. */
  now: number;
  live: boolean;
};

export type TaskPaperMapParams = {
  doc: Document;
  deps: Pick<TaskProgressViewDeps, "setTimeout" | "clearTimeout">;
  /** A square of a read paper was clicked (not with `card`). */
  onPick?: (key: string) => void;
  /** The user searched, filtered or picked: the owner repaints. */
  onChange: () => void;
  /** The scroll area that clips the map's hover card, if any. */
  clip?: () => Element | null;
  /**
   * The hover card is the paper's own pop-up card: what the question found
   * in it, with "Source" and "Show in answer". It sits right above its
   * square, stays while the pointer is on it, and a click on the square
   * keeps it open; `onPick` is not called. Without it the card is a short
   * label and a click picks the paper.
   */
  card?: boolean;
};

export type TaskPaperMapHandle = {
  /** The search field, the squares, the colour key, the note and the card. */
  root: HTMLElement;
  /** The magnifier; the owner places it in its header. */
  findButton: HTMLButtonElement;
  /**
   * Draw the record's papers; `open` false keeps only the search field (when
   * searching). Null when the record lists no paper.
   */
  paint: (
    record: TaskProgressRecord | null,
    options: {
      open: boolean;
      /** The paper chat's own paper: it cannot leave the scope. */
      basePaperItemId?: number;
      /** Papers taken out of the scope: faded, with "Undo" on their card. */
      removedPaperItemIds?: readonly number[];
    },
  ) => TaskPaperMapFacts | null;
  isFinding: () => boolean;
  /** Whether a click keeps a paper's pop-up card open. */
  isCardOpen: () => boolean;
  closeCard: () => void;
  /**
   * Whether the open card's paper was just taken out of the scope: the map
   * stays for its "Undo", even with no paper left.
   */
  isHoldingRemoved: () => boolean;
  /** Another conversation: nothing is picked, filtered or searched. */
  reset: () => void;
  dispose: () => void;
};

export type TaskProgressViewInput = {
  conversationKey: number | null;
  /** The paper chat's own paper: listed, never removable. */
  basePaperItemId?: number;
  /** Papers the user took out of the scope and can put back. */
  removedPaperItemIds?: readonly number[];
  visibility: Omit<TaskProgressVisibilityInput, "planSeen" | "readInDepth">;
  /** False in plain chat: reads are not recorded, only the scope lists. */
  recordsReads: boolean;
};

export type TaskProgressView = {
  setInput: (input: TaskProgressViewInput) => void;
  /** Repaint now, skipping the coalescing delay. */
  flush: () => void;
  /**
   * Take the list as another view of the conversation left it: the same
   * questions, rows and folds open, and the same row at the top.
   */
  resume: () => void;
  dispose: () => void;
  /**
   * Show a question's sources: its block open, the rows lit, a single row
   * opened, scrolled into view.
   */
  reveal: (target: { turn: number; keys: readonly string[] }) => void;
  /**
   * Show one library paper of the current question: its card and fold open,
   * its row opened, lit and scrolled into view. False when the question
   * lists no row for it (not read yet).
   */
  revealPaper: (key: string) => boolean;
};

export function mountTaskProgressView(params: {
  doc: Document;
  row: HTMLButtonElement;
  drawer: HTMLElement;
  deps: TaskProgressViewDeps;
}): TaskProgressView {
  const { doc, row, drawer, deps } = params;
  // A not-done row's paper labels, read once per item while the view lives,
  // so a repaint never looks them up again.
  const readPaperLabel = deps.resolvePaperLabel || resolveTaskPaperLabel;
  const paperLabels = new Map<number, string | null>();
  const resolvePaperLabel = (itemId: number): string | null => {
    if (!paperLabels.has(itemId))
      paperLabels.set(itemId, readPaperLabel(itemId));
    return paperLabels.get(itemId) ?? null;
  };
  const body = drawer.querySelector(
    ".llm-task-progress-drawer-body",
  ) as HTMLElement;
  const head = drawer.querySelector(".llm-task-progress-head") as HTMLElement;
  const note = drawer.querySelector(".llm-task-progress-note") as HTMLElement;
  const steps = drawer.querySelector(".llm-task-progress-steps") as HTMLElement;
  const list = drawer.querySelector(".llm-task-progress-list") as HTMLElement;
  const more = drawer.querySelector(".llm-task-progress-more") as HTMLElement;
  const quiet = drawer.querySelector(
    ".llm-task-progress-quiet",
  ) as HTMLElement | null;

  const card = row.closest(".llm-task-progress-card") as HTMLElement | null;

  let input: TaskProgressViewInput = {
    conversationKey: null,
    visibility: {
      conversationKind: "",
      isWebChat: false,
      collectionCount: 0,
      tagCount: 0,
      paperCount: 0,
    },
    recordsReads: true,
  };
  let visible: boolean | null = null;
  let disposed = false;
  let paintTimer: unknown = null;
  let lastPaint = -Infinity;
  let paintedVersion = -1;
  let limit = TASK_PROGRESS_WINDOW;
  /** The drawer's own list: the current question's papers. */
  const mainList: PaperList = {
    host: list,
    rowsByKey: new Map(),
    ordered: [],
    scope: "",
  };
  /** Rows a marker asked to show: lit under their question. */
  let highlight: { turn: number; keys: Set<string> } | null = null;
  let expanded = new Set<string>();
  /** Earlier questions the user unrolled, by section id. */
  let unrolled = new Set<string>();
  /** Docked: current questions the user folded, by section id. */
  let foldedCurrent = new Set<string>();
  /** Docked: section cards the user folded, by question scope and card. */
  let closedCards = new Set<string>();
  /** Docked: groups whose unused rows are unfolded, and those showing all. */
  let openFolds = new Set<string>();
  let showAllFolds = new Set<string>();
  /** Docked: where each answer names each paper, by turn and paper. */
  const namedCache = new Map<
    string,
    { answer: string; quote: string | null }
  >();
  /** Some list holds rows past the window: scrolling down grows it. */
  let rowsPastWindow = false;
  /** The drawer's history, built while it shows more than one question. */
  let historyHost: HTMLElement | null = null;
  let sectionRefs = new Map<string, SectionRefs>();
  /** The sections a record version builds, kept until the record changes. */
  let sectionsCache: {
    record: TaskProgressRecord;
    version: number;
    sections: TaskProgressSection[];
  } | null = null;
  /** The remembered place is still to be applied. */
  let restorePending = false;
  /**
   * Until when a remembered place may still be applied: a list laid out
   * later than that, or one the reader already used, keeps its own place.
   */
  let restoreUntil = 0;
  const RESTORE_WINDOW_MS = 1000;
  const startRestore = () => {
    restorePending = true;
    restoreUntil = deps.now() + RESTORE_WINDOW_MS;
  };
  /** Put the list at its remembered place once it is laid out. */
  const restoreListPlace = (attempt = 0) => {
    if (!restorePending || disposed) return;
    if (deps.now() > restoreUntil) {
      restorePending = false;
      return;
    }
    if (!(Number(body.clientHeight) > 0) || !record()) {
      // Not laid out yet (the tab is still being shown): try again shortly.
      if (attempt < 10)
        deps.setTimeout(() => restoreListPlace(attempt + 1), 50);
      return;
    }
    restorePending = false;
    const memo = getTaskProgressViewMemo(input.conversationKey || 0);
    if (memo) restorePlace(memo);
  };
  /** The record the local state belongs to; 0 before there is one. */
  let seenEpoch = 0;
  const mineruKnown = new Set<string>();
  const mineruAsked = new Set<string>();

  const record = () =>
    input.conversationKey ? getTaskProgress(input.conversationKey) : null;

  const sectionsOf = (
    current: TaskProgressRecord | null,
  ): TaskProgressSection[] => {
    if (!current) return [];
    if (
      sectionsCache?.record !== current ||
      sectionsCache.version !== current.version
    ) {
      sectionsCache = {
        record: current,
        version: current.version,
        sections: buildTaskProgressSections(current, { keepEmpty: true }),
      };
    }
    return sectionsCache.sections;
  };

  const clearList = (target: PaperList) => {
    for (const refs of target.rowsByKey.values()) refs.li.remove();
    target.rowsByKey = new Map();
    target.ordered = [];
  };

  /** Drop the history's nodes: none shows, or another record's did. */
  const clearHistory = () => {
    historyHost?.remove();
    historyHost = null;
    sectionRefs = new Map();
  };

  /**
   * A record cleared under the view (the conversation deleted, a turn edited)
   * takes its expanded papers and questions and its window with it, as it
   * took its memo.
   */
  const adoptRecord = (current: TaskProgressRecord | null) => {
    const epoch = current?.epoch ?? 0;
    if (epoch === seenEpoch) return;
    if (seenEpoch) {
      expanded = new Set();
      unrolled = new Set();
      closedCards = new Set();
      openFolds = new Set();
      showAllFolds = new Set();
      namedCache.clear();
      limit = TASK_PROGRESS_WINDOW;
      clearList(mainList);
      clearHistory();
    }
    seenEpoch = epoch;
  };

  /**
   * Keep how the user left the card, for the next view of this conversation
   * (a panel rebuilt on a tab switch, the reader's sidebar, another window).
   */
  const remember = () => {
    const key = input.conversationKey;
    if (!key || disposed) return;
    // A list that is not laid out (a tab in the background) has no place.
    const placed = visible && Number(body.clientHeight) > 0;
    const top = placed ? topOfList() : null;
    rememberTaskProgressView(key, {
      expanded: Array.from(expanded),
      openFolds: Array.from(openFolds),
      questions: Array.from(unrolled),
      foldedCurrent: Array.from(foldedCurrent),
      closedCards: Array.from(closedCards),
      showAllFolds: Array.from(showAllFolds),
      limit,
      ...(placed ? { scrollTop: Math.round(Number(body.scrollTop) || 0) } : {}),
      ...(top ? { top } : {}),
    });
  };

  /** A question's header or a row, by its question and key. */
  const placeIdOf = (node: HTMLElement): string => {
    const section =
      (node.closest("[data-section-id]") as HTMLElement | null)?.dataset
        .sectionId || "";
    return node.matches("li")
      ? `${section}\u0000row\u0000${node.dataset.key || ""}`
      : `${section}\u0000head`;
  };
  const placeCandidates = () =>
    Array.from(
      body.querySelectorAll(
        ".llm-task-progress-question-section > .llm-task-progress-dock-question, .llm-task-progress-question-section li[data-key]",
      ),
    ) as HTMLElement[];

  /** The first header or row whose box reaches below the list's top. */
  const topOfList = (): { id: string; offset: number } | null => {
    // Without layout (no boxes to measure) the scroll offset stands alone.
    if (typeof body.getBoundingClientRect !== "function") return null;
    const listTop = body.getBoundingClientRect().top;
    for (const node of placeCandidates()) {
      const rect = node.getBoundingClientRect();
      if (!rect.height || rect.bottom <= listTop + 1) continue;
      return { id: placeIdOf(node), offset: Math.round(rect.top - listTop) };
    }
    return null;
  };

  /** Scroll the list so the remembered header or row is where it was. */
  const restorePlace = (memo: {
    scrollTop: number;
    top?: { id: string; offset: number };
  }) => {
    const found = memo.top
      ? placeCandidates().find((node) => placeIdOf(node) === memo.top!.id)
      : undefined;
    if (
      !found ||
      !memo.top ||
      typeof body.getBoundingClientRect !== "function"
    ) {
      body.scrollTop = memo.scrollTop;
      return;
    }
    const listTop = body.getBoundingClientRect().top;
    body.scrollTop +=
      found.getBoundingClientRect().top - listTop - memo.top.offset;
  };

  /** The conversation's card as it was left, in this view's own state. */
  const adoptMemo = (memo: TaskProgressViewMemo | null) => {
    expanded = new Set(memo?.expanded || []);
    unrolled = new Set(memo?.questions || []);
    foldedCurrent = new Set(memo?.foldedCurrent || []);
    closedCards = new Set(memo?.closedCards || []);
    openFolds = new Set(memo?.openFolds || []);
    showAllFolds = new Set(memo?.showAllFolds || []);
    limit = Math.max(TASK_PROGRESS_WINDOW, memo?.limit || 0);
  };

  /** The list shows for any paper or library chat (not WebChat). */
  const computeVisible = () =>
    Boolean(input.conversationKey) &&
    (input.visibility.conversationKind === "global" ||
      input.visibility.conversationKind === "paper") &&
    !input.visibility.isWebChat;

  /**
   * A library paper's "Cited" list's links: Source opens the passage or read
   * in the paper, Show in answer lights the sentences of the question's
   * answer (`runId`) that cite the passage, or that name the paper.
   */
  const citedHandlers = (
    model: Pick<
      TaskProgressPaperRow,
      "key" | "itemId" | "libraryID" | "title"
    > & { entry?: Pick<TaskPaperLedgerEntry, "contextItemIds"> },
    runId: string | undefined,
    from: () => HTMLElement,
    fold: { open: boolean; toggle: () => void },
  ): TaskCitedHandlers => {
    const showDetail = (): TaskProgressShowInAnswerDetail => ({
      ...(runId ? { runId } : {}),
      key: model.key,
      // Its citation chip, when the sentence's words are not found.
      ...(model.itemId > 0 ? { itemId: model.itemId } : {}),
    });
    return {
      readLabel: (read) => formatTaskPaperPassageLabel(read, model.title),
      readText: (read) =>
        read.snippet ? cleanTaskPaperSnippet(read.snippet) : "",
      onOpenPassage: (passage, button) =>
        dispatchTaskPaperPassage(
          button,
          model,
          taskCitedPassageTarget(passage, model.title),
        ),
      onOpenRead: (read, button) =>
        dispatchTaskPaperPassage(button, model, taskReadPassageTarget(read)),
      onShowPassage: (passage) =>
        dispatchFrom(from(), TASK_PROGRESS_SHOW_IN_ANSWER_EVENT, {
          ...showDetail(),
          citationId: passage.id,
          texts: [...passage.sentences],
        }),
      onShowNamed: (quote) =>
        dispatchFrom(from(), TASK_PROGRESS_SHOW_IN_ANSWER_EVENT, {
          ...showDetail(),
          text: quote.text,
        }),
      foldOpen: fold.open,
      onToggleFold: fold.toggle,
    };
  };

  /** Open or close a "Read, not cited" fold, kept with the expanded rows. */
  const toggleCitedFold = (key: string) => {
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    remember();
  };

  /**
   * One question's part of its answer for a library paper: its cited
   * passages, the sentences naming it, and its reads the answer did not cite.
   */
  const paperAnswerModel = (
    paper: {
      itemId: number;
      contextItemIds: readonly number[];
      creator: string;
      year: string;
      title: string;
    },
    turn: number,
    own: TaskPaperLedgerEntry["turns"][number] | undefined,
    /** An earlier question's reads, for a question that read none. */
    earlierReads?: readonly TaskPaperReadEvent[],
  ): TaskCitedModel => {
    const current = record();
    return buildTaskCitedModel({
      answerCitations: current?.questions.find(
        (question) => question.turn === turn,
      )?.answerCitations,
      ledgerCitations: own?.citations || [],
      questionCitationIds: current ? questionCitationIds(current, turn) : [],
      reads: earlierReads
        ? visibleReads(earlierReads)
        : own
          ? visibleReads(own.reads)
          : [],
      droppedReads: earlierReads ? 0 : own?.droppedReads || 0,
      answer: current?.outside?.[turn]?.answer || "",
      paper,
    });
  };

  /** A document's citation of the paper: its section; a click opens the paper. */
  const documentCitationButton = (
    model: TaskProgressPaperRow,
    section: string,
  ) => {
    const link = el(
      doc,
      "button",
      "llm-task-paper-citation",
      `↳ ${section || t("Cited in document")}`,
    );
    link.type = "button";
    link.addEventListener("click", (event: Event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      if (link.disabled) return;
      dispatchTaskPaperPassage(link, model, {
        rawSnippet: "",
        cleanedSnippet: "",
        label: section,
        granularity: "full",
      });
    });
    return link;
  };

  const renderDetails = (refs: PaperRowRefs) => {
    const { row: model, details } = refs;
    const children: HTMLElement[] = [];
    const turns = Object.keys(model.entry?.turns || {})
      .map(Number)
      .filter((turn) => Number.isFinite(turn))
      .sort((a, b) => a - b);
    const documentSections: string[] = [];
    // The host's digests of the paper lead, one block per part: its label,
    // the relevance and stance it judged, and its answer, or why it failed.
    const digests = paperDigests(
      turns.flatMap((turn) => model.entry!.turns[turn].reads),
    );
    for (const digest of digests) {
      const block = el(doc, "div", "llm-task-paper-read llm-task-paper-digest");
      const label = digestPartLabel(digest);
      const answer = digest.snippet
        ? cleanTaskPaperSnippet(digest.snippet)
        : "";
      // A row saved before parts were recorded keeps its "Summary" heading,
      // and its failure says why under it, as it did.
      const title = !label
        ? t("Summary")
        : digest.snippet
          ? label
          : digestFailedText(digest);
      // "Full" only when the reader read every character of the text.
      const depth = formatTaskPaperDigestDepth(digest);
      const heading = depth ? `${title} · ${depth}` : title;
      block.append(el(doc, "div", "llm-task-paper-turn", heading));
      for (const line of [
        digestJudgmentText(
          RELEVANCE_WORDS.get(digest.relevance?.level || ""),
          digest.relevance?.reason,
        ),
        digestJudgmentText(
          STANCE_WORDS.get(digest.stance?.position || ""),
          digest.stance?.reason,
        ),
      ]) {
        if (line) block.append(el(doc, "div", "llm-task-paper-how", line));
      }
      if (answer) {
        block.append(el(doc, "blockquote", "llm-task-paper-snippet", answer));
      } else if (digest.whyMatched || !label) {
        block.append(
          el(
            doc,
            "div",
            "llm-task-paper-empty",
            digest.whyMatched ? t(digest.whyMatched) : t("Summary failed"),
          ),
        );
      }
      children.push(block);
    }
    // Each question's part of its answer: the passages it cites, the
    // sentences that only name the paper, and the reads it did not cite.
    const paper = {
      itemId: model.itemId,
      contextItemIds: model.entry?.contextItemIds || [],
      creator: model.creator,
      year: model.year,
      title: model.title,
    };
    const parts = turns
      .map((turn) => ({
        turn,
        answer: paperAnswerModel(paper, turn, model.entry!.turns[turn]),
      }))
      .filter((part) => hasTaskCitedContent(part.answer));
    // Question headings only help when more than one question used it.
    const headed = parts.length > 1;
    for (const { turn, answer } of parts) {
      if (headed && turn > 0) {
        children.push(
          el(
            doc,
            "div",
            "llm-task-paper-turn",
            format("Question {number}", { number: turn }),
          ),
        );
      }
      const runId = record()?.questions.find(
        (question) => question.turn === turn,
      )?.runId;
      const foldKey = `${expandKey(refs)}\u0000cited:${turn}`;
      children.push(
        ...createTaskCitedBlocks(
          doc,
          answer,
          citedHandlers(model, runId, () => details, {
            open: expanded.has(foldKey),
            toggle: () => toggleCitedFold(foldKey),
          }),
        ),
      );
    }
    for (const turn of turns) {
      for (const citation of model.entry!.turns[turn].citations) {
        if (citation.source === "document") {
          const sections = citation.sectionLabels?.length
            ? citation.sectionLabels
            : [citation.sectionLabel || ""];
          for (const label of sections) {
            const section = label.trim();
            if (!documentSections.includes(section))
              documentSections.push(section);
          }
        }
      }
    }
    const state = model.state;
    // Every question's reads are listed above; the line speaks when none read it.
    if (state === "listed") {
      children.push(
        el(
          doc,
          "div",
          "llm-task-paper-empty",
          input.recordsReads
            ? t("Listed in scope; not read for this question.")
            : t("Reads are recorded in Agent mode."),
        ),
      );
    } else if (
      state === "matched" &&
      !digests.length &&
      !turns.some((turn) =>
        model.entry!.turns[turn].reads.some((read) => read.snippet),
      )
    ) {
      children.push(
        el(
          doc,
          "div",
          "llm-task-paper-empty",
          t("Matched by title or abstract; text not opened."),
        ),
      );
    }
    const decision = latestTaskPaperDecision(model.entry);
    if (decision && decision.value !== "include") {
      // The agent's claim, kept apart from the reads above.
      const block = el(doc, "div", "llm-task-paper-read");
      block.append(
        el(doc, "div", "llm-task-paper-turn", t("Decision")),
        el(
          doc,
          "div",
          "llm-task-paper-how",
          digestJudgmentText(DECISION_WORDS[decision.value], decision.reason),
        ),
      );
      children.push(block);
    }
    if (documentSections.length) {
      const citedIn = el(doc, "div", "llm-task-paper-cited");
      citedIn.append(
        el(doc, "div", "llm-task-paper-turn", t("Cited in document")),
      );
      for (const section of documentSections) {
        citedIn.append(documentCitationButton(model, section));
      }
      children.push(citedIn);
    }
    details.replaceChildren(...children);
  };

  const patchRow = (refs: PaperRowRefs, model: TaskProgressPaperRow) => {
    refs.row = model;
    if (refs.li.dataset.state !== model.state)
      refs.li.dataset.state = model.state;
    const indexText = `${model.index}`;
    if (refs.index.textContent !== indexText)
      refs.index.textContent = indexText;
    if (refs.title.textContent !== model.title) {
      refs.title.textContent = model.title;
      refs.title.title = model.title;
    }
    const tail = formatTaskPaperTail(model);
    if (refs.tail.textContent !== tail) refs.tail.textContent = tail;
    const tag =
      model.state === "cited"
        ? t("Cited")
        : model.named
          ? t("Named")
          : decisionTag(model);
    if (refs.cite.hidden !== !tag) refs.cite.hidden = !tag;
    if (tag && refs.cite.textContent !== tag) refs.cite.textContent = tag;
    refs.cite.classList.toggle(
      "llm-task-paper-cite-named",
      tag !== "" && model.state !== "cited",
    );
    const meta = metaText(model);
    const metaTextEl = refs.meta.firstChild as HTMLElement;
    if (metaTextEl.textContent !== meta) metaTextEl.textContent = meta;
    const source = sourceLabel(model, mineruKnown.has(model.key));
    if (refs.source.textContent !== source) refs.source.textContent = source;
    refs.source.hidden = !source;
    // Papers the context bar added can be removed; the paper chat's own
    // paper and papers the agent found on its own cannot.
    const removable =
      model.inScope && model.itemId !== (input.basePaperItemId || 0);
    if (refs.remove.hidden !== !removable) {
      refs.remove.hidden = !removable;
      refs.li.classList.toggle("llm-task-paper-removable", removable);
    }
    refs.summary.setAttribute(
      "aria-label",
      `${model.index}. ${model.title}, ${t(STATE_LABELS[model.state])}`,
    );
    if (expanded.has(expandKey(refs))) renderDetails(refs);
  };

  /** A row's key in the expanded set: its paper, within its list. */
  const expandKey = (refs: Pick<PaperRowRefs, "list" | "row">) =>
    `${refs.list.scope}${refs.row.key}`;

  const askMineru = (refs: PaperRowRefs) => {
    const model = refs.row;
    if (!deps.resolveMineru || mineruAsked.has(model.key)) return;
    if (model.entry?.text === "mineru" || model.scopeText === "none") return;
    mineruAsked.add(model.key);
    const conversation = input.conversationKey;
    void deps
      .resolveMineru({ libraryID: model.libraryID, itemId: model.itemId })
      .then((hasMineru) => {
        if (!hasMineru || disposed) return;
        mineruKnown.add(model.key);
        if (input.conversationKey !== conversation) return;
        // Every list showing the paper takes it.
        const lists = [
          mainList,
          ...Array.from(sectionRefs.values(), (section) => section.body?.list),
          ...Array.from(
            sectionRefs.values(),
            (section) => section.body?.cards?.unused,
          ),
        ];
        for (const owner of lists) {
          const current = owner?.rowsByKey.get(model.key);
          if (current) patchRow(current, current.row);
        }
      })
      .catch(() => undefined);
  };

  const createRowRefs = (
    model: TaskProgressPaperRow,
    owner: PaperList,
  ): PaperRowRefs => {
    const li = el(doc, "li", "llm-task-paper");
    li.dataset.key = model.key;
    li.dataset.itemId = `${model.itemId}`;
    li.setAttribute("role", "listitem");
    const summary = el(doc, "button", "llm-task-paper-summary");
    summary.type = "button";
    summary.setAttribute("aria-expanded", "false");
    const index = el(doc, "span", "llm-task-paper-index");
    const dot = el(doc, "span", "llm-task-paper-dot");
    dot.setAttribute("aria-hidden", "true");
    const title = el(doc, "span", "llm-task-paper-title");
    // The "Cited" tag follows the title, which gives way only when the row
    // is too narrow for both.
    const name = el(doc, "span", "llm-task-paper-name");
    const cite = el(doc, "span", "llm-task-paper-cite", t("Cited"));
    cite.hidden = true;
    // The page icon library papers show, as scholarly papers and web pages
    // show their site's.
    name.append(createTaskSourceIcon(doc, "library"), title, cite);
    const tail = el(doc, "span", "llm-task-paper-tail");
    const meta = el(doc, "span", "llm-task-paper-meta");
    const source = el(doc, "span", "llm-task-paper-source");
    meta.append(el(doc, "span", "llm-task-paper-meta-text"), source);
    // Gecko lays a button's children out in an anonymous block, so the grid
    // lives on an inner span.
    const chevron = el(doc, "span", "llm-task-paper-chevron");
    chevron.setAttribute("aria-hidden", "true");
    chevron.append(
      svg(
        doc,
        "svg",
        {
          width: "14",
          height: "14",
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "2.2",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        },
        [svg(doc, "path", { d: "M6 9l6 6 6-6" })],
      ),
    );
    const grid = el(doc, "span", "llm-task-paper-grid");
    grid.append(dot, index, name, tail, chevron, meta);
    summary.append(grid);
    const details = el(doc, "div", "llm-task-paper-details");
    details.hidden = true;
    const remove = el(doc, "button", "llm-task-paper-remove");
    remove.type = "button";
    remove.hidden = true;
    remove.title = t("Remove from this task");
    remove.setAttribute("aria-label", t("Remove from this task"));
    remove.append(
      svg(
        doc,
        "svg",
        {
          width: "12",
          height: "12",
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "2.4",
          "stroke-linecap": "round",
        },
        [svg(doc, "path", { d: "M18 6L6 18M6 6l12 12" })],
      ),
    );
    remove.addEventListener("click", (event: Event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      const View = (doc.defaultView as any)?.CustomEvent;
      if (typeof View !== "function") return;
      li.dispatchEvent(
        new View(TASK_PROGRESS_REMOVE_PAPER_EVENT, {
          bubbles: true,
          detail: { itemId: refs.row.itemId },
        }),
      );
    });
    li.append(summary, remove, details);
    const refs: PaperRowRefs = {
      li,
      remove,
      summary,
      index,
      title,
      cite,
      tail,
      meta,
      source,
      details,
      row: model,
      list: owner,
    };
    summary.addEventListener("click", (event: Event) => {
      event.preventDefault?.();
      const key = expandKey(refs);
      const next = !expanded.has(key);
      if (next) expanded.add(key);
      else expanded.delete(key);
      summary.setAttribute("aria-expanded", next ? "true" : "false");
      details.hidden = !next;
      if (next) renderDetails(refs);
      else details.replaceChildren();
      remember();
    });
    if (expanded.has(expandKey(refs))) {
      summary.setAttribute("aria-expanded", "true");
      details.hidden = false;
    }
    patchRow(refs, model);
    return refs;
  };

  /** Build or patch a list's window of rows, in order. */
  const renderRows = (target: PaperList, rows: TaskProgressPaperRow[]) => {
    const window = rows.slice(0, limit);
    if (rows.length > window.length) rowsPastWindow = true;
    const nextByKey = new Map<string, PaperRowRefs>();
    const nextOrder: PaperRowRefs[] = [];
    let cursor = target.host.firstChild as HTMLElement | null;
    for (const model of window) {
      let refs = target.rowsByKey.get(model.key);
      if (refs) patchRow(refs, model);
      else refs = createRowRefs(model, target);
      if (refs.li !== cursor) target.host.insertBefore(refs.li, cursor);
      else cursor = cursor.nextSibling as HTMLElement | null;
      nextByKey.set(model.key, refs);
      nextOrder.push(refs);
      askMineru(refs);
    }
    for (const [key, refs] of target.rowsByKey) {
      if (!nextByKey.has(key)) refs.li.remove();
    }
    target.rowsByKey = nextByKey;
    target.ordered = nextOrder;
    return window.length;
  };

  /**
   * The current question's rows: as they always were while the drawer shows
   * one question; that question's alone once it shows a history.
   */
  const currentRows = (
    current: TaskProgressRecord | null,
    sections: TaskProgressSection[],
  ): TaskProgressPaperRow[] => {
    // Answered from earlier reading: every paper would show as unread.
    if (answeredWithoutReads(current, input.recordsReads)) return [];
    if (sections.length < 2) return listedTaskProgressPaperRows(current);
    return listedTaskProgressPaperRows(
      current,
      buildTaskProgressPaperRows(current, {
        turn: sections[0].question.turn,
      }),
      0,
    );
  };

  const renderList = (current: TaskProgressRecord | null) => {
    const sections = sectionsOf(current);
    rowsPastWindow = false;
    if (sections.length) {
      // Each question's block lists its own papers.
      clearList(mainList);
      more.hidden = true;
      setQuiet(quiet, false);
      renderDockedQuestions(sections);
      return;
    }
    const rows = currentRows(current, sections);
    const shown = renderRows(mainList, rows);
    const noReads = answeredWithoutReads(current, input.recordsReads);
    setQuiet(quiet, noReads);
    const truncated = current?.scope?.listing?.truncated
      ? current.scope.listing.totalItems - current.scope.listing.listedItems
      : 0;
    const hiddenRows = rows.length - shown;
    more.hidden = noReads || !truncated || hiddenRows > 0;
    if (!more.hidden) {
      more.textContent = format("and {count} more", { count: truncated });
    }
    renderDockedQuestions(sections);
  };

  /** A question's groups, when its run searched or cited outside sources. */
  const groupsFor = (
    section: TaskProgressSection,
  ): TaskOutsideGroups | null => {
    if (!input.recordsReads) return null;
    const groups = buildTaskOutsideGroups(record(), section.question.turn, {
      completed: section.state === "completed",
      passageLabel: formatTaskPaperPassageLabel,
    });
    return groups;
  };

  /**
   * The library rows under their group: without the papers listed under
   * "From earlier questions", numbered after those.
   */
  const groupedRows = (
    rows: TaskProgressPaperRow[],
    groups: TaskOutsideGroups | null,
  ): TaskProgressPaperRow[] => {
    if (!groups) return rows;
    const offset = 0;
    return rows
      .filter((row) => !groups.earlierLibraryKeys.has(row.key))
      .map((row, index) =>
        row.index === offset + index + 1
          ? row
          : { ...row, index: offset + index + 1 },
      );
  };

  const dispatchFrom = (from: HTMLElement, type: string, detail: unknown) => {
    const View = (doc.defaultView as any)?.CustomEvent;
    if (typeof View !== "function") return;
    (from.isConnected ? from : drawer).dispatchEvent(
      new View(type, { bubbles: true, detail }),
    );
  };

  /** Open a question's block, light its rows, open a single one, scroll there. */
  const reveal = (target: { turn: number; keys: readonly string[] }) => {
    const current = record();
    const sections = sectionsOf(current);
    const section = sections.find(
      (entry) => entry.question.turn === target.turn,
    );
    if (!section) return;
    highlight = { turn: target.turn, keys: new Set(target.keys) };
    const owner = sectionRefs.get(section.id);
    const scope = owner?.body?.list.scope || `${section.id}\u0000`;
    const groups = groupsFor(section);
    if (groups) {
      // Docked: open the cards holding the rows, and their folds.
      const hit = (row: TaskSourceRow) =>
        row.keys.some((key) => target.keys.includes(key));
      for (const kind of ["paper", "web"] as const) {
        const group = kind === "paper" ? groups.scholarly : groups.web;
        const rows = [...group.used, ...group.unused];
        if (!rows.some(hit)) continue;
        closedCards.delete(cardKey(scope, kind));
        const index = group.unused.findIndex(hit);
        if (index >= 0) openFolds.add(foldKey(scope, kind));
        if (index >= FOLD_FIRST_ROWS) showAllFolds.add(foldKey(scope, kind));
        const single = target.keys.length === 1 ? rows.find(hit) : undefined;
        if (single && taskSourceRowOpens(single))
          expanded.add(`${scope}src:${single.key}`);
      }
    } else if (target.keys.length === 1) {
      expanded.add(`${scope}src:${target.keys[0]}`);
    }
    // Paper chat: the chat's own paper is its "Cited" card when it shows.
    const ownKey = ownPaperCited(section)
      ? ownPaperAnswer(section)?.paper.key
      : undefined;
    if (ownKey && target.keys.includes(ownKey))
      closedCards.delete(cardKey(scope, "cited"));
    if (section.current) foldedCurrent.delete(section.id);
    else if (!section.current) unrolled.add(section.id);
    renderList(current);
    remember();
    const run = () => {
      const lit = drawer.querySelector(
        ".llm-task-source-highlighted",
      ) as HTMLElement | null;
      lit?.scrollIntoView?.({ block: "center" });
    };
    const win = doc.defaultView;
    if (typeof win?.requestAnimationFrame === "function")
      win.requestAnimationFrame(run);
    else run();
  };

  const revealPaper = (key: string): boolean => {
    const current = record();
    const sections = sectionsOf(current);
    const found = sections.find((entry) => entry.current);
    if (!found) return false;
    // The current question lists the drawer's own rows (as it is painted).
    const section = { ...found, rows: currentRows(current, sections) };
    const groups = groupsFor(section);
    const library = dockedLibrary(section, groups);
    const listed = library.settled ? library.used : library.unused;
    const folded = library.settled ? library.unused : [];
    const inFold = folded.findIndex((row) => row.key === key);
    const index =
      inFold >= 0 ? inFold : listed.findIndex((row) => row.key === key);
    if (index < 0) return false;
    foldedCurrent.delete(section.id);
    limit = Math.max(limit, index + 1);
    const find = () => {
      const parts = sectionRefs.get(section.id)?.body;
      return (
        parts?.list.rowsByKey.get(key) ||
        parts?.cards?.unused.rowsByKey.get(key) ||
        null
      );
    };
    const open = () => {
      const scope = sectionRefs.get(section.id)?.body?.list.scope;
      if (scope === undefined) return;
      closedCards.delete(cardKey(scope, "library"));
      if (inFold >= 0) {
        openFolds.add(foldKey(scope, "library"));
        if (inFold >= FOLD_FIRST_ROWS)
          showAllFolds.add(foldKey(scope, "library"));
      }
    };
    // The section's own block exists once painted; then its card and fold
    // open, and then the row is there to open.
    renderList(current);
    open();
    renderList(current);
    let refs = find();
    if (!refs) return false;
    expanded.add(expandKey(refs));
    renderList(current);
    refs = find() || refs;
    // A row built before it was asked for is still shut.
    refs.summary.setAttribute("aria-expanded", "true");
    refs.details.hidden = false;
    renderDetails(refs);
    remember();
    const li = refs.li;
    li.scrollIntoView?.({ block: "nearest" });
    // Lit once per ask: the class goes and comes back so the light restarts.
    li.classList.remove("llm-task-paper-revealed");
    void li.offsetWidth;
    li.classList.add("llm-task-paper-revealed");
    return true;
  };

  const sourceRowContext = (
    slot: { scope: string; host: HTMLElement },
    groups: TaskOutsideGroups,
    row: TaskSourceRow,
  ) => {
    const key = `${slot.scope}src:${row.key}`;
    const from = () => slot.host;
    return {
      doc,
      expanded: expanded.has(key),
      highlighted: Boolean(
        highlight?.turn === groups.turn &&
        row.keys.some((entry) => highlight!.keys.has(entry)),
      ),
      onToggle: () => {
        if (expanded.has(key)) expanded.delete(key);
        else expanded.add(key);
        renderList(record());
        remember();
      },
      onOpenPage: () => {
        if (!row.source) return;
        const phrases = row.quotes.flatMap((quote) =>
          quote.phrase ? [quote.phrase] : [],
        );
        const detail: TaskProgressOpenSourceDetail = {
          turn: row.fromTurn || groups.turn,
          runId: groups.runId,
          source: row.source,
          ...(phrases.length ? { phrases } : {}),
        };
        dispatchFrom(from(), TASK_PROGRESS_OPEN_SOURCE_EVENT, detail);
      },
      onShowInAnswer: (quote: TaskOutsideQuote) => {
        const detail: TaskProgressShowInAnswerDetail = {
          runId: groups.runId,
          key: row.key,
          ...(row.library ? { itemId: row.library.itemId } : {}),
          ...(quote.anchor >= 0 ? { anchor: quote.anchor } : {}),
          text: quote.text,
        };
        dispatchFrom(from(), TASK_PROGRESS_SHOW_IN_ANSWER_EVENT, detail);
      },
      onGoToQuestion: (turn: number) => reveal({ turn, keys: [row.key] }),
      onOpenLibraryRead: (read: TaskPaperReadEvent) => {
        if (!row.library) return;
        const snippet = read.snippet ? cleanTaskPaperSnippet(read.snippet) : "";
        dispatchTaskPaperPassage(
          from(),
          {
            itemId: row.library.itemId,
            libraryID: row.library.libraryID,
            entry: { contextItemIds: row.library.contextItemIds },
          },
          {
            rawSnippet: read.snippet || "",
            cleanedSnippet: snippet,
            label: read.label || "",
            ...(read.pageIndex !== undefined
              ? { pageIndex: read.pageIndex }
              : {}),
            granularity: read.granularity,
          },
        );
      },
      onCopyLink: (url: string) => {
        void copyTextToClipboard(from(), url);
      },
      onOpenInBrowser: (url: string) => {
        launchInDefaultBrowser(url);
      },
      ...(row.library
        ? libraryRowCited(row, row.library, key, groups, from)
        : {}),
    };
  };

  /** A reused library row's "Cited" list: as a library row's own. */
  const libraryRowCited = (
    row: TaskSourceRow,
    library: NonNullable<TaskSourceRow["library"]>,
    key: string,
    groups: TaskOutsideGroups,
    from: () => HTMLElement,
  ) => {
    const foldKey = `${key}\u0000cited`;
    const handlers = citedHandlers(
      {
        key: row.key,
        itemId: library.itemId,
        libraryID: library.libraryID,
        title: row.title,
        entry: { contextItemIds: library.contextItemIds },
      },
      groups.runId,
      from,
      {
        open: expanded.has(foldKey),
        toggle: () => {
          toggleCitedFold(foldKey);
          renderList(record());
        },
      },
    );
    return {
      onOpenCitedPassage: handlers.onOpenPassage,
      onShowPassage: handlers.onShowPassage,
      citedFoldOpen: handlers.foldOpen,
      onToggleCitedFold: handlers.onToggleFold,
    };
  };

  /** The one line a question answered from earlier reading shows instead of its papers. */
  const setQuiet = (node: HTMLElement | null, shown: boolean) => {
    if (!node) return;
    const text = shown
      ? t("Answered from earlier reading. No papers were opened again.")
      : "";
    if (node.textContent !== text) node.textContent = text;
    if (node.hidden !== !shown) node.hidden = !shown;
  };

  /** Whether a question was answered from what earlier questions read. */
  const isAnsweredFromEarlier = (section: TaskProgressSection) =>
    section.current
      ? answeredWithoutReads(record(), input.recordsReads)
      : input.recordsReads &&
        section.question.turn > 1 &&
        section.state === "completed" &&
        !section.rows.length &&
        !countTaskOutside(record(), section.question.turn).total;

  /**
   * Docked, every question is the same block: its status ring, its words (up
   * to two lines), a chevron, and one line under the words naming it, how it
   * stands and its counts.
   */
  const createDockedQuestionHead = (): QuestionHeadRefs => {
    const node = el(
      doc,
      "button",
      "llm-task-progress-question llm-task-progress-dock-question",
    );
    const label = el(doc, "span", "llm-task-progress-dock-question-words");
    const meta = el(doc, "span", "llm-task-progress-dock-question-meta");
    const name = el(doc, "span", "llm-task-progress-question-name");
    const pill = el(doc, "span", "llm-task-progress-dock-question-status");
    const counts = el(doc, "span", "llm-task-progress-question-counts");
    meta.append(name, pill, counts);
    const chevron = el(doc, "span", "llm-task-paper-chevron");
    chevron.setAttribute("aria-hidden", "true");
    chevron.append(
      svg(
        doc,
        "svg",
        {
          width: "14",
          height: "14",
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "2.2",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        },
        [svg(doc, "path", { d: "M6 9l6 6 6-6" })],
      ),
    );
    // Gecko lays a button's children out in an anonymous block, so the grid
    // that keeps the ring on the words' first line lives on an inner span.
    const grid = el(doc, "span", "llm-task-progress-dock-question-grid");
    grid.append(createStatusRing(doc), label, chevron, meta);
    node.append(grid);
    return { head: node, label, name, words: label, pill, counts };
  };

  /** Docked: the words in full (two lines at most), the name under them. */
  const patchDockedQuestionHead = (
    refs: QuestionHeadRefs,
    section: TaskProgressSection,
  ) => {
    const question = section.question;
    const name =
      question.turn > 0
        ? format("Question {number}", { number: question.turn })
        : "";
    const words =
      `${question.text ?? ""}`.replace(/\s+/g, " ").trim() ||
      question.title ||
      name;
    if (refs.words.textContent !== words) refs.words.textContent = words;
    const nameText = words === name ? "" : name || question.title || "";
    if (refs.name.textContent !== nameText) refs.name.textContent = nameText;
    const pillText = taskRunStatePill(section.state);
    if (refs.pill.textContent !== pillText) refs.pill.textContent = pillText;
    if (refs.pill.dataset.tone !== section.state)
      refs.pill.dataset.tone = section.state;
    if (refs.head.dataset.state !== section.state)
      refs.head.dataset.state = section.state;
    // What the question opened and what its answer used.
    const countsText =
      dockedCounts(section) ||
      (isAnsweredFromEarlier(section) ? t("No new reads") : "");
    if (refs.counts && refs.counts.textContent !== countsText)
      refs.counts.textContent = countsText;
    const ariaLabel = [words, nameText, pillText, countsText]
      .filter(Boolean)
      .join(", ");
    if (refs.head.getAttribute("aria-label") !== ariaLabel)
      refs.head.setAttribute("aria-label", ariaLabel);
  };

  /** Whether a question's steps and papers show under its header. */
  const isUnrolled = (refs: SectionRefs) =>
    refs.current ? !foldedCurrent.has(refs.id) : unrolled.has(refs.id);

  const createSectionRefs = (section: TaskProgressSection): SectionRefs => {
    const root = el(doc, "section", "llm-task-progress-question-section");
    root.dataset.sectionId = section.id;
    const head = createDockedQuestionHead() as QuestionHeadRefs & {
      head: HTMLButtonElement;
    };
    head.head.type = "button";
    head.head.setAttribute("aria-expanded", "false");
    root.append(head.head);
    const refs: SectionRefs = {
      ...head,
      id: section.id,
      root,
      current: section.current,
      body: null,
    };
    head.head.addEventListener("click", (event: Event) => {
      event.preventDefault?.();
      const folds = refs.current ? foldedCurrent : unrolled;
      if (folds.has(refs.id)) folds.delete(refs.id);
      else folds.add(refs.id);
      renderList(record());
      remember();
    });
    return refs;
  };

  /** Where a question's answer names a library paper, remembered per answer. */
  const namedQuote = (
    turn: number,
    row: TaskProgressPaperRow,
    answer: string,
  ): string | null => {
    const key = `${turn}\u0000${row.key}`;
    const known = namedCache.get(key);
    if (known && known.answer === answer) return known.quote;
    const quote = findNamedInAnswer(answer, row);
    namedCache.set(key, { answer, quote });
    return quote;
  };

  /**
   * A docked question's library papers: those the answer cites, then those
   * it names, then the rest.
   */
  const dockedLibrary = (
    section: TaskProgressSection,
    groups: TaskOutsideGroups | null,
  ): DockedLibrary => {
    // Paper chat: the chat's own paper has its own card, not a library row,
    // for a question whose answer cites or names it.
    const ownPaper = ownPaperCited(section) ? ownPaperItemId() : 0;
    const rows = groupedRows(section.rows, groups).filter(
      (row) => !ownPaper || row.itemId !== ownPaper,
    );
    const answer = groups?.answer || "";
    const reused = (groups?.earlierLibrary || []).filter(
      (row) => !ownPaper || row.library?.itemId !== ownPaper,
    );
    // Until the answer is in, nothing is "used" yet: every row shows.
    const live =
      section.state === "working" ||
      section.state === "answering" ||
      section.state === "waiting";
    if (live && !answer.trim())
      return { settled: false, used: [], unused: rows, reused };
    const cited: TaskProgressPaperRow[] = [];
    const named: TaskProgressPaperRow[] = [];
    const unused: TaskProgressPaperRow[] = [];
    for (const row of rows) {
      if (row.state === "cited") {
        cited.push(row);
        continue;
      }
      const quote = answer
        ? namedQuote(section.question.turn, row, answer)
        : null;
      if (quote)
        named.push({
          ...row,
          named: quote,
          namedTurn: section.question.turn,
        });
      else unused.push(row);
    }
    return { settled: true, used: [...cited, ...named], unused, reused };
  };

  /** A docked question's groups, the ones the answer used most first. */
  const dockedStats = (
    library: DockedLibrary,
    groups: TaskOutsideGroups | null,
  ): DockedGroupStat[] => {
    const stats: DockedGroupStat[] = [
      {
        key: "library",
        used: library.used.length + library.reused.length,
        total:
          library.used.length + library.reused.length + library.unused.length,
      },
    ];
    if (groups) {
      for (const [key, group] of [
        ["paper", groups.scholarly],
        ["web", groups.web],
      ] as const) {
        stats.push({
          key,
          used: group.used.length,
          total: group.used.length + group.unused.length,
        });
      }
    }
    // Most used first; then most found; groups with nothing go last.
    return stats.sort(
      (a, b) =>
        Number(b.total > 0) - Number(a.total > 0) ||
        b.used - a.used ||
        b.total - a.total,
    );
  };

  /**
   * "12 read · 3 cited": what a docked question opened and used; in a paper
   * chat, "4 cited": the passages its answer cites.
   */
  const dockedCounts = (section: TaskProgressSection): string => {
    if (ownPaperItemId())
      return formatTaskPaperChatCounts(record(), section.question);
    const groups = groupsFor(section);
    const library = dockedLibrary(section, groups);
    const opened = (state: string) => state !== "listed" && state !== "matched";
    let read =
      library.used.filter((row) => opened(row.state)).length +
      library.unused.filter((row) => opened(row.state)).length +
      library.reused.length;
    let cited = library.used.length + library.reused.length;
    if (groups) {
      for (const group of [groups.scholarly, groups.web]) {
        read += [...group.used, ...group.unused].filter(
          (row) => row.state !== "found",
        ).length;
        cited += group.used.length;
      }
    }
    if (!read && !cited) return "";
    return format("{read} read · {cited} cited", { read, cited });
  };

  /** Paper chat: the chat's own paper; 0 elsewhere. */
  const ownPaperItemId = (): number =>
    input.visibility.conversationKind === "paper" && input.recordsReads
      ? input.basePaperItemId || 0
      : 0;

  /**
   * Paper chat: the chat's own paper's part of a question's answer, the
   * "Cited" card's list: the passages the answer cites, the sentences that
   * name it, and its reads the answer did not cite. Null elsewhere.
   */
  const ownPaperAnswer = (section: TaskProgressSection) => {
    const itemId = ownPaperItemId();
    const current = record();
    const turn = section.question.turn;
    if (!itemId || !current || !(turn > 0)) return null;
    const row = section.rows.find((entry) => entry.itemId === itemId);
    const entry =
      row?.entry ||
      current.ledger.order
        .map((key) => current.ledger.papers[key])
        .find((paper) => paper?.itemId === itemId);
    const libraryID =
      row?.libraryID ?? entry?.libraryID ?? current.scope?.libraryID ?? 0;
    const paper = {
      key: row?.key || entry?.key || `${libraryID}:${itemId}`,
      itemId,
      libraryID,
      title: row?.title || entry?.title || "",
      creator: row?.creator || entry?.creator || "",
      year: row?.year || entry?.year || "",
      contextItemIds: entry?.contextItemIds || [],
      ...(entry ? { entry } : {}),
    };
    const own = entry?.turns[turn];
    const answer = paperAnswerModel(paper, turn, own);
    // Cited or named, but read only in an earlier question: that question's
    // reads, as a library paper reused from it lists them.
    // The ledger's entry, every question's turns (a row's has its own).
    const ledgerEntry = current.ledger.papers[paper.key] || entry;
    const earlier =
      ledgerEntry && (answer.cited.length || answer.named.length)
        ? earlierTaskPaperReads(ledgerEntry, turn)
        : null;
    if (!earlier) return { paper, answer };
    return {
      paper,
      answer: paperAnswerModel(paper, turn, own, earlier.reads),
      fromTurn: earlier.from,
    };
  };

  /**
   * Paper chat: whether a question's answer cites or names the chat's own
   * paper. Only then does it leave the list for its "Cited" card; else it
   * is a row like any other paper.
   */
  const hasOwnCitedCard = (answer: TaskCitedModel): boolean =>
    Boolean(answer.cited.length || answer.named.length);
  const ownPaperCited = (section: TaskProgressSection): boolean => {
    const own = ownPaperAnswer(section);
    return Boolean(own && hasOwnCitedCard(own.answer));
  };

  /** Paper chat: build or patch a question's "Cited" card. */
  /** Every paper map built, so the view's end disposes them. */
  const paperMaps = new Set<TaskPaperMapHandle>();
  const disposePaperMap = (cards: DockedCards | null | undefined) => {
    if (!cards?.map) return;
    paperMaps.delete(cards.map);
    cards.map.dispose();
    cards.map = null;
  };

  /**
   * The "Papers" card of the current question: the paper map. It stays at
   * the top of the list while the rows scroll, as long as it takes less than
   * half of the list's height, so the map is in view next to the row it
   * opened.
   */
  const paintPapersCard = (
    cards: DockedCards,
    scope: string,
    section: TaskProgressSection,
  ) => {
    const current = record();
    const open = !closedCards.has(cardKey(scope, "papers"));
    const facts =
      section.current && cards.map ? cards.map.paint(current, { open }) : null;
    cards.papers.root.hidden = !facts;
    let pinned = false;
    if (facts) {
      patchTaskCard(cards.papers, {
        title: t("Papers"),
        counts:
          facts.live || current?.runState !== "idle"
            ? format("{read} of {total} read", {
                read: facts.read,
                total: facts.total,
              })
            : format("{count} in scope", { count: facts.total }),
        open,
        empty: false,
      });
      const height = cards.papers.root.offsetHeight;
      pinned = open && height > 0 && height <= body.clientHeight * 0.5;
      // A row asked into view stops under the pinned card, not behind it.
      const padding = pinned ? `${height + 8}px` : "";
      if (body.style.scrollPaddingTop !== padding)
        body.style.scrollPaddingTop = padding;
    }
    cards.papers.root.classList.toggle("llm-task-map-card-pinned", pinned);
  };

  const paintOwnPaperCard = (
    cards: DockedCards,
    scope: string,
    section: TaskProgressSection,
  ) => {
    const own = ownPaperAnswer(section);
    const shown = Boolean(own && hasOwnCitedCard(own.answer));
    if (cards.cited.root.hidden !== !shown) cards.cited.root.hidden = !shown;
    if (!own || !shown) return;
    const count = own.answer.cited.length;
    patchTaskCard(cards.cited, {
      title: t("Cited"),
      counts: count ? String(count) : "",
      open: !closedCards.has(cardKey(scope, "cited")),
      empty: false,
    });
    if (cards.cited.body.hidden) return;
    const foldKey = `${scope}cited\u0000fold`;
    const runId = section.question.runId;
    // The fold opens and closes in place: its state is read when the list
    // is built, not a reason to build it again.
    const signature = JSON.stringify([
      own.paper.key,
      own.answer,
      own.fromTurn,
      runId,
    ]);
    if (signature === cards.citedSignature) return;
    cards.citedSignature = signature;
    const list = el(doc, "div", "llm-task-paper-details llm-task-cited-list");
    const from = own.fromTurn;
    const paperKey = own.paper.key;
    if (from)
      list.append(
        createTaskReadEarlierBlock(doc, from, () =>
          reveal({ turn: from, keys: [paperKey] }),
        ),
      );
    list.append(
      ...createTaskCitedBlocks(
        doc,
        own.answer,
        citedHandlers(own.paper, runId, () => list, {
          open: expanded.has(foldKey),
          toggle: () => toggleCitedFold(foldKey),
        }),
        // The card's own header already reads "Cited".
        { heading: false },
      ),
    );
    cards.cited.body.replaceChildren(list);
  };

  const cardKey = (scope: string, key: string) => `${scope}card:${key}`;
  const foldKey = (scope: string, key: string) => `${scope}fold:${key}`;

  const createDockedCards = (scope: string, root: HTMLElement) => {
    const card = (key: string) => {
      const refs = createTaskCard(doc, key);
      refs.head.addEventListener("click", (event: Event) => {
        event.preventDefault?.();
        const id = cardKey(scope, key);
        if (closedCards.has(id)) closedCards.delete(id);
        else closedCards.add(id);
        renderList(record());
        remember();
      });
      return refs;
    };
    const steps = card("steps");
    const papers = card("papers");
    papers.root.classList.add("llm-task-map-card");
    papers.root.hidden = true;
    const map =
      deps.createPaperMap?.({
        doc,
        deps,
        onPick: (key) => {
          revealPaper(key);
        },
        onChange: () => renderList(record()),
        clip: () => body,
      }) || null;
    if (map) {
      papers.root.insertBefore(map.findButton, papers.body);
      papers.body.append(map.root);
      paperMaps.add(map);
    }
    const cited = card("cited");
    cited.root.classList.add("llm-task-cited-card");
    cited.root.hidden = true;
    const library = card("library");
    const reused = el(doc, "ol", "llm-task-progress-list llm-task-group-list");
    reused.setAttribute("role", "list");
    const fold = el(doc, "div", "llm-task-fold-slot");
    const unusedHost = el(
      doc,
      "ol",
      "llm-task-progress-list llm-task-fold-rows",
    );
    unusedHost.setAttribute("role", "list");
    const more = el(doc, "div", "llm-task-fold-slot");
    const offer = el(doc, "div", "llm-task-offer-slot");
    const cards: DockedCards = {
      steps,
      todo: createTaskTodoList(doc, t("To-do list")),
      papers,
      map,
      cited,
      citedSignature: "",
      library,
      reused,
      reusedSignature: "",
      fold,
      unused: {
        host: unusedHost,
        rowsByKey: new Map(),
        ordered: [],
        scope,
      },
      more,
      paper: { ...card("paper"), signature: "" },
      web: { ...card("web"), signature: "" },
      offer,
      offerSignature: "",
    };
    root.append(
      steps.root,
      papers.root,
      cited.root,
      library.root,
      cards.paper.root,
      cards.web.root,
      offer,
    );
    return cards;
  };

  /** Build or patch a docked question's cards. */
  const paintDockedCards = (
    parts: NonNullable<SectionRefs["body"]>,
    section: TaskProgressSection,
  ) => {
    const cards = parts.cards!;
    const scope = parts.list.scope;
    // Steps first. The current question's are its to-do list.
    const checklist = section.checklist;
    cards.steps.root.hidden = !checklist;
    if (checklist) {
      const stepsOpen = !closedCards.has(cardKey(scope, "steps"));
      if (section.current) {
        const total =
          checklist.total > 0 ? checklist.total : checklist.steps.length;
        const done =
          checklist.total > 0
            ? checklist.done
            : checklist.steps.filter((step) => step.status === "completed")
                .length;
        patchTaskCard(cards.steps, {
          title: t("To-do"),
          counts: format("{done} of {total} done", { done, total }),
          open: stepsOpen,
          empty: false,
        });
        if (!cards.steps.body.hidden) {
          if (cards.todo.parentElement !== cards.steps.body)
            cards.steps.body.replaceChildren(cards.todo);
          renderTaskTodoSteps(
            doc,
            cards.todo,
            checklistTodoSteps(checklist, { resolvePaperLabel }),
          );
        }
      } else {
        patchTaskCard(cards.steps, {
          title: t("Steps"),
          counts:
            checklist.total > 0
              ? format("{done}/{total} steps", {
                  done: checklist.done,
                  total: checklist.total,
                })
              : "",
          open: stepsOpen,
          empty: false,
        });
        if (!cards.steps.body.hidden) {
          if (parts.steps.parentElement !== cards.steps.body)
            cards.steps.body.replaceChildren(parts.steps);
          parts.steps.hidden = false;
          renderChecklistSteps(doc, parts.steps, checklist, {
            resolvePaperLabel,
            inStepsCard: true,
          });
        }
      }
    }
    // Then the current question's paper map: the index of the rows below.
    paintPapersCard(cards, scope, section);
    paintOwnPaperCard(cards, scope, section);
    const groups = groupsFor(section);
    const library = dockedLibrary(section, groups);
    const fromEarlier = isAnsweredFromEarlier(section);
    setQuiet(parts.quiet, fromEarlier && !library.reused.length);
    // The library's card. In a paper chat, not when its only row was the
    // chat's own paper, moved to its "Cited" card.
    const libraryStat = dockedStats(library, null)[0];
    const librarySearched = Boolean(groups?.librarySearched);
    const ownMovedOnly =
      ownPaperCited(section) &&
      section.rows.some((row) => row.itemId === ownPaperItemId());
    cards.library.root.hidden =
      !libraryStat.total &&
      (ownMovedOnly || !(groups?.searchedAny && !fromEarlier));
    const libraryOpen = !closedCards.has(cardKey(scope, "library"));
    patchTaskCard(cards.library, {
      title: t("In your library"),
      counts:
        !library.settled && libraryStat.total
          ? format("{count} so far", { count: libraryStat.total })
          : libraryStat.total
            ? formatTaskGroupCounts(
                libraryStat.used,
                libraryStat.total - libraryStat.used,
              )
            : librarySearched
              ? t("Searched. Nothing relevant.")
              : t("Not searched."),
      open: libraryOpen,
      empty: !libraryStat.total,
    });
    if (!cards.library.body.hidden) {
      const reusedSignature = groups
        ? JSON.stringify([
            library.reused,
            [...expanded].filter((key) => key.startsWith(`${scope}src:`)),
          ])
        : "";
      if (reusedSignature !== cards.reused.dataset.signature) {
        cards.reused.dataset.signature = reusedSignature;
        cards.reused.replaceChildren(
          ...library.reused.map((row) =>
            createTaskSourceRow(
              row,
              sourceRowContext(
                { scope, host: cards.library.body },
                groups!,
                row,
              ),
            ),
          ),
        );
      }
      const body = cards.library.body;
      const order = [
        cards.reused,
        parts.list.host,
        cards.fold,
        cards.unused.host,
        cards.more,
      ];
      if (order.some((node, index) => body.children[index] !== node))
        body.replaceChildren(...order);
      cards.reused.hidden = !library.reused.length;
      const listed = library.settled ? library.used : library.unused;
      renderRows(parts.list, listed);
      parts.list.host.hidden = !listed.length;
      paintUnused(
        scope,
        "library",
        library.used.length + library.reused.length,
        library.settled ? library.unused.length : 0,
        cards.fold,
        cards.more,
        (shown) => {
          renderRows(cards.unused, shown);
          cards.unused.host.hidden = !shown.length;
        },
        library.settled ? library.unused : [],
      );
    }
    // The scholarly search's and the web's cards.
    for (const kind of ["paper", "web"] as const) {
      paintOutsideCard(cards[kind], kind, scope, groups, library.settled);
    }
    // Most used first.
    const order = dockedStats(library, groups).map((stat) =>
      stat.key === "library" ? cards.library.root : cards[stat.key].root,
    );
    const wanted = [
      cards.steps.root,
      cards.papers.root,
      cards.cited.root,
      ...order,
      cards.offer,
    ];
    let cursor = cards.steps.root as HTMLElement | null;
    for (const node of wanted) {
      if (node !== cursor) parts.root.insertBefore(node, cursor);
      else cursor = cursor.nextSibling as HTMLElement | null;
    }
    // Only the library was searched: offer the other two.
    const offerSignature = groups?.offer ? "offer" : "";
    if (offerSignature !== cards.offerSignature) {
      cards.offerSignature = offerSignature;
      cards.offer.replaceChildren(
        ...(groups?.offer
          ? [
              createTaskOffer(doc, (what) => {
                const detail: TaskProgressOfferDetail = { what };
                dispatchFrom(cards.offer, TASK_PROGRESS_OFFER_EVENT, detail);
              }),
            ]
          : []),
      );
    }
    cards.offer.hidden = !offerSignature;
  };

  /**
   * The rows the answer did not use: one line that unfolds them, the first
   * few at a time.
   */
  const paintUnused = <Row>(
    scope: string,
    key: string,
    used: number,
    count: number,
    foldSlot: HTMLElement,
    moreSlot: HTMLElement,
    show: (rows: Row[]) => void,
    rows: Row[],
  ) => {
    const id = foldKey(scope, key);
    const open = openFolds.has(id);
    const shown = !open
      ? []
      : showAllFolds.has(id)
        ? rows
        : rows.slice(0, FOLD_FIRST_ROWS);
    const foldSignature = count ? `${open}:${used}:${count}` : "";
    if (foldSlot.dataset.signature !== foldSignature) {
      foldSlot.dataset.signature = foldSignature;
      // The line is rebuilt open or closed: keep the keyboard on it.
      const focused =
        !!doc.activeElement && foldSlot.contains(doc.activeElement);
      foldSlot.replaceChildren(
        ...(count
          ? [
              createTaskUnusedFold(doc, { used, unused: count, open }, () => {
                if (openFolds.has(id)) openFolds.delete(id);
                else openFolds.add(id);
                renderList(record());
                remember();
              }),
            ]
          : []),
      );
      if (focused) (foldSlot.firstChild as HTMLElement | null)?.focus?.();
    }
    foldSlot.hidden = !count;
    show(shown);
    const moreSignature =
      open && shown.length < rows.length ? String(rows.length) : "";
    if (moreSlot.dataset.signature !== moreSignature) {
      moreSlot.dataset.signature = moreSignature;
      moreSlot.replaceChildren(
        ...(moreSignature
          ? [
              createTaskShowAll(doc, rows.length, () => {
                showAllFolds.add(id);
                renderList(record());
                remember();
              }),
            ]
          : []),
      );
    }
    moreSlot.hidden = !moreSignature;
  };

  /** A scholarly or web card: rebuilt when what it shows changes. */
  const paintOutsideCard = (
    card: OutsideCard,
    kind: "paper" | "web",
    scope: string,
    groups: TaskOutsideGroups | null,
    settled: boolean,
  ) => {
    const group = groups
      ? kind === "paper"
        ? groups.scholarly
        : groups.web
      : null;
    const total = group ? group.used.length + group.unused.length : 0;
    const searched = Boolean(groups?.searched.includes(kind));
    card.root.hidden = !group || (!total && !groups!.searchedAny);
    if (card.root.hidden || !group || !groups) return;
    const open = !closedCards.has(cardKey(scope, kind));
    patchTaskCard(card, {
      title: kind === "paper" ? t("Scholarly search") : t("Web"),
      counts:
        !settled && total
          ? format("{count} so far", { count: total })
          : total
            ? formatTaskGroupCounts(group.used.length, group.unused.length)
            : searched
              ? t("Searched. Nothing relevant.")
              : t("Not searched."),
      open,
      empty: !total,
    });
    if (card.body.hidden) return;
    const fold = foldKey(scope, kind);
    const signature = JSON.stringify([
      group,
      settled,
      groups.why[kind] || "",
      openFolds.has(fold),
      showAllFolds.has(fold),
      [...expanded].filter((key) => key.startsWith(`${scope}src:`)),
      highlight?.turn === groups.turn ? [...highlight.keys] : null,
    ]);
    if (signature === card.signature) return;
    card.signature = signature;
    const list = (rows: TaskSourceRow[], className = "") => {
      const ol = el(
        doc,
        "ol",
        `llm-task-progress-list llm-task-group-list ${className}`.trim(),
      );
      ol.setAttribute("role", "list");
      for (const row of rows)
        ol.append(
          createTaskSourceRow(
            row,
            sourceRowContext({ scope, host: card.body }, groups, row),
          ),
        );
      return ol;
    };
    const children: HTMLElement[] = [];
    const why = groups.why[kind];
    if (why) children.push(createTaskWhyOutside(doc, why));
    if (!settled) {
      // Until the answer is in, every row shows.
      const rows = [...group.used, ...group.unused];
      if (rows.length) children.push(list(rows));
      card.body.replaceChildren(...children);
      return;
    }
    if (group.used.length) children.push(list(group.used));
    const foldSlot = el(doc, "div", "llm-task-fold-slot");
    const moreSlot = el(doc, "div", "llm-task-fold-slot");
    const unusedSlot = el(doc, "div", "llm-task-fold-slot");
    paintUnused(
      scope,
      kind,
      group.used.length,
      group.unused.length,
      foldSlot,
      moreSlot,
      (shown) =>
        unusedSlot.replaceChildren(
          ...(shown.length ? [list(shown, "llm-task-fold-rows")] : []),
        ),
      group.unused,
    );
    children.push(foldSlot, unusedSlot, moreSlot);
    card.body.replaceChildren(...children);
  };

  /** An earlier question's header, and its steps and papers while unrolled. */
  const patchSection = (refs: SectionRefs, section: TaskProgressSection) => {
    refs.current = section.current;
    patchDockedQuestionHead(refs, section);
    const shown = isUnrolled(refs);
    const expandedText = shown ? "true" : "false";
    if (refs.head.getAttribute("aria-expanded") !== expandedText)
      refs.head.setAttribute("aria-expanded", expandedText);
    if (!shown) {
      disposePaperMap(refs.body?.cards);
      refs.body?.root.remove();
      refs.body = null;
      return;
    }
    if (!refs.body) {
      const root = el(doc, "div", "llm-task-progress-question-body");
      const sectionSteps = el(doc, "section", "llm-task-progress-steps");
      sectionSteps.setAttribute("aria-label", t("Steps"));
      const title = el(doc, "div", "llm-task-progress-papers-title");
      const host = el(doc, "ol", "llm-task-progress-list");
      host.setAttribute("role", "list");
      const quietLine = el(doc, "div", "llm-task-progress-quiet");
      quietLine.hidden = true;
      root.append(quietLine);
      refs.root.append(root);
      refs.body = {
        root,
        steps: sectionSteps,
        papersTitle: title,
        quiet: quietLine,
        list: {
          host,
          rowsByKey: new Map(),
          ordered: [],
          scope: `${refs.id}\u0000`,
        },
        cards: null,
      };
      // The cards hold the steps and every list; the quiet line leads.
      refs.body.cards = createDockedCards(`${refs.id}\u0000`, root);
      root.classList.add("llm-task-cards");
    }
    paintDockedCards(refs.body, section);
  };

  /**
   * Docked, the drawer lists every question, newest first, each as the same
   * block (`createDockedQuestionHead`); the current one is unrolled unless
   * folded, an earlier one folded unless unrolled. The current question's
   * papers are the drawer's own rows.
   */
  const renderDockedQuestions = (sections: TaskProgressSection[]) => {
    if (!sections.length) {
      if (historyHost) clearHistory();
      return;
    }
    const current = record();
    if (!historyHost) {
      historyHost = el(
        doc,
        "div",
        "llm-task-progress-history llm-task-progress-dock-questions",
      );
    }
    if (historyHost.parentElement !== body) body.append(historyHost);
    const ids = new Set(sections.map((section) => section.id));
    for (const [id, refs] of sectionRefs) {
      if (ids.has(id)) continue;
      disposePaperMap(refs.body?.cards);
      refs.root.remove();
      sectionRefs.delete(id);
    }
    let cursor = historyHost.firstChild as HTMLElement | null;
    for (const section of sections) {
      const shown = section.current
        ? { ...section, rows: currentRows(current, sections) }
        : section;
      let refs = sectionRefs.get(section.id);
      if (!refs) {
        refs = createSectionRefs(shown);
        sectionRefs.set(section.id, refs);
      }
      patchSection(refs, shown);
      if (refs.root !== cursor) historyHost.insertBefore(refs.root, cursor);
      else cursor = cursor.nextSibling as HTMLElement | null;
    }
  };

  const renderHead = (current: TaskProgressRecord | null) => {
    // The row already carries the counts; the drawer lists what was read and
    // cited per paper. The head only says the list is still being prepared.
    const preparing =
      !current?.scope?.listing && !countTaskProgress(current).total;
    const text = preparing ? t("Preparing the scope…") : "";
    if (head.textContent !== text) head.textContent = text;
    if (head.hidden !== !preparing) head.hidden = !preparing;
    if (note.hidden !== input.recordsReads) note.hidden = input.recordsReads;
    // With a history, the Steps block is the current question's own; docked,
    // each question's block holds its own steps.
    const sections = sectionsOf(current);
    const checklist = sections.length
      ? null
      : shownChecklist(current?.checklist);
    if (steps.hidden !== !checklist) steps.hidden = !checklist;
    if (checklist)
      renderChecklistSteps(doc, steps, checklist, { resolvePaperLabel });
    else if (steps.firstChild) steps.replaceChildren();
  };

  const paint = () => {
    paintTimer = null;
    if (disposed) return;
    lastPaint = deps.now();
    const current = record();
    adoptRecord(current);
    paintedVersion = current?.version ?? -1;
    const wasVisible = visible;
    visible = computeVisible();
    // Only a change is written: a source's page hides the list meanwhile.
    if (card && wasVisible !== visible) card.hidden = !visible;
    // Unchanged values are not written: a same-value write is still a DOM
    // mutation, and a streaming answer must cause none here.
    const state = displayedTaskRunState(current);
    if (row.dataset.state !== state) row.dataset.state = state;
    const countText = formatTaskProgressCount(current, input.recordsReads);
    const pillText = taskRunStatePill(state);
    const ariaLabel = [t("Task progress"), pillText, countText]
      .filter(Boolean)
      .join(", ");
    if (row.getAttribute("aria-label") !== ariaLabel)
      row.setAttribute("aria-label", ariaLabel);
    if (!visible) return;
    renderHead(current);
    renderList(current);
    // Once the tab is laid out: in the background it has no place yet.
    restoreListPlace();
  };

  const schedule = () => {
    if (disposed || paintTimer !== null) return;
    const delay = Math.max(
      0,
      lastPaint + TASK_PROGRESS_REPAINT_MS - deps.now(),
    );
    try {
      paintTimer = deps.setTimeout(paint, delay);
    } catch {
      // The panel's window is gone (a closed standalone window): this view
      // can never paint again, so it stops listening.
      paintTimer = null;
      disposed = true;
      unsubscribe();
    }
  };

  const flush = () => {
    if (paintTimer !== null) {
      deps.clearTimeout(paintTimer);
      paintTimer = null;
    }
    paint();
  };

  /** The reader used the list: its place is theirs, not the remembered one. */
  const onReaderInput = () => {
    restorePending = false;
  };
  const onScroll = () => {
    if (!visible) return;
    growWindow();
    remember();
  };
  const growWindow = () => {
    if (!rowsPastWindow) return;
    const remaining =
      Number(body.scrollHeight || 0) -
      Number(body.scrollTop || 0) -
      Number(body.clientHeight || 0);
    if (remaining > 240) return;
    limit += TASK_PROGRESS_WINDOW;
    renderList(record());
  };
  const unsubscribe = subscribeTaskProgress((key) => {
    if (key !== input.conversationKey) return;
    const current = record();
    adoptRecord(current);
    if (current && current.version === paintedVersion) return;
    schedule();
  });
  body.addEventListener("scroll", onScroll);
  for (const type of ["mousedown", "wheel", "keydown"])
    body.addEventListener(type, onReaderInput);

  return {
    setInput(next) {
      if (disposed) return;
      const switched = next.conversationKey !== input.conversationKey;
      input = next;
      if (switched) {
        clearList(mainList);
        clearHistory();
        highlight = null;
        mineruKnown.clear();
        mineruAsked.clear();
        // The conversation shown now comes back as its list was left.
        const memo = next.conversationKey
          ? getTaskProgressViewMemo(next.conversationKey)
          : null;
        adoptMemo(memo);
        namedCache.clear();
        startRestore();
        seenEpoch = record()?.epoch ?? 0;
      }
      flush();
    },
    resume() {
      if (disposed || !input.conversationKey) return;
      const memo = getTaskProgressViewMemo(input.conversationKey);
      if (!memo) return;
      adoptMemo(memo);
      startRestore();
      flush();
    },
    reveal,
    revealPaper,
    flush,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const map of Array.from(paperMaps)) map.dispose();
      paperMaps.clear();
      unsubscribe();
      // A closed standalone window's clearTimeout throws, as its setTimeout
      // does (`schedule`); its timers died with it. Each clear is guarded so
      // the rest of the teardown, and the panel's own, still runs.
      const clearing = (clear: () => void) => {
        try {
          clear();
        } catch {
          // The window is gone, and its timers with it.
        }
      };
      if (paintTimer !== null) clearing(() => deps.clearTimeout(paintTimer));
      body.removeEventListener("scroll", onScroll);
      for (const type of ["mousedown", "wheel", "keydown"])
        body.removeEventListener(type, onReaderInput);
    },
  };
}
