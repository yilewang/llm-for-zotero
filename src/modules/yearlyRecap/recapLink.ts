/**
 * A recap as a link to a web page that plays it.
 *
 * The numbers sit behind the `#`, which a browser never sends to the website.
 * Titles of papers and chats, collection names and the first question stay
 * out; so does how many papers are still unread.
 */
import { RECAP_WEBSITE_URL } from "./recapText";
import {
  RECAP_MIN_QUESTIONS,
  type RecapAgentKind,
  type RecapData,
  type RecapShare,
} from "./recapTypes";

const VERSION = 1;
const MAX_LINK = 16000;
const MAX_NAME = 80;
const AGENT_KINDS: readonly RecapAgentKind[] = [
  "tagged",
  "filed",
  "notes",
  "imported",
];

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
/** Four figures are more than any page shows. */
const short = (tokens: number) =>
  tokens ? Number(Math.round(tokens).toPrecision(4)) : 0;
const share = ({ name, color, questions, tokens }: RecapShare) => [
  name.slice(0, MAX_NAME),
  color,
  questions,
  short(tokens),
];
const monthDay = (date: Date) => [date.getMonth(), date.getDate()];

/** The most questions of one day that a link can say. */
const MAX_DAY = 36 ** 2 - 1;

/**
 * A year of days in few letters, all safe in a link: "0" to "z" is a day,
 * "-1a" a busier one, and "A" to "Z" two to 27 days without a question.
 */
const packDays = (counts: number[]) =>
  counts
    .map((count) => Math.min(count, MAX_DAY).toString(36))
    .map((text) => (text.length > 1 ? `-${text}` : text))
    .join("")
    .replace(/(?<!-.?)0{2,27}/g, (days) =>
      String.fromCharCode(63 + days.length),
    );

function unpackDays(text: string): number[] {
  check(/^(?:[0-9a-zA-Z]|-[0-9a-z]{2})+$/.test(text));
  return (text.match(/-..|./g) || []).flatMap((part) =>
    /[A-Z]/.test(part)
      ? Array<number>(part.charCodeAt(0) - 63).fill(0)
      : [parseInt(part.replace("-", ""), 36)],
  );
}

export function createRecapLink(data: RecapData): string {
  const { biggestChat: chat, topPaper: paper } = data;
  const packed = JSON.stringify([
    VERSION,
    data.year,
    data.questions,
    short(data.tokens),
    short(data.wroteTokens),
    data.estimated ? 1 : 0,
    data.hours,
    data.months.map((month) => [
      month.questions,
      short(month.tokens),
      month.byModel,
    ]),
    data.models.map(share),
    data.modelCount,
    data.runtimes.map(share),
    chat && [short(chat.tokens), chat.questions, monthDay(chat.last)],
    data.papersAsked,
    paper && [
      paper.questions,
      paper.chats,
      monthDay(paper.first),
      monthDay(paper.last),
    ],
    data.library.months,
    data.highlights.map(({ color, count }) => [color, count]),
    data.agent.map(({ kind, count }) => [kind, count]),
  ]);
  const text = Array.from(new TextEncoder().encode(packed), (byte) =>
    String.fromCharCode(byte),
  ).join("");
  const safe = btoa(text)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const days = packDays(data.days.map((day) => day.count));
  return `${RECAP_WEBSITE_URL}recap/#${safe}.${days}`;
}

// Anyone can write a link, so reading one takes nothing for granted.

function check(fine: boolean): asserts fine {
  if (!fine) throw new Error("not a recap");
}

function list(value: unknown, min: number, max = min): unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max);
  return value;
}

function whole(value: unknown, max: number, min = 0): number {
  check(Number.isInteger(value));
  const number = value as number;
  check(number >= min && number <= max);
  return number;
}

const MAX_QUESTIONS = 1e6;
const MAX_TOKENS = 1e14;
const questions = (value: unknown) => whole(value, MAX_QUESTIONS);
const tokens = (value: unknown) => whole(value, MAX_TOKENS);

function color(value: unknown): string {
  check(typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value));
  return value;
}

function readShare(value: unknown): RecapShare {
  const [name, paint, asked, used] = list(value, 4);
  check(typeof name === "string" && name.length <= MAX_NAME);
  return {
    name,
    color: color(paint),
    questions: questions(asked),
    tokens: tokens(used),
  };
}

