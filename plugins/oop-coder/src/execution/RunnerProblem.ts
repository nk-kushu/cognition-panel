/** Tells "the test tooling is not there" from "the code under test failed", so a missing tool is reported, not fixed in a loop. */
export class RunnerProblem {
  private static readonly SIGNS = [
    /could not determine executable to run/i,
    /command not found/i,
    /\bENOENT\b.*(vitest|jest|tsx|tsc|pytest|python3?)\b/i,
    /No module named '?pytest/i,
    /No module named pytest/i,
    /Cannot find (?:package|module) '(?:vitest|jest|tsx)/i,
    /ERR_MODULE_NOT_FOUND.*(vitest|jest|tsx)/i,
    /Missing script/i,
  ];

  /** A short explanation when the output shows the tooling is unavailable, otherwise undefined. */
  static detect(output: string, exitCode: number | null, launchError: string | undefined): string | undefined {
    if (launchError) return `the test command could not start (${launchError})`;
    if (exitCode === 127) return "the test command was not found";
    const sign = RunnerProblem.SIGNS.find((pattern) => pattern.test(output));
    return sign ? `the test tooling is not installed in the project (${output.trim().split("\n").find((line) => sign.test(line))?.trim().slice(0, 160)})` : undefined;
  }
}
