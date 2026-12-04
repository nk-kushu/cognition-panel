import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

/** A scratch project directory, removed with `dispose()`. */
export class TempProject {
  private constructor(readonly root: string) {}

  static async create(files: Record<string, string> = { "package.json": '{ "name": "demo", "type": "module" }' }): Promise<TempProject> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "oop-coder-test-"));
    for (const [file, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), content);
    }
    return new TempProject(root);
  }

  async read(file: string): Promise<string | undefined> {
    return fs.readFile(path.join(this.root, file), "utf8").catch(() => undefined);
  }

  async list(): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await fs.readdir(path.join(this.root, dir), { withFileTypes: true })) {
        const child = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(child);
        else out.push(child);
      }
    };
    await walk("");
    return out.sort();
  }

  async dispose(): Promise<void> {
    await fs.rm(this.root, { recursive: true, force: true });
  }
}
