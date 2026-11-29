import { TURN_SAFETY_LIMITS, type TurnSafetyLimits } from "./turnBoundary";
/**
 * The user-facing copy of Rule 3's per-turn safety limits. The UI stores one
 * number per pref, in the unit named here; `readTurnSafetyLimits` translates
 * them into the milliseconds and counts the boundary uses.
 */
export type TurnSafetyPrefKey = "wallClockMinutes";

export type TurnSafetyPrefSpec = {
  key: TurnSafetyPrefKey;
  pref: string;
  min: number;
  max: number;
  defaultValue: number;
  elementSuffix: string;
};

const WALL_CLOCK_MINUTE_MS = 60_000;

export const TURN_SAFETY_PREF_SPECS: readonly TurnSafetyPrefSpec[] =
  Object.freeze([
    Object.freeze({
      key: "wallClockMinutes" as const,
      pref: "agentTurnSafetyWallClockMinutes",
      min: 1,
      max: 10_080,
      defaultValue: Math.round(
        TURN_SAFETY_LIMITS.wallClockMs / WALL_CLOCK_MINUTE_MS,
      ),
      elementSuffix: "original-agent-wall-clock-limit",
    }),
  ]);

/** An absent or malformed value uses the shipped default; a number is clamped. */
export function normalizeTurnSafetyPref(
  spec: TurnSafetyPrefSpec,
  raw: unknown,
): number {
  const value = typeof raw === "string" && !raw.trim() ? NaN : Number(raw);
  if (!Number.isFinite(value)) return spec.defaultValue;
  return Math.min(spec.max, Math.max(spec.min, Math.round(value)));
}

export function readTurnSafetyPref(
  spec: TurnSafetyPrefSpec,
  getNumber: (key: string) => number | null,
): number {
  return normalizeTurnSafetyPref(spec, getNumber(spec.pref));
}

/**
 * The limits the runtime is built with. A fresh install, and a broken pref,
 * both resolve to `TURN_SAFETY_LIMITS` rather than an unbounded turn.
 */
export function readTurnSafetyLimits(
  getNumber: (key: string) => number | null,
): TurnSafetyLimits {
  const spec = TURN_SAFETY_PREF_SPECS[0];
  return {
    modelCalls: TURN_SAFETY_LIMITS.modelCalls,
    inputTokens: TURN_SAFETY_LIMITS.inputTokens,
    wallClockMs: readTurnSafetyPref(spec, getNumber) * WALL_CLOCK_MINUTE_MS,
  };
}
