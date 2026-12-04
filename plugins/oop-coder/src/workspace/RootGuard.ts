import { promises as fs } from "node:fs";
import path from "node:path";
import { ConflictError } from "../errors";

/**
 * Keeps writes inside the app's folder even when the app contains symbolic links. A relative path can look harmless
 * (`lib/x.ts`) while `lib` links to a folder elsewhere; the check follows the links of the deepest folder that already exists.
 */
export class RootGuard {
  private constructor(private readonly realRoot: string) {}

  static async forRoot(root: string): Promise<RootGuard> {
    return new RootGuard(await fs.realpath(root));
  }

  async assertInside(target: string): Promise<void> {
    let existing = path.resolve(target);
    for (;;) {
      try {
        await fs.lstat(existing);
        break;
      } catch {
        const parent = path.dirname(existing);
        if (parent === existing) break;
        existing = parent;
      }
    }
    const real = await fs.realpath(existing).catch(() => existing);
    if (real !== this.realRoot && !real.startsWith(this.realRoot + path.sep))
      throw new ConflictError(`Refused to write ${path.relative(this.realRoot, target)}: it resolves outside the app's folder through a symbolic link.`);
  }
}
