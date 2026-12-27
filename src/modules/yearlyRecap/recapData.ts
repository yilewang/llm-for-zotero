/**
 * The numbers behind the yearly recap, read from this computer only.
 *
 * Questions, models and tokens come from the usage ledger, which every
 * runtime writes; the question's words from the saved chats; papers and
 * highlights from Zotero; and the agent's work from its change journal.
 */
import { config } from "../../../package.json";
import {
  RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS,
  type RuntimeConversationSystem,
} from "../../core/conversations/conversationSystems";
import { trimmedStringOrNull } from "../../core/values";
import { getZoteroDb } from "../../core/zoteroDb";
import { MODEL_MAKERS, recognizeModelMaker } from "../../modelCapabilities";
import {
  loadConversationTitles,
  UNTITLED_CONVERSATION_LABEL,
} from "../../utils/usageStats";
import {
  initUsageStore,
  resolveUsageScope,
  toLocalDateKey,
  USAGE_EVENTS_TABLE,
} from "../../utils/usageStore";
import { recapModelName } from "./recapModelName";
import {
  RECAP_MIN_QUESTIONS,
  RECAP_OTHER,
  RECAP_UNKNOWN,
  type RecapPaper,
  type RecapShare,
  type RecapAgentKind,
  type RecapData,
} from "./recapTypes";

const MAX_NAMED_MODELS = 5;

const GREY = "#a9c4bb";
const PALE = "#d9f2e6";
const MAKER_COLORS: Record<string, string> = {
  [MODEL_MAKERS.anthropic]: "#ff9a6b",
  [MODEL_MAKERS.openai]: "#93a4ff",
  [MODEL_MAKERS.google]: "#4fd0f5",
};
/** For a model whose maker's colour is taken by a model asked more often. */
const SPARE_COLORS = ["#ffd166", "#e8a5d8", "#93a4ff", "#4fd0f5", "#ff9a6b"];
const RUNTIME_COLORS: Record<string, string> = {
  "claude-code": "#ff9a6b",
  codex: "#93a4ff",
  antigravity: "#4fd0f5",
  agent: PALE,
  chat: GREY,
};

type Row = Record<string, unknown>;

async function query(sql: string, params: unknown[] = []): Promise<Row[]> {
  const db = getZoteroDb();
  if (!db) return [];
  return ((await db.queryAsync(sql, params)) || []) as Row[];
}

/** Rows of a table an older profile may not have yet. */
async function queryIfPresent(
  table: string,
  sql: string,
  params: unknown[] = [],
): Promise<Row[]> {
  const present = await query(
    "SELECT name AS name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table],
  );
  return present.length ? query(sql, params) : [];
}

type LedgerEvent = {
  at: number;
  chat: number;
  paper: number | null;
  model: string;
  runtime: string;
  tokens: number;
  wrote: number;
  counts: boolean;
};

function yearBounds(year: number): [number, number] {
  return [new Date(year, 0, 1).getTime(), new Date(year + 1, 0, 1).getTime()];
}

/** Zotero's own dates are UTC text. */
function sqlDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function parseSqlDate(value: unknown): Date {
  return new Date(`${String(value).replace(" ", "T")}Z`);
}

export async function countRecapQuestions(year: number): Promise<number> {
  await initUsageStore();
  const rows = await query(
    `SELECT COUNT(*) AS questions FROM ${USAGE_EVENTS_TABLE}
     WHERE counts_as_question = 1 AND timestamp >= ? AND timestamp < ?`,
    yearBounds(year),
  );
  return Number(rows[0]?.questions) || 0;
}

/** The questions and papers the card on the new-chat page names. */
export async function loadRecapHeadline(
  year: number,
): Promise<{ questions: number; papers: number }> {
  const questions = await countRecapQuestions(year);
  if (questions < RECAP_MIN_QUESTIONS) return { questions, papers: 0 };
  const events = await loadLedger(year);
  const papers = await loadPapers(countBy(asked(events), (e) => e.paper));
  return { questions, papers: papers.size };
}

async function loadLedger(year: number): Promise<LedgerEvent[]> {
  const rows = await query(
    `SELECT timestamp AS at, conversation_key AS chat, paper_item_id AS paper,
            model AS model, runtime AS runtime, total_tokens AS tokens,
            completion_tokens AS wrote, counts_as_question AS counts
     FROM ${USAGE_EVENTS_TABLE}
     WHERE timestamp >= ? AND timestamp < ?
     ORDER BY timestamp ASC`,
    yearBounds(year),
  );
  return rows.map((row) => ({
    at: Number(row.at),
    chat: Number(row.chat),
    paper: Number(row.paper) || null,
    model: trimmedStringOrNull(row.model) || "",
    runtime: trimmedStringOrNull(row.runtime) || "chat",
    tokens: Number(row.tokens) || 0,
    wrote: Number(row.wrote) || 0,
    counts: Number(row.counts) === 1,
  }));
}

