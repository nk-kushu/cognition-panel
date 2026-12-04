import type { RunReport } from "./pipeline/RunReport";
import type { RunMode } from "./pipeline/RunSettings";
import type { ModelPlan } from "./models/ModelPlan";

/** Turns a run's report into the Markdown the chat shows. */
export class ReportRenderer {
  render(report: RunReport, mode: RunMode, models: ModelPlan): string {
    const lines: string[] = [this.headline(report, mode)];
    if (report.scope) lines.push("", `Worked in ${report.scope}: read-only access to its files, writes only inside it.`);
    if (report.read.length) lines.push("", `Read: ${report.read.map((file) => `\`${file}\``).join(", ")}.`);
    const blueprint = report.blueprint;
    if (blueprint) {
      lines.push("", "## Design", blueprint.summary);
      if (blueprint.patterns.length)
        lines.push("", ...blueprint.patterns.map((pattern) => `- **${pattern.name}**: ${pattern.rationale}`.trimEnd()));
      lines.push(
        "",
        "| Component | Kind | File | Tests |",
        "| --- | --- | --- | --- |",
        ...blueprint.components.map((c) => `| \`${c.name}\` | ${c.kind} | \`${c.path}\` | ${c.testPath ? `\`${c.testPath}\`` : "-"} |`),
      );
    }
    if (report.rounds.length) {
      lines.push("", "## Test runs");
      for (const round of report.rounds) {
        const detail = round.passed ? "passed" : `failed${round.failing.length ? ` (${round.failing.join(", ")})` : ""}`;
        lines.push(`- ${round.round === 0 ? "First run" : `After fix round ${round.round}`}: ${detail}`);
      }
    }
    const fixes = Object.entries(report.fixes);
    if (fixes.length) lines.push("", `Fixes: ${fixes.map(([name, count]) => `${name} ×${count}`).join(", ")}.`);
    if (report.arbitrations.length) lines.push("", "## Architect decisions", ...report.arbitrations.map((line) => `- ${line}`));
    if (report.warnings.length) lines.push("", "## Warnings", ...report.warnings.map((line) => `- ${line}`));
    if (report.unresolved) lines.push("", "## Still failing", "```", report.unresolved.slice(0, 3_000), "```");
    lines.push("", "## Files", ...report.files.map((file) => `- \`${file.path}\``));
    if (report.applied) lines.push("", "The files were written to the project.");
    else if (report.draftDirectory) lines.push("", `Nothing was written to the project. The files are saved in \`${report.draftDirectory}/\`.`);
    lines.push("", `Models: architect \`${models.architect.model}\` (scout \`${models.scout.model}\`), tests \`${models.tester.model}\`, code \`${models.implementer.model}\`, fixes \`${models.fixer.model}\`.`);
    return lines.join("\n");
  }

  private headline(report: RunReport, mode: RunMode): string {
    if (report.status === "green") return `# Built, tests green${report.applied ? "" : " (not applied)"}`;
    if (report.status === "red") return "# Not finished: tests still failing";
    return mode === "design" ? "# Design ready: skeleton and tests written, nothing implemented" : "# Design ready";
  }
}
