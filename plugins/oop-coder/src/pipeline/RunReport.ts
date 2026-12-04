import type { Blueprint } from "../domain/Blueprint";
import type { GeneratedFile } from "../protocol/ReplyParser";

export type RoundSummary = Readonly<{ round: number; passed: boolean; failing: readonly string[]; durationMs: number }>;
export type RunStatus = "designed" | "green" | "red";

/** What a run did, collected stage by stage and rendered once at the end. */
export class RunReport {
  /** Where the run could read and write, for example `app lng-trainer`. */
  scope = "";
  /** App files that were read for the task. */
  read: string[] = [];
  blueprint: Blueprint | undefined;
  files: GeneratedFile[] = [];
  warnings: string[] = [];
  rounds: RoundSummary[] = [];
  fixes: Record<string, number> = {};
  arbitrations: string[] = [];
  status: RunStatus = "designed";
  /** The last failing output when the run ended red. */
  unresolved: string | undefined;
  applied = false;
  draftDirectory: string | undefined;

  warn(message: string): void {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }
}
