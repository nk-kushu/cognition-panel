import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProtocolError } from "../errors";
import type { GeneratedFile } from "../protocol/ReplyParser";
import type { ProjectSnapshot } from "./ProjectScanner";
import { SafePath } from "./SafePath";

/**
 * A throwaway copy of the project where the whole run happens: skeleton, tests, implementation and test runs.
 * The real project is untouched until `WorkspaceApplier` copies the green result over. Dependency directories are
 * linked, not copied.
 */
export class StagingArea {
  private readonly written = new Map<string, string>();

  private constructor(
    readonly root: string,
    private readonly existing: ReadonlySet<string>,
  ) {}

  static async create(snapshot: ProjectSnapshot): Promise<StagingArea> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "oop-coder-"));
    try {
      for (const file of snapshot.files) {
        const target = path.join(root, file);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(path.join(snapshot.root, file), target);
      }
      for (const dir of snapshot.linkedDirs) {
        const target = path.join(root, dir);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.symlink(path.join(snapshot.root, dir), target, "dir");
      }
    } catch (error) {
      await fs.rm(root, { recursive: true, force: true });
      throw error;
    }
    return new StagingArea(root, new Set(snapshot.files));
  }

  /** Writes a generated file. Files that came from the project are never overwritten. */
  async write(file: GeneratedFile): Promise<void> {
    const normalized = SafePath.normalize(file.path);
    if (this.existing.has(normalized)) throw new ProtocolError([`${normalized} is an existing project file and cannot be changed.`]);
    const target = SafePath.resolveInside(this.root, normalized);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file.content, "utf8");
    this.written.set(normalized, file.content);
  }

  read(file: string): string | undefined {
    return this.written.get(SafePath.normalize(file));
  }

  /** Everything written so far, in the order it was first written. */
  generated(): GeneratedFile[] {
    return [...this.written].map(([filePath, content]) => ({ path: filePath, content }));
  }

  async dispose(): Promise<void> {
    await fs.rm(this.root, { recursive: true, force: true });
  }
}
