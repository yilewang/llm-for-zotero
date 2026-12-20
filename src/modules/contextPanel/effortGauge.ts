/**
 * The effort gauge: the icon a collapsed effort button shows. Its needle
 * points further right for more effort, so a narrow composer still shows
 * the level. Every runtime's level maps onto the same six positions.
 */
export type EffortGaugeLevel =
  | "auto"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

const GAUGE_STEPS: EffortGaugeLevel[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/** Map custom levels such as Off and On to positions on the trigger dial. */
export function effortGaugeLevel(
  value: string,
  levels: readonly { value: string }[],
): EffortGaugeLevel {
  const key = value.trim().toLowerCase();
  switch (key) {
    case "":
    case "auto":
      return "auto";
    case "minimal":
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
      return "high";
    case "xhigh":
      return "xhigh";
    case "max":
    case "ultra":
      return "max";
  }
  // Spread unfamiliar labels over the dial in the order the model offers them.
  const choices = levels.filter((level) => level.value !== "auto");
  const index = choices.findIndex(
    (level) => level.value.trim().toLowerCase() === key,
  );
  if (index < 0) return "auto";
  const fraction = choices.length > 1 ? index / (choices.length - 1) : 0.5;
  return GAUGE_STEPS[Math.round(fraction * (GAUGE_STEPS.length - 1))];
}
