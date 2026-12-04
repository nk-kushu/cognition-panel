import type { ComponentBrief } from "../agents/Agents";
import type { ComponentSpec } from "../domain/Blueprint";
import { DependencyGraph } from "../domain/Blueprint";
import { passed, type ProcessResult } from "../execution/ITestRunner";
import { FailureLocator } from "../execution/FailureLocator";
import { RunnerProblem } from "../execution/RunnerProblem";
import { RunFailure } from "../errors";
import type { GeneratedFile } from "../protocol/ReplyParser";
import type { IStage } from "./IStage";
import { mapLimit } from "./mapLimit";
import type { RunContext } from "./RunContext";

function classes(context: RunContext): ComponentSpec[] {
  return context.design.components.filter((component) => component.kind === "class");
}

/** What a light model may see: the skeleton of the component and of everything it imports, never other work in progress. */
function brief(context: RunContext, component: ComponentSpec): ComponentBrief {
  const visible = [component, ...new DependencyGraph(context.design.components).closure(component.id)];
  return {
    component,
    blueprint: context.design,
    skeletons: new Map(visible.map((item) => [item.path, context.skeletons.get(item.path) ?? ""])),
    existing: new Map(component.usesExisting.flatMap((file) => (context.existing.has(file) ? [[file, context.existing.get(file)!] as const] : []))),
  };
}

async function write(context: RunContext, file: GeneratedFile): Promise<void> {
  await context.staging.write(file);
}

// ── 0. Read the app ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The most files the scout may pick; attached files come on top of these. */
export const MAX_SCOUTED_FILES = 6;
const MAX_CANDIDATES = 400;

/**
 * Reads the part of the app the task depends on, read-only: the files the user attached, and a few a light model chooses from the
 * file list. Credentials files are never offered or read. Nothing here changes the app.
 */
export class ContextStage implements IStage {
  readonly name = "Read the app";

  async run(context: RunContext): Promise<void> {
    const { files, scout } = context.services;
    const attached: string[] = [];
    for (const path of context.attached) {
      const reason = files.refusal(path);
      if (reason) context.report.warn(`Not read: ${reason}.`);
      else attached.push(path);
    }

    const candidates = files
      .readable()
      .filter((file) => !attached.includes(file))
      .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
      .slice(0, MAX_CANDIDATES);
    let chosen: string[] = [];
    if (candidates.length > 0) {
      try {
        chosen = await scout.run({ task: context.task, candidates, limit: MAX_SCOUTED_FILES }, context.signal);
      } catch (error) {
        // Reading is a help, not a requirement: without the scout the architect still has the file list and the manifests.
        if (!(error instanceof RunFailure)) throw error;
        context.report.warn(`No files were chosen to read: ${error.message}`);
      }
    }
    const { files: read, skipped } = await files.readMany([...attached, ...chosen]);
    for (const path of skipped) context.report.warn(`Not read: ${path} (unreadable or over the reading budget).`);
    context.readFiles = read;
    context.report.read = read.map((file) => file.path);
    for (const file of read) context.existing.set(file.path, file.content);
    context.observer.info(read.length ? `Read ${read.map((file) => file.path).join(", ")}` : "No existing files needed");
  }
}

// ── 1. Plan ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The strong model designs the object model: components, interfaces, patterns, dependencies. */
export class DesignStage implements IStage {
  readonly name = "Design";

  async run(context: RunContext): Promise<void> {
    const blueprint = await context.services.architect.run(
      { task: context.task, maxComponents: context.settings.maxComponents, existing: context.readFiles },
      context.signal,
    );
    context.blueprint = blueprint;
    context.report.blueprint = blueprint;
    const patterns = blueprint.patterns.map((pattern) => pattern.name).join(", ") || "none";
    context.observer.info(`${blueprint.components.length} components (${patterns}), language ${blueprint.language}`);
  }
}

// ── 2. Hollow skeleton ───────────────────────────────────────────────────────────────────────────────────────────────

/** The strong model writes every class and interface with empty, stubbed bodies. */
export class SkeletonStage implements IStage {
  readonly name = "Skeleton";

