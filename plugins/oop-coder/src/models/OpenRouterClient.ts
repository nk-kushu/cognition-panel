import { ConfigurationError, ModelError } from "../errors";
import type { IModelClient, ModelCall, ModelReply } from "./IModelClient";
import type { ModelPlan } from "./ModelPlan";
import type { UsageMeter } from "./UsageMeter";

const BASE_URL = "https://openrouter.ai/api/v1";

/** Only endpoints that neither store nor train on prompts (same policy as the coding and research plugins). */
const PRIVACY = Object.freeze({ zdr: true, data_collection: "deny" });

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

type CatalogModel = Readonly<{
  id: string;
  context_length?: number;
  top_provider?: { max_completion_tokens?: number | null };
  supported_parameters?: readonly string[];
}>;

/** The OpenRouter model list, loaded once per run and used to check ids and size each call. */
export class OpenRouterCatalog {
  private constructor(private readonly models: readonly CatalogModel[]) {}

  static async load(apiKey: string | undefined, signal: AbortSignal, fetchImpl: FetchLike = fetch): Promise<OpenRouterCatalog> {
    if (!apiKey)
      throw new ConfigurationError("No OpenRouter API key. Save one in Cognition Panel Settings → OpenRouter, or set OPENROUTER_API_KEY.");
    const init = { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) };
    const list = await fetchImpl(`${BASE_URL}/models`, init);
    if (!list.ok) throw new ModelError(`OpenRouter model lookup failed (HTTP ${list.status}).`);
    // The model list is public, so it proves nothing about the key; ask OpenRouter about the key itself.
    const key = await fetchImpl(`${BASE_URL}/key`, init);
    if (key.status === 401 || key.status === 403)
      throw new ConfigurationError(`OpenRouter rejected the saved API key (HTTP ${key.status}). Save a valid key in Settings → OpenRouter.`);
    return new OpenRouterCatalog(((await list.json()) as { data?: CatalogModel[] }).data ?? []);
  }

  static of(models: readonly CatalogModel[]): OpenRouterCatalog {
    return new OpenRouterCatalog(models);
  }

  find(id: string): CatalogModel | undefined {
    return this.models.find((model) => model.id === id);
  }

  /** Fails fast, before any paid call, when a configured model is not on OpenRouter. */
  assertAvailable(plan: ModelPlan): void {
    for (const [role, assignment] of Object.entries(plan)) {
      if (!this.find(assignment.model))
        throw new ConfigurationError(
          `The ${role} model ${assignment.model} is not on OpenRouter. Change it in plugins/oop-coder/src/models/ModelPlan.ts, ` +
            `with OOP_CODER_${role.toUpperCase()}_MODEL or with configuration.models.${role}.`,
        );
    }
  }
}

export type OpenRouterClientOptions = Readonly<{
  apiKey: string;
  plan: ModelPlan;
  catalog: OpenRouterCatalog;
  meter: UsageMeter;
  fetchImpl?: FetchLike;
  /** Retries after a rate limit or a server error; each waits twice as long as the one before. */
  retries?: number;
  backoffMs?: number;
}>;

/** Calls OpenRouter's chat-completions API with the model of the call's role. */
export class OpenRouterClient implements IModelClient {
  private readonly fetchImpl: FetchLike;
  private readonly retries: number;
  private readonly backoffMs: number;

  constructor(private readonly options: OpenRouterClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.retries = options.retries ?? 3;
    this.backoffMs = options.backoffMs ?? 1_000;
  }

