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

/**
 * The gauge position for a runtime's effort value. Levels above XHigh
 * (Max, Ultra) share the last position; Auto and anything unknown point
 * straight up.
 */
export function effortGaugeLevel(
  value: string | null | undefined,
): EffortGaugeLevel {
  switch ((value || "").trim().toLowerCase()) {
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
    default:
      return "auto";
  }
}