const asked = (events: LedgerEvent[]) => events.filter((event) => event.counts);

function countBy<T, K>(
  values: T[],
  key: (value: T) => K | null,
): Map<K, number> {
  const counts = new Map<K, number>();
  for (const value of values) {
    const k = key(value);
    if (k !== null) counts.set(k, (counts.get(k) || 0) + 1);
  }
  return counts;
}

const byCount = <K>(counts: Map<K, number>): Array<[K, number]> =>
  [...counts].sort((a, b) => b[1] - a[1]);

// --------------------------------------------------------------- papers

function describePaper(item: Zotero.Item): RecapPaper {
  const field = (name: string) =>
    String(item.getField(name as never) || "").trim();
  const year = /\d{4}/.exec(field("date"))?.[0] || "";
  return {
    itemID: item.id,
    title: field("title"),
    byline: [field("firstCreator").replace(/[\u2068\u2069]/g, ""), year]
      .filter(Boolean)
      .join(", "),
  };
}

type AskedPaper = { item: Zotero.Item; questions: number; ids: Set<number> };

/** The papers still in the library, with an attachment counted as its paper. */
async function loadPapers(
  counts: Map<number, number>,
): Promise<Map<number, AskedPaper>> {
  const papers = new Map<number, AskedPaper>();
  for (const [id, questions] of counts) {
    let item = (await Zotero.Items.getAsync(id)) as Zotero.Item | false;
    if (item && item.parentID)
      item = (await Zotero.Items.getAsync(item.parentID)) as Zotero.Item;
    if (!item || item.deleted) continue;
    const known = papers.get(item.id);
    if (known) {
      known.questions += questions;
      known.ids.add(id);
    } else {
      papers.set(item.id, { item, questions, ids: new Set([id]) });
    }
  }
  return papers;
}

function collectionNames(item: Zotero.Item): Map<number, string> {
  const names = new Map<number, string>();
  for (const id of item.getCollections()) {
    const collection = Zotero.Collections.get(id) as
      | Zotero.Collection
      | false
      | undefined;
    if (collection && !collection.deleted) names.set(id, collection.name);
  }
  return names;
}

const HIGHLIGHT = 1;

async function countHighlights(paperID: number): Promise<number> {
  const rows = await query(
    `SELECT COUNT(*) AS n FROM itemAnnotations a
     JOIN itemAttachments f ON f.itemID = a.parentItemID
     WHERE a.type = ? AND f.parentItemID = ?
       AND a.itemID NOT IN (SELECT itemID FROM deletedItems)`,
    [HIGHLIGHT, paperID],
  );
  return Number(rows[0]?.n) || 0;
}

async function loadHighlights(year: number): Promise<RecapData["highlights"]> {
  const [from, to] = yearBounds(year);
  const rows = await query(
    `SELECT LOWER(a.color) AS color, COUNT(*) AS n FROM itemAnnotations a
     JOIN items i ON i.itemID = a.itemID
     WHERE a.type = ? AND a.isExternal = 0 AND i.libraryID = ?
       AND i.dateAdded >= ? AND i.dateAdded < ?
       AND i.itemID NOT IN (SELECT itemID FROM deletedItems)
     GROUP BY LOWER(a.color) ORDER BY n DESC`,
    [HIGHLIGHT, Zotero.Libraries.userLibraryID, sqlDate(from), sqlDate(to)],
  );
  return rows.map((row) => ({
    color: /^#[0-9a-f]{6}$/.test(String(row.color))
      ? String(row.color)
      : "#aaaaaa",
    count: Number(row.n),
  }));
}

