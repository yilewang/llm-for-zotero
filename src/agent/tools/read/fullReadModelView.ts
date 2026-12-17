import type { AgentToolModelView } from "../../types";
import type { QuoteCitation } from "../../../shared/types";
import type {
  ExhaustiveSourceChunk,
  FullReadCoverageReceipt,
  FullReadPaperResult,
} from "../../../shared/exhaustiveDocumentReader";
import type { ReaderFallbackNote } from "../../reader/readerFallback";
import { estimateTextTokens } from "../../../utils/modelInputCap";

/** A full paper read, as paper_read returns it and the host stores it. */
export type PaperReadFullResult = {
  mode: "full";
  status: "complete" | "partial" | "unreadable";
  papers: (Omit<FullReadPaperResult, "exactEvidence"> & {
    /** Each chunk with the citation id the host minted from its text. */
    exactEvidence: (ExhaustiveSourceChunk & { quoteCitationId?: string })[];
    displayLabel: string;
  })[];
  /** The records of those ids; the model sees the ids only. */
  quoteCitations: QuoteCitation[];
  coverageReceipt: FullReadCoverageReceipt;
  warnings: string[];
  /** The chosen reader failed for a configuration reason; main model read. */
  readerFallback?: ReaderFallbackNote;
  /** The model that read, when the user picked a reader model. */
  reader?: { route: string; model: string };
};

type Row = Record<string, unknown>;

/**
 * The view a model reads of a full paper read, sized to `roomTokens`.
 *
 * It shows the coverage receipt and, per paper, its read status and each
 * batch digest once; then the papers' chunks, each whole with its quote id,
 * as many as fit. The citation records stay with the host (the run's
 * collector reads the whole result), and the paper rows do not repeat the
 * chunks.
 *
 * `stored` lists the same rows, every chunk under the top-level `evidence`
 * with the shown chunks first, so context_read pages the rest from offset =
 * the number of chunks shown. Rows fill in order (papers, then chunks) and
 * stop at the first that does not fit, so a chunk is never shown for a
 * paper whose row was left out.
 */
export function buildFullReadModelView(params: {
  result: PaperReadFullResult;
  roomTokens: number;
}): AgentToolModelView {
  const { result } = params;
  const paperRows: Row[] = result.papers.map((paper, index) => ({
    paper: index + 1,
    displayLabel: paper.displayLabel,
    paperContext: paper.paperContext,
    status: paper.status,
    processedChunks: paper.processedChunks,
    totalChunks: paper.totalChunks,
    missingChunkRanges: paper.missingChunkRanges,
    digests: paper.digests,
    ...(paper.warnings.length ? { warnings: paper.warnings } : {}),
  }));
  const evidenceRows: Row[] = result.papers.flatMap((paper, index) =>
    paper.exactEvidence.map((chunk) => ({
      paper: index + 1,
      chunkIndex: chunk.chunkIndex,
      ...(chunk.sectionLabel ? { sectionLabel: chunk.sectionLabel } : {}),
      ...(chunk.quoteCitationId
        ? { quoteCitationId: chunk.quoteCitationId }
        : {}),
      text: chunk.text,
    })),
  );
  const base: Row = {
    mode: result.mode,
    status: result.status,
    coverageReceipt: result.coverageReceipt,
    ...(result.warnings.length ? { warnings: result.warnings } : {}),
    ...(result.reader ? { reader: result.reader } : {}),
    ...(result.readerFallback ? { readerFallback: result.readerFallback } : {}),
  };

  let used = tokens(base);
  const fits = (row: Row) => {
    const cost = tokens(row);
    if (used + cost > params.roomTokens) return false;
    used += cost;
    return true;
  };
  let papersShown = 0;
  while (papersShown < paperRows.length && fits(paperRows[papersShown]))
    papersShown += 1;
  let evidenceShown = 0;
  if (papersShown === paperRows.length)
    while (
      evidenceShown < evidenceRows.length &&
      fits(evidenceRows[evidenceShown])
    )
      evidenceShown += 1;

  const omitted: Record<string, number> = {};
  if (papersShown < paperRows.length)
    omitted.papers = paperRows.length - papersShown;
  if (evidenceShown < evidenceRows.length)
    omitted.evidence = evidenceRows.length - evidenceShown;
  return {
    content: {
      ...base,
      papers: paperRows.slice(0, papersShown),
      evidence: evidenceRows.slice(0, evidenceShown),
      ...(Object.keys(omitted).length ? { omitted } : {}),
    },
    stored: { ...base, papers: paperRows, evidence: evidenceRows },
  };
}

function tokens(value: unknown): number {
  return estimateTextTokens(JSON.stringify(value));
}