  async run(context: RunContext): Promise<void> {
    // The code the design imports must be in front of everyone who writes against it; the app's files are read, never changed.
    for (const path of new Set(context.design.components.flatMap((component) => component.usesExisting))) {
      if (context.existing.has(path)) continue;
      const file = await context.services.files.read(path);
      if (file) context.existing.set(path, file.content);
      else context.report.warn(`The design imports ${path}, which could not be read.`);
    }
    const files = await context.services.skeleton.run({ blueprint: context.design, existing: context.existing }, context.signal);
    for (const file of files) {
      await write(context, file);
      context.skeletons.set(file.path, file.content);
      context.sources.set(file.path, file.content);
    }
    context.observer.info(`${files.length} skeleton files`);
  }
}

// ── 3. Tests first ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Light models write each class's tests from the skeleton alone. Every test file is then run against the stubs and must fail
 * with the stub's marker: a test that passes against a stub asserts nothing, and one that fails for any other reason is broken.
 */
export class TestFirstStage implements IStage {
  readonly name = "Tests first";

  async run(context: RunContext): Promise<void> {
    await mapLimit(classes(context), context.settings.parallelism, async (component) => {
      let feedback: string | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        const file = await context.services.tester.run({ ...brief(context, component), ...(feedback ? { feedback } : {}) }, context.signal);
        await write(context, file);
        context.tests.set(file.path, file.content);
        feedback = await this.redCheck(context, component);
        if (!feedback) {
          context.observer.info(`${component.name}: tests fail against the skeleton, as they should`);
          return;
        }
      }
      context.report.warn(`The tests of ${component.name} are weak or broken: ${feedback}`);
    });
  }

  /** Undefined when the tests are properly red; otherwise what is wrong with them. */
  private async redCheck(context: RunContext, component: ComponentSpec): Promise<string | undefined> {
    const command = context.profile.testCommand(context.snapshot, [component.testPath!]);
    const result = await context.services.runner.run(command, context.staging.root, context.signal);
    const problem = RunnerProblem.detect(result.output, result.exitCode, result.launchError);
    if (problem) throw new RunFailure(`Cannot verify tests: ${problem}. Install the project's test dependencies, then run again.`);
    if (passed(result)) return "They pass against the stubs, so they assert nothing. Call the methods under test and assert their results.";
    if (result.timedOut) return "They hang. Remove anything that waits.";
    if (result.output.includes(context.profile.stubMarker)) return undefined;
    return `They fail for a reason other than the stubs (a syntax, import or setup error in the test itself):\n${FailureLocator.excerpt(result.output, 2_500)}`;
  }
}

// ── 4. Implementation ────────────────────────────────────────────────────────────────────────────────────────────────

/** Light models fill in every class against its skeleton and tests, in parallel: each needs only declarations. */
export class ImplementStage implements IStage {
  readonly name = "Implement";

  async run(context: RunContext): Promise<void> {
    await mapLimit(classes(context), context.settings.parallelism, async (component) => {
      try {
        const file = await context.services.implementer.run(
          { ...brief(context, component), tests: context.tests.get(component.testPath!) ?? "" },
          context.signal,
        );
        await write(context, file);
        context.sources.set(file.path, file.content);
        context.observer.info(`${component.name} implemented`);
      } catch (error) {
        // A class that could not be written stays a stub; the fix loop gets another chance at it. Provider failures still stop the run.
        if (!(error instanceof RunFailure)) throw error;
        context.report.warn(`${component.name} could not be implemented on the first pass: ${error.message}`);
      }
    });
  }
}

// ── 5. Test and fix ──────────────────────────────────────────────────────────────────────────────────────────────────

type Check = Readonly<{ passed: boolean; output: string; durationMs: number }>;

/**
 * Runs the tests, then a type check, and repairs the classes they point at. A class goes to a light fixer first; one that keeps
 * failing is handed to the strong model, which may correct the test when the test contradicts the contract. The loop is bounded
 * by `maxFixRounds` and stops early when a round changes nothing.
 */
export class VerifyStage implements IStage {
  readonly name = "Test and fix";

  async run(context: RunContext): Promise<void> {
    const attempts = new Map<string, number>();
    const targetsOf = classes(context);
    const locator = new FailureLocator(context.design.components);
    for (let round = 0; ; round++) {
      const check = await this.check(context);
      context.report.rounds.push({
        round,
        passed: check.passed,
        failing: check.passed ? [] : locator.locate(check.output).map((component) => component.name),
        durationMs: check.durationMs,
      });
      if (check.passed) {
        context.report.status = "green";
        context.report.unresolved = undefined;
        context.observer.info(round === 0 ? "All tests pass" : `All tests pass after ${round} fix round${round === 1 ? "" : "s"}`);
        return;
      }
      context.report.unresolved = FailureLocator.excerpt(check.output);
      if (round >= context.settings.maxFixRounds) break;

      const located = locator.locate(check.output);
      const targets = (located.length ? located : targetsOf).slice(0, 6);
      context.observer.info(`Round ${round + 1}: fixing ${targets.map((component) => component.name).join(", ")}`);
      const changed = await mapLimit(targets, context.settings.parallelism, (component) => this.fix(context, component, check.output, attempts));
      if (!changed.some(Boolean)) {
        context.report.warn("Stopped early: a fix round changed nothing.");
        break;
      }
    }
    context.report.status = "red";
  }

