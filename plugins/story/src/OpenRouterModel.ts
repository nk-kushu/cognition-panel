import {
  OpenAiHttpTransport,
  OpenAiTextGatewayFactory,
  type AgentModelBinding,
  type IOpenAiResponsesTransport,
  type ModelProfile,
  type OpenAiTextRequest,
} from "kushibot";
import { UsageLedger, type TokenPrices } from "./Ledger";

/** The models of the story agent, with Zero Data Retention endpoints on OpenRouter. Change them here. */
/**
 * The writer: designs the story and writes every page (the agent's own turns). Strong prose matters most here.
 * Not Claude: with OpenRouter's JSON mode it drifts into its own tool-call markup and never finishes kushibot's one-JSON-action turn.
 */
// TESTING: the cheapest model that handles kushibot's one-JSON-action turns. For quality use "moonshotai/kimi-k3.1-pro".
export const MAIN_MODEL = "deepseek/deepseek-v4.1-flash";
/** The editor: a different model reads the finished story cold, so it does not grade its own work. */
// A stronger model than the writer's: the same cheap model graded its own blind spots (theme vs opening, continuity) as fine.
export const EDITOR_MODEL = "deepseek/deepseek-v4-pro-0813";
/** Cheap and fast: routing a message without a slash command. */
export const FAST_MODEL = "deepseek/deepseek-v4.1-flash";

/** The three roles, in the order Story Studio shows them. */
export type ModelRole = "main" | "editor" | "fast";
export type StoryModelChoice = Readonly<Record<ModelRole, string>>;
export const DEFAULT_MODELS: StoryModelChoice = { main: MAIN_MODEL, editor: EDITOR_MODEL, fast: FAST_MODEL };
const MODEL_ID = /^[a-zA-Z0-9_.:~/-]{1,128}$/;

/**
 * The models for this run: what the author picked in Story Studio (`configuration.models`), a role left out or invalid
 * falling back to the default above. The catalog check in `bind` still decides whether the model really exists.
 */
export function chosenModels(configuration: Readonly<Record<string, unknown>>): StoryModelChoice {
  const raw = configuration.models && typeof configuration.models === "object" ? (configuration.models as Record<string, unknown>) : {};
  const pick = (role: ModelRole) => (typeof raw[role] === "string" && MODEL_ID.test(raw[role] as string) ? (raw[role] as string) : DEFAULT_MODELS[role]);
  return { main: pick("main"), editor: pick("editor"), fast: pick("fast") };
}

/** Same policy as the coding plugin: only endpoints that neither store nor train on prompts. */
const OPENROUTER_PRIVACY = Object.freeze({ zdr: true, data_collection: "deny" });

type CatalogModel = Readonly<{
  id: string;
  context_length: number;
  top_provider?: { max_completion_tokens?: number | null };
  supported_parameters?: readonly string[];
  pricing?: { prompt?: string; completion?: string };
}>;

/**
 * Models whose OpenRouter catalog entry lists `response_format` can be told to answer with one JSON object, which keeps
 * a model such as kimi-k3 from answering in its own tool-call markup. Set OPENROUTER_JSON_MODE=off to switch it off.
 */
export function supportsJsonMode(model: Readonly<{ supported_parameters?: readonly string[] }> | undefined): boolean {
  return Boolean(model?.supported_parameters?.includes("response_format")) && process.env.OPENROUTER_JSON_MODE?.toLowerCase() !== "off";
}

/** Adds OpenAI-style JSON mode to a serialized /responses body; a format the caller already chose is left alone. */
export function withJsonMode(body: Record<string, unknown>, enabled: boolean): Record<string, unknown> {
  if (!enabled) return body;
  const text = typeof body.text === "object" && body.text !== null ? (body.text as Record<string, unknown>) : {};
  if (text.format !== undefined) return body;
  return { ...body, text: { ...text, format: { type: "json_object" } } };
}


/** How hard a reasoning model may think before it answers. "off" sends nothing and leaves the model's own default. */
export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "off";

/**
 * The story agent asks for one JSON action per turn; a reasoning model left to itself can spend the whole output budget
 * thinking and never write it. Change it here.
 */
export const REASONING_EFFORT: ReasoningEffort = "low";

