import { getWebChatTargetByModelName } from "../webchat/types";
import { recognizeModelMaker } from "../modelCapabilities";

/** A model's name without the owner and route a gateway writes before it. */
export function shortModelName(entry: {
  model: string;
  displayModelLabel?: string;
  authMode?: string;
}): string {
  if (entry.authMode === "webchat") {
    const target = getWebChatTargetByModelName(entry.model);
    if (target) return target.label;
  }
  const label = entry.displayModelLabel || entry.model || "default";
  return label.split("/").pop()?.trim() || label;
}

/**
 * How a model reads in the list of a provider that serves several makers:
 * its name without the maker, which its group already says ("Google: Gemini 3
 * Pro"), and what still tells it apart, such as a paid route or an owner whose
 * maker is unknown.
 */
export function describeResoldModel(
  model: string,
  name: string,
): { name: string; details: string[] } {
  return {
    name: name.replace(/^[^:/]+: /, ""),
    details: [
      /^pro\//i.test(model) ? "Pro" : "",
      recognizeModelMaker(model).owner || "",
    ].filter(Boolean),
  };
}

/** Whether every word of the search occurs in the text. */
export function matchesModelSearch(text: string, search: string): boolean {
  const lower = text.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => lower.includes(word));
}
