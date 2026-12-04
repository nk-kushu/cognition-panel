/** The token counts the chat shows for a run (see plugins/README.md, `usage`). */
export type TokenUsage = Readonly<{
  modelCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}>;

/** Adds up what every model call used. One meter serves the whole run, whichever role made the call. */
export class UsageMeter {
  private total = { modelCalls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 };

  /** `usage` is OpenRouter's chat-completions usage object; a missing field counts as zero. */
  record(usage: unknown): void {
    const u = (typeof usage === "object" && usage !== null ? usage : {}) as {
      prompt_tokens?: unknown;
      completion_tokens?: unknown;
      prompt_tokens_details?: { cached_tokens?: unknown };
      completion_tokens_details?: { reasoning_tokens?: unknown };
    };
    this.total.modelCalls += 1;
    this.total.inputTokens += count(u.prompt_tokens);
    this.total.outputTokens += count(u.completion_tokens);
    this.total.cachedInputTokens += count(u.prompt_tokens_details?.cached_tokens);
    this.total.reasoningTokens += count(u.completion_tokens_details?.reasoning_tokens);
  }

  snapshot(): TokenUsage {
    return { ...this.total };
  }
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}
