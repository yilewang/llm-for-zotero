/**
 * Which library items are versions of one work, such as a preprint and its
 * journal version. Items are marked as one work, never merged: each keeps its
 * own row and passages, so every claim stays linked to the passage it came
 * from.
 */

/** Lowercase a DOI and strip nested `doi:` / resolver-URL prefixes idempotently. */
export function normalizeDoi(value: unknown): string {
  let current = String(value || "")
    .trim()
    .toLowerCase();
  while (current) {
    const next = current
      .replace(/^doi:\s*/, "")
      .replace(/^https?:\/\/(?:dx\.)?doi\.org\//, "")
      .trim();
    if (next === current) break;
    current = next;
  }
  return current;
}

/**
 * Bare, version-free arXiv id from an id, `arXiv:` form or arxiv.org
 * abs/pdf/html URL; empty when the value is not an arXiv id. Versions of one
 * paper share an id, so they match and dedupe as one paper.
 */
export function normalizeArxivId(value: unknown): string {
  const id = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[?#].*$/, "")
    .replace(/^arxiv:\s*/, "")
    .replace(
      /^(?:https?:\/\/)?(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf|html)\//,
      "",
    )
    .replace(/\/+$/, "")
    .replace(/\.pdf$/, "")
    .replace(/v\d+$/, "");
  return /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?\/\d{7})$/.test(id) ? id : "";
}

export type PaperWorkFacts = {
  itemId: number;
  title?: string;
  /** The first creator's last name (or single-field name). */
  firstCreatorLastName?: string;
  year?: string;
  doi?: string;
  url?: string;
  /** Zotero's Extra field, which may hold `DOI:` and `arXiv:` lines. */
  extra?: string;
};

/** Titles shorter than this (before any subtitle) never group by title. */
const MIN_TITLE_TOKENS = 4;
/** A CJK title needs at least this many letters to group. */
const MIN_CJK_TITLE_CHARS = 8;
/** A preprint and its journal version may be dated this many years apart. */
const MAX_YEAR_GAP = 2;

function unicodeTokens(value: unknown): string[] {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** The DOI and version-free arXiv keys an item names in any of its fields. */
function strongKeys(paper: PaperWorkFacts): string[] {
  const keys = new Set<string>();
  const extra = String(paper.extra || "");
  const dois = [
    paper.doi,
    ...Array.from(extra.matchAll(/^\s*doi:\s*(\S+)/gim), (match) => match[1]),
  ];
  const arxivSources: unknown[] = [
    paper.url,
    ...Array.from(extra.matchAll(/arxiv:\s*([^\s\]]+)/gi), (match) => match[1]),
  ];
  for (const value of dois) {
    const doi = normalizeDoi(value);
    if (!doi) continue;
    keys.add(`doi:${doi}`);
    arxivSources.push(doi.match(/^10\.48550\/arxiv\.(.+)$/)?.[1]);
  }
  for (const value of arxivSources) {
    const arxiv = normalizeArxivId(value);
    if (arxiv) keys.add(`arxiv:${arxiv}`);
  }
  return Array.from(keys);
}

/**
 * The title-and-creator key used when no identifier links two items: the
 * title before any ":" subtitle (the full title if that is too short), of at
 * least MIN_TITLE_TOKENS tokens, or a CJK title of MIN_CJK_TITLE_CHARS
 * letters, plus the first creator's last name. Empty when either part is missing, so a
 * title alone never groups.
 */
function titleCreatorKey(paper: PaperWorkFacts): string {
  const creator = unicodeTokens(paper.firstCreatorLastName).join("");
  if (!creator) return "";
  const title = String(paper.title || "");
  if (
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
      title,
    )
  ) {
    // CJK titles have no spaces: key on their letters and digits.
    const letters = unicodeTokens(title).join("");
    return Array.from(letters).length >= MIN_CJK_TITLE_CHARS
      ? `${letters}|${creator}`
      : "";
  }
  let tokens = unicodeTokens(title.split(":")[0]);
  // A short main title ("BERT: Pre-training of ...") falls back to the full title.
  if (tokens.length < MIN_TITLE_TOKENS) tokens = unicodeTokens(title);
  if (tokens.length < MIN_TITLE_TOKENS) return "";
  return `${tokens.join(" ")}|${creator}`;
}

function yearOf(value: unknown): number | undefined {
  const match = String(value || "").match(/\b(\d{4})\b/);
  return match ? Number(match[1]) : undefined;
}

type TitleForms = {
  full: string;
  main: string;
  subtitle: string;
  hasSubtitle: boolean;
};

