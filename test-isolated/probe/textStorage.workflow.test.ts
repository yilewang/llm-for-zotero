// Probe (stage-2 storage rules): what Zotero's database gives back for text
// that holds U+0000 or an unpaired surrogate. No model calls, no user library.
import { assert } from "chai";

declare const Zotero: any;
declare const Services: any;
declare const IOUtils: any;
declare const PathUtils: any;

const enabled = Services.env.get("LLM_FOR_ZOTERO_TEXT_PROBE") === "1";

describe("probe: unusual characters in stored text", function () {
  it("records what the database returns", async function () {
    if (!enabled) {
      this.skip();
      return;
    }
    await Zotero.DB.queryAsync(
      "CREATE TABLE IF NOT EXISTS llm_probe_text (id INTEGER PRIMARY KEY, x TEXT)",
    );
    const samples = ["plain", "a\u0000b", "\u0000", "a\ud800b", "end\u0000"];
    const results: unknown[] = [];
    for (const [id, sample] of samples.entries()) {
      await Zotero.DB.queryAsync(
        "INSERT OR REPLACE INTO llm_probe_text (id, x) VALUES (?, ?)",
        [id, sample],
      );
      const rows = await Zotero.DB.queryAsync(
        "SELECT x, LENGTH(x) AS n, HEX(x) AS h FROM llm_probe_text WHERE id = ?",
        [id],
      );
      results.push({
        saved: JSON.stringify(sample),
        loaded: JSON.stringify(rows[0].x),
        same: rows[0].x === sample,
        sqlLength: rows[0].n,
        hex: rows[0].h,
      });
    }
    await Zotero.DB.queryAsync("DROP TABLE llm_probe_text");
    await IOUtils.writeUTF8(
      PathUtils.join(Zotero.DataDirectory.dir, "text-probe.json"),
      JSON.stringify(results, null, 2),
    );
    assert.lengthOf(results, samples.length);
  });
});