  async complete(call: ModelCall, signal: AbortSignal): Promise<ModelReply> {
    const assignment = this.options.plan[call.role];
    const entry = this.options.catalog.find(assignment.model);
    const body = JSON.stringify(this.body(call, assignment, entry));
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      let response: Response;
      try {
        response = await this.fetchImpl(`${BASE_URL}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${this.options.apiKey}`, "Content-Type": "application/json" },
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
        });
      } catch (error) {
        if (signal.aborted) throw error;
        if (attempt < this.retries) {
          await sleep(this.backoffMs * 2 ** attempt, signal);
          continue;
        }
        throw new ModelError(`${call.label}: could not reach OpenRouter (${(error as Error).message}).`);
      }
      if (response.ok) {
        try {
          return this.reply(call, assignment.model, await response.json());
        } catch (error) {
          // An empty or failed 200 is usually the provider's hiccup, and a second ask gets an answer; give up after the same retries as for a 5xx.
          if (error instanceof ModelError && error.retryable && attempt < this.retries) {
            await sleep(this.backoffMs * 2 ** attempt, signal);
            continue;
          }
          throw error;
        }
      }
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      if ((response.status === 429 || response.status >= 500) && attempt < this.retries) {
        await sleep(this.backoffMs * 2 ** attempt, signal);
        continue;
      }
      throw new ModelError(this.describe(call, assignment.model, response.status, detail));
    }
  }

  private body(call: ModelCall, assignment: ModelPlan[keyof ModelPlan], entry: CatalogModel | undefined): Record<string, unknown> {
    const limit = entry?.top_provider?.max_completion_tokens;
    const maxTokens = Math.min(assignment.maxOutputTokens, limit && limit > 0 ? limit : assignment.maxOutputTokens);
    return {
      model: assignment.model,
      messages: call.messages,
      max_tokens: maxTokens,
      // Code generation should be repeatable; the reasoning budget, not randomness, is what helps.
      temperature: 0.2,
      provider: PRIVACY,
      // Models whose catalog entry lacks `reasoning` would reject the field.
      ...(assignment.reasoning !== "off" && entry?.supported_parameters?.includes("reasoning")
        ? { reasoning: { effort: assignment.reasoning } }
        : {}),
    };
  }

  private reply(call: ModelCall, model: string, raw: unknown): ModelReply {
    const data = raw as {
      error?: { message?: string };
      provider?: string;
      choices?: Array<{ finish_reason?: string; error?: { message?: string }; message?: { content?: unknown; reasoning?: unknown; refusal?: unknown } }>;
      usage?: { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
    };
    this.options.meter.record(data.usage);
    // OpenRouter reports some provider failures inside a 200 response.
    const failure = data.error ?? data.choices?.[0]?.error;
    if (failure) throw new ModelError(`${call.label}: ${model} failed: ${String(failure.message ?? "unknown error").slice(0, 300)}`, true);
    const choice = data.choices?.[0];
    const text = contentText(choice?.message?.content);
    if (!text.trim()) {
      // Say why it is empty: a reasoning model that spent its whole budget thinking looks exactly like a provider that sent nothing.
      const reasoningTokens = data.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
      const detail =
        `finish_reason=${choice?.finish_reason ?? "none"}, provider=${data.provider ?? "?"}, output_tokens=${data.usage?.completion_tokens ?? "?"}, ` +
        `reasoning_tokens=${reasoningTokens}, reasoning_text=${typeof choice?.message?.reasoning === "string" ? choice.message.reasoning.length : 0} chars` +
        `${choice?.message?.refusal ? `, refusal=${String(choice.message.refusal).slice(0, 120)}` : ""}`;
      console.error(`OpenRouter chat/completions empty reply for ${model} (${call.label}): ${detail}`);
      const spentBudget = choice?.finish_reason === "length";
      throw new ModelError(
        `${call.label}: ${model} returned an empty reply (${detail}).${
          spentBudget ? ` It used its whole output budget thinking; lower the reasoning or raise maxOutputTokens for this role.` : ""
        }`,
        !spentBudget,
      );
    }
    return { text, truncated: choice?.finish_reason === "length" };
  }

  private describe(call: ModelCall, model: string, status: number, detail: string): string {
    if (status === 401 || status === 403) return `${call.label}: OpenRouter rejected the API key (HTTP ${status}). Save a valid key in Settings → OpenRouter.`;
    if (status === 402) return `${call.label}: OpenRouter reports insufficient credit for ${model}.`;
    if (status === 404) return `${call.label}: no Zero Data Retention endpoint is available for ${model} (HTTP 404). ${detail}`;
    return `${call.label}: OpenRouter answered HTTP ${status} for ${model}. ${detail}`;
  }
}

/** Message content is a string, or a list of parts for some providers. */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part === "string" ? part : typeof (part as { text?: unknown })?.text === "string" ? (part as { text: string }).text : "")).join("");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
