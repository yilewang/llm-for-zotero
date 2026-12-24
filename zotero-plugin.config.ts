import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { defineConfig } from "zotero-plugin-scaffold";
import pkg from "./package.json";
import { writeClaudeBridgeNotices } from "./scripts/claude-bridge-notices.mjs";
import { findPrefClassificationProblems } from "./scripts/check-pref-classification";
import { writeVendorAssets } from "./scripts/vendor-assets.mjs";
import { patchGeneratedFileTracker } from "./scripts/workflow-test-file-tracker.mjs";
import { patchGeneratedWorkflowTestReporter } from "./scripts/workflow-test-reporter.mjs";
import { applyWorkflowTestSelection } from "./scripts/workflow-test-selection.mjs";

const webChatLiveTestsEnabled = process.env.LLM_FOR_ZOTERO_WEBCHAT_LIVE === "1";
// Live agent tests call a real model with the user's own credentials, so they
// are opt-in: they cost money and need network, which a default test run
// should never assume.
const agentLiveTestsEnabled = process.env.LLM_FOR_ZOTERO_AGENT_LIVE === "1";
const testHttpPort = process.env.LLM_FOR_ZOTERO_TEST_HTTP_PORT;
// The bridge bundles cc-llm4zotero-adapter, relicensed from MIT to AGPL with
// permission; the relicense notice and the MIT text travel with every copy.
const claudeBridgeNotice = readFileSync(
  "packages/claude-bridge/NOTICE",
  "utf8",
).trim();
const claudeBridgeMitLicense = readFileSync(
  "packages/claude-bridge/LICENSE-MIT",
  "utf8",
).trim();
const workflowTestsEnabled =
  webChatLiveTestsEnabled ||
  agentLiveTestsEnabled ||
  process.env.LLM_FOR_ZOTERO_WORKFLOW_TESTS === "1";

