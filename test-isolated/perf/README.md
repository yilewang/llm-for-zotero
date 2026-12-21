# Answer presentation

Run in the disposable scaffold profile with no provider credentials or model calls.

```sh
LLM_FOR_ZOTERO_ANSWER_BENCH=1 LLM_FOR_ZOTERO_TEST_ENTRIES=test-isolated/perf/answerPresentation npm run test:workflow
```

Save `.scaffold/test/data/answer-presentation.json` before starting the next workflow. Require a passing test and 30 samples for each of the five answers. Repeat on separate launches with the same Zotero build and answer width. Compare the median and 95th percentile for each case separately.

The workflow loads two fictional PDFs and prepares the native sidebar before timing. It rotates five completed answers, discards three warm-up rounds, and checks the rendered elements. The interactive answer uses the same prose with an added example. The workflow changes the example input and checks its output on every replay.

- `layoutMs` includes synchronous answer rendering and a forced layout read.
- Both fictional passages must be located on their source PDF pages before timing. Check `paired` in the JSON to distinguish separate cards (0) from a verified comparison on every replay (30).
- `readyMs` measures from the same start through the first subsequent animation callback with the answer present. For HTML it also waits for frame fitting and the example's initial computed output. This is a frame-based observation, not a display paint timestamp.
- For comparable token counts, encode each raw `examples[].text` and the separate `formatGuidance` string with the same identified tokenizer outside Zotero. The synthetic passage IDs can vary across runs. Report the range when they do.

These measurements exclude model generation, retrieval, streaming and network time. Use provider-reported usage and an actual turn trace for end-to-end cost and latency.

# Startup and opening chat

Run these measurements separately in a disposable scaffold profile. Save each JSON file from `.scaffold/test/data/` before launching the next workflow. Use the same Zotero version, initial data, and window size for both builds.

```sh
LLM_FOR_ZOTERO_STARTUP_BENCH=1 LLM_FOR_ZOTERO_TEST_ENTRIES=test-isolated/perf/startup npm run test:workflow
LLM_FOR_ZOTERO_OPENING_BENCH=1 LLM_FOR_ZOTERO_TEST_ENTRIES=test-isolated/perf/opening npm run test:workflow
```

- `startup-bench.json` contains the logged lifecycle phases and five separate compilation samples of the test bundle. The phase sum includes waiting for Zotero. Compiling the test bundle is a diagnostic only. Time the packaged script at bootstrap to evaluate release build changes.
- `chat-opening.json` measures the first frame with a visible, enabled composer bound to the selected paper. Each surface opens six times. Run zero is the first open in the workflow. Subsequent opens reuse the same paper. The workflow injects one letter per frame and checks the draft after each input and again after opening has settled. `inputMs` measures synchronous dispatch and `frameMs` includes waiting for the next frame.

# Native Chat memory comparison

This opt-in workload uses a fresh scaffold profile and synthetic PDF/chat fixtures.
It never calls a model provider and never opens the normal Zotero library.
Configure the Zotero binary in `.env` before running it.

```sh
node scripts/measure-chat-memory.mjs baseline 3
# Apply the production change, keeping the measurement workload identical.
node scripts/measure-chat-memory.mjs optimized 3
```

Each run opens and closes one warmup reader, measures eight further reader cycles, then streams 40 ordinary Chat turns of 120 deterministic chunks each.
The runner rejects incomplete workloads and refuses to overwrite an existing run log.
It overrides the scaffold's broad shutdown command so only the process launched by that run is terminated.
Do not run another native suite in the same checkout, edit the measured source, or run heavy jobs during a comparison.

Results are saved under `tmp/issue-469/<label>/`:

- `metadata.json` records the base commit, measured source hash, host, and workload.
- `production.diff` records tracked source changes, including the shared instrumentation.
- `run-N.json` records the built bundle hash, exact memory samples in bytes, panel counts, and rendering measurements.
- `run-N-rss.json` records primary-process resident memory sampled externally every 200 ms.
- `run-N.log` records native workflow execution and failures.

