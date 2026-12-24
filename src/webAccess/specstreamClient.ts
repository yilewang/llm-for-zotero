import { version } from "../../package.json";
import { createAbortController } from "../utils/apiHelpers";
import { buildDeepSeekQuery } from "./deepseekSearchClient";
import { WebAccessError } from "./errors";
import {
  isolatedJsonTransport,
  type IsolatedJsonTransport,
} from "./isolatedJsonTransport";
import { buildWebSourceId, normalizePublicWebUrl } from "./tavilyClient";
import type {
  WebAccessProvider,
  WebAccessUsageSnapshot,
  WebReadFailure,
  WebReadRequest,
  WebReadResponse,
  WebSearchRequest,
  WebSearchResponse,
  WebSearchTimeRange,
  WebSourceRecord,
} from "./types";
import { normalizePageText } from "./pageText";

const ORIGIN = "https://api.specstream.ai";
const TIMEOUT_MS = 60_000;
const CONTENT_LIMIT = 12_000;
/** The query, its site and date operators included. */
export const SPECSTREAM_QUERY_LIMIT = 2_000;

export type SpecStreamTransport = IsolatedJsonTransport;

type Endpoint = "/v1/web-search" | "/v1/extract";

const TIME_RANGE_DAYS: Record<WebSearchTimeRange, number> = {
  day: 1,
  week: 7,
  month: 30,
  year: 365,
};

/**
 * SpecStream takes filters as query operators, the same site:, -site:,
 * after: and before: operators as DeepSeek; a time range becomes an after:
 * date.
 */
export function buildSpecStreamQuery(
  input: Pick<
    WebSearchRequest,
    | "query"
    | "includeDomains"
    | "excludeDomains"
    | "startDate"
    | "endDate"
    | "timeRange"
  >,
  now = new Date(),
): string {
  const startDate = input.timeRange
    ? new Date(now.getTime() - TIME_RANGE_DAYS[input.timeRange] * 86_400_000)
        .toISOString()
        .slice(0, 10)
    : input.startDate;
  return buildDeepSeekQuery({ ...input, startDate });
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WebAccessError(
      "SpecStream returned an invalid response.",
      "service",
    );
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, maxLength: number): string {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").slice(0, maxLength).trim()
    : "";
}

function hostnameOf(url: string): string {
  return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
}

/** Fixed messages only: error bodies are never read or echoed. */
function serviceError(status: number): WebAccessError {
  switch (status) {
    case 400:
    case 422:
      return new WebAccessError(
        "SpecStream rejected the request parameters.",
        "validation",
        status,
      );
    case 401:
      return new WebAccessError(
        "SpecStream rejected the API key. Check the key in Web search settings.",
        "authentication",
        status,
      );
    case 403:
      // The key is valid but may not spend: a missing scope or a spending limit.
      return new WebAccessError(
        "SpecStream refused the call for this key. Check its scopes and spending limit at specstream.ai.",
        "authentication",
        status,
      );
    case 402:
      return new WebAccessError(
        "SpecStream balance is used up. Add credit at specstream.ai.",
        "quota",
        status,
      );
    case 429:
      return new WebAccessError(
        "SpecStream rate limit reached. Try again later.",
        "rate_limit",
        status,
      );
    default:
      return new WebAccessError(
        status >= 500
          ? "SpecStream is temporarily unavailable. Try again later."
          : "SpecStream request failed.",
        "service",
        status,
      );
  }
}

/** Results with a missing or unsafe URL are dropped, not reported. */
function searchSource(value: unknown): WebSourceRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const entry = value as Record<string, unknown>;
  let url: string;
  try {
    url = normalizePublicWebUrl(entry.url);
  } catch {
    return undefined;
  }
  const hostname = hostnameOf(url);
  const snippet = text(entry.snippet, CONTENT_LIMIT);
  const publishedDate = text(entry.published, 80);
  return {
    sourceId: buildWebSourceId(url),
    url,
    hostname,
    organization: text(entry.site, 160) || hostname,
    title: text(entry.title, 500) || hostname,
    ...(snippet ? { snippet } : {}),
    ...(publishedDate ? { publishedDate } : {}),
  };
}

export class SpecStreamClient implements WebAccessProvider {
  private readonly apiKey: string;

