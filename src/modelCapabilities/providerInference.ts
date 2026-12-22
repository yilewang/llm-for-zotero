import { modelNameCandidates } from "../shared/modelNameCandidates";
import type { ModelCapabilityProvider } from "./types";

/**
 * Single source of truth for guessing which provider family a model belongs
 * to.  Capability resolution, the chat reasoning selector, and any future
 * consumer must share these rules so a model keeps its reasoning profile no
 * matter which URL serves it (official host, relay, or proxy) — see issue
 * #360, where `k3` on api.kimi.com lost its thinking levels because each
 * layer kept its own partial copy of this knowledge.
 */

const MODEL_NAME_RULES: Array<{
  provider: ModelCapabilityProvider;
  pattern: RegExp;
}> = [
  { provider: "deepseek", pattern: /^deepseek/ },
  { provider: "kimi", pattern: /(^|[/:])kimi(?:\b|[.-])/ },
  // Kimi-for-Coding (api.kimi.com/coding/v1) serves the K3 family under bare
  // ids: k3, k3-256k. The boundary check keeps k30/k3x out.
  { provider: "kimi", pattern: /(^|[/:])k3(?:\b|[.-])/ },
  {
    provider: "mimo",
    pattern: /(^|[/:])mimo-v2(?:\.5)?(?:-(?:pro|omni|flash))?(?:\b|[.-])/,
  },
  { provider: "qwen", pattern: /(^|[/:])(?:qwen(?:\d+)?|qwq|qvq)(?:\b|[.-])/ },
  { provider: "grok", pattern: /(^|[/:])grok(?:\b|[.-])/ },
  { provider: "anthropic", pattern: /(^|[/:.])claude(?:\b|[.-])/ },
  { provider: "gemini", pattern: /gemini/ },
  { provider: "openai", pattern: /^(gpt-\d+|o\d+)(\b|[.-])/ },
  { provider: "glm", pattern: /(^|[/:])glm(?:\b|[.-])/ },
  { provider: "minimax", pattern: /(^|[/:])minimax(?:\b|[.-])/ },
];

/** Infer the provider family from a model id, or null when unrecognized. */
export function inferProviderFromModelName(
  modelName: string,
): ModelCapabilityProvider | null {
  const name = modelName.trim().toLowerCase();
  if (!name) return null;
  // Rule order is the priority order, so every candidate is tried against a
  // rule before moving on: a bare `deepseek-v4` must not lose to a later rule
  // that happens to match the full prefixed string.
  for (const rule of MODEL_NAME_RULES) {
    for (const candidate of modelNameCandidates(name)) {
      if (rule.pattern.test(candidate)) return rule.provider;
    }
  }
  return null;
}

/**
 * The companies whose models are told apart in the picker and Settings.
 *
 * This answers "who made it", which is not the question above: a reasoning
 * family is only named where its thinking controls are known.
 */
export const MODEL_MAKERS = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  deepseek: "DeepSeek",
  qwen: "Qwen",
  kimi: "Kimi",
  glm: "GLM",
  minimax: "MiniMax",
  grok: "Grok",
  mimo: "MiMo",
  other: "Other makers",
} as const;

/** The owner a gateway writes in front of a model, as in `Qwen/Qwen3-32B`. */
const MAKER_BY_OWNER = new Map<string, string>(
  Object.entries({
    [MODEL_MAKERS.anthropic]: "anthropic",
    [MODEL_MAKERS.openai]: "openai",
    [MODEL_MAKERS.google]: "google",
    [MODEL_MAKERS.deepseek]: "deepseek-ai deepseek",
    [MODEL_MAKERS.qwen]: "qwen alibaba",
    [MODEL_MAKERS.kimi]: "moonshotai moonshot",
    [MODEL_MAKERS.glm]: "zai-org z-ai zai zhipuai thudm",
    [MODEL_MAKERS.minimax]: "minimaxai minimax",
    [MODEL_MAKERS.grok]: "x-ai xai",
    [MODEL_MAKERS.mimo]: "xiaomi xiaomimimo",
    Meta: "meta-llama meta",
    Mistral: "mistralai mistral",
    NVIDIA: "nvidia",
    Microsoft: "microsoft",
    Cohere: "cohere coherelabs",
    Amazon: "amazon",
    "Tencent Hunyuan": "tencent",
    "Baidu ERNIE": "baidu paddlepaddle",
    "ByteDance Seed": "bytedance-seed bytedance",
    StepFun: "stepfun-ai stepfun",
    "Ant Ling": "inclusionai",
    InternLM: "internlm",
    Perplexity: "perplexity",
    IBM: "ibm-granite",
    LongCat: "meituan meituan-longcat",
    Kwaipilot: "kwaipilot",
    AI21: "ai21",
    AllenAI: "allenai",
    Inception: "inception",
  }).flatMap(([maker, owners]) =>
    owners.split(" ").map((owner): [string, string] => [owner, maker]),
  ),
);

