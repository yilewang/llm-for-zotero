import {
  createReaderCallLimiter,
  limitReaderCompletion,
  type ReaderCallLimiter,
} from "../../shared/readerCompletion";
import { mapReaderCompletion, type ResolvedReader } from "./resolveReader";

/**
 * Reader calls in flight at once in this Zotero process, over every
 * paper_digest call, every plugin-Agent digest part and every native (Codex
 * or Claude) paper_read full read, for a reader that runs on this computer
 * or on a subscription. Each Claude call is a CLI query in the bridge
 * process, each agy call a session, each Codex or Copilot call a request on
 * the user's login beside the live turn, and a local model server reads a
 * few requests at a time. A call that names no timeout is bounded by
 * `LIMITED_READER_CALL_TIMEOUT_MS` once it holds a slot.
 */
export const HOST_READER_CALL_LIMIT = 4;

/** The one limit those reader calls wait on. */
export const hostReaderCallLimiter = createReaderCallLimiter(
  HOST_READER_CALL_LIMIT,
);

/**
 * Reader calls in flight at once for a reader on the user's own API key at
 * a remote provider (`ResolvedReader.apiKeyed`). Each call is one HTTP
 * request that nothing on this computer bounds, so the limit is the
 * provider's rate limit. At 8, papers of about 30,000 tokens read at about
 * two million input tokens a minute, which an entry-tier key of the large
 * providers allows; a provider that answers "too many requests" is retried
 * once by the digest worker, then that paper is reported as failed.
 */
export const API_KEYED_READER_CALL_LIMIT = 8;

/** The one limit those reader calls wait on. */
export const apiKeyedReaderCallLimiter = createReaderCallLimiter(
  API_KEYED_READER_CALL_LIMIT,
);

/** The limit a reader's calls wait on: by where its calls run. */
export function readerCallLimiterFor(
  reader: Pick<ResolvedReader, "apiKeyed">,
): ReaderCallLimiter {
  return reader.apiKeyed ? apiKeyedReaderCallLimiter : hostReaderCallLimiter;
}

/**
 * `reader` with every call waiting on its limit (`readerCallLimiterFor`),
 * or on `limiter` when one is given (a test seam).
 */
export function limitReaderCalls(
  reader: ResolvedReader,
  limiter?: ReaderCallLimiter,
): ResolvedReader {
  const own = limiter || readerCallLimiterFor(reader);
  return mapReaderCompletion(reader, (complete) =>
    limitReaderCompletion(complete, own),
  );
}