export default defineConfig({
  source: ["src", "addon"],
  dist: ".scaffold/build",
  name: pkg.config.addonName,
  id: pkg.config.addonID,
  namespace: pkg.config.addonRef,
  // Every build, betas included, lets Zotero update it from the stable
  // list only. Betas are offered by the plugin itself, from update-beta.json,
  // while the user has "Get beta versions" on; turning that off then really
  // stops betas, and the next stable still reaches people on a beta.
  updateURL:
    "https://github.com/{{owner}}/{{repo}}/releases/download/release/update.json",
  xpiDownloadLink:
    "https://github.com/{{owner}}/{{repo}}/releases/download/v{{version}}/{{xpiName}}.xpi",

  build: {
    hooks: {
      // Every preference needs a sync class before anything is built.
      "build:init": () => {
        const problems = findPrefClassificationProblems(process.cwd());
        if (problems.length) {
          throw new Error(
            `Preferences without a sync class in src/services/sync/prefClassification.ts:\n  - ${problems.join("\n  - ")}`,
          );
        }
      },
      // Runs once the files under addon/ are copied to the build folder.
      "build:copyAssets": async (ctx) => {
        await writeVendorAssets(join(ctx.dist, "addon/content/vendor"));
      },
      // Runs before the XPI is packed, so the notices ship inside it.
      "build:bundle": async () => {
        await writeClaudeBridgeNotices();
      },
    },
    assets: ["addon/**/*.*"],
    define: {
      ...pkg.config,
      author: pkg.author,
      description: pkg.description,
      homepage: pkg.homepage,
      buildVersion: pkg.version,
      buildTime: "{{buildTime}}",
    },
    fluent: {
      prefixFluentMessages: false,
    },
    prefs: {
      prefix: pkg.config.prefsPrefix,
    },
    esbuildOptions: [
      {
        entryPoints: ["src/index.ts"],
        // Zotero loads the main script synchronously during bootstrap. Keep
        // release builds small and retain function names for error reports.
        ...(process.env.NODE_ENV === "production"
          ? { minify: true, keepNames: true, lineLimit: 1000 }
          : {}),
        define: {
          // Embed the picker and its icons for the reader and note frames,
          // which do not load the panel stylesheet.
          __modelPickerStyles__: JSON.stringify(
            buildSync({
              entryPoints: ["addon/content/modelPicker.css"],
              bundle: true,
              write: false,
              minify: true,
              loader: { ".svg": "dataurl" },
            }).outputFiles[0].text,
          ),
          __env__: `"${process.env.NODE_ENV}"`,
          __behaviorSuiteRequest__: JSON.stringify(
            process.env.LLM_FOR_ZOTERO_BEHAVIOR_REQUEST || "",
          ),
        },
        bundle: true,
        target: "firefox115",
        loader: { ".md": "text" },
        outfile: `.scaffold/build/addon/content/scripts/${pkg.config.addonRef}.js`,
      },
      {
        entryPoints: ["src/utils/pdfSplitterWorker.ts"],
        bundle: true,
        target: "firefox115",
        outfile: ".scaffold/build/addon/content/scripts/pdfSplitterWorker.js",
      },
      {
        entryPoints: ["src/services/quotes/quoteValidationWorker.ts"],
        bundle: true,
        target: "firefox115",
        outfile:
          ".scaffold/build/addon/content/scripts/quoteValidationWorker.js",
      },
      {
        // Packs, reads and hashes the sync files off Zotero's main thread.
        entryPoints: ["src/services/sync/syncWorker.ts"],
        bundle: true,
        target: "firefox115",
        outfile: ".scaffold/build/addon/content/scripts/syncWorker.js",
      },
      {
        // The Claude Code bridge runs under the user's Node, not in Zotero.
        // The plugin copies this file out of the XPI and starts it with Node
        // only while Claude Code mode is on (src/claudeCode/bridgeProcess.ts).
        // The SDK's 250 MB per-platform Claude binary stays out of the XPI:
        // the bridge runs the user's own `claude`.
        entryPoints: ["packages/claude-bridge/bin/start-bridge-server.ts"],
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node18",
        define: {
          __CLAUDE_BRIDGE_VERSION__: JSON.stringify(pkg.version),
        },
        banner: {
          js: [
            `/*! ${claudeBridgeNotice}\n\n${claudeBridgeMitLicense}\n*/`,
            "import { createRequire as __bridgeCreateRequire } from 'node:module'; const require = __bridgeCreateRequire(import.meta.url);",
          ].join("\n"),
        },
        outfile: ".scaffold/build/addon/content/claude-bridge/bridge.mjs",
      },
    ],
  },

  test: {
    // Tests must never probe or announce the user's own old bridge on port 19787.
    prefs: {
      "extensions.zotero.llmforzotero.claudeCodeLegacyDaemonCheck": false,
      "extensions.zotero.llmforzotero.claudeCodeLegacyDaemonNoticeShown": true,
      // The startup benchmark reads the early lifecycle trace from Debug.get().
      ...(process.env.LLM_FOR_ZOTERO_STARTUP_BENCH === "1"
        ? { "extensions.zotero.debug.store": true }
        : {}),
      // The scaffold gives every test Zotero the same HTTP port (23124), so
      // two runs at once would clash. The workflow runner picks a free one.
      ...(testHttpPort
        ? { "extensions.zotero.httpServer.port": Number(testHttpPort) }
        : {}),
      // A window that is not in front gets one frame a second and slow
      // timers. With several test Zoteros open at once, only one window can
      // be in front, so run the others at full speed too.
      "layout.throttled_frame_rate": 60,
      "dom.min_background_timeout_value": 4,
      "dom.timeout.enable_budget_timer_throttling": false,
      // A test Zotero must not download and stage an app update: the next
      // quit would replace the Zotero the tests are pinned to.
      "app.update.auto": false,
      "app.update.enabled": false,
    },
    entries:
      process.env.LLM_FOR_ZOTERO_TEST_ENTRIES ||
      (agentLiveTestsEnabled
        ? "test-live/agent"
        : webChatLiveTestsEnabled
          ? "test-live/webchat"
          : workflowTestsEnabled
            ? "test-workflows"
            : "test"),
    ...(workflowTestsEnabled
      ? {
          // Every selected test runs, so one failure does not hide the rest.
          // The runner's --bail stops at the first failure instead.
          abortOnFail: process.env.LLM_FOR_ZOTERO_WORKFLOW_BAIL === "1",
          // A live agent turn does real model round trips and real library
          // writes, so it needs far longer than a UI workflow test.
          mocha: {
            timeout:
              webChatLiveTestsEnabled || agentLiveTestsEnabled ? 720000 : 30000,
          },
          watch: false,
        }
      : {}),
    hooks: {
      "test:init": async () => {
        if (process.env.LLM_FOR_ZOTERO_MINERU_RESTART_PHASE === "resume") {
          await cp(
            ".scaffold/mineru-restart/data-snapshot",
            ".scaffold/test/data",
            { recursive: true },
          );
        }
        // A live QA run can answer from a copy of the user's own data
        // directory (zotero.sqlite, storage, MinerU and embedding caches)
        // instead of the empty scaffold profile. The copy is what the run
        // writes to, so the original library is never touched.
        const snapshot = process.env.LLM_FOR_ZOTERO_QA_DATA_SNAPSHOT;
        if (snapshot) {
          await cp(snapshot, ".scaffold/test/data", { recursive: true });
        }
        // Test-only: a run can start from a saved profile prefs.js, such as
        // the one an earlier phase of a DB upgrade test left behind. The
        // scaffold keeps the prefs it finds in the profile and adds its own.
        const prefsSnapshot = process.env.LLM_FOR_ZOTERO_PROFILE_PREFS_SNAPSHOT;
        if (prefsSnapshot) {
          await cp(prefsSnapshot, ".scaffold/test/profile/prefs.js");
        }
      },
      "test:bundleTests": async () => {
        await patchGeneratedWorkflowTestReporter();
        await applyWorkflowTestSelection();
        await patchGeneratedFileTracker();
      },
    },
    waitForPlugin: `() => Zotero.${pkg.config.addonInstance}.data.initialized`,
  },

  // If you need to see a more detailed log, uncomment the following line:
  // logLevel: "trace",
});
