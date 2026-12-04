import { promises as fs } from "node:fs";
import path from "node:path";
import { SafePath } from "./SafePath";
import { isSecretPath } from "./SecretFiles";

export type ReadFile = Readonly<{ path: string; content: string; truncated: boolean }>;

export type ReadLimits = Readonly<{ perFileBytes: number; totalBytes: number }>;
export const DEFAULT_READ_LIMITS: ReadLimits = { perFileBytes: 16_000, totalBytes: 60_000 };

/**
 * The only way a model gets to see the app's files, and read-only. A file is readable when the scan listed it (so it is a
 * regular file inside the app, not a link or a tooling folder), is not a credentials file, resolves inside the app's real
 * folder, and is text.
 */
export class AppFiles {
  private constructor(
    private readonly realRoot: string,
    private readonly listed: ReadonlySet<string>,
    private readonly limits: ReadLimits,
  ) {}

  static async open(root: string, listed: readonly string[], limits: ReadLimits = DEFAULT_READ_LIMITS): Promise<AppFiles> {
    return new AppFiles(await fs.realpath(root), new Set(listed), limits);
  }

  /** The listed files a model may ask for. */
  readable(): string[] {
    return [...this.listed].filter((file) => !isSecretPath(file));
  }

  isReadable(relative: string): boolean {
    return this.listed.has(relative) && !isSecretPath(relative);
  }

  /** Why a path cannot be read, or undefined when it can. Used to tell the user, never to guess. */
  refusal(raw: string): string | undefined {
    let relative: string;
    try {
      relative = SafePath.normalize(raw);
    } catch {
      return `${raw} is not a path inside the app`;
    }
    if (isSecretPath(relative)) return `${relative} may hold credentials, so it is never read`;
    if (!this.listed.has(relative)) return `${relative} is not a regular file of the app (or it is too large)`;
    return undefined;
  }

  async read(raw: string, maxBytes = this.limits.perFileBytes): Promise<ReadFile | undefined> {
    if (this.refusal(raw)) return undefined;
    const relative = SafePath.normalize(raw);
    const real = await fs.realpath(path.join(this.realRoot, relative)).catch(() => undefined);
    if (!real || !real.startsWith(this.realRoot + path.sep)) return undefined;
    const buffer = await fs.readFile(real).catch(() => undefined);
    if (!buffer || buffer.includes(0)) return undefined;
    const truncated = buffer.length > maxBytes;
    return { path: relative, content: buffer.subarray(0, maxBytes).toString("utf8"), truncated };
  }

  /** Reads in order until the total budget is spent; the rest are reported as skipped, not silently dropped. */
  async readMany(paths: readonly string[]): Promise<{ files: ReadFile[]; skipped: string[] }> {
    const files: ReadFile[] = [];
    const skipped: string[] = [];
    let used = 0;
    for (const raw of [...new Set(paths)]) {
      const remaining = this.limits.totalBytes - used;
      const file = remaining > 0 ? await this.read(raw, Math.min(this.limits.perFileBytes, remaining)) : undefined;
      if (!file) {
        skipped.push(raw);
        continue;
      }
      used += Buffer.byteLength(file.content);
      files.push(file);
    }
    return { files, skipped };
  }
}
