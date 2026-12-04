import type { IModelClient, ModelCall, ModelReply } from "../../src/models/IModelClient";

/** Replies by call label, in order. A call with no reply left fails the test, so the script must match the pipeline exactly. */
export class ScriptedModel implements IModelClient {
  readonly calls: Array<{ role: string; label: string; user: string }> = [];
  private readonly queues = new Map<string, Array<string | ModelReply>>();

  on(label: string, ...replies: Array<string | ModelReply>): this {
    this.queues.set(label, [...(this.queues.get(label) ?? []), ...replies]);
    return this;
  }

  async complete(call: ModelCall): Promise<ModelReply> {
    this.calls.push({ role: call.role, label: call.label, user: call.messages.map((m) => m.content).join("\n---\n") });
    const next = this.queues.get(call.label)?.shift();
    if (next === undefined) throw new Error(`No scripted reply for "${call.label}"`);
    return typeof next === "string" ? { text: next, truncated: false } : next;
  }

  labels(): string[] {
    return this.calls.map((call) => call.label);
  }
}

/** A model reply holding files. */
export function files(entries: Record<string, string>): string {
  return Object.entries(entries)
    .map(([path, content]) => `<file path="${path}">\n${content}\n</file>`)
    .join("\n");
}
