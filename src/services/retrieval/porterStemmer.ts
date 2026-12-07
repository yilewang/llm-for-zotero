/**
 * The English Porter stemmer (M.F. Porter, "An algorithm for suffix
 * stripping", Program 14(3), 1980), written out by hand so retrieval needs no
 * dependency. It follows Porter's own reference implementation, which differs
 * from the paper in two documented rules: step 2 maps "-bli" (not only
 * "-abli") to "-ble", and adds "-logi" → "-log".
 *
 * Input is one lowercase ASCII word ([a-z]+). Words of one or two letters are
 * returned unchanged, as in the reference. The output is an index term, not a
 * word ("happy" → "happi"): never show it to a reader.
 */

type StemRule = readonly [string, string];

const STEP2_RULES: Readonly<Record<number, readonly StemRule[]>> = {
  97 /* a */: [
    ["ational", "ate"],
    ["tional", "tion"],
  ],
  99 /* c */: [
    ["enci", "ence"],
    ["anci", "ance"],
  ],
  101 /* e */: [["izer", "ize"]],
  103 /* g */: [["logi", "log"]],
  108 /* l */: [
    ["bli", "ble"],
    ["alli", "al"],
    ["entli", "ent"],
    ["eli", "e"],
    ["ousli", "ous"],
  ],
  111 /* o */: [
    ["ization", "ize"],
    ["ation", "ate"],
    ["ator", "ate"],
  ],
  115 /* s */: [
    ["alism", "al"],
    ["iveness", "ive"],
    ["fulness", "ful"],
    ["ousness", "ous"],
  ],
  116 /* t */: [
    ["aliti", "al"],
    ["iviti", "ive"],
    ["biliti", "ble"],
  ],
};

const STEP3_RULES: Readonly<Record<number, readonly StemRule[]>> = {
  101 /* e */: [
    ["icate", "ic"],
    ["ative", ""],
    ["alize", "al"],
  ],
  105 /* i */: [["iciti", "ic"]],
  108 /* l */: [
    ["ical", "ic"],
    ["ful", ""],
  ],
  115 /* s */: [["ness", ""]],
};

const STEP4_SUFFIXES: Readonly<Record<number, readonly string[]>> = {
  97 /* a */: ["al"],
  99 /* c */: ["ance", "ence"],
  101 /* e */: ["er"],
  105 /* i */: ["ic"],
  108 /* l */: ["able", "ible"],
  110 /* n */: ["ant", "ement", "ment", "ent"],
  115 /* s */: ["ism"],
  116 /* t */: ["ate", "iti"],
  117 /* u */: ["ous"],
  118 /* v */: ["ive"],
  122 /* z */: ["ize"],
};

function isVowelCode(code: number): boolean {
  return (
    code === 97 /* a */ ||
    code === 101 /* e */ ||
    code === 105 /* i */ ||
    code === 111 /* o */ ||
    code === 117 /* u */
  );
}

/**
 * Iterative consonant predicate (O(1) stack even on inputs like "y".repeat(20000)):
 * "y" is a consonant at index 0, otherwise the negation of the preceding position.
 */
function isConsonant(s: string, index: number): boolean {
  let i = index;
  let flip = false;
  while (i >= 0) {
    const code = s.charCodeAt(i);
    if (code === 121 /* y */) {
      if (i === 0) return !flip;
      flip = !flip;
      i -= 1;
      continue;
    }
    const base = !isVowelCode(code);
    return flip ? !base : base;
  }
  return !flip;
}

/** Measure m of s[0..end]: number of vowel-consonant sequences. */
function measureOf(s: string, end: number): number {
  let n = 0;
  let i = 0;
  while (true) {
    if (i > end) return n;
    if (!isConsonant(s, i)) break;
    i += 1;
  }
  i += 1;
  while (true) {
    while (true) {
      if (i > end) return n;
      if (isConsonant(s, i)) break;
      i += 1;
    }
    i += 1;
    n += 1;
    while (true) {
      if (i > end) return n;
      if (!isConsonant(s, i)) break;
      i += 1;
    }
    i += 1;
  }
}

function hasVowelInStem(s: string, end: number): boolean {
  for (let i = 0; i <= end; i += 1) {
    if (!isConsonant(s, i)) return true;
  }
  return false;
}

function isDoubleConsonant(s: string, i: number): boolean {
  return i >= 1 && s.charCodeAt(i) === s.charCodeAt(i - 1) && isConsonant(s, i);
}

