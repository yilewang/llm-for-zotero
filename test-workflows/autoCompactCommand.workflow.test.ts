import { assert } from "chai";
import type {
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

/**
 * /autocompact, typed in the composer: it shows or changes when the chat's
 * runtime compacts on its own, answers with a divider like the one /compact
 * leaves, and never starts a turn. The built-in agent keeps the value as
 * typed; Claude Code keeps it in its own auto-compact preferences; Codex
 * and Antigravity compact on their own, so they have nothing to set.
 */
const PREF_PREFIX = "extensions.zotero.llmforzotero";
const PREFS = {
  enableAgentMode: true,
  enableClaudeCodeMode: true,
  enableCodexAppServerMode: true,
  enableAntigravityMode: true,
  conversationSystem: "upstream",
  agentAutoCompact: "",
  claudeCodeAutoCompact: false,
  claudeCodeAutoCompactThreshold: 50,
};

const pref = (key: string) => Zotero.Prefs.get(`${PREF_PREFIX}.${key}`, true);

async function withPrefs<T>(task: () => Promise<T>): Promise<T> {
  const previous = new Map<string, unknown>();
  for (const [key, value] of Object.entries(PREFS)) {
    const fullKey = `${PREF_PREFIX}.${key}`;
    previous.set(fullKey, Zotero.Prefs.get(fullKey, true));
    Zotero.Prefs.set(fullKey, value as string | number | boolean, true);
  }
  try {
    return await task();
  } finally {
    for (const [fullKey, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear?.(fullKey, true);
      else Zotero.Prefs.set(fullKey, value as string | number | boolean, true);
    }
  }
}

describe("workflow: /autocompact", function () {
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

  const openChat = async (system: string) => {
    fixture = await api.createPaperWithPdfFixture({
      title: `Auto-compact ${system}`,
    });
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    const picked = await api.pickPanelRuntime(panel.panelId, system as never);
    assert.equal(picked.conversationSystem, system);
    return panel.panelId;
  };
  const lastDivider = (result: {
    dividers: Array<{ label: string; hint: string }>;
  }) => result.dividers[result.dividers.length - 1];

  it("1. the built-in agent: sets, shows, refuses and turns off the threshold, without a turn, and the dividers stay after a reopen", async function () {
    await withPrefs(async () => {
      const panelId = await openChat("upstream");
      const menu = await api.openSlashMenuInPanel(panelId, { text: "/" });
      const compact = menu.titles.indexOf("/compact");
      assert.isAtLeast(compact, 0, JSON.stringify(menu.titles));
      assert.equal(
        menu.titles[compact + 1],
        "/autocompact",
        JSON.stringify(menu.titles),
      );
      await api.closeAtPickerInPanel(panelId);

      const set = await api.runComposerCommandInPanel(
        panelId,
        "/autocompact 60k",
      );
      assert.isFalse(set.reachedModel);
      assert.equal(set.composer, "");
      // The send's "Preparing attached context…" does not stay behind.
      assert.equal(set.statusText, "Ready");
      assert.match(
        lastDivider(set).label,
        /^Auto-compact set to 60k · \d+% of .+’s \d+k context$/,
      );
      assert.equal(pref("agentAutoCompact"), "60000");

      const shown = await api.runComposerCommandInPanel(
        panelId,
        "/autocompact",
      );
      assert.isFalse(shown.reachedModel);
      assert.match(lastDivider(shown).label, /^Auto-compact at 60k · /);
      assert.equal(
        lastDivider(shown).hint,
        "Change it with /autocompact 150k, 70% or off",
      );

      const refused = await api.runComposerCommandInPanel(
        panelId,
        "/autocompact 5%",
      );
      assert.equal(
        lastDivider(refused).label,
        "Use a size like 120k, a share from 30% to 95%, or off",
      );
      assert.equal(pref("agentAutoCompact"), "60000");

      const share = await api.runComposerCommandInPanel(
        panelId,
        "/autocompact 70%",
      );
      assert.match(
        lastDivider(share).label,
        /^Auto-compact set to 70% · \d+k of /,
      );
      assert.equal(pref("agentAutoCompact"), "70%");

      const off = await api.runComposerCommandInPanel(
        panelId,
        "/autocompact off",
      );
      assert.equal(lastDivider(off).label, "Auto-compact off");
      assert.equal(
        lastDivider(off).hint,
        "When the chat no longer fits, it stops and suggests /compact",
      );
      assert.equal(pref("agentAutoCompact"), "off");
      assert.lengthOf(off.dividers, 5, JSON.stringify(off.dividers));

      // The built-in chat store keeps them as dividers, not answers.
      const reopened = await api.reloadPanelChatFromStore(panelId);
      assert.deepEqual(reopened, off.dividers);
    });
  });

  it("2. Claude Code: a size becomes its auto-compact percent, and the divider stays after a reopen", async function () {
    await withPrefs(async () => {
      const panelId = await openChat("claude_code");
      const menu = await api.openSlashMenuInPanel(panelId, { text: "/" });
      assert.include(menu.titles, "/autocompact", JSON.stringify(menu.titles));
      await api.closeAtPickerInPanel(panelId);

      const set = await api.runComposerCommandInPanel(
        panelId,
        "/autocompact 60%",
      );
      assert.isFalse(set.reachedModel);
      assert.match(
        lastDivider(set).label,
        /^Auto-compact set to 60% · \d+k of Claude Code’s \d+k context$/,
      );
      assert.equal(pref("claudeCodeAutoCompact"), true);
      assert.equal(pref("claudeCodeAutoCompactThreshold"), 60);

      const high = await api.runComposerCommandInPanel(
        panelId,
        "/autocompact 90%",
      );
      assert.match(lastDivider(high).label, /^Auto-compact set to 80% · /);
      assert.equal(
        lastDivider(high).hint,
        "Claude Code takes 30% to 80%; above that it compacts on its own",
      );
      assert.equal(pref("claudeCodeAutoCompactThreshold"), 80);

      const off = await api.runComposerCommandInPanel(
        panelId,
        "/autocompact off",
      );
      assert.equal(lastDivider(off).label, "Auto-compact off");
      assert.equal(
        lastDivider(off).hint,
        "Claude Code still compacts on its own when its context is full",
      );
      assert.equal(pref("claudeCodeAutoCompact"), false);

      const reopened = await api.reloadPanelChatFromStore(panelId);
      assert.deepEqual(reopened, off.dividers);
    });
  });

  for (const [system, answer] of [
    ["codex", "Codex compacts on its own; there is no threshold to set"],
    [
      "antigravity",
      "Antigravity manages its own context; there is no threshold to set",
    ],
  ] as const) {
    it(`3. ${system}: no menu row, and a typed command says there is nothing to set`, async function () {
      await withPrefs(async () => {
        const panelId = await openChat(system);
        const menu = await api.openSlashMenuInPanel(panelId, { text: "/" });
        assert.notInclude(
          menu.titles,
          "/autocompact",
          JSON.stringify(menu.titles),
        );
        await api.closeAtPickerInPanel(panelId);
        const result = await api.runComposerCommandInPanel(
          panelId,
          "/autocompact 70%",
        );
        assert.isFalse(result.reachedModel);
        assert.equal(lastDivider(result).label, answer);
        assert.equal(pref("agentAutoCompact"), "");
      });
    });
  }
});