function readDays(text: string, year: number): RecapData["days"] {
  const counts = unpackDays(text);
  check(counts.length >= 365 && counts.length <= 366);
  const days = counts.map((count, i) => {
    const date = new Date(year, 0, 1 + i, 12);
    check(date.getFullYear() === year);
    return { month: date.getMonth(), day: date.getDate(), count };
  });
  return days;
}

function longestRun(days: RecapData["days"]): number {
  let run = 0;
  return Math.max(...days.map(({ count }) => (run = count ? run + 1 : 0)));
}

function read(packed: unknown, dayText: string): RecapData {
  const [
    version,
    yearValue,
    asked,
    used,
    wrote,
    estimated,
    hours,
    months,
    models,
    modelCount,
    runtimes,
    chat,
    papersAsked,
    paper,
    added,
    highlights,
    agent,
  ] = list(packed, 17);
  check(version === VERSION);
  const year = whole(yearValue, 2100, 2020);
  const total = whole(asked, MAX_QUESTIONS, RECAP_MIN_QUESTIONS);
  const days = readDays(dayText, year);
  const date = (value: unknown) => {
    const [month, day] = list(value, 2);
    return new Date(year, whole(month, 11), whole(day, 31, 1), 12);
  };
  const shares = list(models, 1, 12).map(readShare);
  const perMonth = list(added, 12).map(questions);
  const data: RecapData = {
    year,
    questions: total,
    tokens: tokens(used),
    wroteTokens: tokens(wrote),
    estimated: estimated === 1,
    days,
    activeDays: days.filter((day) => day.count).length,
    longestRun: longestRun(days),
    busiestDay: days.reduce((a, b) => (b.count > a.count ? b : a)),
    hours: list(hours, 24).map(questions),
    months: list(months, 12).map((month) => {
      const [count, spent, byModel] = list(month, 3);
      return {
        questions: questions(count),
        tokens: tokens(spent),
        byModel: list(byModel, shares.length).map(questions),
      };
    }),
    models: shares,
    modelCount: whole(modelCount, 1000, 1),
    runtimes: list(runtimes, 0, 12).map(readShare),
    biggestChat: null,
    first: null,
    papersAsked: questions(papersAsked),
    topPaper: null,
    topics: [],
    library: {
      months: perMonth,
      added: sum(perMonth),
      waiting: perMonth.map(() => 0),
      picks: [],
    },
    highlights: list(highlights, 0, 60).map((value) => {
      const [paint, count] = list(value, 2);
      return { color: color(paint), count: questions(count) };
    }),
    agent: list(agent, 0, AGENT_KINDS.length).map((value) => {
      const [kind, count] = list(value, 2);
      check(AGENT_KINDS.includes(kind as RecapAgentKind));
      return { kind: kind as RecapAgentKind, count: questions(count) };
    }),
  };
  if (chat !== null) {
    const [spent, count, last] = list(chat, 3);
    data.biggestChat = {
      title: "",
      tokens: tokens(spent),
      questions: questions(count),
      last: date(last),
    };
  }
  if (paper !== null) {
    const [count, chats, first, last] = list(paper, 4);
    data.topPaper = {
      itemID: 0,
      title: "",
      byline: "",
      questions: whole(count, total),
      chats: questions(chats),
      first: date(first),
      last: date(last),
    };
  }
  // A dot is drawn for each question, so the parts may not exceed the whole.
  for (const parts of [
    days.map((day) => day.count),
    data.hours,
    data.months.map((month) => month.questions),
    data.months.flatMap((month) => month.byModel),
  ])
    check(sum(parts) <= total);
  return data;
}

/** The recap in a link's `#` part, or null when it is cut or not one. */
export function readRecapLink(hash: string): RecapData | null {
  const [safe, days] = hash.replace(/^#/, "").split(".");
  if (!safe || !days || hash.length > MAX_LINK) return null;
  try {
    const text = atob(safe.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(text, (letter) => letter.charCodeAt(0));
    return read(JSON.parse(new TextDecoder().decode(bytes)), days);
  } catch {
    return null;
  }
}
