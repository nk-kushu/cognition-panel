import { promises as fs } from "node:fs";
import path from "node:path";
import { RunFailure } from "../errors";
import { isSecretPath } from "./SecretFiles";

/** What the agents may know about the project: its files, its manifest and a few source samples. */
export type ProjectSnapshot = Readonly<{
  root: string;
  /** Every project file (relative, forward slashes), excluding tooling directories. */
  files: readonly string[];
  /** Dependency directories (node_modules, .venv) that staging links instead of copying. */
  linkedDirs: readonly string[];
  packageJson: Readonly<Record<string, unknown>> | undefined;
  /** Short excerpts of the manifest files and a few sources, so the architect follows the project's conventions. */
  samples: readonly Readonly<{ path: string; excerpt: string }>[];
}>;

export const SKIPPED_DIRS = new Set([
  ".git", "dist", "build", "out", ".next", ".turbo", ".cache", "coverage", "__pycache__", ".pytest_cache", ".mypy_cache",
  "target", ".oop-coder", ".idea", ".vscode",
]);
export const LINKED_DIRS = new Set(["node_modules", ".venv", "venv"]);
const MANIFESTS = ["package.json", "tsconfig.json", "pyproject.toml", "pytest.ini", "setup.cfg"];
const SOURCE_EXTENSIONS = new Set([".ts", ".py"]);

export type ScanLimits = Readonly<{ maxFiles: number; maxFileBytes: number; maxTotalBytes: number }>;
export const DEFAULT_SCAN_LIMITS: ScanLimits = { maxFiles: 20_000, maxFileBytes: 1_048_576, maxTotalBytes: 200 * 1_048_576 };

/** Reads the project once. A project too large to stage fails here, before any model is paid for. */
export class ProjectScanner {
  constructor(private readonly limits: ScanLimits = DEFAULT_SCAN_LIMITS) {}

  async scan(root: string): Promise<ProjectSnapshot> {
    const absolute = path.resolve(root);
    const files: string[] = [];
    const linkedDirs: string[] = [];
    let total = 0;
    const walk = async (relative: string, depth: number): Promise<void> => {
      const entries = await fs.readdir(path.join(absolute, relative), { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const child = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (LINKED_DIRS.has(entry.name)) {
            if (depth <= 3) linkedDirs.push(child);
          } else if (!SKIPPED_DIRS.has(entry.name)) await walk(child, depth + 1);
        } else if (entry.isFile()) {
          const { size } = await fs.stat(path.join(absolute, child));
          if (size > this.limits.maxFileBytes) continue;
          total += size;
          files.push(child);
          if (files.length > this.limits.maxFiles || total > this.limits.maxTotalBytes)
            throw new RunFailure(
              `The project is too large to test in a staged copy (more than ${this.limits.maxFiles} files or ${Math.round(this.limits.maxTotalBytes / 1_048_576)} MB). Open a smaller project folder.`,
            );
        }
      }
    };
    await walk("", 0);
    return { root: absolute, files, linkedDirs, packageJson: await this.packageJson(absolute, files), samples: await this.samples(absolute, files) };
  }

  private async packageJson(root: string, files: readonly string[]): Promise<Record<string, unknown> | undefined> {
    if (!files.includes("package.json")) return undefined;
    try {
      const parsed = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")) as unknown;
      return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }

  private async samples(root: string, files: readonly string[]): Promise<{ path: string; excerpt: string }[]> {
    const manifests = MANIFESTS.filter((name) => files.includes(name) && !isSecretPath(name));
    const sources = files
      .filter((file) => SOURCE_EXTENSIONS.has(path.extname(file)) && !isSecretPath(file) && !/(^|\/)(tests?|__tests__)\//.test(file) && !/\.(test|spec)\./.test(file))
      .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
      .slice(0, 3);
    const samples: { path: string; excerpt: string }[] = [];
    for (const file of [...manifests, ...sources]) {
      const text = await fs.readFile(path.join(root, file), "utf8").catch(() => "");
      samples.push({ path: file, excerpt: text.slice(0, 2_500) });
    }
    return samples;
  }
}
