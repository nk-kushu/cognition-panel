import type { Declarations, ILanguageProfile, TestCommand } from "./ILanguageProfile";
import type { ProjectSnapshot } from "../workspace/ProjectScanner";

type Framework = "vitest" | "jest" | "node-tsx" | "node-strip-types";

export class TypeScriptProfile implements ILanguageProfile {
  readonly id = "typescript" as const;
  readonly stubMarker = "NOT_IMPLEMENTED";

  isSourcePath(path: string): boolean {
    return /\.ts$/.test(path) && !/\.d\.ts$/.test(path) && !this.isTestPath(path);
  }

  isTestPath(path: string): boolean {
    return /\.(test|spec)\.ts$/.test(path);
  }

  stubStatement(owner: string, member: string): string {
    return `throw new Error("NOT_IMPLEMENTED: ${owner}.${member}");`;
  }

  detect(snapshot: ProjectSnapshot): boolean {
    return snapshot.files.includes("tsconfig.json") || snapshot.files.some((file) => file.endsWith(".ts"));
  }

  styleNotes(snapshot: ProjectSnapshot): readonly string[] {
    const framework = this.framework(snapshot);
    const notes = [
      "Language: TypeScript, ES modules, strict typing. No `any`; use `unknown` and narrow.",
      "One exported class, interface or type per file; the file name is the declaration name.",
      "Depend on interfaces (`IName`) and receive collaborators through the constructor. No `new` of a collaborator inside a class, no module-level mutable state.",
      "Mark fields `readonly` and make value objects immutable. Throw typed `Error` subclasses for failures, never strings.",
    ];
    if (framework === "vitest") notes.push('Tests use vitest: `import { describe, it, expect } from "vitest";`.');
    else if (framework === "jest") notes.push("Tests use jest (`describe`, `it`, `expect` are globals).");
    else
      notes.push(
        'Tests use `node:test` and `node:assert/strict`: `import { describe, it } from "node:test"; import assert from "node:assert/strict";`.',
      );
    notes.push(
      framework === "node-strip-types"
        ? "Relative imports MUST end in `.ts` (Node's type stripping needs the extension)."
        : "Match the import style of the existing files (extensionless or `.js` suffix).",
    );
    return notes;
  }

  testCommand(snapshot: ProjectSnapshot, testFiles: readonly string[]): TestCommand {
    switch (this.framework(snapshot)) {
      case "vitest":
        return { argv: ["npx", "--no-install", "vitest", "run", "--reporter=default", ...testFiles] };
      case "jest":
        return { argv: ["npx", "--no-install", "jest", "--ci", ...testFiles] };
      case "node-tsx":
        return { argv: ["node", "--import", "tsx", "--test", ...testFiles] };
      case "node-strip-types":
        return { argv: ["node", "--experimental-strip-types", "--test", ...testFiles] };
    }
  }

  staticCheck(snapshot: ProjectSnapshot): TestCommand | undefined {
    return snapshot.files.includes("tsconfig.json")
      ? { argv: ["npx", "--no-install", "tsc", "--noEmit", "-p", "tsconfig.json", "--pretty", "false"] }
      : undefined;
  }

  declarations(content: string): Declarations {
    const names: string[] = [];
    for (const match of content.matchAll(/^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:class|interface|type|enum|function|const)\s+([A-Za-z_]\w*)/gm))
      names.push(match[1]!);
    const headers = new Map<string, string>();
    for (const match of content.matchAll(/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:class|interface)\s+([A-Za-z_]\w*)([^{]*)\{/gm))
      headers.set(match[1]!, `${match[1]}${match[2]}`.replace(/\s+/g, " ").trim());
    return { names, headers };
  }

  private framework(snapshot: ProjectSnapshot): Framework {
    const manifest = snapshot.packageJson ?? {};
    const dependencies = { ...(manifest.dependencies as object | undefined), ...(manifest.devDependencies as object | undefined) } as Record<string, unknown>;
    if ("vitest" in dependencies) return "vitest";
    if ("jest" in dependencies) return "jest";
    return "tsx" in dependencies ? "node-tsx" : "node-strip-types";
  }
}
