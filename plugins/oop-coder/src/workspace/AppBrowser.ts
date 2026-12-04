import { promises as fs } from "node:fs";
import path from "node:path";
import type { IAppReader } from "../ask/ExploreAgent";
import { ConfigurationError } from "../errors";
import { LINKED_DIRS, SKIPPED_DIRS } from "./ProjectScanner";
import { SafePath } from "./SafePath";
import { isSecretPath } from "./SecretFiles";

export type BrowserLimits = Readonly<{ maxEntries: number; maxCharsPerFile: number; maxFilesPerRead: number }>;
export const DEFAULT_BROWSER_LIMITS: BrowserLimits = { maxEntries: 300, maxCharsPerFile: 40_000, maxFilesPerRead: 5 };

/**
 * What the user sees when they ask to browse the app: a folder listing and file contents, as Markdown. It never calls a model, never
 * leaves the app's folder (links are not followed, `..` is refused) and never shows credentials files.
 */
export class AppBrowser implements IAppReader {
  private constructor(
    private readonly realRoot: string,
    private readonly limits: BrowserLimits,
  ) {}

  static async open(root: string, limits: BrowserLimits = DEFAULT_BROWSER_LIMITS): Promise<AppBrowser> {
    return new AppBrowser(await fs.realpath(root), limits);
  }

  /** The folder's direct entries: folders first, then files with their sizes. Folders that are tooling are named but not opened. */
  async list(folder: string): Promise<string> {
    const relative = this.relative(folder);
    const real = await this.inside(relative, "directory");
    const entries = await fs.readdir(real, { withFileTypes: true });
    const dirs: string[] = [];
    const files: string[] = [];
    const hidden: string[] = [];
    let links = 0;
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) links++;
      else if (entry.isDirectory()) (SKIPPED_DIRS.has(entry.name) || LINKED_DIRS.has(entry.name) ? hidden : dirs).push(entry.name);
      else if (entry.isFile()) {
        const { size } = await fs.stat(path.join(real, entry.name));
        const child = relative ? `${relative}/${entry.name}` : entry.name;
        files.push(`\`${entry.name}\` · ${formatSize(size)}${isSecretPath(child) ? " · credentials, never read" : ""}`);
      }
    }
    const shown = [...dirs.map((name) => `\`${name}/\``), ...files];
    const lines = [`## ${relative || "."}/`, ""];
    if (shown.length === 0) lines.push("_Empty._");
    else lines.push(...shown.slice(0, this.limits.maxEntries).map((entry) => `- ${entry}`));
    if (shown.length > this.limits.maxEntries) lines.push(`- … ${shown.length - this.limits.maxEntries} more. List a subfolder to see them.`);
    const notes = [
      hidden.length ? `not opened: ${hidden.map((name) => `\`${name}/\``).join(", ")}` : "",
      links ? `${links} symbolic link${links === 1 ? "" : "s"} not followed` : "",
    ].filter(Boolean);
    if (notes.length) lines.push("", `_${notes.join("; ")}._`);
    return lines.join("\n");
  }

  /** Each request is `path` or `path:from-to` (1-based, inclusive lines). */
  async read(requests: readonly string[]): Promise<string> {
    if (requests.length === 0) throw new ConfigurationError("Name a file to read, for example: /read src/index.ts or /read src/index.ts:10-40.");
    if (requests.length > this.limits.maxFilesPerRead) throw new ConfigurationError(`Read at most ${this.limits.maxFilesPerRead} files at a time.`);
    const sections: string[] = [];
    for (const request of requests) sections.push(await this.readOne(request));
    return sections.join("\n\n");
  }

  private async readOne(request: string): Promise<string> {
    const match = /^(.*?)(?::(\d+)(?:-(\d+))?)?$/.exec(request)!;
    const relative = this.relative(match[1]!);
    if (!relative) throw new ConfigurationError("Name a file, not the app's folder. Use /files to list it.");
    if (isSecretPath(relative)) return `### ${relative}\n\n_Refused: this file may hold credentials, so it is never shown._`;
    const real = await this.inside(relative, "file");
    const buffer = await fs.readFile(real);
    if (buffer.includes(0)) return `### ${relative}\n\n_Not shown: this is a binary file (${formatSize(buffer.length)})._`;

    const lines = buffer.toString("utf8").split("\n");
    if (lines.at(-1) === "") lines.pop();
    const from = match[2] ? Math.max(1, Number(match[2])) : 1;
    const to = match[3] ? Math.min(lines.length, Number(match[3])) : match[2] ? from : lines.length;
    if (from > lines.length) return `### ${relative}\n\n_The file has only ${lines.length} lines._`;
    let text = lines.slice(from - 1, to).join("\n");
    let cut = false;
    if (text.length > this.limits.maxCharsPerFile) {
      text = text.slice(0, this.limits.maxCharsPerFile);
      cut = true;
    }
    const shown = text.split("\n").length;
    const range = from === 1 && to === lines.length && !cut ? `${lines.length} lines` : `lines ${from}–${from + shown - 1} of ${lines.length}`;
    // A longer fence than any inside the file keeps a Markdown file from closing the block early.
    const fence = "`".repeat(Math.max(3, longestRun(text, "`") + 1));
    return `### ${relative} · ${range}\n\n${fence}${path.extname(relative).slice(1)}\n${text}\n${fence}${cut ? "\n\n_Cut here. Read the next part with a line range, e.g. /read " + relative + ":" + (from + shown) + "-" + (from + shown + 200) + "._" : ""}`;
  }

  private relative(raw: string): string {
    const value = raw.trim().replace(/^\.\/+/, "").replace(/\/+$/, "");
    return value === "" || value === "." ? "" : SafePath.normalize(value);
  }

  /** The real path of an entry of the given kind, refusing links and anything that resolves outside the app. */
  private async inside(relative: string, kind: "file" | "directory"): Promise<string> {
    const target = path.join(this.realRoot, relative);
    const info = await fs.lstat(target).catch(() => undefined);
    if (!info) throw new ConfigurationError(`${relative || "."} does not exist in the app.`);
    if (info.isSymbolicLink()) throw new ConfigurationError(`${relative} is a symbolic link; links are not followed.`);
    if (kind === "file" ? !info.isFile() : !info.isDirectory())
      throw new ConfigurationError(kind === "file" ? `${relative} is a folder. Use /files ${relative} to list it.` : `${relative} is a file. Use /read ${relative}.`);
    const real = await fs.realpath(target);
    if (real !== this.realRoot && !real.startsWith(this.realRoot + path.sep)) throw new ConfigurationError(`${relative} resolves outside the app.`);
    return real;
  }
}

function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1_048_576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function longestRun(text: string, char: string): number {
  let best = 0;
  let run = 0;
  for (const c of text) {
    run = c === char ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}
