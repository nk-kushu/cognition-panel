import { randomUUID } from "node:crypto";
import type { AgentModelBinding, IScopedDebugRecorder, ModelUsage } from "kushibot";
import { LANGUAGE_NAME, type Locale } from "./session/translate";
import { ToolUseError } from "./ToolBox";

/** Texts one call may carry (Story Studio's own limit for a translate call). */
const CHUNK = 60;

const instructions = (from: Locale, to: Locale) =>
  `You translate a dark-fantasy multiplayer text game's story from ${LANGUAGE_NAME[from]} into ${LANGUAGE_NAME[to]}. ` +
  "Keep the meaning, the tone and the sentence rhythm; write natural, idiomatic text, never a word-for-word copy. " +
  "Keep the placeholder {player} exactly as it is in every line that has it. Never add digits, numbers, prices or new facts. " +
  "Keep names of people and places as a native reader of the target language would write them, the same way in every text. " +
  'Return exactly the same number of texts, in the same order, as ONE JSON object and nothing else: {"texts": ["...", "..."]}.';

/** The first JSON object of the reply, checked against the source: same count, nothing empty, {player} kept. */
export function parseTranslated(reply: string, source: readonly string[]): string[] {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("the answer was not JSON");
  const raw = JSON.parse(reply.slice(start, end + 1)) as { texts?: unknown };
  const got = Array.isArray(raw.texts) ? raw.texts.map((t) => String(t).replace(/\s+/g, " ").trim()) : [];
  if (got.length !== source.length) throw new Error(`return exactly ${source.length} texts (got ${got.length})`);
  got.forEach((t, i) => {
    if (!t) throw new Error(`text ${i + 1} is empty`);
    if (source[i]!.includes("{player}") && !t.includes("{player}")) throw new Error(`text ${i + 1} must keep the placeholder {player}`);
    if (/\d/.test(t) && !/\d/.test(source[i]!)) throw new Error(`text ${i + 1} must not contain digits`);
  });
  return got;
}

/** Translates the story's texts with the writer model. A bad answer is asked for once more, with the reason. */
export class Translator {
  /** Tokens spent, added to the run's usage. */
  readonly spent = { modelCalls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 };

  constructor(
    private readonly model: AgentModelBinding,
    private readonly signal: AbortSignal,
    /** The panel's debug recorder: without it these direct model calls would leave no events in the run's debugger. */
    private readonly recorder: IScopedDebugRecorder | null = null,
  ) {}

  async translate(from: Locale, to: Locale, texts: readonly string[], notes = ""): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < texts.length; i += CHUNK) out.push(...(await this.chunk(from, to, texts.slice(i, i + CHUNK), notes)));
    return out;
  }

  private async chunk(from: Locale, to: Locale, texts: readonly string[], notes: string): Promise<string[]> {
    let problem = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      const reply = await this.ask(from, to, texts, notes, problem);
      try {
        return parseTranslated(reply, texts);
      } catch (error) {
        problem = (error as Error).message;
      }
    }
    throw new ToolUseError(`The translator did not produce a usable translation (${problem}). Try again.`);
  }

  private async ask(from: Locale, to: Locale, texts: readonly string[], notes: string, problem: string): Promise<string> {
    const system = instructions(from, to);
    const text = [
      `Translate these ${texts.length} texts into ${LANGUAGE_NAME[to]}:`,
      JSON.stringify(texts),
      notes ? `The author's notes for the translation (follow them): ${notes}` : "",
      problem ? `Your previous answer was rejected: ${problem}. Fix it.` : "",
    ].filter(Boolean).join("\n");
    const generate = () =>
      this.model.gateway.generate(
        {
          instructions: system,
          messages: [{ role: "user", text }],
          maxOutputTokens: this.model.profile.maxOutputTokens,
          inputTokenUpperBound: new TextEncoder().encode(system + text).byteLength + 2048,
          promptCacheKey: null,
        },
        { operationId: randomUUID(), signal: this.signal, deadlineEpochMs: null, timeoutMs: 300_000 },
      );
    const once = async () => {
      if (!this.recorder) return generate();
      const reply = await this.recorder.operation("model call", generate, { instructions: system, message: text });
      this.recorder.event("progress.reported", "info", { status: reply.status, answer: reply.text.slice(0, 6000), usage: reply.usage });
      return reply;
    };
    let reply = await once();
    this.count(reply.usage);
    if (reply.status === "incomplete") {
      reply = await once();
      this.count(reply.usage);
    }
    if (reply.status !== "completed") throw new ToolUseError(`The translator could not answer (${reply.status}${reply.errorCode ? `: ${reply.errorCode}` : ""}).`);
    return reply.text;
  }

  private count(usage: ModelUsage | null): void {
    this.spent.modelCalls += 1;
    if (!usage) return;
    this.spent.inputTokens += usage.inputTokens;
    this.spent.outputTokens += usage.outputTokens;
    this.spent.cachedInputTokens += usage.cachedInputTokens ?? 0;
    this.spent.reasoningTokens += usage.reasoningTokens ?? 0;
  }
}
