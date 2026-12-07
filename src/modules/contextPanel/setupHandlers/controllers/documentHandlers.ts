/**
 * Listeners one window document needs once, however many chat panels it
 * shows: the first panel to ask attaches them and the last one to go
 * removes them.
 *
 * The count lives in this module, so it belongs to one plugin instance.
 * After an update the new instance attaches its own listeners, and the old
 * instance's are removed when its panels are disposed at shutdown. (A flag
 * kept on the document instead outlived the old instance, so the new one
 * skipped attaching and the old code kept answering.)
 */

type Held = { count: number; detach: () => void };

const heldByDocument = new WeakMap<Document, Map<string, Held>>();

/**
 * Holds the listeners named `key` on `doc`, attaching them with `attach`
 * (which returns how to detach them) if no panel holds them yet. Call the
 * returned function once when the panel goes.
 */
export function holdDocumentHandlers(
  doc: Document,
  key: string,
  attach: () => () => void,
): () => void {
  let held = heldByDocument.get(doc);
  if (!held) {
    held = new Map();
    heldByDocument.set(doc, held);
  }
  let entry = held.get(key);
  if (!entry) {
    entry = { count: 0, detach: attach() };
    held.set(key, entry);
  }
  entry.count += 1;
  const own = entry;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    own.count -= 1;
    if (own.count > 0 || held!.get(key) !== own) return;
    held!.delete(key);
    own.detach();
  };
}
