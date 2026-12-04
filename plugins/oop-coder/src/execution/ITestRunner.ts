import type { TestCommand } from "../languages/ILanguageProfile";

/** The outcome of one process. `launchError` is set when the command could not start at all (not installed, not executable). */
export type ProcessResult = Readonly<{
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  launchError: string | undefined;
  durationMs: number;
}>;

/** Runs a test or check command in a directory. */
export interface ITestRunner {
  run(command: TestCommand, cwd: string, signal: AbortSignal): Promise<ProcessResult>;
}

export function passed(result: ProcessResult): boolean {
  return result.exitCode === 0 && !result.timedOut && result.launchError === undefined;
}
