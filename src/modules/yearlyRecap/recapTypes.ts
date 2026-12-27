/** What a recap is made of; free of Zotero, so the shared web page has it too. */
export type RecapPaper = { itemID: number; title: string; byline: string };

export type RecapShare = {
  name: string;
  color: string;
  questions: number;
  tokens: number;
};

export type RecapAgentKind = "tagged" | "filed" | "notes" | "imported";

export type RecapData = {
  year: number;
  questions: number;
  tokens: number;
  /** The part of `tokens` the models wrote. */
  wroteTokens: number;
  /** Some of the tokens were worked out from old chats, not reported. */
  estimated: boolean;
  days: Array<{ month: number; day: number; count: number }>;
  activeDays: number;
  longestRun: number;
  busiestDay: { month: number; day: number; count: number };
  hours: number[];
  months: Array<{ questions: number; tokens: number; byModel: number[] }>;
  /** Most asked first; `months[].byModel` follows this order. */
  models: RecapShare[];
  /** Every model that has a name, those within "Others" too. */
  modelCount: number;
  /** Most tokens first. */
  runtimes: RecapShare[];
  biggestChat: {
    /** Empty when the chat has no name, or is deleted. */
    title: string;
    tokens: number;
    questions: number;
    last: Date;
  } | null;
  first: {
    text: string;
    at: Date;
    model: string;
    /** Questions after it on its paper, or in its chat when it has no paper. */
    later: number;
    paper: (RecapPaper & { highlights: number }) | null;
  } | null;
  papersAsked: number;
  topPaper:
    | (RecapPaper & {
        questions: number;
        chats: number;
        first: Date;
        last: Date;
      })
    | null;
  topics: Array<{ name: string; questions: number }>;
  library: {
    months: number[];
    added: number;
    /** Papers added per month with no question and no highlight yet. */
    waiting: number[];
    picks: RecapPaper[];
  };
  highlights: Array<{ color: string; count: number }>;
  agent: Array<{ kind: RecapAgentKind; count: number }>;
};

/** Below this the pictures have too few dots to read, and there is no recap. */
export const RECAP_MIN_QUESTIONS = 50;

export const RECAP_OTHER = "\u0000other";
export const RECAP_UNKNOWN = "\u0000unknown";