async function loadLibrary(
  year: number,
  papers: Map<number, AskedPaper>,
  collections: Map<number, number>,
): Promise<RecapData["library"]> {
  const [from, to] = yearBounds(year);
  const rows = await query(
    `SELECT i.itemID AS id, i.dateAdded AS added,
            EXISTS (SELECT 1 FROM itemAttachments f
                    WHERE f.parentItemID = i.itemID
                      AND f.contentType = 'application/pdf') AS hasPdf,
            EXISTS (SELECT 1 FROM itemAnnotations a
                    JOIN itemAttachments f ON f.itemID = a.parentItemID
                    WHERE f.parentItemID = i.itemID) AS marked
     FROM items i JOIN itemTypes t ON t.itemTypeID = i.itemTypeID
     WHERE t.typeName NOT IN ('attachment', 'note', 'annotation')
       AND i.libraryID = ? AND i.dateAdded >= ? AND i.dateAdded < ?
       AND i.itemID NOT IN (SELECT itemID FROM deletedItems)
     ORDER BY i.dateAdded DESC`,
    [Zotero.Libraries.userLibraryID, sqlDate(from), sqlDate(to)],
  );
  const askedEver = new Set(papers.keys());
  for (const row of await query(
    `SELECT DISTINCT paper_item_id AS id FROM ${USAGE_EVENTS_TABLE}
     WHERE paper_item_id IS NOT NULL`,
  ))
    askedEver.add(Number(row.id));
  const months = Array<number>(12).fill(0);
  const waiting = Array<number>(12).fill(0);
  const candidates: number[] = [];
  for (const row of rows) {
    const month = parseSqlDate(row.added).getMonth();
    months[month] += 1;
    if (row.marked || askedEver.has(Number(row.id))) continue;
    waiting[month] += 1;
    if (row.hasPdf) candidates.push(Number(row.id));
  }
  // From the collections asked about most, then the newest.
  const items = (await Zotero.Items.getAsync(candidates)) as Zotero.Item[];
  const weight = (item: Zotero.Item) =>
    Math.max(0, ...item.getCollections().map((id) => collections.get(id) || 0));
  const picks = items
    .map((item, order) => ({ item, order, weight: weight(item) }))
    .sort((a, b) => b.weight - a.weight || a.order - b.order)
    .map(({ item }) => describePaper(item))
    .filter((paper) => paper.title)
    .slice(0, 3);
  return { months, added: rows.length, waiting, picks };
}

// ---------------------------------------------------------------- chats

const MESSAGE_TABLES = [
  "llm_for_zotero_chat_messages",
  "llm_for_zotero_claude_messages",
  "llm_for_zotero_codex_messages",
  "llm_for_zotero_antigravity_messages",
];

async function loadFirstQuestion(
  year: number,
  questions: LedgerEvent[],
  papers: Map<number, AskedPaper>,
): Promise<RecapData["first"]> {
  let first: { table: string; at: number; chat: number; text: string } | null =
    null;
  for (const table of MESSAGE_TABLES) {
    const [row] = await queryIfPresent(
      table,
      `SELECT timestamp AS at, conversation_key AS chat, text AS text
       FROM ${table}
       WHERE role = 'user' AND timestamp >= ? AND timestamp < ?
         AND webchat_run_state IS NULL AND TRIM(text) <> ''
         AND SUBSTR(text, 1, 1) <> '/'
       ORDER BY timestamp ASC LIMIT 1`,
      yearBounds(year),
    );
    if (row && (!first || Number(row.at) < first.at))
      first = {
        table,
        at: Number(row.at),
        chat: Number(row.chat),
        text: String(row.text).replace(/\s+/g, " ").trim(),
      };
  }
  if (!first) return null;
  const [answer] = await query(
    `SELECT model_name AS model FROM ${first.table}
     WHERE conversation_key = ? AND role = 'assistant' AND timestamp >= ?
     ORDER BY timestamp ASC LIMIT 1`,
    [first.chat, first.at],
  );
  const scope = await resolveUsageScope(first.chat);
  const known = [...papers.values()].find(
    (paper) => scope.paperItemID !== null && paper.ids.has(scope.paperItemID),
  );
  return {
    text: first.text,
    at: new Date(first.at),
    model: recapModelName(trimmedStringOrNull(answer?.model) || ""),
    later: Math.max(
      0,
      (known
        ? known.questions
        : questions.filter((event) => event.chat === first.chat).length) - 1,
    ),
    paper: known
      ? {
          ...describePaper(known.item),
          highlights: await countHighlights(known.item.id),
        }
      : null,
  };
}

async function loadBiggestChat(
  events: LedgerEvent[],
): Promise<RecapData["biggestChat"]> {
  const chats = new Map<
    number,
    { tokens: number; questions: number; last: number }
  >();
  for (const event of events) {
    const chat = chats.get(event.chat) || { tokens: 0, questions: 0, last: 0 };
    chat.tokens += event.tokens;
    chat.questions += event.counts ? 1 : 0;
    chat.last = event.at;
    chats.set(event.chat, chat);
  }
  const top = [...chats].sort((a, b) => b[1].tokens - a[1].tokens)[0];
  if (!top || !top[1].tokens) return null;
  const title = (await loadConversationTitles([top[0]])).get(top[0]);
  return {
    ...top[1],
    title: title && title !== UNTITLED_CONVERSATION_LABEL ? title : "",
    last: new Date(top[1].last),
  };
}

