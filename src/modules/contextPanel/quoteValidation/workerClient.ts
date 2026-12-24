import {
  collectDisplayedQuoteVerificationRequests,
  type DisplayedQuoteVerificationRequest,
  type QuoteSourceIndex,
  finalizeAssistantQuoteCitationsCooperatively,
  type AssistantQuoteCitationFinalizationParams,
  type AssistantQuoteCitationFinalizationResult,
} from "../../../services/quotes/quoteCitations";
import type {
  WorkerQuoteValidationParams,
  WorkerQuoteValidationResponse,
} from "../../../services/quotes/quoteValidationWorkerProtocol";
import { appLogger } from "../../../core/logging";
import { config } from "../../../../package.json";

const activeWorkers = new Set<() => void>();

/** Stop background checks before the plugin unloads; no stored chat is touched. */
export function disposeQuoteValidationWorkers(): void {
  for (const cancel of Array.from(activeWorkers)) cancel();
}

function workerParams(
  params: AssistantQuoteCitationFinalizationParams,
  operation: WorkerQuoteValidationParams["operation"],
): WorkerQuoteValidationParams {
  const sourceIndex = params.sourceIndex
    ? {
        ...params.sourceIndex,
        sources: params.sourceIndex.sources.map(({ textIndex, ...source }) => ({
          ...source,
          ...(textIndex ? { textIndexSource: textIndex.sourceText } : {}),
        })),
      }
    : params.sourceIndex;
  return { ...params, sourceIndex, operation };
}

type WorkerSuccess = Exclude<WorkerQuoteValidationResponse, { error: string }>;
function runQuoteValidationWorker(
  operation: WorkerQuoteValidationParams["operation"],
  params: AssistantQuoteCitationFinalizationParams,
  shouldContinue?: () => boolean,
): Promise<WorkerSuccess | null> {
  const win = Zotero.getMainWindow() as unknown as Window & {
    Worker: typeof Worker;
  };
  if (!win?.Worker) throw new Error("Quote validation worker is unavailable");
  const worker = new win.Worker(
    `chrome://${config.addonRef}/content/scripts/quoteValidationWorker.js`,
  );
  return new Promise((resolve, reject) => {
    let finished = false;
    let timer: number | undefined;
    const finish = (result: WorkerSuccess | null, error?: Error) => {
      if (finished) return;
      finished = true;
      if (timer !== undefined) win.clearInterval(timer);
      activeWorkers.delete(cancel);
      worker.terminate();
      if (error) reject(error);
      else resolve(result);
    };
    const cancel = () => finish(null);
    activeWorkers.add(cancel);
    worker.onmessage = (event) => {
      const { data } = event as MessageEvent<WorkerQuoteValidationResponse>;
      try {
        if ("error" in data) finish(null, new Error(data.error));
        else finish(shouldContinue?.() === false ? null : data);
      } catch (error) {
        finish(null, error instanceof Error ? error : new Error(String(error)));
      }
    };
    worker.onmessageerror = () => {
      finish(null, new Error("Could not receive the quote validation result"));
    };
    worker.onerror = (event) => {
      event.preventDefault();
      finish(
        null,
        new Error(`Quote validation worker failed: ${event.message}`),
      );
    };
    if (shouldContinue) {
      timer = win.setInterval(() => {
        try {
          if (!shouldContinue()) cancel();
        } catch {
          cancel();
        }
      }, 100);
    }
    try {
      worker.postMessage(workerParams(params, operation));
    } catch (error) {
      finish(null, error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export async function finalizeQuoteCitationsOffMainThread(
  params: AssistantQuoteCitationFinalizationParams,
  options: { yieldToMain: () => Promise<void>; shouldContinue?: () => boolean },
): Promise<AssistantQuoteCitationFinalizationResult | null> {
  if (options.shouldContinue?.() === false) return null;
  try {
    const response = await runQuoteValidationWorker(
      "finalize",
      params,
      options.shouldContinue,
    );
    if (!response) return null;
    if ("result" in response) return response.result;
    throw new Error("Unexpected response for quote finalization");
  } catch (error) {
    if (options.shouldContinue?.() === false) return null;
    appLogger.warn(
      "LLM: quote worker unavailable; using cooperative validation",
      error,
    );
    return finalizeAssistantQuoteCitationsCooperatively(params, options);
  }
}

// Matching partial sources also scans all pages. Only PDF.js access needs
// the reader window. Keep the original algorithm as the fallback.
export async function collectLiveRequestsOffMainThread(
  params: { markdown: string; sourceIndex: QuoteSourceIndex },
  shouldContinue: () => boolean,
): Promise<DisplayedQuoteVerificationRequest[]> {
  if (!shouldContinue()) return [];
  try {
    const response = await runQuoteValidationWorker(
      "evidence",
      params,
      shouldContinue,
    );
    if (!response) return [];
    if ("requests" in response) return response.requests;
    throw new Error("Unexpected response for PDF evidence");
  } catch (error) {
    if (!shouldContinue()) return [];
    appLogger.warn("LLM: using local PDF evidence matching", error);
    return collectDisplayedQuoteVerificationRequests(params);
  }
}
