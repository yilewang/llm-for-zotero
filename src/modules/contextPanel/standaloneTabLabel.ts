export type StandalonePaperTabLabel = "Paper chat" | "Web chat";

export function resolveStandalonePaperTabLabel(options?: {
  isWebChat?: boolean;
}): StandalonePaperTabLabel {
  return options?.isWebChat ? "Web chat" : "Paper chat";
}
