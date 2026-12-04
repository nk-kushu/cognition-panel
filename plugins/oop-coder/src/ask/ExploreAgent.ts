import { ConfigurationError, ProtocolError, RunFailure } from "../errors";
import type { PromptLibrary } from "../knowledge/PromptLibrary";
import type { ChatMessage, IModelClient } from "../models/IModelClient";
import { ReplyParser } from "../protocol/ReplyParser";
import { RoleAgent } from "../agents/RoleAgent";

export type ConversationTurn = Readonly<{ role: "user" | "agent"; text: string }>;

/** What the explorer may do to the app: list a folder or read files, as text for a model. Nothing writes. */
export interface IAppReader {
  list(folder: string): Promise<string>;
  read(paths: readonly string[]): Promise<string>;
}

export type ExploreLimits = Readonly<{
  /** Listings and reads the model may ask for before it must answer. */
  maxSteps: number;
  /** One result is cut to this many characters. */
  maxResultChars: number;
  /** All results together; after it, reading is refused and the model must answer. */
  maxTotalChars: number;
}>;
export const DEFAULT_EXPLORE_LIMITS: ExploreLimits = { maxSteps: 10, maxResultChars: 14_000, maxTotalChars: 60_000 };

type Action =
  | Readonly<{ type: "list"; path: string }>
  | Readonly<{ type: "read"; paths: readonly string[] }>
  | Readonly<{ type: "answer"; text: string }>;

/**
 * Answers a question about the app by looking: the model asks to list a folder or read files, the reader does it (read-only, inside the
 * app, credentials refused), and the result goes back to the model, until it answers or the budget is spent. The model only ever
 * produces JSON actions; every file operation is done by the reader, so the model can name a path but not reach one the reader refuses.
 */
export class ExploreAgent {
  constructor(
    private readonly model: IModelClient,
    private readonly library: PromptLibrary,
    private readonly reader: IAppReader,
    private readonly limits: ExploreLimits = DEFAULT_EXPLORE_LIMITS,
  ) {}

  async answer(
    input: Readonly<{ question: string; conversation: readonly ConversationTurn[] }>,
    signal: AbortSignal,
    progress: (message: string) => void,
  ): Promise<string> {
    const history = input.conversation
      .slice(-6)
      .map((turn) => `${turn.role === "user" ? "User" : "Assistant"}: ${turn.text.slice(0, 1_500)}`)
      .join("\n");
    const messages: ChatMessage[] = [
      { role: "system", content: this.library.explorer() },
      { role: "user", content: `${history ? `Earlier in this chat:\n${history}\n\n` : ""}Question:\n${input.question}` },
    ];
    let used = 0;
    let invalid = 0;
    for (let step = 1; ; step++) {
      const mustAnswer = step > this.limits.maxSteps || used >= this.limits.maxTotalChars;
      if (mustAnswer) messages.push({ role: "user", content: 'No steps are left. Answer now from what you have seen: {"action": "answer", "text": "…"}.' });
      const reply = await this.model.complete({ role: "scout", label: `Explore ${step}`, messages }, signal);
      let action: Action;
      try {
        if (reply.truncated) throw new ProtocolError(["Your reply was cut off. Reply with a shorter JSON object."]);
        action = this.parse(reply.text);
      } catch (error) {
        if (!(error instanceof ProtocolError)) throw error;
        if (++invalid > 2) throw new RunFailure(`The model did not follow the action format. ${error.issues.join(" ")}`);
        messages.push({ role: "assistant", content: reply.text.slice(0, 4_000) }, { role: "user", content: `Rejected: ${error.issues.join(" ")}` });
        continue;
      }
      if (action.type === "answer") return action.text;
      if (mustAnswer) throw new RunFailure("The model kept exploring after its steps were spent.");

      progress(action.type === "list" ? `  Listing ${action.path || "."}` : `  Reading ${action.paths.join(", ")}`);
      const result = await this.run(action);
      used += result.length;
      messages.push({ role: "assistant", content: JSON.stringify(action) }, { role: "user", content: `Result:\n${result}` });
    }
  }

  /** A reader refusal (missing file, credentials, a link) is a result the model can react to, not a failure of the run. */
  private async run(action: Exclude<Action, { type: "answer" }>): Promise<string> {
    try {
      const text = action.type === "list" ? await this.reader.list(action.path) : await this.reader.read(action.paths);
      return text.length > this.limits.maxResultChars ? `${text.slice(0, this.limits.maxResultChars)}\n… (cut: ask for a narrower folder or a line range)` : text;
    } catch (error) {
      if (error instanceof ConfigurationError || error instanceof ProtocolError) return `Error: ${error.message}`;
      throw error;
    }
  }

  private parse(text: string): Action {
    // A model that is done often just writes its answer; text with no JSON in it is taken as the answer.
    const cleaned = ReplyParser.clean(text);
    if (!cleaned.includes("{")) return { type: "answer", text: cleaned };
    const raw = ReplyParser.json(text) as { action?: unknown; path?: unknown; paths?: unknown; text?: unknown } | null;
    switch (raw?.action) {
      case "list":
        return { type: "list", path: typeof raw.path === "string" ? raw.path : "" };
      case "read": {
        const paths = Array.isArray(raw.paths) ? raw.paths : typeof raw.path === "string" ? [raw.path] : [];
        if (paths.length === 0 || paths.length > 3 || paths.some((path) => typeof path !== "string"))
          throw new ProtocolError(['"read" needs "paths": an array of 1 to 3 file paths.']);
        return { type: "read", paths: paths as string[] };
      }
      case "answer":
        if (typeof raw.text !== "string" || !raw.text.trim()) throw new ProtocolError(['"answer" needs a non-empty "text".']);
        return { type: "answer", text: raw.text };
      default:
        throw new ProtocolError(['"action" must be "list", "read" or "answer".']);
    }
  }
}

export type Intent = "question" | "build";

/** Light model: decides whether free text is a question to answer or a task to build. Doubt means question: it only reads. */
export class IntentAgent extends RoleAgent<Readonly<{ message: string; conversation: readonly ConversationTurn[] }>, Intent> {
  constructor(
    model: IModelClient,
    private readonly library: PromptLibrary,
  ) {
    super(model, "scout", 1);
  }

  protected label(): string {
    return "Understand the request";
  }

  protected messages(input: Readonly<{ message: string; conversation: readonly ConversationTurn[] }>): ChatMessage[] {
    const last = input.conversation.slice(-2).map((turn) => `${turn.role}: ${turn.text.slice(0, 400)}`).join("\n");
    return [
      { role: "system", content: this.library.intent() },
      { role: "user", content: `${last ? `Earlier:\n${last}\n\n` : ""}Message:\n${input.message}` },
    ];
  }

  protected parse(reply: string): Intent {
    const intent = (ReplyParser.json(reply) as { intent?: unknown } | null)?.intent;
    if (intent === "question" || intent === "build") return intent;
    throw new ProtocolError(['"intent" must be "question" or "build".']);
  }
}
