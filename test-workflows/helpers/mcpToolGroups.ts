declare const Zotero: any;

/**
 * An outside MCP client sees only the tool groups the user turned on
 * (`mcpToolGroups`, default "core,literature"). Tests that call the server as
 * an outside client and need write or agent tools turn those groups on for
 * their suite, as a user would in settings, and put the pref back afterwards.
 */
const MCP_TOOL_GROUPS_PREF = "extensions.zotero.llmforzotero.mcpToolGroups";

export function useMcpToolGroups(groups: string): void {
  let previous: unknown;
  before(function () {
    previous = Zotero.Prefs.get(MCP_TOOL_GROUPS_PREF, true);
    Zotero.Prefs.set(MCP_TOOL_GROUPS_PREF, groups, true);
  });
  after(function () {
    if (previous === undefined) Zotero.Prefs.clear(MCP_TOOL_GROUPS_PREF, true);
    else Zotero.Prefs.set(MCP_TOOL_GROUPS_PREF, previous, true);
  });
}

/** Sets the groups for one block of code, restoring them afterwards. */
export async function withMcpToolGroups<T>(
  groups: string,
  run: () => Promise<T>,
): Promise<T> {
  const previous = Zotero.Prefs.get(MCP_TOOL_GROUPS_PREF, true);
  Zotero.Prefs.set(MCP_TOOL_GROUPS_PREF, groups, true);
  try {
    return await run();
  } finally {
    if (previous === undefined) Zotero.Prefs.clear(MCP_TOOL_GROUPS_PREF, true);
    else Zotero.Prefs.set(MCP_TOOL_GROUPS_PREF, previous, true);
  }
}