/** How a maker's model names start, for ids without an owner. */
const MAKER_BY_NAME: Array<[RegExp, string]> = [
  [/^claude/, MODEL_MAKERS.anthropic],
  [/^(gpt|chatgpt|codex|o\d)(?![a-z])/, MODEL_MAKERS.openai],
  [/^(gemini|gemma)/, MODEL_MAKERS.google],
  [/^deepseek/, MODEL_MAKERS.deepseek],
  [/^(qwen|qwq|qvq|tongyi)/, MODEL_MAKERS.qwen],
  [/^(kimi|moonshot|k\d(\.\d+)?(-|$))/, MODEL_MAKERS.kimi],
  [/^(glm|chatglm|codegeex)/, MODEL_MAKERS.glm],
  [/^(minimax|abab)/, MODEL_MAKERS.minimax],
  [/^grok/, MODEL_MAKERS.grok],
  [/^mimo/, MODEL_MAKERS.mimo],
  [/^(llama|codellama|muse)/, "Meta"],
  [
    /^(mistral|mixtral|ministral|magistral|codestral|devstral|pixtral|voxtral)/,
    "Mistral",
  ],
  [/^nemotron/, "NVIDIA"],
  [/^(phi-?\d|mai-)/, "Microsoft"],
  [/^(command|c4ai|north)-/, "Cohere"],
  [/^nova-/, "Amazon"],
  [/^(hunyuan|hy\d|hy-)/, "Tencent Hunyuan"],
  [/^ernie/, "Baidu ERNIE"],
  [/^(doubao|seed)/, "ByteDance Seed"],
  [/^step-?\d/, "StepFun"],
  [/^(ling|ring)-/, "Ant Ling"],
  [/^intern/, "InternLM"],
  [/^sonar/, "Perplexity"],
  [/^granite/, "IBM"],
  [/^longcat/, "LongCat"],
];

/** Path parts that say how a model is served, not who made it. */
const SERVING_PATH_PARTS = new Set([
  "pro",
  "lora",
  "accounts",
  "fireworks",
  "models",
  "cf",
  "hf",
  "workers-ai",
  "free",
  "routers",
]);

const recognizedMakers = new Map<string, { maker: string; owner?: string }>();

/**
 * Who made a model, from its id: the owner written in it, else the start of
 * its name. An unknown one is not guessed: it goes to "Other makers", with
 * the owner's name when the id has one.
 */
export function recognizeModelMaker(modelId: string): {
  maker: string;
  owner?: string;
} {
  let result = recognizedMakers.get(modelId);
  if (!result) {
    result = readModelMaker(modelId);
    recognizedMakers.set(modelId, result);
  }
  return result;
}

function readModelMaker(modelId: string): { maker: string; owner?: string } {
  const parts = modelId
    .trim()
    .replace(/^[~@]/, "")
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  const name = (parts.pop() || "").toLowerCase();
  // Cloud ids put the owner before a dot: `us.anthropic.claude-…`.
  const owners = [...parts].reverse().concat(name.split(".").slice(0, -1));
  for (const owner of owners) {
    const maker = MAKER_BY_OWNER.get(owner.toLowerCase());
    if (maker) return { maker };
  }
  const bareName = name.replace(
    /^(accounts|models|global|coding|pro|free)[-_:]/,
    "",
  );
  for (const candidate of [name, bareName]) {
    for (const [pattern, maker] of MAKER_BY_NAME) {
      if (pattern.test(candidate)) return { maker };
    }
  }
  const owner = parts
    .filter((part) => !SERVING_PATH_PARTS.has(part.toLowerCase()))
    .pop();
  return { maker: MODEL_MAKERS.other, ...(owner ? { owner } : {}) };
}

/** Infer the provider family from an API base URL, or null when unrecognized. */
export function inferProviderFromApiBase(
  apiBase: string,
): ModelCapabilityProvider | null {
  const base = apiBase.trim().toLowerCase();
  if (!base) return null;
  if (base.includes("moonshot") || base.includes("api.kimi.com")) {
    return "kimi";
  }
  if (base.includes("generativelanguage.googleapis.com")) return "gemini";
  if (base.includes("anthropic.com")) return "anthropic";
  if (base.includes("deepseek.com")) return "deepseek";
  if (base.includes("openai.com")) return "openai";
  if (base.includes("api.x.ai") || base.includes("x.ai")) return "grok";
  if (base.includes("dashscope") || base.includes("aliyuncs.com")) {
    return "qwen";
  }
  if (base.includes("bigmodel.cn")) return "glm";
  if (base.includes("minimax")) return "minimax";
  if (base.includes("xiaomimimo.com")) return "mimo";
  return null;
}
