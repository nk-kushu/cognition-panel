import { randomUUID } from "node:crypto";
import { CoderError } from "./errors";
import { ArbiterAgent, ArchitectAgent, FixerAgent, ImplementerAgent, ScoutAgent, SkeletonAgent, TestWriterAgent, type AgentContext } from "./agents/Agents";
import type { ITestRunner } from "./execution/ITestRunner";
import type { PromptLibrary } from "./knowledge/PromptLibrary";
import type { LanguageRegistry } from "./languages/LanguageRegistry";
import type { IModelClient } from "./models/IModelClient";
import { Pipeline } from "./pipeline/Pipeline";
import { RunContext, type IRunObserver, type Services } from "./pipeline/RunContext";
import { RunReport } from "./pipeline/RunReport";
import type { RunSettings } from "./pipeline/RunSettings";
import { AppFiles } from "./workspace/AppFiles";
import type { ProjectScanner } from "./workspace/ProjectScanner";
import { StagingArea } from "./workspace/StagingArea";
import { DraftStore, WorkspaceApplier } from "./workspace/WorkspaceApplier";

export type OopCoderDependencies = Readonly<{
  model: IModelClient;
  runner: ITestRunner;
  library: PromptLibrary;
  languages: LanguageRegistry;
  scanner: ProjectScanner;
}>;

export type OopCoderRun = Readonly<{
  task: string;
  workspace: string;
  settings: RunSettings;
  observer: IRunObserver;
  signal: AbortSignal;
  /** App-relative files the user attached to the message. */
  attached?: readonly string[];
  /** Names where the run may read and write, for the report. */
  scope?: string;
}>;

/**
 * The composition root of one run: scans the project, stages a copy, wires the agents to the chosen language and runs the
 * pipeline for the requested mode. The staged copy is always removed; the project changes only in the deliver stage.
 */
export class OopCoder {
  constructor(private readonly deps: OopCoderDependencies) {}

  async run(request: OopCoderRun): Promise<RunReport> {
    const snapshot = await this.deps.scanner.scan(request.workspace);
    const profile = this.deps.languages.select(snapshot, request.settings.language);
    const files = await AppFiles.open(snapshot.root, snapshot.files);
    const context: AgentContext = { profile, snapshot, readable: new Set(files.readable()) };
    const report = new RunReport();
    report.scope = request.scope ?? "";
    const staging = await StagingArea.create(snapshot);
    try {
      const run = new RunContext(
        request.task,
        request.settings,
        snapshot,
        profile,
        staging,
        this.services(context, snapshot.root, files),
        request.observer,
        request.signal,
        report,
        request.attached ?? [],
      );
      try {
        await Pipeline.forMode(request.settings.mode).run(run);
      } catch (error) {
        throw await this.keepWork(run, error);
      }
    } finally {
      await staging.dispose();
    }
    return report;
  }

  /** A run that stops half way (provider down, tests cannot start) still leaves what it wrote as a draft the user can read. */
  private async keepWork(run: RunContext, error: unknown): Promise<unknown> {
    const files = run.staging.generated();
    if (files.length === 0 || run.signal.aborted) return error;
    try {
      const directory = await run.services.drafts.save(files);
      return error instanceof CoderError ? new (error.constructor as new (message: string) => CoderError)(`${error.message} The work so far is saved in ${directory}/.`) : error;
    } catch {
      return error;
    }
  }

  private services(context: AgentContext, root: string, files: AppFiles): Services {
    const { model, library, runner } = this.deps;
    return {
      scout: new ScoutAgent(model, library),
      architect: new ArchitectAgent(model, library, context),
      skeleton: new SkeletonAgent(model, library, context),
      tester: new TestWriterAgent(model, library, context),
      implementer: new ImplementerAgent(model, library, context),
      fixer: new FixerAgent(model, library, context),
      arbiter: new ArbiterAgent(model, library, context),
      runner,
      files,
      applier: new WorkspaceApplier(root),
      drafts: new DraftStore(root, randomUUID().slice(0, 8)),
    };
  }
}
