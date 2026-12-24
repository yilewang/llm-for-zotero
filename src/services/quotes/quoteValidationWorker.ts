import {
  collectDisplayedQuoteVerificationRequests,
  finalizeAssistantQuoteCitations,
} from "./quoteCitations";
import { buildQuoteTextIndex } from "./quoteTextNormalization";
import type {
  WorkerQuoteValidationParams,
  WorkerQuoteValidationResponse,
} from "./quoteValidationWorkerProtocol";

// Quote source matching is pure. Rebuild text indexes inside the worker:
// structured cloning would otherwise lose the WeakMap that maps PDF item
// boundaries back to their original source offsets.
const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<WorkerQuoteValidationParams>) => void;
  postMessage: (message: WorkerQuoteValidationResponse) => void;
};

scope.onmessage = ({ data }) => {
  try {
    const sourceIndex = data.sourceIndex
      ? {
          ...data.sourceIndex,
          sources: data.sourceIndex.sources.map(
            ({ textIndexSource, ...source }) => ({
              ...source,
              ...(textIndexSource !== undefined
                ? { textIndex: buildQuoteTextIndex(textIndexSource) }
                : {}),
            }),
          ),
        }
      : data.sourceIndex;
    if (data.operation === "evidence") {
      if (!sourceIndex) throw new Error("Missing index for PDF verification");
      scope.postMessage({
        requests: collectDisplayedQuoteVerificationRequests({
          markdown: data.markdown,
          sourceIndex,
        }),
      });
      return;
    }
    scope.postMessage({
      result: finalizeAssistantQuoteCitations({ ...data, sourceIndex }),
    });
  } catch (error) {
    scope.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
