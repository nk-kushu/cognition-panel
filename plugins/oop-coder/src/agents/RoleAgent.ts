import { ProtocolError, RunFailure } from "../errors";
import type { ChatMessage, IModelClient } from "../models/IModelClient";
import type { ModelRole } from "../models/ModelPlan";

/** What the pipeline needs from an agent; tests and alternative implementations plug in here. */
export interface IAgent<Input, Output> {
  run(input: Input, signal: AbortSignal): Promise<Output>;
}

/**
 * One role's call to a model (Template Method). A subclass says how to build the messages and how to read and check the
 * reply; this class makes the call and, when the reply breaks the format or fails a check, tells the model exactly what
 * was wrong and asks again, a bounded number of times.
 */
export abstract class RoleAgent<Input, Output> implements IAgent<Input, Output> {
  protected constructor(
    private readonly model: IModelClient,
    private readonly role: ModelRole,
    private readonly maxCorrections = 2,
  ) {}

  protected abstract label(input: Input): string;
  protected abstract messages(input: Input): ChatMessage[];
  /** Reads and checks the reply. Throw `ProtocolError` with the issues to make the model try again. */
  protected abstract parse(reply: string, input: Input): Output;

  async run(input: Input, signal: AbortSignal): Promise<Output> {
    const base = this.messages(input);
    const label = this.label(input);
    let correction: ChatMessage[] = [];
    for (let attempt = 0; ; attempt++) {
      const reply = await this.model.complete({ role: this.role, label, messages: [...base, ...correction] }, signal);
      let issues: readonly string[];
      try {
        if (reply.truncated) throw new ProtocolError(["Your reply was cut off by the output limit. Return a shorter, complete reply."]);
        return this.parse(reply.text, input);
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error;
        issues = error.issues;
      }
      if (attempt >= this.maxCorrections)
        throw new RunFailure(`${label}: the model did not produce a valid reply after ${attempt + 1} tries. ${issues.slice(0, 5).join(" ")}`);
      correction = [
        { role: "assistant", content: reply.truncated ? "(cut off)" : reply.text.slice(0, 16_000) },
        { role: "user", content: `Your reply was rejected:\n${issues.slice(0, 12).map((issue) => `- ${issue}`).join("\n")}\nReturn the complete corrected reply in the required format.` },
      ];
    }
  }
}

