import type {
  AssistantQuoteCitationFinalizationParams,
  AssistantQuoteCitationFinalizationResult,
  DisplayedQuoteVerificationRequest,
  QuoteSourceIndex,
  QuoteSourceIndexEntry,
} from "./quoteCitations";

export type WorkerQuoteSource = Omit<QuoteSourceIndexEntry, "textIndex"> & {
  /** The original input, needed to rebuild PDF text-item offset maps. */
  textIndexSource?: string;
};

export type WorkerQuoteSourceIndex = Omit<QuoteSourceIndex, "sources"> & {
  sources: WorkerQuoteSource[];
};

export type WorkerQuoteValidationParams = Omit<
  AssistantQuoteCitationFinalizationParams,
  "sourceIndex"
> & {
  sourceIndex?: WorkerQuoteSourceIndex | null;
  operation: "evidence" | "finalize";
};

export type WorkerQuoteValidationResponse =
  | { result: AssistantQuoteCitationFinalizationResult }
  | { requests: DisplayedQuoteVerificationRequest[] }
  | { error: string };
