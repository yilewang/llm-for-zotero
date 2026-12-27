export type ZoteroTabsState = {
  selectedID?: string | number;
  selectedType?: string;
  _tabs?: Array<{ id?: string | number; type?: string; data?: any }>;
};

export function getActiveReaderForSelectedTab(): any | null {
  const selectedTabId = getZoteroTabsState()?.selectedID ?? null;
  if (selectedTabId === null) return null;
  return (
    (
      Zotero as unknown as {
        Reader?: { getByTabID?: (id: string | number) => any };
      }
    ).Reader?.getByTabID?.(selectedTabId) || null
  );
}

export function getAllOpenReaders(): any[] {
  const readers = (
    Zotero as unknown as {
      Reader?: { _readers?: unknown[] };
    }
  ).Reader?._readers;
  return Array.isArray(readers) ? readers.filter(Boolean) : [];
}

function isTabsState(value: unknown): value is ZoteroTabsState {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    "selectedID" in obj || "selectedType" in obj || Array.isArray(obj._tabs)
  );
}

export function getZoteroTabsState(): ZoteroTabsState | null {
  const candidates: unknown[] = [
    (Zotero as unknown as { Tabs?: ZoteroTabsState }).Tabs,
  ];

  let mainWindow: any = null;
  try {
    mainWindow = Zotero.getMainWindow?.() || null;
  } catch (_error) {
    void _error;
  }
  if (mainWindow) {
    candidates.push(mainWindow.Zotero?.Tabs);
    candidates.push(mainWindow.Zotero_Tabs);
    candidates.push(mainWindow.Tabs);
  }

  let activePaneWindow: any = null;
  try {
    const activePane = Zotero.getActiveZoteroPane?.() as
      | { document?: Document }
      | null
      | undefined;
    activePaneWindow = activePane?.document?.defaultView || null;
  } catch (_error) {
    void _error;
  }
  if (activePaneWindow) {
    candidates.push(activePaneWindow.Zotero?.Tabs);
    candidates.push(activePaneWindow.Zotero_Tabs);
  }

  let anyMainWindow: any = null;
  try {
    const windows = Zotero.getMainWindows?.() || [];
    anyMainWindow = windows[0] || null;
  } catch (_error) {
    void _error;
  }
  if (anyMainWindow) {
    candidates.push(anyMainWindow.Zotero?.Tabs);
    candidates.push(anyMainWindow.Zotero_Tabs);
  }

  try {
    const wmRecent = (Services as any).wm?.getMostRecentWindow?.(
      "navigator:browser",
    ) as any;
    candidates.push(wmRecent?.Zotero?.Tabs);
    candidates.push(wmRecent?.Zotero_Tabs);
  } catch (_error) {
    void _error;
  }
  try {
    const wmAny = (Services as any).wm?.getMostRecentWindow?.("") as any;
    candidates.push(wmAny?.Zotero?.Tabs);
    candidates.push(wmAny?.Zotero_Tabs);
  } catch (_error) {
    void _error;
  }

  const globalAny = globalThis as any;
  candidates.push(globalAny.Zotero_Tabs);
  candidates.push(globalAny.window?.Zotero_Tabs);

  return candidates.find(isTabsState) ?? null;
}

/**
 * The attachment ids of the open reader tabs, in tab-bar order. Unloaded
 * reader tabs (restored but not yet shown) count as open.
 */
export function getOpenReaderTabAttachmentIds(): number[] {
  const ids: number[] = [];
  for (const tab of getZoteroTabsState()?._tabs || []) {
    if (!tab?.type?.startsWith("reader")) continue;
    const itemId = Number(tab.data?.itemID);
    if (!Number.isFinite(itemId) || itemId <= 0) continue;
    if (!ids.includes(itemId)) ids.push(Math.floor(itemId));
  }
  return ids;
}
