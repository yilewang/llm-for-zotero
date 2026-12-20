/**
 * Reads every item of a library, after Zotero has read that library.
 *
 * Zotero reads My Library at startup, but a group library's items only when
 * something first needs them, usually a click on the group. Before that,
 * `Zotero.Items.getAll` hands back items whose fields and child items are not
 * in memory, and the first use of one throws UnloadedDataException. Zotero's
 * own code waits with `waitForDataLoad("item")` before a whole-library read,
 * and so does this. Every whole-library read in the plugin goes through here,
 * so none of them depends on the user having opened the group first.
 */
export async function readLibraryItems(
  libraryID: number,
  options: { topLevelOnly: boolean; includeDeleted?: boolean },
): Promise<Zotero.Item[]> {
  const library = Zotero.Libraries.get(libraryID);
  if (!library) return [];
  await library.waitForDataLoad("item");
  return Zotero.Items.getAll(
    libraryID,
    options.topLevelOnly,
    options.includeDeleted === true,
    false,
  );
}

/**
 * Makes Zotero read the libraries that hold the given items.
 *
 * An item number that did not come from Zotero's own screen in this session
 * (a pinned paper, a number the agent kept from an earlier turn) may belong
 * to a group Zotero has not read yet, and `Zotero.Items.get` then throws
 * "Item N not yet loaded". Zotero's PDF reader asks for the item's library
 * before it opens an item; this is the same step for the plugin. Numbers
 * that are not items are ignored.
 */
export async function readLibrariesOfItems(
  itemIDs: Iterable<number>,
): Promise<void> {
  const libraryIDs = new Set<number>();
  for (const itemID of itemIDs) {
    if (!Number.isInteger(itemID) || itemID <= 0) continue;
    const found = Zotero.Items.getLibraryAndKeyFromID(itemID);
    if (found && found.libraryID) libraryIDs.add(found.libraryID);
  }
  for (const libraryID of libraryIDs) {
    const library = Zotero.Libraries.get(libraryID);
    if (library && !library.getDataLoaded("item")) {
      await library.waitForDataLoad("item");
    }
  }
}