// ---------------------------------------------------------------- agent

const AGENT_OPERATIONS: Record<string, RecapAgentKind> = {
  apply_tags: "tagged",
  move_to_collection: "filed",
  create_note: "notes",
  import_identifiers: "imported",
  import_local_files: "imported",
};

/** What the agent changed and the user kept, by kind of work. */
async function loadAgentWork(year: number): Promise<RecapData["agent"]> {
  const operations = Object.keys(AGENT_OPERATIONS);
  const rows = await queryIfPresent(
    "llm_for_zotero_agent_journal_actions_v2",
    `SELECT s.operation AS operation, COUNT(*) AS steps,
            a.affected_count AS affected
     FROM llm_for_zotero_agent_journal_steps_v2 s
     JOIN llm_for_zotero_agent_journal_actions_v2 a USING (action_id)
     WHERE s.operation IN (${operations.map(() => "?").join(", ")})
       AND s.status IN ('applied', 'partially_applied', 'irreversible')
       AND a.created_at >= ? AND a.created_at < ?
     GROUP BY s.action_id, s.operation`,
    [...operations, ...yearBounds(year)],
  );
  const counts = new Map<RecapAgentKind, number>();
  for (const row of rows) {
    const kind = AGENT_OPERATIONS[String(row.operation)];
    // A step writes one note; the other kinds cover many items in one step.
    const done =
      kind === "notes" ? Number(row.steps) : Number(row.affected) || 0;
    counts.set(kind, (counts.get(kind) || 0) + done);
  }
  return byCount(counts)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => ({ kind, count }));
}

// --------------------------------------------------------------- shares

function modelShares(events: LedgerEvent[]): {
  models: RecapShare[];
  modelCount: number;
  months: RecapData["months"];
} {
  const totals = new Map<
    string,
    { questions: number; tokens: number; maker: string }
  >();
  const nameOf = (event: LedgerEvent) =>
    recapModelName(event.model) || RECAP_UNKNOWN;
  for (const event of events) {
    const name = nameOf(event);
    const total = totals.get(name) || {
      questions: 0,
      tokens: 0,
      maker: recognizeModelMaker(name.replace(/ /g, "-").toLowerCase()).maker,
    };
    total.questions += event.counts ? 1 : 0;
    total.tokens += event.tokens;
    totals.set(name, total);
  }
  const ranked = [...totals].sort(
    ([, a], [, b]) => b.questions - a.questions || b.tokens - a.tokens,
  );
  const named =
    ranked.length > MAX_NAMED_MODELS + 1
      ? ranked.slice(0, MAX_NAMED_MODELS)
      : ranked;
  const taken = new Set<string>();
  const models: RecapShare[] = named.map(([name, total], index) => {
    let color = MAKER_COLORS[total.maker] || GREY;
    // The month chart names the first three, so those never share a colour,
    // also not with "Others".
    if (index < 3 && (color === GREY || taken.has(color)))
      color = SPARE_COLORS.find((spare) => !taken.has(spare)) || GREY;
    taken.add(color);
    return {
      name,
      color,
      questions: total.questions,
      tokens: total.tokens,
    };
  });
  if (ranked.length > named.length) {
    const rest = ranked.slice(named.length).map(([, total]) => total);
    models.push({
      name: RECAP_OTHER,
      color: GREY,
      questions: rest.reduce((sum, total) => sum + total.questions, 0),
      tokens: rest.reduce((sum, total) => sum + total.tokens, 0),
    });
  }
  const indexOf = new Map(named.map(([name], index) => [name, index]));
  const months = Array.from({ length: 12 }, () => ({
    questions: 0,
    tokens: 0,
    byModel: models.map(() => 0),
  }));
  for (const event of events) {
    const month = months[new Date(event.at).getMonth()];
    month.tokens += event.tokens;
    if (!event.counts) continue;
    month.questions += 1;
    month.byModel[indexOf.get(nameOf(event)) ?? models.length - 1] += 1;
  }
  const modelCount = ranked.filter(([name]) => name !== RECAP_UNKNOWN).length;
  return { models, modelCount, months };
}

/** Names of the runtimes by their ledger name; the rest are worded by text. */
const RUNTIME_LABELS = new Map<string, string>(
  (
    Object.keys(
      RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS,
    ) as RuntimeConversationSystem[]
  ).map((system) => {
    const descriptor = RUNTIME_CONVERSATION_SYSTEM_DESCRIPTORS[system];
    return [descriptor.usageSource, descriptor.label];
  }),
);

