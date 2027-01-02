import type {
  ModelCapabilityRegistry,
  ModelControlPatch,
  ModelReasoningCapability,
  RegistryModelEntry,
} from "./types";
import { lowerTrimmedString } from "../core/values";

export const MODEL_CAPABILITY_REGISTRY_URL =
  "https://raw.githubusercontent.com/yilewang/llm-for-zotero/main/registry/model-capabilities.v1.json";
export const MODEL_CAPABILITY_REGISTRY_MAX_BYTES = 512 * 1024;
export const MODEL_CAPABILITY_MAX_TOKEN_LIMIT = 100_000_000;

const ALLOWED_CONTROL_ROOTS = new Set([
  "reasoning",
  "reasoning_effort",
  "thinking",
  "thinking_config",
  "thinkingConfig",
  "generation_config",
  "generationConfig",
  "output_config",
  "enable_thinking",
  "chat_template_kwargs",
  "extra_body",
  // Ollama's native thinking switch: false | true | "low".."max".
  "think",
]);

const ALLOWED_OMIT_ROOTS = new Set([
  "temperature",
  "top_p",
  "reasoning",
  "reasoning_effort",
  "thinking",
  "thinking_config",
  "generation_config",
  "output_config",
  "enable_thinking",
  "chat_template_kwargs",
  "extra_body",
  "think",
]);
const ALLOWED_INPUT_KEYS = new Set(["text", "image", "video", "pdf"]);
const ALLOWED_FEATURE_KEYS = new Set(["tools", "streaming", "promptCache"]);
const ALLOWED_SAMPLING_KEYS = new Set([
  "temperature",
  "minTemperature",
  "maxTemperature",
  "omitWhenReasoning",
]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== null) {
    if (Object.getPrototypeOf(proto) !== null) return false;
    const ctor = (proto as { constructor?: unknown }).constructor;
    if (
      typeof ctor !== "function" ||
      ctor.prototype !== proto ||
      typeof (proto as { hasOwnProperty?: unknown }).hasOwnProperty !==
        "function"
    ) {
      return false;
    }
  }
  return typeof value.toJSON !== "function";
}

function isPlainArray(value: unknown): value is unknown[] {
  return (
    Array.isArray(value) &&
    typeof (value as { toJSON?: unknown }).toJSON !== "function"
  );
}

function hasForbiddenKeys(value: Record<string, unknown>): boolean {
  return Object.keys(value).some((key) => FORBIDDEN_KEYS.has(key));
}