/** Normalized full title, main title (before ":" / full-width "：") and subtitle. */
function computeTitleForms(paper: PaperWorkFacts): TitleForms {
  const title = String(paper.title || "").normalize("NFKC");
  const colon = title.indexOf(":");
  const mainTokens = unicodeTokens(colon >= 0 ? title.slice(0, colon) : title);
  const subtitleTokens =
    colon >= 0 ? unicodeTokens(title.slice(colon + 1)) : [];
  const main = mainTokens.join(" ");
  const subtitle = subtitleTokens.join(" ");
  const full = subtitle ? (main ? `${main} ${subtitle}` : subtitle) : main;
  return {
    full,
    main,
    subtitle,
    hasSubtitle: subtitleTokens.length > 0,
  };
}

/** Whether an equal DOI may group two items: their titles and distinct subtitles must not conflict. */
function doiTitlesCompatibleForms(a: TitleForms, b: TitleForms): boolean {
  if (!a.full || !b.full) return false;
  if (a.full === b.full) return true;
  if (a.hasSubtitle && b.hasSubtitle) return false;
  return (
    (!!a.main && (a.main === b.full || a.main === b.main)) ||
    (!!b.main && b.main === a.full)
  );
}

/**
 * Whether two items in one title-and-creator bucket share a work: equal full
 * titles, or at least one of them has no subtitle. Two different subtitles
 * ("Part I. Theory" and "Part II. Experiments") never match.
 */
function titleBucketMatchForms(a: TitleForms, b: TitleForms): boolean {
  return a.full === b.full || !a.hasSubtitle || !b.hasSubtitle;
}

/**
 * Work group ids for items that share a work, keyed by item id; an item no
 * other item shares a work with gets none. Items share a work when they name
 * an equal version-free arXiv id, or an equal DOI with compatible titles, or
 * when their titles (before any subtitle, at least four tokens, and never two
 * different subtitles, even transitively via a subtitle-less copy) and first
 * creators are equal and the years of the whole group stay at most two apart.
 * Grouping is canonicalized by `(year, itemId)` so output is invariant to
 * input permutation. The id names the group's lowest item id.
 */
