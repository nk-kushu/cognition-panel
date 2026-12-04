import { COMPONENT_KINDS, BlueprintContract, DependencyGraph, type Blueprint, type ComponentSpec } from "../domain/Blueprint";
import { ProtocolError } from "../errors";
import type { ILanguageProfile } from "../languages/ILanguageProfile";
import type { PromptLibrary } from "../knowledge/PromptLibrary";
import type { ChatMessage, IModelClient } from "../models/IModelClient";
import { ReplyParser, type GeneratedFile } from "../protocol/ReplyParser";
import type { ProjectSnapshot } from "../workspace/ProjectScanner";
import type { ReadFile } from "../workspace/AppFiles";
import { RoleAgent } from "./RoleAgent";
import { ImplementationGuard, SkeletonGuard } from "./guards";

/** What every agent shares for one run: the language, the project and the design once it exists. */
export type AgentContext = Readonly<{
  profile: ILanguageProfile;
  snapshot: ProjectSnapshot;
  /** The existing files a model may be shown or told to import. */
  readable: ReadonlySet<string>;
}>;

const SCHEMA = `{
  "summary": "one paragraph: the design in plain words",
  "patterns": [{ "name": "Strategy", "rationale": "why it earns its place", "components": ["component-id"] }],
  "components": [{
    "id": "kebab-case-id",
    "kind": "${COMPONENT_KINDS.join(" | ")}",
    "name": "ClassOrInterfaceName",
    "path": "relative/path/of/the/source/file",
    "testPath": "relative/path/of/the/test/file (concrete classes only)",
    "responsibility": "one sentence",
    "dependsOn": ["ids of components this one imports"],
    "implements": ["names of interfaces"],
    "extends": "name of a base class, if any",
    "usesExisting": ["paths of EXISTING app files this component imports (from the project file list only)"],
    "pattern": "pattern this component takes part in, if any",
    "methods": [{ "name": "methodName", "signature": "full declaration with types", "description": "the contract: behavior, errors, edge cases" }]
  }]
}`;

/** Fixed-size view of a file for prompts. */
function fenced(path: string, content: string): string {
  return `<file path="${path}">\n${content.trimEnd()}\n</file>`;
}

// ── Architect: the plan ──────────────────────────────────────────────────────────────────────────────────────────────

export type DesignInput = Readonly<{
  task: string;
  maxComponents: number;
  /** App files already read for this task (attached by the user or chosen by the scout), shown read-only. */
  existing: readonly ReadFile[];
}>;

/** Strong model: turns the task into a validated Blueprint. */
export class ArchitectAgent extends RoleAgent<DesignInput, Blueprint> {
  constructor(
    model: IModelClient,
    private readonly library: PromptLibrary,
    private readonly context: AgentContext,
  ) {
    super(model, "architect");
  }

  protected label(): string {
    return "Design";
  }

