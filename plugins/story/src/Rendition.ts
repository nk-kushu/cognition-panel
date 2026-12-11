import { randomUUID } from "node:crypto";
import type { AgentModelBinding, IScopedDebugRecorder } from "kushibot";

const SYSTEM =
  "You translate part of a conversation with a Bulgarian author into Bulgarian. You get a JSON array of Markdown blocks. Translate every English " +
  "passage of each block into natural Bulgarian. Keep each block's Markdown exactly: bold markers, headings (###), bullet dashes, numbering, " +
  "scene keys in parentheses, arrows, and EVERY line break inside the block. Text that is already Bulgarian stays as it is. Keep {player} unchanged. " +
  'Return the same number of blocks, in the same order, as ONE JSON object and nothing else: {"texts": ["...", "..."]}.';

const lines = (t: string) => t.split("\n").length;

/** The translated blocks: same count as the source (hard), same line breaks inside each (checked, asked again once). */
export function parseBlocks(reply: string, source: readonly string[]): { texts: string[]; problem: string | null } {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("the answer was not JSON");
  const raw = JSON.parse(reply.slice(start, end + 1)) as { texts?: unknown };
  const got = Array.isArray(raw.texts) ? raw.texts.map((t) => String(t).trim()) : [];
  if (got.length !== source.length) throw new Error(`return exactly ${source.length} blocks (got ${got.length})`);
  const bad = got.findIndex((t, i) => !t || lines(t) !== lines(source[i]!));
  return { texts: got, problem: bad < 0 ? null : `block ${bad + 1} must keep the same line breaks (${lines(source[bad]!)} lines)` };
}

/** The Bulgarian rendition of English text shown in the chat (the author works in Bulgarian; an English story is the original). */
export class Rendition {
  readonly spent = { modelCalls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 };

  constructor(
    private readonly model: AgentModelBinding,
    private readonly signal: AbortSignal,
    private readonly recorder: IScopedDebugRecorder | null = null,
  ) {}

  /** The text in Bulgarian, block by block so the structure survives; null when the model cannot answer (the author still has the original). */
  async bulgarian(text: string): Promise<string | null> {
    const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
    let problem = "";
    let best: string[] | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const reply = await this.ask(blocks, problem);
        if (reply === null) continue;
        const parsed = parseBlocks(reply, blocks);
        best = parsed.texts;
        if (!parsed.problem) break;
        problem = parsed.problem;
      } catch (error) {
        problem = (error as Error).message;
      }
    }
    return best ? best.join("\n\n") : null;
  }

  private async ask(blocks: readonly string[], problem: string): Promise<string | null> {
    const text = [`Translate these ${blocks.length} blocks:`, JSON.stringify(blocks), problem ? `Your previous answer was rejected: ${problem}. Fix it.` : ""].filter(Boolean).join("\n");
    const generate = () =>
      this.model.gateway.generate(
        {
          instructions: SYSTEM,
          messages: [{ role: "user", text }],
          maxOutputTokens: this.model.profile.maxOutputTokens,
          inputTokenUpperBound: new TextEncoder().encode(SYSTEM + text).byteLength + 2048,
          promptCacheKey: null,
        },
        { operationId: randomUUID(), signal: this.signal, deadlineEpochMs: null, timeoutMs: 240_000 },
      );
    const reply = this.recorder ? await this.recorder.operation("model call: Bulgarian rendition", generate, { message: text }) : await generate();
    this.recorder?.event("progress.reported", "info", { status: reply.status, answer: reply.text.slice(0, 6000), usage: reply.usage });
    this.spent.modelCalls += 1;
    if (reply.usage) {
      this.spent.inputTokens += reply.usage.inputTokens;
      this.spent.outputTokens += reply.usage.outputTokens;
      this.spent.cachedInputTokens += reply.usage.cachedInputTokens ?? 0;
      this.spent.reasoningTokens += reply.usage.reasoningTokens ?? 0;
    }
    return reply.status === "completed" ? reply.text : null;
  }
}
