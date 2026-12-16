// Measurement only (stage-1 speed survey): reads the startup phase timings the
// plugin logged during this launch and times how long the engine takes to
// compile the shipped script. No model calls, no user library.
import { assert } from "chai";

declare const Zotero: any;
declare const Services: any;
declare const ChromeUtils: any;
declare const IOUtils: any;
declare const PathUtils: any;

const enabled = Services.env.get("LLM_FOR_ZOTERO_STARTUP_BENCH") === "1";

describe("measurement: plugin startup", function () {
  this.timeout(300000);

  it("records startup phases and script compile time", async function () {
    if (!enabled) {
      this.skip();
      return;
    }
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    assert.isTrue(Zotero.Debug.storing, "the startup log is being recorded");
    const debugText: string = await Zotero.Debug.get();
    const lines = debugText.split("\n");
    const phases: { label: string; ms: number }[] = [];
    for (const line of lines) {
      const match = line.match(/LLM startup: (.+) finished in (\d+)ms/);
      if (match) phases.push({ label: match[1], ms: Number(match[2]) });
    }
    const url = "chrome://llmforzotero/content/scripts/llmforzotero.js";
    const compileMs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      await ChromeUtils.compileScript(url);
      compileMs.push(Math.round((performance.now() - start) * 10) / 10);
    }
    assert.includeMembers(
      phases.map(({ label }) => label),
      ["Zotero readiness", "main window panel registration"],
      "the trace spans plugin startup",
    );
    const report = {
      phases,
      phaseTotalMs: phases.reduce((sum, phase) => sum + phase.ms, 0),
      compileMs,
      debugLineCount: lines.length,
    };
    await IOUtils.writeUTF8(
      PathUtils.join(Zotero.DataDirectory.dir, "startup-bench.json"),
      JSON.stringify(report, null, 2),
    );
  });
});
