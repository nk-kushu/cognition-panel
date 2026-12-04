import { ConfigurationError } from "../errors";

export const MODEL_ROLES = ["architect", "scout", "tester", "implementer", "fixer"] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

export type ReasoningEffort = "low" | "medium" | "high" | "off";
const EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high", "off"];

/** One role's model and how it is called. */
export type ModelAssignment = Readonly<{ model: string; reasoning: ReasoningEffort; maxOutputTokens: number }>;
export type ModelPlan = Readonly<Record<ModelRole, ModelAssignment>>;

/**
 * OpenRouter vendor prefixes of Chinese labs. The agent is meant for Chinese models only, so a model outside this list is
 * refused rather than silently used. Add a vendor here when a new lab appears on OpenRouter.
 */
export const CHINESE_MODEL_VENDORS: readonly string[] = [
  "deepseek",
  "qwen",
  "alibaba",
  "moonshotai",
  "z-ai",
  "thudm",
  "minimax",
  "baidu",
  "tencent",
  "bytedance",
  "bytedance-seed",
  "stepfun",
  "stepfun-ai",
  "xiaomi",
  "meituan",
  "inclusionai",
  "01-ai",
];

/**
 * The defaults. The architect designs and writes the hollow skeleton, so it gets the strongest model; the other roles
 * write code against a fixed skeleton and use the light, cheap one. Ids are checked against the OpenRouter catalog at the
 * start of every run, so a retired id fails with a clear message. Override per run with `configuration.models` or with
 * OOP_CODER_<ROLE>_MODEL.
 */
export const DEFAULT_MODEL_PLAN: ModelPlan = Object.freeze({
  architect: { model: "moonshotai/kimi-k3", reasoning: "medium", maxOutputTokens: 16_000 },
  scout: { model: "deepseek/deepseek-v4.1-flash", reasoning: "low", maxOutputTokens: 6_000 },
  tester: { model: "deepseek/deepseek-v4.1-flash", reasoning: "low", maxOutputTokens: 12_000 },
  implementer: { model: "deepseek/deepseek-v4.1-flash", reasoning: "low", maxOutputTokens: 12_000 },
  fixer: { model: "deepseek/deepseek-v4-flash-0731", reasoning: "medium", maxOutputTokens: 12_000 },
});

const MODEL_ID = /^[a-z0-9][a-z0-9_.-]*\/[a-zA-Z0-9_.:-]{1,100}$/;

/** Combines the defaults, the environment and the per-run configuration, and refuses anything that is not a Chinese model. */
export class ModelPlanResolver {
  constructor(private readonly env: Readonly<Record<string, string | undefined>> = {}) {}

  resolve(configured: unknown): ModelPlan {
    const overrides = this.read(configured);
    const plan = {} as Record<ModelRole, ModelAssignment>;
    for (const role of MODEL_ROLES) {
      const fromEnv = this.env[`OOP_CODER_${role.toUpperCase()}_MODEL`]?.trim();
      const base = DEFAULT_MODEL_PLAN[role];
      const merged = {
        ...base,
        ...(fromEnv ? { model: fromEnv } : {}),
        ...overrides[role],
      };
      plan[role] = this.validated(role, merged);
    }
    return Object.freeze(plan);
  }

  /** `configuration.models`: `{ architect: "vendor/model" }` or `{ architect: { model, reasoning, maxOutputTokens } }`. */
  private read(configured: unknown): Partial<Record<ModelRole, Partial<ModelAssignment>>> {
    if (configured === undefined || configured === null) return {};
    if (typeof configured !== "object" || Array.isArray(configured))
      throw new ConfigurationError("configuration.models must be an object keyed by role.");
    const result: Partial<Record<ModelRole, Partial<ModelAssignment>>> = {};
    for (const [key, value] of Object.entries(configured)) {
      if (!(MODEL_ROLES as readonly string[]).includes(key))
        throw new ConfigurationError(`Unknown model role "${key}". Roles: ${MODEL_ROLES.join(", ")}.`);
      const role = key as ModelRole;
      if (typeof value === "string") result[role] = { model: value.trim() };
      else if (typeof value === "object" && value !== null && !Array.isArray(value)) result[role] = value as Partial<ModelAssignment>;
      else throw new ConfigurationError(`configuration.models.${role} must be a model id or an object.`);
    }
    return result;
  }

  private validated(role: ModelRole, value: ModelAssignment): ModelAssignment {
    if (typeof value.model !== "string" || !MODEL_ID.test(value.model))
      throw new ConfigurationError(`Invalid OpenRouter model id for ${role}: ${String(value.model)}.`);
    const vendor = value.model.split("/")[0]!.toLowerCase();
    if (!CHINESE_MODEL_VENDORS.includes(vendor))
      throw new ConfigurationError(
        `${role} uses ${value.model}, which is not a Chinese model. Allowed vendors: ${CHINESE_MODEL_VENDORS.join(", ")}.`,
      );
    if (!EFFORTS.includes(value.reasoning))
      throw new ConfigurationError(`Invalid reasoning effort for ${role}: ${String(value.reasoning)}. Use ${EFFORTS.join(", ")}.`);
    if (!Number.isInteger(value.maxOutputTokens) || value.maxOutputTokens < 512 || value.maxOutputTokens > 64_000)
      throw new ConfigurationError(`maxOutputTokens for ${role} must be an integer from 512 to 64000.`);
    return Object.freeze({ model: value.model, reasoning: value.reasoning, maxOutputTokens: value.maxOutputTokens });
  }
}
