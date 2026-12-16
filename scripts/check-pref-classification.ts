/**
 * Fails when a plugin preference has no sync class in
 * src/services/sync/prefClassification.ts.
 *
 * The preferences come from two places:
 *
 * - every `pref("name", …)` in addon/prefs.js;
 * - every name the source spells out in one of the forms below, which covers
 *   the preferences that have no default in addon/prefs.js:
 *     `${config.prefsPrefix}.name`, "extensions.zotero.llmforzotero.name",
 *     somePrefHelper("name"), and a constant whose name contains PREF
 *     (`const LAST_RUNTIME_MODE_PREF_KEY = "lastUsedRuntimeMode"`).
 *
 * A name built at run time from pieces cannot be found this way; such a
 * preference must still be added to the table by hand.
 *
 * It also fails when the table names a preference that has no default and
 * that the source no longer mentions, so the table does not keep stale
 * entries. (The type check refuses a declared name listed twice.)
 *
 * Run by the build (zotero-plugin.config.ts, build:init) and on its own:
 *   npx tsx scripts/check-pref-classification.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  INTERNAL_PREF_SYNC_CLASSES,
  PREF_SYNC_CLASSES,
} from "../src/services/sync/prefClassification";

const PREF_PREFIX = "extensions.zotero.llmforzotero";
/** A second branch with full names, classified in INTERNAL_PREF_SYNC_CLASSES. */
const INTERNAL_PREF = /["'`](extensions\.zotero\.llmForZotero\.[A-Za-z0-9_]+)/g;

/** Helpers that take a preference VALUE, not a name, as first argument. */
const VALUE_ARGUMENT_HELPERS = new Set(["setConversationSystemPref"]);

const NAME = "([A-Za-z][A-Za-z0-9_]*)";
const SOURCE_PATTERNS: RegExp[] = [
  // `${config.prefsPrefix}.name`, but not `${config.prefsPrefix}.name${…}`.
  new RegExp(`prefsPrefix\\}\\.${NAME}(?![A-Za-z0-9_$])`, "g"),
  new RegExp(`["'\`]${PREF_PREFIX.replace(/\./g, "\\.")}\\.${NAME}`, "g"),
  // const LAST_RUNTIME_MODE_PREF_KEY = "lastUsedRuntimeMode"
  new RegExp(
    `\\b[A-Za-z0-9_]*PREF(?!IX)[A-Za-z0-9_]*\\s*(?::\\s*string)?\\s*=\\s*["']${NAME}["']`,
    "g",
  ),
];
const HELPER_CALL = new RegExp(
  `\\b([A-Za-z_]*[Pp]ref[A-Za-z_]*|prefKey)\\(\\s*["']${NAME}["']`,
  "g",
);

function listSourceFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) listSourceFiles(path, files);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      files.push(path);
    }
  }
  return files;
}

function declaredPrefNames(root: string): Set<string> {
  const text = readFileSync(join(root, "addon", "prefs.js"), "utf8");
  return new Set([...text.matchAll(/^pref\("([^"]+)"/gm)].map((m) => m[1]));
}

/** Every preference name the source spells out, with one file using it. */
function sourcePrefNames(root: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const file of listSourceFiles(join(root, "src"))) {
    const text = readFileSync(file, "utf8");
    const where = relative(root, file);
    const add = (name: string) => {
      if (!names.has(name)) names.set(name, where);
    };
    for (const pattern of SOURCE_PATTERNS) {
      for (const match of text.matchAll(pattern)) add(match[1]);
    }
    for (const match of text.matchAll(HELPER_CALL)) {
      if (!VALUE_ARGUMENT_HELPERS.has(match[1])) add(match[2]);
    }
  }
  return names;
}

export function findPrefClassificationProblems(root: string): string[] {
  const problems: string[] = [];
  const classified = new Set(Object.keys(PREF_SYNC_CLASSES));
  const declared = declaredPrefNames(root);
  const used = sourcePrefNames(root);

  for (const name of declared) {
    if (!classified.has(name)) {
      problems.push(`${name} (addon/prefs.js) has no sync class`);
    }
  }
  for (const [name, file] of used) {
    if (!classified.has(name)) {
      problems.push(`${name} (used in ${file}) has no sync class`);
    }
  }
  for (const name of classified) {
    if (!declared.has(name) && !used.has(name)) {
      problems.push(
        `${name} is classified but neither declared in addon/prefs.js nor found in src/`,
      );
    }
  }

  const internalUsed = new Map<string, string>();
  for (const file of listSourceFiles(join(root, "src"))) {
    for (const match of readFileSync(file, "utf8").matchAll(INTERNAL_PREF)) {
      if (!internalUsed.has(match[1])) {
        internalUsed.set(match[1], relative(root, file));
      }
    }
  }
  for (const [name, file] of internalUsed) {
    if (!(name in INTERNAL_PREF_SYNC_CLASSES)) {
      problems.push(`${name} (used in ${file}) has no sync class`);
    }
  }
  for (const name of Object.keys(INTERNAL_PREF_SYNC_CLASSES)) {
    if (!internalUsed.has(name)) {
      problems.push(`${name} is classified but not found in src/`);
    }
  }
  return problems;
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  /check-pref-classification\.ts$/.test(process.argv[1]);

if (isMain) {
  const problems = findPrefClassificationProblems(process.cwd());
  if (problems.length) {
    console.error(
      "Every preference needs a sync class in src/services/sync/prefClassification.ts:",
    );
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(
    `Preference classification OK (${Object.keys(PREF_SYNC_CLASSES).length} preferences).`,
  );
}