function runtimeShares(events: LedgerEvent[]): RecapShare[] {
  const shares = new Map<string, RecapShare>();
  for (const event of events) {
    const share = shares.get(event.runtime) || {
      name: RUNTIME_LABELS.get(event.runtime) || event.runtime,
      color: RUNTIME_COLORS[event.runtime] || GREY,
      questions: 0,
      tokens: 0,
    };
    share.questions += event.counts ? 1 : 0;
    share.tokens += event.tokens;
    shares.set(event.runtime, share);
  }
  return [...shares.values()]
    .filter((share) => share.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);
}

function calendar(
  year: number,
  questions: LedgerEvent[],
): Pick<RecapData, "days" | "activeDays" | "longestRun" | "busiestDay"> {
  const counts = countBy(questions, (event) => toLocalDateKey(event.at));
  const days: RecapData["days"] = [];
  let run = 0;
  let longestRun = 0;
  for (
    const date = new Date(year, 0, 1, 12);
    date.getFullYear() === year;
    date.setDate(date.getDate() + 1)
  ) {
    const count = counts.get(toLocalDateKey(date.getTime())) || 0;
    run = count ? run + 1 : 0;
    longestRun = Math.max(longestRun, run);
    days.push({ month: date.getMonth(), day: date.getDate(), count });
  }
  return {
    days,
    activeDays: counts.size,
    longestRun,
    busiestDay: days.reduce((a, b) => (b.count > a.count ? b : a)),
  };
}

/** Everything the recap of `year` shows. */
export async function loadRecapData(year: number): Promise<RecapData> {
  await initUsageStore();
  const events = await loadLedger(year);
  const questions = asked(events);
  const papers = await loadPapers(countBy(questions, (event) => event.paper));

  const collections = new Map<number, { name: string; questions: number }>();
  for (const { item, questions: count } of papers.values())
    for (const [id, name] of collectionNames(item)) {
      const known = collections.get(id) || { name, questions: 0 };
      known.questions += count;
      collections.set(id, known);
    }

  const top = [...papers.values()].sort((a, b) => b.questions - a.questions)[0];
  const topEvents = top
    ? questions.filter((event) => event.paper && top.ids.has(event.paper))
    : [];
  const hours = Array<number>(24).fill(0);
  for (const event of questions) hours[new Date(event.at).getHours()] += 1;
  const estimates = await query(
    `SELECT 1 AS one FROM ${USAGE_EVENTS_TABLE}
     WHERE token_source = 'history-estimate'
       AND timestamp >= ? AND timestamp < ? LIMIT 1`,
    yearBounds(year),
  );
  return {
    year,
    questions: questions.length,
    tokens: events.reduce((sum, event) => sum + event.tokens, 0),
    wroteTokens: events.reduce((sum, event) => sum + event.wrote, 0),
    estimated: estimates.length > 0,
    ...calendar(year, questions),
    hours,
    ...modelShares(events),
    runtimes: runtimeShares(events),
    biggestChat: await loadBiggestChat(events),
    first: await loadFirstQuestion(year, questions, papers),
    papersAsked: papers.size,
    topPaper: top
      ? {
          ...describePaper(top.item),
          questions: top.questions,
          chats: new Set(topEvents.map((event) => event.chat)).size,
          first: new Date(topEvents[0].at),
          last: new Date(topEvents[topEvents.length - 1].at),
        }
      : null,
    topics: [...collections.values()]
      .sort((a, b) => b.questions - a.questions)
      .slice(0, 5),
    library: await loadLibrary(
      year,
      papers,
      new Map([...collections].map(([id, entry]) => [id, entry.questions])),
    ),
    highlights: await loadHighlights(year),
    agent: await loadAgentWork(year),
  };
}

// ------------------------------------------------------- when it is offered

const DISMISSED_PREF = `${config.prefsPrefix}.yearlyRecapDismissed`;

const DECEMBER = 11;

/** The year to look back on: this one from December, else the last one. */
export function recapYear(now = new Date()): number {
  return now.getMonth() === DECEMBER
    ? now.getFullYear()
    : now.getFullYear() - 1;
}

/** The card shows in December and January, until it is closed. */
export function isRecapCardDue(now = new Date()): boolean {
  return (
    (now.getMonth() === DECEMBER || now.getMonth() === 0) &&
    Number(Zotero.Prefs.get(DISMISSED_PREF, true)) !== recapYear(now)
  );
}

export function dismissRecapCard(year: number): void {
  Zotero.Prefs.set(DISMISSED_PREF, String(year), true);
}
