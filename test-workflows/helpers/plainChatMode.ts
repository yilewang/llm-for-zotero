/**
 * Runs the calling suite in plain Chat mode.
 *
 * Agent mode is on by default, so a suite that exercises the plain-chat send
 * path says so: this turns Agent mode off before the suite's own hooks run
 * and restores the earlier value after it. Call it first inside `describe`,
 * never at file level, where Mocha would apply it to every bundled file.
 */
declare const Zotero: any;

const AGENT_MODE_PREF = "extensions.zotero.llmforzotero.enableAgentMode";

export function usePlainChatMode(): void {
  let saved: unknown;
  before(function () {
    saved = Zotero.Prefs.get(AGENT_MODE_PREF, true);
    Zotero.Prefs.set(AGENT_MODE_PREF, false, true);
  });
  after(function () {
    if (saved === undefined) Zotero.Prefs.clear(AGENT_MODE_PREF, true);
    else Zotero.Prefs.set(AGENT_MODE_PREF, saved, true);
  });
}