/** Models whose OpenRouter catalog entry lists `reasoning` accept the parameter; others would reject an unknown field. */
export function supportsReasoning(model: Readonly<{ supported_parameters?: readonly string[] }> | undefined): boolean {
  return Boolean(model?.supported_parameters?.includes("reasoning"));
}

/** Adds the reasoning effort to a serialized /responses body; a setting the caller already chose is left alone. */
export function withReasoning(body: Record<string, unknown>, effort: ReasoningEffort | null): Record<string, unknown> {
  if (effort === null || effort === "off" || body.reasoning !== undefined) return body;
  return { ...body, reasoning: { effort } };
}

class OpenRouterTransport implements IOpenAiResponsesTransport {
  private readonly transport: OpenAiHttpTransport;
  constructor(
    apiKey: string,
    jsonMode = false,
    effort: ReasoningEffort | null = null,
    /** Where the usage (tokens and OpenRouter's cost) of every call is written. */
    private readonly ledger: UsageLedger | null = null,
    private readonly prices: TokenPrices | null = null,
  ) {
    // Kushibot's serializer rejects unknown fields, so routing is added after serialization.
    this.transport = new OpenAiHttpTransport(apiKey, async (_url, init) => {
      const response = await fetch("https://openrouter.ai/api/v1/responses", {
        ...init,
        body: JSON.stringify(withReasoning(withJsonMode({ ...JSON.parse(String(init?.body)), provider: OPENROUTER_PRIVACY }, jsonMode), effort)),
      });
      // kushibot reports a failed call only as "unavailable"; say why in the run output.
      if (!response.ok) {
        const detail = await response.clone().text().catch(() => "");
        console.error(`OpenRouter /responses HTTP ${response.status}: ${detail.slice(0, 500)}`);
      }
      return response;
    });
  }
  async create(body: OpenAiTextRequest, signal: AbortSignal, maxResponseBytes: number) {
    const raw = await this.transport.create(body, signal, maxResponseBytes);
    // OpenRouter can answer with a canonical ID for an alias; kushibot expects the requested one.
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
    const reply = raw as Record<string, unknown>;
    // kushibot only reports "no complete action"; say why the reply was cut off and how much went to thinking.
    if (reply.status === "incomplete") {
      const usage = reply.usage as { output_tokens?: number; output_tokens_details?: { reasoning_tokens?: number } } | undefined;
      console.error(
        `OpenRouter /responses incomplete for ${body.model}: ${JSON.stringify(reply.incomplete_details ?? null)}; ` +
          `max_output_tokens=${body.max_output_tokens}, output_tokens=${usage?.output_tokens ?? "?"}, ` +
          `reasoning_tokens=${usage?.output_tokens_details?.reasoning_tokens ?? "?"}`,
      );
      // What the model was writing when it ran out: tells a runaway answer from a long one.
      const text = outputText(reply);
      if (text) console.error(`  starts: ${JSON.stringify(text.slice(0, 300))}\n  ends: ${JSON.stringify(text.slice(-200))}`);
    }
    this.ledger?.record(body.model, reply.usage, this.prices);
    return { ...reply, model: body.model };
  }
}

/** Binds OpenRouter models after one catalog lookup, sizing each profile from the catalog. */
export class OpenRouterModels {
  private constructor(
    private readonly apiKey: string,
    private readonly catalog: readonly CatalogModel[],
    /** Every call of every model bound from here lands in it. */
    readonly ledger: UsageLedger,
  ) {}

  static async load(apiKey: string | undefined, signal: AbortSignal, ledger: UsageLedger = new UsageLedger()): Promise<OpenRouterModels> {
    if (!apiKey)
      throw new Error("No OpenRouter API key. Save one in Cognition Panel's coding settings, or set OPENROUTER_API_KEY.");
    const headers = { Authorization: `Bearer ${apiKey}` };
    // The catalog is ~1 MB: its body is read inside the same retry, so a slow download is retried too.
    const catalog = await withRetry("the model list", signal, async (attempt) => {
      const response = await fetch("https://openrouter.ai/api/v1/models", { headers, signal: attempt });
      if (!response.ok) throw new Error(`OpenRouter model lookup failed (HTTP ${response.status}). Check the saved API key.`);
      return ((await response.json()) as { data?: CatalogModel[] }).data ?? [];
    });
    // The model list is public, so it says nothing about the key; ask OpenRouter about the key itself.
    const key = await withRetry("the API key check", signal, async (attempt) => {
      const res = await fetch("https://openrouter.ai/api/v1/key", { headers, signal: attempt });
      return { status: res.status, text: res.status === 401 || res.status === 403 ? await res.text().catch(() => "") : "" };
    });
    if (key.status === 401 || key.status === 403)
      throw new Error(
        `OpenRouter rejected the saved API key (HTTP ${key.status}: ${key.text.slice(0, 200)}). Save a valid key in Cognition Panel's coding settings.`,
      );
    return new OpenRouterModels(apiKey, catalog, ledger);
  }

