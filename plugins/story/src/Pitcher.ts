import { randomUUID } from "node:crypto";
import type { AgentModelBinding, IScopedDebugRecorder, ModelUsage } from "kushibot";
import { LANGUAGE_NAME, type Locale } from "./session/translate";
import { styleBrief, type StoryStyle } from "./session/style";
import { ToolUseError } from "./ToolBox";
import { withWorldLore } from "./WorldLore";

export const PITCH_LENGTH = [30, 320] as const;

/** An idea that runs long is cut at its last sentence or word end inside the limit (a long idea is still a usable idea). */
function fit(idea: string): string {
  if (idea.length <= PITCH_LENGTH[1]) return idea;
  const head = idea.slice(0, PITCH_LENGTH[1]);
  const sentence = Math.max(head.lastIndexOf(". "), head.lastIndexOf("; "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  if (sentence >= PITCH_LENGTH[0]) return head.slice(0, sentence + 1).trim();
  return `${head.slice(0, head.lastIndexOf(" ")).replace(/[,;:—–-]+$/, "").trim()}…`;
}

/** The first JSON object of the reply: exactly four distinct one-sentence ideas. */
export function parsePitches(reply: string): string[] {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("the answer was not JSON");
  const raw = JSON.parse(reply.slice(start, end + 1)) as { pitches?: unknown };
  const got = Array.isArray(raw.pitches) ? raw.pitches.map((t) => fit(String(t).replace(/\s+/g, " ").trim())).filter(Boolean) : [];
  if (got.length !== 4) throw new Error(`return exactly 4 ideas (got ${got.length})`);
  if (new Set(got.map((g) => g.toLowerCase())).size !== 4) throw new Error("the four ideas must differ");
  got.forEach((g, i) => {
    if (g.length < PITCH_LENGTH[0]) throw new Error(`idea ${i + 1} has only ${g.length} characters; write one full sentence of ${PITCH_LENGTH[0]}-${PITCH_LENGTH[1]} characters`);
  });
  return got;
}

/** Writes four one-sentence story ideas, each a different angle on what the author asked for. */
export class Pitcher {
  readonly spent = { modelCalls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 };

  constructor(
    private readonly model: AgentModelBinding,
    private readonly signal: AbortSignal,
    /** The panel's debug recorder: without it these direct model calls would leave no events in the run's debugger. */
    private readonly recorder: IScopedDebugRecorder | null = null,
    /** The game's world lore block: every idea must fit this world ("" = none). */
    private readonly lore: string = "",
  ) {}

  async pitch(language: Locale, style: StoryStyle, idea: string, notes: string, taken: readonly string[]): Promise<string[]> {
    let problem = "";
    for (let attempt = 1; attempt <= 3; attempt++) {
      const reply = await this.ask(language, style, idea, notes, taken, problem);
      try {
        return parsePitches(reply);
      } catch (error) {
        problem = (error as Error).message;
      }
    }
    throw new ToolUseError(`The writer did not produce four usable ideas (${problem}). Try again.`);
  }

  private async ask(language: Locale, style: StoryStyle, idea: string, notes: string, taken: readonly string[], problem: string): Promise<string> {
    const system = withWorldLore(
      this.lore,
      `You are the head writer of a dark-fantasy multiplayer text game. Pitch FOUR different ideas for a short branching story, ` +
      `each ONE sentence of ${PITCH_LENGTH[0]}-${PITCH_LENGTH[1] - 40} characters in ${LANGUAGE_NAME[language]}: a protagonist who wants something, the obstacle, and what is at stake. ` +
      "The four must take different angles (a different place within the given landscape, a different protagonist, a different central dilemma), not variations of one. " +
      'Concrete, specific, no clichés (no chosen ones, no ancient prophecies). Answer as ONE JSON object and nothing else: {"pitches": ["...", "...", "...", "..."]}.\n\n' +
        styleBrief(style),
    );
    const text = [
      idea ? `The author's own idea or direction: "${idea}".` : "The author gave no idea: invent four.",
      notes ? `The author saw earlier ideas and asked for: "${notes}". Follow it.` : "",
      taken.length ? `Earlier ideas (do not repeat them): ${JSON.stringify(taken)}` : "",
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
        { operationId: randomUUID(), signal: this.signal, deadlineEpochMs: null, timeoutMs: 180_000 },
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
    if (reply.status !== "completed") throw new ToolUseError(`The writer could not answer (${reply.status}${reply.errorCode ? `: ${reply.errorCode}` : ""}).`);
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