/** The plugin's one plain-object guard; import it rather than re-typing it. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isSafeTokenLimit(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MODEL_CAPABILITY_MAX_TOKEN_LIMIT
  );
}

function validateJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return typeof value !== "number" || Number.isFinite(value);
  }
  if (isPlainArray(value)) {
    return (
      value.length <= 64 &&
      value.every((entry) => validateJsonValue(entry, depth + 1))
    );
  }
  if (!isPlainObject(value) || Object.keys(value).length > 32) return false;
  return Object.entries(value).every(([key, entry]) => {
    if (key.length > 64 || FORBIDDEN_KEYS.has(key)) return false;
    return validateJsonValue(entry, depth + 1);
  });
}

function validateControlPatch(value: unknown): value is ModelControlPatch {
  if (!isPlainObject(value) || hasForbiddenKeys(value)) return false;
  if (value.body !== undefined) {
    if (!isPlainObject(value.body) || !validateJsonValue(value.body)) {
      return false;
    }
    for (const key of Object.keys(value.body)) {
      if (!ALLOWED_CONTROL_ROOTS.has(key)) return false;
    }
  }
  if (value.omit !== undefined) {
    if (
      !isPlainArray(value.omit) ||
      value.omit.length > 16 ||
      !value.omit.every((entry) => {
        if (typeof entry !== "string" || entry.length > 64) return false;
        const parts = entry.split(".");
        return (
          ALLOWED_OMIT_ROOTS.has(parts[0]) &&
          parts.every((part) => part.length > 0 && !FORBIDDEN_KEYS.has(part))
        );
      })
    ) {
      return false;
    }
  }
  if (
    value.omitTemperature !== undefined &&
    typeof value.omitTemperature !== "boolean"
  ) {
    return false;
  }
  return true;
}

export function validateReasoning(
  value: unknown,
): value is ModelReasoningCapability {
  if (!isPlainObject(value) || hasForbiddenKeys(value)) return false;
  if (
    value.kind !== "unknown" &&
    value.kind !== "none" &&
    value.kind !== "server_default" &&
    value.kind !== "toggle" &&
    value.kind !== "fixed" &&
    value.kind !== "select"
  ) {
    return false;
  }
  if (!isPlainArray(value.options) || value.options.length > 32) return false;
  if (
    value.defaultOptionId !== undefined &&
    (typeof value.defaultOptionId !== "string" ||
      value.defaultOptionId.length > 64)
  ) {
    return false;
  }
  if (value.controls !== undefined && !validateControlPatch(value.controls)) {
    return false;
  }
  return value.options.every((option) => {
    if (!isPlainObject(option) || hasForbiddenKeys(option)) return false;
    if (
      typeof option.id !== "string" ||
      !option.id.trim() ||
      option.id.length > 64 ||
      typeof option.label !== "string" ||
      option.label.length > 128
    ) {
      return false;
    }
    if (option.enabled !== undefined && typeof option.enabled !== "boolean") {
      return false;
    }
    if (
      option.effort !== undefined &&
      (typeof option.effort !== "string" ||
        !/^[a-z][a-z0-9_-]{0,31}$/.test(option.effort))
    )
      return false;
    return (
      option.controls === undefined || validateControlPatch(option.controls)
    );
  });
}

function validateLimits(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  return Object.entries(value).every(([key, entry]) => {
    if (
      key === "contextWindowTokens" ||
      key === "inputTokens" ||
      key === "outputTokens"
    ) {
      return isSafeTokenLimit(entry);
    }
    if (key === "inputLimitIsAuthoritative") return typeof entry === "boolean";
    return false;
  });
}

function validateSampling(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (Object.keys(value).some((key) => !ALLOWED_SAMPLING_KEYS.has(key))) {
    return false;
  }
  if (
    value.temperature !== undefined &&
    value.temperature !== "configurable" &&
    value.temperature !== "fixed" &&
    value.temperature !== "unsupported"
  ) {
    return false;
  }
  for (const key of ["minTemperature", "maxTemperature"]) {
    if (
      value[key] !== undefined &&
      (typeof value[key] !== "number" ||
        !Number.isFinite(value[key]) ||
        value[key] < 0 ||
        value[key] > 2)
    ) {
      return false;
    }
  }
  return (
    value.omitWhenReasoning === undefined ||
    typeof value.omitWhenReasoning === "boolean"
  );
}

function validateBooleanSection(
  value: unknown,
  allowedKeys: Set<string>,
): boolean {
  if (!isPlainObject(value)) return false;
  return Object.entries(value).every(
    ([key, entry]) => allowedKeys.has(key) && typeof entry === "boolean",
  );
}

function validateEntry(value: unknown): value is RegistryModelEntry {
  if (
    !isPlainObject(value) ||
    hasForbiddenKeys(value) ||
    !isPlainObject(value.match) ||
    hasForbiddenKeys(value.match)
  ) {
    return false;
  }
  const match = value.match;
  const hasExact =
    typeof match.exact === "string" && Boolean(match.exact.trim());
  const hasPrefix =
    typeof match.prefix === "string" && Boolean(match.prefix.trim());
  if (hasExact === hasPrefix) return false;
  if (
    match.provider !== undefined &&
    (typeof match.provider !== "string" || match.provider.length > 64)
  ) {
    return false;
  }
  if (
    value.displayName !== undefined &&
    typeof value.displayName !== "string"
  ) {
    return false;
  }
  if (value.limits !== undefined && !validateLimits(value.limits)) return false;
  if (value.reasoning !== undefined && !validateReasoning(value.reasoning))
    return false;
  if (value.sampling !== undefined && !validateSampling(value.sampling)) {
    return false;
  }
  if (
    value.inputs !== undefined &&
    !validateBooleanSection(value.inputs, ALLOWED_INPUT_KEYS)
  ) {
    return false;
  }
  if (
    value.features !== undefined &&
    !validateBooleanSection(value.features, ALLOWED_FEATURE_KEYS)
  ) {
    return false;
  }
  return true;
}

export function cloneRegistry(
  registry: ModelCapabilityRegistry,
): ModelCapabilityRegistry {
  return JSON.parse(JSON.stringify(registry)) as ModelCapabilityRegistry;
}

export function validateRegistry(
  value: unknown,
): ModelCapabilityRegistry | null {
  if (!isPlainObject(value) || hasForbiddenKeys(value)) return null;
  if (value.schemaVersion !== 1) return null;
  if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 0)
    return null;
  if (!isPlainArray(value.models) || value.models.length > 4096) return null;
  if (!value.models.every(validateEntry)) return null;
  return cloneRegistry(value as ModelCapabilityRegistry);
}

function matchesPrefix(value: string, prefix: string): boolean {
  if (!value.startsWith(prefix)) return false;
  const next = value[prefix.length];
  // "[" admits Claude Code's context tags, such as "claude-opus-4-7[1m]".
  return !next || /[._:/@[-]/.test(next);
}

export function findRegistryEntry(
  registry: ModelCapabilityRegistry,
  provider: string,
  model: string,
): RegistryModelEntry | null {
  const providerName = lowerTrimmedString(provider);
  const modelName = lowerTrimmedString(model);
  const modelCandidates = [modelName];
  for (let index = 0; index < modelName.length - 1; index += 1) {
    if (
      modelName[index] === "/" ||
      modelName[index] === ":" ||
      modelName[index] === "."
    ) {
      modelCandidates.push(modelName.slice(index + 1));
    }
  }
  let best: { entry: RegistryModelEntry; score: number } | null = null;
  for (const entry of registry.models) {
    const matchProvider = lowerTrimmedString(entry.match.provider);
    if (matchProvider && matchProvider !== providerName) continue;
    const providerSpecificity = matchProvider ? 100 : 0;
    const exact = lowerTrimmedString(entry.match.exact);
    const prefix = lowerTrimmedString(entry.match.prefix);
    let score = -1;
    if (exact && modelCandidates.includes(exact)) {
      score = providerSpecificity + 100000 + exact.length;
    } else if (
      prefix &&
      modelCandidates.some((candidate) => matchesPrefix(candidate, prefix))
    ) {
      score = providerSpecificity + 1000 + prefix.length;
    }
    if (score < 0) continue;
    if (!best || score > best.score) best = { entry, score };
  }
  return best?.entry || null;
}

export function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function stripForbiddenKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
      return stripForbiddenKeys(cloneValue(value));
    }
    return value.map((entry) => stripForbiddenKeys(entry));
  }
  if (isRecord(value)) {
    if (typeof value.toJSON === "function") {
      return stripForbiddenKeys(cloneValue(value));
    }
    if (isPlainObject(value)) {
      const clean: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        if (FORBIDDEN_KEYS.has(key)) continue;
        clean[key] = stripForbiddenKeys(entry);
      }
      return clean;
    }
  }
  return value;
}

function mergeNested(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    result[key] = stripForbiddenKeys(value);
  }
  for (const [key, value] of Object.entries(overlay)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (
      isPlainObject(value) &&
      Object.prototype.hasOwnProperty.call(result, key) &&
      isPlainObject(result[key])
    ) {
      result[key] = mergeNested(result[key] as Record<string, unknown>, value);
    } else {
      result[key] =
        value === undefined ? undefined : stripForbiddenKeys(cloneValue(value));
    }
  }
  return result;
}

export function applyControlPatch(
  target: Record<string, unknown>,
  patch: ModelControlPatch | undefined,
): Record<string, unknown> {
  if (!patch || !isRecord(patch.body)) return target;
  return mergeNested(target, patch.body);
}

export function removeControlRoots(
  target: Record<string, unknown>,
  patch: ModelControlPatch | undefined,
): void {
  if (!Array.isArray(patch?.omit)) return;
  for (const path of patch.omit) {
    if (typeof path !== "string") continue;
    const parts = path.split(".");
    if (
      !parts.length ||
      parts.some((part) => !part || FORBIDDEN_KEYS.has(part))
    ) {
      continue;
    }
    let current: Record<string, unknown> | null = target;
    for (let index = 0; index < parts.length - 1 && current; index++) {
      const segment = parts[index];
      if (!Object.prototype.hasOwnProperty.call(current, segment)) {
        current = null;
        break;
      }
      const next: unknown = current[segment];
      current = isRecord(next) ? next : null;
    }
    const last = parts[parts.length - 1];
    if (current && Object.prototype.hasOwnProperty.call(current, last)) {
      delete current[last];
    }
  }
}
