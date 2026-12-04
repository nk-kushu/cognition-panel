import type { DesignInput, FixInput, ImplementInput, ScoutInput, SkeletonInput, TestInput, Verdict } from "../agents/Agents";
import type { IAgent } from "../agents/RoleAgent";
import type { Blueprint } from "../domain/Blueprint";
import type { ITestRunner } from "../execution/ITestRunner";
import type { ILanguageProfile } from "../languages/ILanguageProfile";
import type { GeneratedFile } from "../protocol/ReplyParser";
import type { AppFiles, ReadFile } from "../workspace/AppFiles";
import type { ProjectSnapshot } from "../workspace/ProjectScanner";
import type { StagingArea } from "../workspace/StagingArea";
import type { DraftStore, WorkspaceApplier } from "../workspace/WorkspaceApplier";
import type { RunReport } from "./RunReport";
import type { RunSettings } from "./RunSettings";

/** Where a run tells the user what it is doing. */
export interface IRunObserver {
  stage(name: string): void;
  info(message: string): void;
}

/** Every collaborator of the pipeline, injected: stages never construct their own. */
export type Services = Readonly<{
  scout: IAgent<ScoutInput, string[]>;
  architect: IAgent<DesignInput, Blueprint>;
  skeleton: IAgent<SkeletonInput, GeneratedFile[]>;
  tester: IAgent<TestInput, GeneratedFile>;
  implementer: IAgent<ImplementInput, GeneratedFile>;
  fixer: IAgent<FixInput, GeneratedFile>;
  arbiter: IAgent<FixInput, Verdict>;
  runner: ITestRunner;
  /** Read-only access to the app's own files: the only way a model sees them. */
  files: AppFiles;
  applier: WorkspaceApplier;
  drafts: DraftStore;
}>;

/** The shared state one run's stages read and write, in the order they run. */
export class RunContext {
  blueprint: Blueprint | undefined;
  /** Source text by path: first the skeleton, then each implementation as it is written or fixed. */
  readonly sources = new Map<string, string>();
  /** The skeleton as the architect wrote it: the fixed contract the guards compare against. */
  readonly skeletons = new Map<string, string>();
  readonly tests = new Map<string, string>();
  /** App files read for this task: attached by the user or chosen by the scout. */
  readFiles: readonly ReadFile[] = [];
  /** Content of the existing files the design imports (`usesExisting`), by path. */
  readonly existing = new Map<string, string>();

  constructor(
    readonly task: string,
    readonly settings: RunSettings,
    readonly snapshot: ProjectSnapshot,
    readonly profile: ILanguageProfile,
    readonly staging: StagingArea,
    readonly services: Services,
    readonly observer: IRunObserver,
    readonly signal: AbortSignal,
    readonly report: RunReport,
    /** App-relative files the user attached to the message. */
    readonly attached: readonly string[] = [],
  ) {}

  get design(): Blueprint {
    if (!this.blueprint) throw new Error("The design stage has not run.");
    return this.blueprint;
  }
}