Compare repeated runs using the median and minimum/maximum, including growth from each run's own warm baseline.
Allocated heap, JavaScript GC heap, and resident memory describe different quantities and must be reported separately.
Samples labeled `post-gc` wait for Gecko's memory-minimization callback; samples labeled `pre-gc` do not trigger collection.
The sampled RSS maximum is a lower bound on the true peak, not a continuous profiler measurement.
Resident memory includes Zotero/PDF rendering and native allocations; it is not plugin-exclusive RAM.
Refresh-call timing excludes scheduled rendering work, while frame latency includes scheduling but does not establish compositor completion.
The default native suite separately checks ordinary Chat's rendering and lifecycle invariants in `chatRenderingReuse.workflow.test.ts`.

# Chat history search

```sh
LLM_FOR_ZOTERO_HISTORY_SEARCH_BENCH=1 LLM_FOR_ZOTERO_HISTORY_SEARCH_SIZES=100,500,1000 LLM_FOR_ZOTERO_TEST_ENTRIES=test-isolated/perf/historySearch npm run test:workflow
```

This measures the panel's search over synthetic saved chats, including result preparation. It checks that a common term returns every matching conversation even when the result exceeds the cache size and that a missing term clears the results. The timed searches use a warmed index. See `history-search-bench.json` in the scaffold data directory. Menu painting and the typing debounce are outside this measurement.

# Library search latency

This opt-in workload measures how long library retrieval takes on a synthetic library, before and after a production change.
It builds 500 invented papers in a fresh scaffold profile (by default 80 % with a MinerU cache, 20 % plain PDF only), files them into a `Bench` collection and the first 30 into `Bench-30`, and runs 12 fixed queries twice: a cold pass, then a warm pass in the same order.
Cold means no paper text is loaded this session: before every cold query the workload clears the loaded paper text and the retrieval candidate cache (`clearPaperTextCacheForBench`).
The warm pass repeats the same queries without clearing, and each row records `cacheCleared`.
It never calls a model provider and never opens the normal Zotero library.
The workload lives in `test-isolated/perf/librarySearch/` because the scaffold treats each test entry as a directory; the runner points the entry at that folder so the chat memory workload does not run with it.
The test skips itself unless `LLM_FOR_ZOTERO_SEARCH_BENCH=1`, which the runner sets.
Configure the Zotero binary in `.env` (or `ZOTERO_PLUGIN_ZOTERO_BIN_PATH`) before running it.

```sh
node scripts/measure-library-search.mjs before 3
# Apply the production change, keeping the measurement workload identical.
node scripts/measure-library-search.mjs after-text 3
node scripts/compare-library-search.mjs before after-text
# A user who never ran MinerU: every paper is a plain PDF.
node scripts/measure-library-search.mjs before-pdf 3 500 1
```

The runner's arguments are `<label> [runs=3] [papers=500] [pdfShare=0.2]`.
`papers` is useful for a quick smoke run; `pdfShare` is the share of papers that are plain PDFs with no MinerU cache (0 to 1), passed to the workload as `LLM_FOR_ZOTERO_SEARCH_BENCH_PDF_SHARE` and recorded in `metadata.json`.
A 500-paper run can take 30 to 60 minutes; start it detached and poll the log.

Results are saved under `tmp/library-search-bench/<label>/`:

- `metadata.json` records the commit, measured source hash, host, and workload.
- `production.diff` records tracked source changes.
- `run-N.json` records per-query elapsed time, retrieval phase timings and counters, corpus build time, index build time and status, and in-process resident memory before and after the index build.
- `run-N-rss.json` records primary-process resident memory sampled externally every 200 ms.
- `run-N.log` records native workflow execution and failures.

`recall@5` is the share of queries whose planted paper is among the top five paper matches, and `snippetHit` is the share whose planted sentence appears in a returned snippet (whitespace collapsed on both sides).
Both are planted-fact hit rates for retrieval; they do not measure LLM answer quality.
The comparison reports medians across runs; the sampled RSS maximum is a lower bound on the true peak.

## Real-library ranking check

