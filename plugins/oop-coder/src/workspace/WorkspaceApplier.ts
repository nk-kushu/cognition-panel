import { promises as fs } from "node:fs";
import path from "node:path";
import { ConflictError } from "../errors";
import type { GeneratedFile } from "../protocol/ReplyParser";
import { RootGuard } from "./RootGuard";
import { SafePath } from "./SafePath";

/** Copies generated files into the real project: only new files, all or nothing. */
export class WorkspaceApplier {
  constructor(private readonly root: string) {}

  async apply(files: readonly GeneratedFile[]): Promise<void> {
    const targets = files.map((file) => ({ file, absolute: SafePath.resolveInside(this.root, file.path) }));
    const guard = await RootGuard.forRoot(this.root);
    for (const { absolute } of targets) await guard.assertInside(absolute);
    const taken: string[] = [];
    for (const { file, absolute } of targets) if (await exists(absolute)) taken.push(file.path);
    if (taken.length) throw new ConflictError(`Not applied: ${taken.join(", ")} appeared in the project while the run worked. The files are kept as a draft.`);

    const created: string[] = [];
    try {
      for (const { file, absolute } of targets) {
        await fs.mkdir(path.dirname(absolute), { recursive: true });
        // `wx` fails if the file appeared meanwhile, so nothing is ever overwritten.
        await fs.writeFile(absolute, file.content, { encoding: "utf8", flag: "wx" });
        created.push(absolute);
      }
    } catch (error) {
      await Promise.all(created.map((file) => fs.rm(file, { force: true })));
      throw error;
    }
  }
}

/** Saves files that were not applied under `.oop-coder/<run>/`, so a failed run's work can still be read. */
export class DraftStore {
  constructor(
    private readonly root: string,
    private readonly runId: string,
  ) {}

  get directory(): string {
    return `.oop-coder/${this.runId}`;
  }

  async save(files: readonly GeneratedFile[]): Promise<string> {
    const guard = await RootGuard.forRoot(this.root);
    for (const file of files) {
      // The file's own path is checked; the draft directory is ours, and SafePath would refuse its name.
      const target = path.join(this.root, this.directory, SafePath.normalize(file.path));
      await guard.assertInside(target);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, file.content, "utf8");
    }
    return this.directory;
  }
}

async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(
    () => true,
    () => false,
  );
}
