import type { ProjectSnapshot } from "../workspace/ProjectScanner";

/** A process to run: argv without a shell, so nothing a model wrote is ever interpreted by one. */
export type TestCommand = Readonly<{ argv: readonly string[]; env?: Readonly<Record<string, string>> }>;

/** What a source file declares: the names the guards require to survive implementation. */
export type Declarations = Readonly<{
  names: readonly string[];
  /** Normalized `class X extends Y implements Z` text per class or interface: it must not change. */
  headers: ReadonlyMap<string, string>;
}>;

/**
 * Everything that differs between languages (Strategy pattern). The pipeline never branches on a language;
 * adding one means adding a profile and registering it.
 */
export interface ILanguageProfile {
  readonly id: "typescript" | "python";
  /** Text inside every stubbed body. Skeleton and implementation guards look for it. */
  readonly stubMarker: string;
  isSourcePath(path: string): boolean;
  isTestPath(path: string): boolean;
  /** The one statement a skeleton method contains, e.g. `throw new Error("NOT_IMPLEMENTED: A.b");`. */
  stubStatement(owner: string, member: string): string;
  /** Whether the project looks like this language. */
  detect(snapshot: ProjectSnapshot): boolean;
  /** Conventions for the prompts: file layout, import style, test framework, idioms. */
  styleNotes(snapshot: ProjectSnapshot): readonly string[];
  /** Runs the given test files, and nothing else. */
  testCommand(snapshot: ProjectSnapshot, testFiles: readonly string[]): TestCommand;
  /** A type or syntax check over the project, whose output is only read for generated files. */
  staticCheck(snapshot: ProjectSnapshot): TestCommand | undefined;
  declarations(content: string): Declarations;
}
