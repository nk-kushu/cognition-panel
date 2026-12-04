import path from "node:path";
import type { ComponentSpec } from "../domain/Blueprint";

/** Finds which components a failing test or check output points at. */
export class FailureLocator {
  constructor(private readonly components: readonly ComponentSpec[]) {}

  /** Classes whose test file or source file is named in the output, in blueprint order. */
  locate(output: string): ComponentSpec[] {
    return this.components.filter(
      (component) =>
        component.kind === "class" &&
        component.testPath !== undefined &&
        [component.testPath, component.path].some((file) => mentions(output, file)),
    );
  }

  /** Output lines about the given files only, so a project's own unrelated errors never become the agent's problem. */
  static linesAbout(output: string, files: readonly string[]): string {
    return output
      .split("\n")
      .filter((line) => files.some((file) => mentions(line, file)))
      .join("\n");
  }

  /** The part of the output worth sending to a model: the lines around the first failures, capped. */
  static excerpt(output: string, maxChars = 6_000): string {
    const trimmed = output.replace(ANSI_COLORS, "").trim();
    if (trimmed.length <= maxChars) return trimmed;
    return `${trimmed.slice(0, Math.floor(maxChars / 3))}\n…\n${trimmed.slice(trimmed.length - Math.floor((maxChars * 2) / 3))}`;
  }
}

/** Terminal color codes, which some tools print even when told not to. */
const ANSI_COLORS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function mentions(text: string, file: string): boolean {
  return text.includes(file) || text.includes(path.posix.basename(file));
}