  constructor(
    apiKey: string,
    private readonly transport: SpecStreamTransport = isolatedJsonTransport,
  ) {
    this.apiKey = apiKey.trim();
    if (!this.apiKey) {
      throw new WebAccessError(
        "SpecStream search needs an API key.",
        "authentication",
      );
    }
  }

  private async request(
    path: Endpoint,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ data: Record<string, unknown>; requestId?: string }> {
    if (signal?.aborted) {
      throw new WebAccessError(
        "SpecStream request was cancelled.",
        "cancelled",
      );
    }
    let controller: AbortController;
    try {
      controller = createAbortController();
    } catch {
      throw new WebAccessError(
        "SpecStream request failed or returned an invalid response.",
        "service",
      );
    }
    let timedOut = false;
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    let rejectAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = () =>
        reject(
          new WebAccessError(
            timedOut
              ? "SpecStream request timed out."
              : "SpecStream request was cancelled.",
            timedOut ? "timeout" : "cancelled",
          ),
        );
      controller.signal.addEventListener("abort", rejectAbort, { once: true });
    });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TIMEOUT_MS);
    let response: Awaited<ReturnType<SpecStreamTransport>>;
    try {
      response = await Promise.race([
        this.transport({
          method: "POST",
          url: `${ORIGIN}${path}`,
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "X-SpecStream-Client": `llm-for-zotero/${version}`,
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        }),
        aborted,
      ]);
    } catch {
      // Do not retain transport exceptions, response bodies, or their causes.
      if (timedOut)
        throw new WebAccessError("SpecStream request timed out.", "timeout");
      if (signal?.aborted)
        throw new WebAccessError(
          "SpecStream request was cancelled.",
          "cancelled",
        );
      throw new WebAccessError(
        "SpecStream request failed or returned an invalid response.",
        "network",
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (rejectAbort)
        controller.signal.removeEventListener("abort", rejectAbort);
    }
    if (response.status < 200 || response.status >= 300) {
      throw serviceError(response.status);
    }
    const data = record(record(response.body).data);
    const requestId =
      typeof data.request_id === "string" &&
      /^[A-Za-z0-9_-]{1,128}$/.test(data.request_id) &&
      !data.request_id.includes(this.apiKey)
        ? data.request_id
        : undefined;
    return { data, ...(requestId ? { requestId } : {}) };
  }

  async search(request: WebSearchRequest): Promise<WebSearchResponse> {
    if (request.topic === "finance") {
      throw new WebAccessError(
        "SpecStream search supports the general and news topics, not finance.",
        "validation",
      );
    }
    const query = buildSpecStreamQuery(request);
    if (
      !request.query?.trim() ||
      query.length > SPECSTREAM_QUERY_LIMIT ||
      !Number.isInteger(request.maxResults) ||
      request.maxResults < 1 ||
      request.maxResults > 10
    ) {
      throw new WebAccessError(
        `SpecStream search requires a query of at most ${SPECSTREAM_QUERY_LIMIT} characters including filters and 1–10 results.`,
        "validation",
      );
    }
    // basic runs the fast search; advanced runs the full one ("default").
    const result = await this.request(
      "/v1/web-search",
      {
        q: query,
        num: request.maxResults,
        speed: request.depth === "advanced" ? "default" : "fast",
        ...(request.topic === "news" ? { news: true } : {}),
      },
      request.signal,
    );
    if (!Array.isArray(result.data.sources)) {
      throw new WebAccessError(
        "SpecStream returned an invalid results list.",
        "service",
      );
    }
    return {
      provider: "specstream",
      query: request.query,
      ...(request.depth ? { depth: request.depth } : {}),
      ...(request.topic ? { topic: request.topic } : {}),
      results: result.data.sources
        .map(searchSource)
        .filter((source): source is WebSourceRecord => Boolean(source))
        .slice(0, request.maxResults),
      ...(result.requestId ? { requestId: result.requestId } : {}),
    };
  }

  private async readPage(
    url: string,
    request: WebReadRequest,
  ): Promise<{ page: WebSourceRecord; requestId?: string }> {
    const result = await this.request(
      "/v1/extract",
      {
        urls: [url],
        format: "markdown",
        ...(request.query
          ? { query: request.query, max_chars: CONTENT_LIMIT }
          : {}),
      },
      request.signal,
    );
    const results = result.data.results;
    if (!Array.isArray(results) || results.length !== 1) {
      throw new WebAccessError(
        "SpecStream returned an invalid response.",
        "service",
      );
    }
    const entry = record(results[0]);
    if (entry.status === "empty") {
      throw new WebAccessError(
        "SpecStream returned no text for this page.",
        "service",
      );
    }
    if (entry.status !== "ok" || typeof entry.text !== "string") {
      throw new WebAccessError(
        "SpecStream could not read this page.",
        "service",
      );
    }
    // One URL per call, so the requested URL keeps its searched source ID.
    const hostname = hostnameOf(url);
    const base = {
      sourceId: buildWebSourceId(url),
      url,
      hostname,
      organization: hostname,
      title: text(entry.title, 500) || hostname,
    };
    if (request.wholePage) {
      const page = normalizePageText(entry.text);
      return {
        page: {
          ...base,
          content: page.text,
          ...(page.truncated ? { truncated: true } : {}),
        },
        ...(result.requestId ? { requestId: result.requestId } : {}),
      };
    }
    return {
      page: {
        ...base,
        content: entry.text.slice(0, CONTENT_LIMIT),
        ...(entry.text.length > CONTENT_LIMIT ? { truncated: true } : {}),
      },
      ...(result.requestId ? { requestId: result.requestId } : {}),
    };
  }

  async read(request: WebReadRequest): Promise<WebReadResponse> {
    if (
      !Array.isArray(request.urls) ||
      !request.urls.length ||
      request.urls.length > 5
    ) {
      throw new WebAccessError(
        "SpecStream reads require 1–5 public URLs.",
        "validation",
      );
    }
    if (
      [request.depth, request.chunksPerSource].some(
        (value) => value !== undefined,
      ) ||
      (request.query !== undefined &&
        (request.wholePage ||
          !request.query.trim() ||
          request.query.length > 2_000))
    ) {
      throw new WebAccessError(
        "SpecStream reads accept a query of at most 2,000 characters for passages, and no depth or chunksPerSource.",
        "validation",
      );
    }
    const urls = [...new Set(request.urls.map(normalizePublicWebUrl))];
    const pages: (WebSourceRecord | undefined)[] = new Array(urls.length);
    const failures: (WebReadFailure | undefined)[] = new Array(urls.length);
    const requestIds: (string | undefined)[] = new Array(urls.length);
    let next = 0;
    let stopped: string | undefined;
    // One page per call: a whole page can be large, and the transport keeps
    // at most 1 MiB of each response.
    const worker = async () => {
      while (next < urls.length) {
        if (request.signal?.aborted) {
          throw new WebAccessError(
            "SpecStream request was cancelled.",
            "cancelled",
          );
        }
        const index = next++;
        const url = urls[index];
        if (stopped) {
          failures[index] = { url, error: stopped };
          continue;
        }
        try {
          const read = await this.readPage(url, request);
          pages[index] = read.page;
          requestIds[index] = read.requestId;
        } catch (error) {
          if (request.signal?.aborted)
            throw new WebAccessError(
              "SpecStream request was cancelled.",
              "cancelled",
            );
          failures[index] = {
            url,
            error:
              error instanceof WebAccessError
                ? error.message
                : "SpecStream could not read this page.",
          };
          if (
            error instanceof WebAccessError &&
            ["authentication", "quota", "rate_limit"].includes(error.code)
          ) {
            stopped =
              "Remaining SpecStream reads were not attempted after a key, balance or rate limit error.";
          }
        }
      }
    };
    await Promise.all([worker(), worker()]);
    return {
      provider: "specstream",
      ...(request.query ? { query: request.query } : {}),
      pages: pages.filter((page): page is WebSourceRecord => Boolean(page)),
      failedResults: failures.filter((failure): failure is WebReadFailure =>
        Boolean(failure),
      ),
      requestIds: requestIds.filter((id): id is string => Boolean(id)),
    };
  }

  async getUsage(): Promise<WebAccessUsageSnapshot> {
    throw new WebAccessError(
      "SpecStream usage is not available in this integration.",
      "validation",
    );
  }
}