The synthetic corpus measures latency, but its planted facts are keyword-exact, so it cannot show how the index ranks real papers.
`scripts/library-index-benchmark.ts` builds the library text index in an in-memory SQLite database from the MinerU caches of a real Zotero data directory, outside Zotero, and compares its ranking with today's per-paper ranking.

```sh
npx tsx scripts/library-index-benchmark.ts --data-dir "$HOME/Zotero" --ids <50+ ids with a MinerU full.md> \
    --queries tmp/real-queries.txt [--expected tmp/real-expected.txt]
```

`--queries` holds one query per line; the optional `--expected` file holds, per query line, the comma-separated attachment ids a reader would accept as the top paper.
Per query it prints the wall time of each path, overlap@8 of (paper, chunk) pairs, the top paper of each path and whether they agree, then a summary line and a Markdown table.
Today's path has no cross-paper full-text score, so the baseline orders every paper's candidates by their per-paper BM25 score; the index scores the same chunks with library-wide document frequencies, which is expected to move the top paper when a term is rare inside one paper but common across the library.
The data directory is read-only: it uses the same copy-on-write overlay as `scripts/retrieval-benchmark.ts` (`installBenchmarkGlobals`).

# Paper switch latency

This opt-in workload measures what happens when you click from one paper to another in the library while the chat pane is open.
It creates two papers in a fresh scaffold profile, seeds each with the same number of chat turns (20 by default), opens the chat pane, and switches between the two papers.
Four warmup switches load both conversations; the measured switches follow.
It never calls a model provider and never opens the normal Zotero library.
The test skips itself unless `LLM_FOR_ZOTERO_PAPER_SWITCH_BENCH=1`, which the runner sets.

```sh
node scripts/measure-paper-switch.mjs before 3
# Apply the production change, keeping the measurement workload identical.
node scripts/measure-paper-switch.mjs after 3
```

The runner's arguments are `<label> [runs=3] [switches=20] [turns=20]`.
The runner measures each part of a switch independently.

- `selectMs` measures the time spent awaiting `selectItem`.
- `latestMs` ends when the newest answer first appears in the DOM, which can precede paint.
- In schema 2, `visibleMs` ends when the newest answer intersects the chat viewport. Schema 1 waited for the entire history.
- `drawnMessages` records how many messages are mounted after settling. The workflow checks every question is available in the turn navigator and requests the first turn after timing to verify the full conversation.
- `settledMs` ends at the last panel mutation before 400 ms of quiet.
- `panelRebuilds` counts insertions of a new panel root.
- `chatDraws` counts insertions of the newest answer. Progressive insertion of older batches does not inflate it.

Results are saved under `tmp/paper-switch-bench/<label>/`, with `summary.json` holding the median, minimum and maximum of each value over all runs.

# Pop-out window conversation switch latency

This opt-in workload measures how long it takes to switch conversations from the sidebar of the pop-out window.
It seeds two long, rich chats (40 and 120 turns, with math, tables and code) in a fresh scaffold profile and switches between them.
It never calls a model provider and never opens the normal Zotero library.
The test skips itself unless `LLM_FOR_ZOTERO_STANDALONE_SWITCH_BENCH=1`.

```sh
LLM_FOR_ZOTERO_STANDALONE_SWITCH_BENCH=1 LLM_FOR_ZOTERO_TEST_ENTRIES=test-isolated/perf/standaloneSwitch npm run test:workflow
```

The test records when the newest answer appears and waits for 300 ms of quiet before switching again. It verifies that the navigator has every question. Older messages wait until the reader scrolls or jumps to them. `messagesBeforeClick` and `drawnMessages` record how many messages were mounted before and after switching. After the last timed switch the test jumps to the first turn, checks the full message count and returns to the bottom.
After the final 120-turn paper switch, `resizes` records 16 changes between one and six lines. Each sample includes handler time, four frame intervals, and the actual composer height. Compare the longest interval per resize to catch work that runs after the input handler returns.
The test checks content, draft text, and resizing without asserting machine-specific timings.
Results are saved to `standalone-switch-timing.json` in the scaffold data directory (`.scaffold/test/data/`).
