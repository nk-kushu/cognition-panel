import { ConfigurationError } from "./errors";
import type { RunMode } from "./pipeline/RunSettings";

/** What the user asked for: a run of the coding pipeline, or a look at the app's files (no model involved). */
export type ParsedRequest =
  | Readonly<{ kind: "run"; mode: RunMode; task: string }>
  | Readonly<{ kind: "files"; folder: string }>
  | Readonly<{ kind: "read"; paths: readonly string[] }>
  /** An explicit question about the app: answered by exploring its files. */
  | Readonly<{ kind: "ask"; question: string }>
  /** No command: whether it is a question or a task is decided by a model, because a question must never start a build. */
  | Readonly<{ kind: "text"; text: string }>;

type CommandKind = "design" | "build" | "files" | "read" | "ask";

/** Splits a chat message into the slash command and its argument. */
export class CommandParser {
  static readonly COMMANDS: Readonly<Record<string, CommandKind>> = { "/design": "design", "/build": "build", "/files": "files", "/read": "read", "/ask": "ask" };

  parse(message: string): ParsedRequest {
    const text = message.trim();
    const match = /^(\/\S+)(?:\s+([\s\S]*))?$/.exec(text);
    if (!match) {
      if (!text) throw new ConfigurationError("Write a question about the app, or /build <task>.");
      return { kind: "text", text: this.limited(text) };
    }
    const command = match[1]!.toLowerCase();
    const kind = CommandParser.COMMANDS[command];
    if (!kind) throw new ConfigurationError(`Unknown command ${command}. Use ${Object.keys(CommandParser.COMMANDS).join(", ")}, or write the task directly.`);
    const argument = (match[2] ?? "").trim();
    if (kind === "files") return { kind, folder: argument };
    if (kind === "read") return { kind, paths: argument.split(/\s+/).filter(Boolean) };
    if (kind === "ask") {
      if (!argument) throw new ConfigurationError("Ask something about the app, for example: /ask where is the login handled?");
      return { kind, question: this.limited(argument) };
    }
    return this.task(kind, argument);
  }

  private task(mode: RunMode, task: string): ParsedRequest {
    if (!task) throw new ConfigurationError("Describe what to build, for example: /build a rate limiter with pluggable algorithms.");
    return { kind: "run", mode, task: this.limited(task) };
  }

  private limited(text: string): string {
    if (text.length > 8_000) throw new ConfigurationError("The message is longer than 8000 characters. Shorten it.");
    return text;
  }
}