  private async check(context: RunContext): Promise<Check> {
    const testFiles = classes(context).map((component) => component.testPath!);
    const command = context.profile.testCommand(context.snapshot, testFiles);
    const tests = await context.services.runner.run(command, context.staging.root, context.signal);
    const problem = RunnerProblem.detect(tests.output, tests.exitCode, tests.launchError);
    if (problem) throw new RunFailure(`Cannot run the tests: ${problem}.`);
    if (!passed(tests)) return { passed: false, output: tests.timedOut ? `${tests.output}\nThe tests timed out.` : tests.output, durationMs: tests.durationMs };

    // The tests are green; a type error in generated files is still a defect, one in the project's own files is not ours.
    const check = context.profile.staticCheck(context.snapshot);
    if (!check) return { passed: true, output: "", durationMs: tests.durationMs };
    const generated = context.staging.generated().map((file) => file.path);
    const typed: ProcessResult = await context.services.runner.run(check, context.staging.root, context.signal);
    if (typed.launchError || RunnerProblem.detect(typed.output, typed.exitCode, undefined)) {
      context.report.warn("The type check could not run, so only the tests were verified.");
      return { passed: true, output: "", durationMs: tests.durationMs + typed.durationMs };
    }
    const own = FailureLocator.linesAbout(typed.output, generated);
    return { passed: own.trim() === "", output: own, durationMs: tests.durationMs + typed.durationMs };
  }

  /** Returns whether the class's files changed. */
  private async fix(context: RunContext, component: ComponentSpec, output: string, attempts: Map<string, number>): Promise<boolean> {
    const attempt = (attempts.get(component.id) ?? 0) + 1;
    attempts.set(component.id, attempt);
    context.report.fixes[component.name] = attempt;
    const source = context.sources.get(component.path) ?? "";
    const tests = context.tests.get(component.testPath!) ?? "";
    const input = { ...brief(context, component), source, tests, failure: FailureLocator.excerpt(output), attempt };

    try {
      if (attempt <= context.settings.arbiterAfter) return this.apply(context, [await context.services.fixer.run(input, context.signal)]);
      const verdict = await context.services.arbiter.run(input, context.signal);
      if (verdict.changedTests) context.report.arbitrations.push(`${component.name}: the architect corrected the test. ${verdict.analysis}`.trim());
      else if (verdict.analysis) context.report.arbitrations.push(`${component.name}: ${verdict.analysis}`);
      return await this.apply(context, verdict.files);
    } catch (error) {
      // A model that cannot produce a valid fix leaves the class as it is; provider failures still stop the run.
      if (!(error instanceof RunFailure)) throw error;
      context.report.warn(`${component.name}: ${error.message}`);
      return false;
    }
  }

  private async apply(context: RunContext, files: readonly GeneratedFile[]): Promise<boolean> {
    let changed = false;
    for (const file of files) {
      const isTest = context.tests.has(file.path);
      const before = isTest ? context.tests.get(file.path) : context.sources.get(file.path);
      if (before === file.content) continue;
      await write(context, file);
      (isTest ? context.tests : context.sources).set(file.path, file.content);
      changed = true;
    }
    return changed;
  }
}

// ── 6. Deliver ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Green builds are written into the project; everything else is saved as a draft the user can read. */
export class DeliverStage implements IStage {
  readonly name = "Deliver";

  async run(context: RunContext): Promise<void> {
    const files = context.staging.generated();
    context.report.files = files;
    if (context.settings.mode === "build" && context.report.status === "green") {
      await context.services.applier.apply(files);
      context.report.applied = true;
      context.observer.info(`${files.length} files written to the project`);
      return;
    }
    context.report.draftDirectory = await context.services.drafts.save(files);
    context.observer.info(`${files.length} files saved as a draft in ${context.report.draftDirectory}`);
  }
}
