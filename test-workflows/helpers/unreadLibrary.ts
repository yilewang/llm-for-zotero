declare const Zotero: any;

/**
 * Puts a library back in the state Zotero starts in: its items are known by
 * id but not read into memory. Zotero reads a group library's items only when
 * something first needs them, usually a click on the library. Until then
 * `Zotero.Items.get` and an item's fields and child items throw
 * UnloadedDataException.
 */
export async function forgetLibraryItems(libraryID: number): Promise<void> {
  const ids: number[] = await Zotero.Items.getAll(libraryID, false, true, true);
  for (const id of ids) delete Zotero.Items._objectCache[id];
  const library = Zotero.Libraries.get(libraryID);
  library._dataLoaded.item = false;
  delete library._dataLoadedDeferreds.item;
}

/** Whether Zotero has read the library's items in this session. */
export function isLibraryRead(libraryID: number): boolean {
  return Boolean(Zotero.Libraries.get(libraryID).getDataLoaded("item"));
}