  protected messages(input: DesignInput): ChatMessage[] {
    const { snapshot } = this.context;
    const files = snapshot.files.filter((file) => !file.startsWith(".")).slice(0, 300);
    const samples = snapshot.samples.map((sample) => fenced(sample.path, sample.excerpt)).join("\n");
    const existing = input.existing.map((file) => fenced(file.path, `${file.content}${file.truncated ? "\n… (cut)" : ""}`)).join("\n");
    return [
      { role: "system", content: this.library.architect(this.context.profile, snapshot) },
      {
        role: "user",
        content: [
          `Task:\n${input.task}`,
          `Project files (${snapshot.files.length}${files.length < snapshot.files.length ? ", first 300 shown" : ""}):\n${files.join("\n") || "(empty project)"}`,
          samples ? `Samples of the project's manifests and code:\n${samples}` : "",
          existing ? `Existing files of the app that matter for this task (read-only, never to be changed; import them through usesExisting):\n${existing}` : "",
          `Design at most ${input.maxComponents} components.`,
          `Reply with ONE JSON object and nothing else, in this shape:\n${SCHEMA}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ];
  }

  protected parse(reply: string, input: DesignInput): Blueprint {
    return new BlueprintContract(this.context.profile, {
      maxComponents: input.maxComponents,
      existingFiles: new Set(this.context.snapshot.files),
      readableFiles: this.context.readable,
    }).parse(ReplyParser.json(reply));
  }
}

// ── Scout: which existing files to read ──────────────────────────────────────────────────────────────────────────────

export type ScoutInput = Readonly<{ task: string; candidates: readonly string[]; limit: number }>;

/** Light model: picks the few existing files worth reading before the design. It only names paths; code does the reading. */
export class ScoutAgent extends RoleAgent<ScoutInput, string[]> {
  constructor(
    model: IModelClient,
    private readonly library: PromptLibrary,
  ) {
    super(model, "scout", 1);
  }

  protected label(): string {
    return "Choose files to read";
  }

  protected messages(input: ScoutInput): ChatMessage[] {
    return [
      { role: "system", content: this.library.scout(input.limit) },
      { role: "user", content: `Task:\n${input.task}\n\nFiles of the app:\n${input.candidates.join("\n")}\n\nReply with {"files": ["path", ...], "reason": "..."}.` },
    ];
  }

  protected parse(reply: string, input: ScoutInput): string[] {
    const raw = (ReplyParser.json(reply) as { files?: unknown } | null)?.files;
    if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) throw new ProtocolError(['"files" must be an array of paths.']);
    const known = new Set(input.candidates);
    const unknown = raw.filter((file: string) => !known.has(file));
    if (unknown.length) throw new ProtocolError([`Not in the file list: ${unknown.slice(0, 5).join(", ")}. Choose only listed files.`]);
    return [...new Set(raw as string[])].slice(0, input.limit);
  }
}

// ── Architect: the hollow skeleton ───────────────────────────────────────────────────────────────────────────────────

/** Strong model: writes every declaration of the blueprint, with stubbed bodies. */
export type SkeletonInput = Readonly<{ blueprint: Blueprint; existing: ReadonlyMap<string, string> }>;

export class SkeletonAgent extends RoleAgent<SkeletonInput, GeneratedFile[]> {
  private readonly guard: SkeletonGuard;
  constructor(
    model: IModelClient,
    private readonly library: PromptLibrary,
    private readonly context: AgentContext,
  ) {
    super(model, "architect");
    this.guard = new SkeletonGuard(context.profile);
  }

  protected label(): string {
    return "Skeleton";
  }

  protected messages({ blueprint, existing }: SkeletonInput): ChatMessage[] {
    const used = [...existing].map(([path, content]) => fenced(path, content)).join("\n");
    return [
      { role: "system", content: this.library.skeleton(this.context.profile, this.context.snapshot) },
      {
        role: "user",
        content: [
          `Approved blueprint:\n${JSON.stringify(blueprint, null, 2)}`,
          used ? `Existing app code the design imports (read-only, the real API; do not repeat it):\n${used}` : "",
          "Write the hollow skeleton of every component.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ];
  }

  protected parse(reply: string, { blueprint }: SkeletonInput): GeneratedFile[] {
    const files = ReplyParser.files(reply);
    const issues = this.guard.check(blueprint, files);
    if (issues.length) throw new ProtocolError(issues);
    return files;
  }
}

// ── Light models: tests, implementation, fixes ───────────────────────────────────────────────────────────────────────

/** What a light model sees of the rest of the design: declarations only, never someone else's work in progress. */
export type ComponentBrief = Readonly<{
  component: ComponentSpec;
  blueprint: Blueprint;
  /** Skeleton text by path: the component's own and its dependencies'. */
  skeletons: ReadonlyMap<string, string>;
  /** Existing app files the component imports (`usesExisting`), read-only: the real API it must call. */
  existing: ReadonlyMap<string, string>;
}>;

function contractSection(brief: ComponentBrief): string {
  const graph = new DependencyGraph(brief.blueprint.components);
  const dependencies = graph.closure(brief.component.id);
  const own = brief.skeletons.get(brief.component.path) ?? "";
  return [
    `Component ${brief.component.name}: ${brief.component.responsibility}`,
    brief.component.pattern ? `It plays a part in the ${brief.component.pattern} pattern.` : "",
    `Its skeleton:\n${fenced(brief.component.path, own)}`,
    brief.existing.size
      ? `Existing app code it uses (read-only, real API; never change it):\n${[...brief.existing].map(([path, content]) => fenced(path, content)).join("\n")}`
      : "",
    dependencies.length
      ? `Declarations it depends on (read-only):\n${dependencies.map((d) => fenced(d.path, brief.skeletons.get(d.path) ?? "")).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

abstract class SingleFileAgent<Input extends ComponentBrief> extends RoleAgent<Input, GeneratedFile> {
  protected abstract expectedPath(input: Input): string;

  protected check(_file: GeneratedFile, _input: Input): string[] {
    return [];
  }

  protected parse(reply: string, input: Input): GeneratedFile {
    const files = ReplyParser.files(reply);
    const expected = this.expectedPath(input);
    const issues: string[] = [];
    if (files.length !== 1 || files[0]!.path !== expected) issues.push(`Return exactly one file, with the path ${expected}.`);
    const file = files.find((candidate) => candidate.path === expected);
    if (file) issues.push(...this.check(file, input));
    if (issues.length) throw new ProtocolError(issues);
    return file!;
  }
}

export type TestInput = ComponentBrief & Readonly<{ feedback?: string }>;

/** Light model: writes the tests of one class from its skeleton alone, before any implementation exists. */
export class TestWriterAgent extends SingleFileAgent<TestInput> {
  constructor(
    model: IModelClient,
    private readonly library: PromptLibrary,
    private readonly context: AgentContext,
  ) {
    super(model, "tester");
  }

  protected label(input: TestInput): string {
    return `Tests for ${input.component.name}`;
  }

  protected expectedPath(input: TestInput): string {
    return input.component.testPath!;
  }

  protected messages(input: TestInput): ChatMessage[] {
    return [
      { role: "system", content: this.library.tester(this.context.profile, this.context.snapshot) },
      {
        role: "user",
        content: [
          contractSection(input),
          `Write the tests in ${input.component.testPath}.`,
          input.feedback ? `Your previous attempt was not acceptable:\n${input.feedback}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ];
  }

  protected override check(file: GeneratedFile): string[] {
    return file.content.trim().length < 40 ? ["The test file is empty."] : [];
  }
}

export type ImplementInput = ComponentBrief & Readonly<{ tests: string }>;

/** Light model: writes the method bodies of one class so that its tests pass. */
export class ImplementerAgent extends SingleFileAgent<ImplementInput> {
  private readonly guard: ImplementationGuard;
  constructor(
    model: IModelClient,
    private readonly library: PromptLibrary,
    private readonly context: AgentContext,
  ) {
    super(model, "implementer");
    this.guard = new ImplementationGuard(context.profile);
  }

  protected label(input: ImplementInput): string {
    return `Implement ${input.component.name}`;
  }

  protected expectedPath(input: ImplementInput): string {
    return input.component.path;
  }

  protected messages(input: ImplementInput): ChatMessage[] {
    return [
      { role: "system", content: this.library.implementer(this.context.profile, this.context.snapshot) },
      {
        role: "user",
        content: `${contractSection(input)}\n\nThe tests it must pass:\n${fenced(input.component.testPath!, input.tests)}\n\nWrite the complete ${input.component.path}.`,
      },
    ];
  }

  protected override check(file: GeneratedFile, input: ImplementInput): string[] {
    return this.guard.check(input.component, input.skeletons.get(input.component.path) ?? "", file.content);
  }
}

export type FixInput = ComponentBrief &
  Readonly<{
    source: string;
    tests: string;
    failure: string;
    /** 1 for the first fix of this class; the pipeline escalates to the arbiter as it grows. */
    attempt: number;
  }>;

function failureSection(input: FixInput): string {
  return `${contractSection(input)}\n\nCurrent ${input.component.path}:\n${fenced(input.component.path, input.source)}\n\nIts tests:\n${fenced(input.component.testPath!, input.tests)}\n\nFailure output (attempt ${input.attempt}):\n${input.failure}`;
}

/** Light model: repairs one class from the failing output, never touching the tests. */
export class FixerAgent extends SingleFileAgent<FixInput> {
  private readonly guard: ImplementationGuard;
  constructor(
    model: IModelClient,
    private readonly library: PromptLibrary,
    private readonly context: AgentContext,
  ) {
    super(model, "fixer");
    this.guard = new ImplementationGuard(context.profile);
  }

  protected label(input: FixInput): string {
    return `Fix ${input.component.name}`;
  }

  protected expectedPath(input: FixInput): string {
    return input.component.path;
  }

  protected messages(input: FixInput): ChatMessage[] {
    return [
      { role: "system", content: this.library.fixer(this.context.profile, this.context.snapshot) },
      { role: "user", content: `${failureSection(input)}\n\nReturn the corrected ${input.component.path}.` },
    ];
  }

  protected override check(file: GeneratedFile, input: FixInput): string[] {
    return this.guard.check(input.component, input.skeletons.get(input.component.path) ?? "", file.content);
  }
}

/** The files the arbiter chose to change, and why. */
export type Verdict = Readonly<{ analysis: string; files: GeneratedFile[]; changedTests: boolean }>;

/** Strong model: called when a light model could not fix a class; it may correct the test as well as the source. */
export class ArbiterAgent extends RoleAgent<FixInput, Verdict> {
  private readonly guard: ImplementationGuard;
  constructor(
    model: IModelClient,
    private readonly library: PromptLibrary,
    private readonly context: AgentContext,
  ) {
    super(model, "architect");
    this.guard = new ImplementationGuard(context.profile);
  }

  protected label(input: FixInput): string {
    return `Arbitrate ${input.component.name}`;
  }

  protected messages(input: FixInput): ChatMessage[] {
    const { component } = input;
    return [
      { role: "system", content: this.library.arbiter(this.context.profile, this.context.snapshot) },
      { role: "user", content: `${failureSection(input)}\n\nYou may change only ${component.path} and ${component.testPath}.` },
    ];
  }

  protected parse(reply: string, input: FixInput): Verdict {
    const files = ReplyParser.files(reply);
    const allowed = new Set([input.component.path, input.component.testPath!]);
    const issues = files.filter((file) => !allowed.has(file.path)).map((file) => `${file.path} is not yours to change.`);
    const source = files.find((file) => file.path === input.component.path);
    if (source) issues.push(...this.guard.check(input.component, input.skeletons.get(input.component.path) ?? "", source.content));
    if (issues.length) throw new ProtocolError(issues);
    const analysis = /<analysis>([\s\S]*?)<\/analysis>/i.exec(ReplyParser.clean(reply))?.[1]?.trim() ?? "";
    return { analysis, files, changedTests: files.some((file) => file.path === input.component.testPath) };
  }
}