  bind(role: string, modelId: string, setting: string, effort: ReasoningEffort = REASONING_EFFORT): AgentModelBinding {
    if (!/^[a-zA-Z0-9_.:/-]{1,128}$/.test(modelId)) throw new Error(`Invalid OpenRouter model ID in ${setting}: ${modelId}`);
    const model = this.catalog.find((item) => item.id === modelId);
    if (!model || !Number.isSafeInteger(model.context_length) || model.context_length < 2)
      throw new Error(`OpenRouter model is unavailable: ${modelId}. Pick another one in Story Studio (Models), for ${setting}.`);
    const profile: ModelProfile = {
      id: `story-${role}`,
      providerId: "openrouter",
      modelId,
      contextTokens: model.context_length,
      maxOutputTokens: Math.min(16_000, model.top_provider?.max_completion_tokens ?? 4096, model.context_length - 1),
      maxRequestBytes: 1_048_576,
      maxResponseBytes: 1_048_576,
      supportsPromptCacheKey: false,
    };
    return {
      profile,
      // Reasoning models such as DeepSeek think before the JSON action, and that thinking counts as output: a turn needs
      // the model's whole output budget, not kushibot's 4096-token default.
      turnOutputTokens: profile.maxOutputTokens,
      // Even with the effort capped, an occasional turn runs out of tokens while thinking: ask once more before giving up.
      incompleteTurnRetries: 1,
      gateway: new OpenAiTextGatewayFactory(
        () => new OpenRouterTransport(this.apiKey, supportsJsonMode(model), supportsReasoning(model) ? effort : null, this.ledger, pricesOf(model)),
      ).create(profile),
    };
  }
}

/** The text parts of a /responses reply, joined. */
function outputText(reply: Record<string, unknown>): string {
  const output = Array.isArray(reply.output) ? (reply.output as { content?: { text?: unknown }[] }[]) : [];
  return output.flatMap((item) => (Array.isArray(item.content) ? item.content : [])).map((c) => (typeof c.text === "string" ? c.text : "")).join("");
}

/** USD per token from the catalog, or null when it lists none. */
function pricesOf(model: CatalogModel): TokenPrices | null {
  const input = Number(model.pricing?.prompt);
  const output = Number(model.pricing?.completion);
  return Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0 ? { input, output } : null;
}

/** Per-attempt limits for OpenRouter's startup lookups: a slow moment on OpenRouter's side is retried, not fatal. */
const LOOKUP_TIMEOUTS_MS = [20_000, 30_000, 45_000];

/**
 * Runs `work` with a fresh timeout per attempt; a timeout or network error is tried again after a short pause.
 * The run's own signal (cancel) stops it at once. An HTTP answer that `work` turns into an error is not retried.
 */
export async function withRetry<T>(what: string, signal: AbortSignal, work: (attempt: AbortSignal) => Promise<T>): Promise<T> {
  let last: unknown;
  for (const [i, ms] of LOOKUP_TIMEOUTS_MS.entries()) {
    try {
      return await work(AbortSignal.any([signal, AbortSignal.timeout(ms)]));
    } catch (error) {
      if (signal.aborted) throw error;
      const name = (error as { name?: string } | null)?.name;
      const transient = name === "TimeoutError" || name === "AbortError" || error instanceof TypeError; // fetch network errors are TypeErrors
      if (!transient) throw error;
      last = error;
      if (i < LOOKUP_TIMEOUTS_MS.length - 1) await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  const reason = last instanceof Error ? last.message : String(last);
  throw new Error(
    `OpenRouter did not answer ${what} after ${LOOKUP_TIMEOUTS_MS.length} tries (${reason}). OpenRouter is slow or unreachable right now — send your message again in a minute.`,
  );
}