export function groupPaperWorks(
  papers: readonly PaperWorkFacts[],
): Map<number, string> {
  const n = papers.length;
  const parent = Array.from({ length: n }, (_, index) => index);
  const minYear = papers.map((paper) => yearOf(paper.year));
  const maxYear = [...minYear];
  const formsCache: Array<TitleForms | undefined> = new Array(n);
  const getForms = (index: number): TitleForms => {
    let cached = formsCache[index];
    if (!cached) {
      cached = computeTitleForms(papers[index]);
      formsCache[index] = cached;
    }
    return cached;
  };
  const groupSubtitles = new Map<number, Set<string>>();
  const subtitlesOf = (root: number): Set<string> => {
    let set = groupSubtitles.get(root);
    if (!set) {
      set = new Set<string>();
      const f = getForms(root);
      if (f.hasSubtitle) set.add(f.subtitle);
      groupSubtitles.set(root, set);
    }
    return set;
  };

  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const merge = (left: number, right: number) => {
    const a = find(left);
    const b = find(right);
    if (a === b) return;
    const root = Math.min(a, b);
    const other = Math.max(a, b);
    parent[other] = root;
    const loA = minYear[root];
    const loB = minYear[other];
    minYear[root] =
      loA === undefined ? loB : loB === undefined ? loA : Math.min(loA, loB);
    const hiA = maxYear[root];
    const hiB = maxYear[other];
    maxYear[root] =
      hiA === undefined ? hiB : hiB === undefined ? hiA : Math.max(hiA, hiB);
    const target = subtitlesOf(root);
    const source = subtitlesOf(other);
    for (const s of source) target.add(s);
    groupSubtitles.delete(other);
  };
  /** A title union needs every member within MAX_YEAR_GAP and no two distinct subtitles. */
  const unionByTitle = (left: number, right: number) => {
    const a = find(left);
    const b = find(right);
    if (a === b) return;
    const loA = minYear[a];
    const loB = minYear[b];
    const hiA = maxYear[a];
    const hiB = maxYear[b];
    const low =
      loA === undefined ? loB : loB === undefined ? loA : Math.min(loA, loB);
    const high =
      hiA === undefined ? hiB : hiB === undefined ? hiA : Math.max(hiA, hiB);
    if (low !== undefined && high !== undefined && high - low > MAX_YEAR_GAP) {
      return;
    }
    const subsA = subtitlesOf(a);
    const subsB = subtitlesOf(b);
    if (subsA.size > 0 && subsB.size > 0) {
      for (const sa of subsA) {
        for (const sb of subsB) {
          if (sa !== sb) return;
        }
      }
    }
    merge(a, b);
  };

  // Unify duplicate itemId records first so one itemId never splits across groups.
  const firstByItemId = new Map<number, number>();
  const holdersByKey = new Map<string, number[]>();
  const byTitleCreator = new Map<string, number[]>();
  for (let index = 0; index < n; index += 1) {
    const paper = papers[index];
    const prevSameItem = firstByItemId.get(paper.itemId);
    if (prevSameItem !== undefined) merge(prevSameItem, index);
    else firstByItemId.set(paper.itemId, index);

    for (const key of strongKeys(paper)) {
      let holders = holdersByKey.get(key);
      if (!holders) {
        holders = [];
        holdersByKey.set(key, holders);
      }
      holders.push(index);
    }
    const key = titleCreatorKey(paper);
    if (!key || minYear[index] === undefined) continue;
    let bucket = byTitleCreator.get(key);
    if (!bucket) {
      bucket = [];
      byTitleCreator.set(key, bucket);
    }
    bucket.push(index);
  }

  const sortedStrongKeys = Array.from(holdersByKey.entries()).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  for (const [key, holders] of sortedStrongKeys) {
    if (holders.length < 2) continue;
    if (key.startsWith("arxiv:")) {
      const first = holders[0];
      for (let i = 1; i < holders.length; i += 1) merge(first, holders[i]);
      continue;
    }
    // Canonical order by itemId for deterministic DOI title grouping.
    holders.sort((a, b) => papers[a].itemId - papers[b].itemId);
    // Group by exact full title first in O(K) to avoid O(K^2) scans on big
    // shared proceedings DOIs.
    const byFull = new Map<string, number>();
    const byMainNoSub = new Map<string, number[]>();
    const withSub: number[] = [];
    for (const idx of holders) {
      const f = getForms(idx);
      if (!f.full) continue;
      const existingFull = byFull.get(f.full);
      if (existingFull !== undefined) {
        merge(existingFull, idx);
        continue;
      }
      byFull.set(f.full, idx);
      if (!f.hasSubtitle) {
        const list = byMainNoSub.get(f.main) || [];
        list.push(idx);
        byMainNoSub.set(f.main, list);
      } else {
        withSub.push(idx);
      }
    }
    // Link subtitle-bearing titles to a subtitle-less title with matching main
    // title only when doing so doesn't transitively bridge two distinct subtitles.
    for (const idx of withSub) {
      const f = getForms(idx);
      const matches = byMainNoSub.get(f.main);
      if (!matches) continue;
      for (const plainIdx of matches) {
        if (find(plainIdx) === find(idx)) continue;
        if (!doiTitlesCompatibleForms(getForms(plainIdx), f)) continue;
        const subsPlain = subtitlesOf(find(plainIdx));
        let conflict = false;
        for (const s of subsPlain) {
          if (s !== f.subtitle) {
            conflict = true;
            break;
          }
        }
        if (!conflict) merge(plainIdx, idx);
      }
    }
  }

  const canonicalCompare = (a: number, b: number): number => {
    const ya = minYear[a] ?? Number.POSITIVE_INFINITY;
    const yb = minYear[b] ?? Number.POSITIVE_INFINITY;
    if (ya !== yb) return ya - yb;
    return papers[a].itemId - papers[b].itemId;
  };
  const sortedTitleBuckets = Array.from(byTitleCreator.entries()).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  for (const [, bucket] of sortedTitleBuckets) {
    if (bucket.length < 2) continue;
    bucket.sort(canonicalCompare);
    for (let i = 0; i < bucket.length; i += 1) {
      const left = bucket[i];
      const leftForms = getForms(left);
      for (let j = i + 1; j < bucket.length; j += 1) {
        const right = bucket[j];
        if (find(left) === find(right)) continue;
        if (titleBucketMatchForms(leftForms, getForms(right))) {
          unionByTitle(left, right);
        }
      }
    }
  }

  const members = new Map<number, number[]>();
  for (let index = 0; index < n; index += 1) {
    const root = find(index);
    const list = members.get(root) || [];
    list.push(index);
    members.set(root, list);
  }
  const groups = new Map<number, string>();
  for (const list of members.values()) {
    const itemIds = Array.from(
      new Set(list.map((index) => papers[index].itemId)),
    );
    if (itemIds.length < 2) continue;
    const id = `work-${Math.min(...itemIds)}`;
    for (const itemId of itemIds) groups.set(itemId, id);
  }
  return groups;
}