function isCvc(s: string, i: number): boolean {
  if (
    i < 2 ||
    !isConsonant(s, i) ||
    isConsonant(s, i - 1) ||
    !isConsonant(s, i - 2)
  ) {
    return false;
  }
  const code = s.charCodeAt(i);
  return code !== 119 /* w */ && code !== 120 /* x */ && code !== 121 /* y */;
}

function applyFirstRule(
  s: string,
  rules: readonly StemRule[] | undefined,
): string {
  if (!rules) return s;
  for (let r = 0; r < rules.length; r += 1) {
    const [suffix, replacement] = rules[r];
    if (s.endsWith(suffix)) {
      const stemEnd = s.length - suffix.length - 1;
      if (measureOf(s, stemEnd) > 0) {
        return s.slice(0, stemEnd + 1) + replacement;
      }
      return s;
    }
  }
  return s;
}

export function porterStem(word: string): string {
  if (word.length <= 2) return word;
  let s = word;

  // Step 1ab: plurals and -ed / -ing.
  if (s.charCodeAt(s.length - 1) === 115 /* s */) {
    if (s.endsWith("sses")) s = s.slice(0, -2);
    else if (s.endsWith("ies")) s = `${s.slice(0, -3)}i`;
    else if (s.charCodeAt(s.length - 2) !== 115 /* s */) s = s.slice(0, -1);
  }
  if (s.endsWith("eed")) {
    if (measureOf(s, s.length - 4) > 0) s = s.slice(0, -1);
  } else {
    const edStemLen = s.endsWith("ed")
      ? s.length - 2
      : s.endsWith("ing")
        ? s.length - 3
        : -1;
    if (edStemLen >= 0 && hasVowelInStem(s, edStemLen - 1)) {
      s = s.slice(0, edStemLen);
      if (s.endsWith("at")) s += "e";
      else if (s.endsWith("bl")) s += "e";
      else if (s.endsWith("iz")) s += "e";
      else if (isDoubleConsonant(s, s.length - 1)) {
        const ch = s.charCodeAt(s.length - 2);
        if (ch !== 108 /* l */ && ch !== 115 /* s */ && ch !== 122 /* z */) {
          s = s.slice(0, -1);
        }
      } else if (measureOf(s, s.length - 1) === 1 && isCvc(s, s.length - 1)) {
        s += "e";
      }
    }
  }

  // Step 1c: a terminal y becomes i when the stem has a vowel.
  if (s.endsWith("y") && hasVowelInStem(s, s.length - 2)) {
    s = `${s.slice(0, -1)}i`;
  }

  // Step 2: double suffixes to single ones.
  if (s.length >= 2) {
    s = applyFirstRule(s, STEP2_RULES[s.charCodeAt(s.length - 2)]);
  }

  // Step 3: -ic-, -full, -ness and the like.
  if (s.length >= 1) {
    s = applyFirstRule(s, STEP3_RULES[s.charCodeAt(s.length - 1)]);
  }

  // Step 4: drop -ant, -ence and the like when the measure is above 1.
  if (s.length >= 2) {
    const penult = s.charCodeAt(s.length - 2);
    let stemLen = -1;
    if (penult === 111 /* o */) {
      if (s.endsWith("ion") && s.length >= 4) {
        const prev = s.charCodeAt(s.length - 4);
        if (prev === 115 /* s */ || prev === 116 /* t */) {
          stemLen = s.length - 3;
        }
      } else if (s.endsWith("ou")) {
        stemLen = s.length - 2;
      }
    } else {
      const suffixes = STEP4_SUFFIXES[penult];
      if (suffixes) {
        for (let i = 0; i < suffixes.length; i += 1) {
          const suffix = suffixes[i];
          if (s.endsWith(suffix)) {
            stemLen = s.length - suffix.length;
            break;
          }
        }
      }
    }
    if (stemLen >= 0 && measureOf(s, stemLen - 1) > 1) {
      s = s.slice(0, stemLen);
    }
  }

  // Step 5: a final -e, and -ll to -l, when the measure allows.
  if (s.length >= 1 && s.charCodeAt(s.length - 1) === 101 /* e */) {
    const measure = measureOf(s, s.length - 1);
    if (measure > 1 || (measure === 1 && !isCvc(s, s.length - 2))) {
      s = s.slice(0, -1);
    }
  }
  if (
    s.length >= 2 &&
    s.charCodeAt(s.length - 1) === 108 /* l */ &&
    isDoubleConsonant(s, s.length - 1) &&
    measureOf(s, s.length - 1) > 1
  ) {
    s = s.slice(0, -1);
  }

  return s;
}
