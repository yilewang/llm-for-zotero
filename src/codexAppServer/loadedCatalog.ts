/**
 * The thinking levels of the models in the Codex catalog loaded last, kept
 * apart from the loader so readers can look them up without pulling in the
 * Codex client. The loader records each catalog it loads
 * (`loadCodexAppServerModelCatalog`); a Codex chat loads one before its first
 * turn and the model menu loads one when it opens.
 */

const effortsByModel = new Map<string, string[]>();

/** Records a loaded catalog's levels, replacing the last one's. */
export function recordLoadedCodexModelEfforts(
  models: ReadonlyArray<{ model: string; supportedReasoningEfforts: string[] }>,
): void {
  effortsByModel.clear();
  for (const entry of models)
    effortsByModel.set(entry.model.trim().toLowerCase(), [
      ...entry.supportedReasoningEfforts,
    ]);
}

/**
 * The levels the last loaded catalog lists for `model`, as Codex names
 * them; [] for a model it does not list, or before any catalog loaded.
 */
export function getLoadedCodexModelEfforts(model: string): string[] {
  return effortsByModel.get(model.trim().toLowerCase()) || [];
}
