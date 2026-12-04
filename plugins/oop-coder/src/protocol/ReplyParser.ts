import { ProtocolError } from "../errors";
import { SafePath } from "../workspace/SafePath";

/** A file a model produced: a project-relative path and its full text. */
export type GeneratedFile = Readonly<{ path: string; content: string }>;

/**
 * Reads what models return. Plans come back as one JSON object; code comes back as `<file path="...">` blocks, because
 * long code inside a JSON string is where models make escaping mistakes.
 */
export class ReplyParser {
  /** Drops the reasoning some models print before the answer. */
  static clean(text: string): string {
    return text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*<\/think>/i, "").trim();
  }

  /** The first balanced JSON object in the reply, with or without a code fence around it. */
  static json(text: string): unknown {
    const cleaned = ReplyParser.clean(text);
    const start = cleaned.indexOf("{");
    if (start < 0) throw new ProtocolError(["Reply with one JSON object and nothing else."]);
    const end = ReplyParser.matchingBrace(cleaned, start);
    if (end < 0) throw new ProtocolError(["The JSON object is not closed. Reply with one complete JSON object."]);
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch (error) {
      throw new ProtocolError([`The reply is not valid JSON (${(error as Error).message}).`]);
    }
  }

  /** Every `<file path="...">…</file>` block; paths are checked, a repeated path is an error. */
  static files(text: string): GeneratedFile[] {
    const cleaned = ReplyParser.clean(text);
    const files: GeneratedFile[] = [];
    const seen = new Set<string>();
    const pattern = /<file\s+path\s*=\s*(?:"([^"]+)"|'([^']+)')\s*>\r?\n?([\s\S]*?)\r?\n?[ \t]*<\/file>/g;
    for (const match of cleaned.matchAll(pattern)) {
      const path = SafePath.normalize(match[1] ?? match[2] ?? "");
      if (seen.has(path)) throw new ProtocolError([`The file ${path} appears twice. Return each file once.`]);
      seen.add(path);
      files.push({ path, content: ReplyParser.unfence(match[3] ?? "") });
    }
    if (files.length === 0) throw new ProtocolError(['Return every file as <file path="relative/path">…complete content…</file>.']);
    return files;
  }

  /** Some models put a Markdown fence inside the file tag; the fence is not part of the file. */
  private static unfence(content: string): string {
    const trimmed = content.trim();
    const fenced = /^```[\w+-]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
    return `${(fenced ? fenced[1]! : content).replace(/\s+$/, "")}\n`;
  }

  private static matchingBrace(text: string, start: number): number {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const char = text[i];
      if (inString) {
        if (char === "\\") i++;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === "{") depth++;
      else if (char === "}" && --depth === 0) return i;
    }
    return -1;
  }
}
