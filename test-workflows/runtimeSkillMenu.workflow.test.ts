import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

/**
 * The composer's skill menu on every runtime. The reader types "/" (or "$")
 * in a Claude Code, Antigravity or Codex chat, sees the installed skills,
 * picks one, and the send carries it as the turn's forced skill. What each
 * runtime then does with a forced skill is checked where its prompt is
 * assembled (runtimePromptParity, antigravityTurn).
 */
const PREF_PREFIX = "extensions.zotero.llmforzotero";
const ALL_RUNTIME_PREFS = {
  enableAgentMode: true,
  enableClaudeCodeMode: true,
  enableCodexAppServerMode: true,
  enableAntigravityMode: true,
  conversationSystem: "upstream",
};

const SKILL_ID = "compare-papers";

async function withPrefs<T>(
  prefs: Record<string, unknown>,
  task: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, unknown>();
  for (const [key, value] of Object.entries(prefs)) {
    const fullKey = `${PREF_PREFIX}.${key}`;
    previous.set(fullKey, Zotero.Prefs.get(fullKey, true));
    Zotero.Prefs.set(fullKey, value as string | number | boolean, true);
  }
  try {
    return await task();
  } finally {
    for (const [fullKey, value] of previous) {
      if (value === undefined) {
        Zotero.Prefs.clear?.(fullKey, true);
      } else {
        Zotero.Prefs.set(fullKey, value as string | number | boolean, true);
      }
    }
  }
}

/**
 * Skills sit under their own "Skills" label, and "Base actions" follows them
 * directly above the base items: no section's rows run into another's.
 */
function assertSectionOrder(rows: string[], label: string): void {
  const message = `${label}: ${JSON.stringify(rows)}`;
  const skillsLabel = rows.indexOf("section:Skills");
  const baseLabel = rows.indexOf("section:Base actions");
  const skills = rows
    .map((row, index) => (row.startsWith("skill:") ? index : -1))
    .filter((index) => index >= 0);
  const bases = rows
    .map((row, index) => (row === "base" ? index : -1))
    .filter((index) => index >= 0);
  assert.isAtLeast(skillsLabel, 0, `Skills label shows; ${message}`);
  assert.isAtLeast(baseLabel, 0, `Base actions label shows; ${message}`);
  assert.isNotEmpty(skills, message);
  assert.isNotEmpty(bases, message);
  // Skills label, then only skills, then Base actions, then base items.
  assert.deepEqual(
    skills,
    Array.from({ length: skills.length }, (_, i) => skillsLabel + 1 + i),
    `the skills follow their label directly; ${message}`,
  );
  assert.equal(
    baseLabel,
    skills[skills.length - 1] + 1,
    `Base actions follows the last skill; ${message}`,
  );
  assert.isAbove(
    bases[0],
    baseLabel,
    `base items follow their label; ${message}`,
  );
  assert.isTrue(
    rows.slice(baseLabel + 1).every((row) => row === "base" || row === "item"),
    `nothing from another section sits among the base items; ${message}`,
  );
}

describe("workflow: skill menu on every runtime", function () {
  this.timeout(120000);

  let api: WorkflowTestApi;
  let fixture: WorkflowTestFixture | null = null;

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;
    await api.reset();
  });

  afterEach(async function () {
    if (fixture) await api.cleanupFixture(fixture);
    fixture = null;
    await api.reset();
  });

  for (const system of [
    "claude_code",
    "antigravity",
    "codex",
    "upstream",
  ] as const) {
    it(`shows the skills on ${system}, and a picked skill goes with the send`, async function () {
      await withPrefs(ALL_RUNTIME_PREFS, async () => {
        fixture = await api.createPaperWithPdfFixture({
          title: `Skill Menu ${system}`,
        });
        const panel = await api.renderPanelForItem(fixture.parentItemId);
        const picked = await api.pickPanelRuntime(panel.panelId, system);
        assert.equal(picked.conversationSystem, system);

        const slash = await api.openSlashMenuInPanel(panel.panelId, {
          text: "/",
        });
        assert.isTrue(slash.open, `${system}: the "/" menu opens`);
        assertSectionOrder(slash.rows, system);
        // Claude Code and Antigravity load their own commands after the
        // menu opens and re-render that section; the order must hold.
        await Zotero.Promise.delay(1500);
        const settled = await api.openSlashMenuInPanel(panel.panelId, {
          text: "/",
        });
        assertSectionOrder(settled.rows, `${system} after its commands load`);
        assert.include(slash.skillIds, SKILL_ID, `${system}: "/" lists skills`);

        const dollar = await api.openSlashMenuInPanel(panel.panelId, {
          text: "$compare",
          pickSkillId: SKILL_ID,
        });
        assert.include(
          dollar.skillIds,
          SKILL_ID,
          `${system}: "$" lists skills`,
        );
        assert.equal(
          dollar.commandChip,
          `/${SKILL_ID}`,
          `${system}: the chip shows`,
        );

        const send = await api.ask(panel.panelId, "Compare the two methods.");
        assert.deepEqual(send.forcedSkillIds, [SKILL_ID], system);
      });
    });
  }
});
