// What a story cost: tokens and money per model. OpenRouter reports the money of each call (`usage.cost`); when a call
// carries none, it is estimated from the catalog's per-token prices and marked as an estimate.

export type CostKind = "reported" | "estimated" | "mixed" | "none";

export type ModelSpend = {
  model: string;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** US dollars. */
  cost: number;
  costKind: CostKind;
};

/** The whole story (or one run): this is what Story Studio shows and what is saved next to the template. */
export type UsageSummary = {
  currency: "USD";
  totalCost: number;
  costKind: CostKind;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  models: ModelSpend[];
};

const ROUND = 1e8;
const round = (n: number) => Math.round(n * ROUND) / ROUND;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

const kindOf = (reported: boolean, estimated: boolean): CostKind => (reported && estimated ? "mixed" : reported ? "reported" : estimated ? "estimated" : "none");
const mergeKind = (a: CostKind, b: CostKind): CostKind => {
  const reported = a === "reported" || a === "mixed" || b === "reported" || b === "mixed";
  const estimated = a === "estimated" || a === "mixed" || b === "estimated" || b === "mixed";
  return kindOf(reported, estimated);
};

export const emptyUsage = (): UsageSummary => ({ currency: "USD", totalCost: 0, costKind: "none", calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, models: [] });

/** Reads a stored summary leniently (it comes back from Story Studio's session file). */
export function parseUsage(raw: unknown): UsageSummary {
  if (!raw || typeof raw !== "object") return emptyUsage();
  const r = raw as { models?: unknown };
  const models = (Array.isArray(r.models) ? (r.models as Record<string, unknown>[]) : [])
    .filter((m) => typeof m.model === "string")
    .map((m): ModelSpend => ({
      model: String(m.model),
      calls: num(m.calls),
      inputTokens: num(m.inputTokens),
      cachedInputTokens: num(m.cachedInputTokens),
      outputTokens: num(m.outputTokens),
      reasoningTokens: num(m.reasoningTokens),
      cost: num(m.cost),
      costKind: (["reported", "estimated", "mixed"] as const).find((k) => k === m.costKind) ?? "none",
    }));
  return summarize(models);
}

function summarize(models: ModelSpend[]): UsageSummary {
  const sum = (pick: (m: ModelSpend) => number) => models.reduce((t, m) => t + pick(m), 0);
  return {
    currency: "USD",
    totalCost: round(sum((m) => m.cost)),
    costKind: models.reduce<CostKind>((k, m) => mergeKind(k, m.costKind), "none"),
    calls: sum((m) => m.calls),
    inputTokens: sum((m) => m.inputTokens),
    cachedInputTokens: sum((m) => m.cachedInputTokens),
    outputTokens: sum((m) => m.outputTokens),
    reasoningTokens: sum((m) => m.reasoningTokens),
    models,
  };
}

/** The sum of two summaries, model by model. */
export function mergeUsage(a: UsageSummary, b: UsageSummary): UsageSummary {
  const by = new Map<string, ModelSpend>();
  for (const m of [...a.models, ...b.models]) {
    const t = by.get(m.model);
    by.set(
      m.model,
      t
        ? {
            model: m.model,
            calls: t.calls + m.calls,
            inputTokens: t.inputTokens + m.inputTokens,
            cachedInputTokens: t.cachedInputTokens + m.cachedInputTokens,
            outputTokens: t.outputTokens + m.outputTokens,
            reasoningTokens: t.reasoningTokens + m.reasoningTokens,
            cost: round(t.cost + m.cost),
            costKind: mergeKind(t.costKind, m.costKind),
          }
        : { ...m },
    );
  }
  return summarize([...by.values()]);
}

/** Per-token prices from the OpenRouter catalog (USD), for calls that report no cost. */
export type TokenPrices = Readonly<{ input: number; output: number }>;

/** Collects the usage of every model call of one run. */
export class UsageLedger {
  private readonly spend = new Map<string, ModelSpend>();

  /** One call's `usage` object of OpenRouter's /responses reply. */
  record(model: string, usage: unknown, prices: TokenPrices | null): void {
    const u = (usage && typeof usage === "object" ? usage : {}) as Record<string, unknown>;
    const input = num(u.input_tokens);
    const output = num(u.output_tokens);
    const cached = num((u.input_tokens_details as { cached_tokens?: unknown } | undefined)?.cached_tokens);
    const reasoning = num((u.output_tokens_details as { reasoning_tokens?: unknown } | undefined)?.reasoning_tokens);
    const reported = typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0;
    const cost = reported ? (u.cost as number) : prices ? input * prices.input + output * prices.output : 0;
    const kind: CostKind = reported ? "reported" : prices ? "estimated" : "none";
    const t = this.spend.get(model);
    this.spend.set(model, {
      model,
      calls: (t?.calls ?? 0) + 1,
      inputTokens: (t?.inputTokens ?? 0) + input,
      cachedInputTokens: (t?.cachedInputTokens ?? 0) + cached,
      outputTokens: (t?.outputTokens ?? 0) + output,
      reasoningTokens: (t?.reasoningTokens ?? 0) + reasoning,
      cost: round((t?.cost ?? 0) + cost),
      costKind: mergeKind(t?.costKind ?? "none", kind),
    });
  }

  snapshot(): UsageSummary {
    return summarize([...this.spend.values()].map((m) => ({ ...m })));
  }
}
