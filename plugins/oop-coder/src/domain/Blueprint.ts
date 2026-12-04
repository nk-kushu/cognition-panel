import { ProtocolError } from "../errors";
import { SafePath } from "../workspace/SafePath";
import type { ILanguageProfile } from "../languages/ILanguageProfile";

export const COMPONENT_KINDS = ["interface", "abstract-class", "class", "enum", "type"] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

export type MethodSpec = Readonly<{ name: string; signature: string; description: string }>;

/** One class, interface or type of the design: one source file, and for classes one test file. */
export type ComponentSpec = Readonly<{
  id: string;
  kind: ComponentKind;
  name: string;
  path: string;
  /** Present for every concrete class: the tests are written against its public contract. */
  testPath: string | undefined;
  responsibility: string;
  /** Components whose declarations this one imports. Cycles are rejected: break them with an interface. */
  dependsOn: readonly string[];
  implements: readonly string[];
  extends: string | undefined;
  /** Files that already exist in the app and that this component imports. They are shown to the models read-only and never changed. */
  usesExisting: readonly string[];
  /** The design pattern this component plays a part in, if any. */
  pattern: string | undefined;
  methods: readonly MethodSpec[];
}>;

export type PatternUse = Readonly<{ name: string; rationale: string; components: readonly string[] }>;

/** The design the strong model commits to before any code exists. */
export type Blueprint = Readonly<{
  summary: string;
  language: string;
  patterns: readonly PatternUse[];
  components: readonly ComponentSpec[];
}>;

export type BlueprintLimits = Readonly<{
  maxComponents: number;
  existingFiles: ReadonlySet<string>;
  /** The existing files a model may be shown; a `usesExisting` entry outside it is refused. Defaults to all of `existingFiles`. */
  readableFiles?: ReadonlySet<string>;
}>;

/** Turns the architect's JSON into a validated Blueprint; every defect becomes an issue the architect can correct. */
export class BlueprintContract {
  constructor(
    private readonly profile: ILanguageProfile,
    private readonly limits: BlueprintLimits,
  ) {}

  parse(raw: unknown): Blueprint {
    const issues: string[] = [];
    const root = asRecord(raw);
    if (!root) throw new ProtocolError(["The blueprint must be a JSON object."]);
    const summary = text(root.summary);
    if (!summary) issues.push("summary is required.");
    const rawComponents = Array.isArray(root.components) ? root.components : [];
    if (rawComponents.length === 0) issues.push("components must list at least one component.");
    if (rawComponents.length > this.limits.maxComponents)
      issues.push(`Design at most ${this.limits.maxComponents} components; this has ${rawComponents.length}. Split the task or narrow it.`);

    const components = rawComponents.slice(0, this.limits.maxComponents).map((item, index) => this.component(item, index, issues));
    const valid = components.filter((component): component is ComponentSpec => component !== undefined);
    this.checkReferences(valid, issues);
    const cycle = new DependencyGraph(valid).findCycle();
    if (cycle) issues.push(`Components depend on each other in a cycle (${cycle.join(" → ")}). Break it with an interface (Dependency Inversion).`);
    if (!valid.some((component) => component.kind === "class")) issues.push("The design needs at least one concrete class to implement and test.");
    if (issues.length) throw new ProtocolError(issues);

    return {
      summary,
      language: this.profile.id,
      patterns: (Array.isArray(root.patterns) ? root.patterns : []).flatMap((item) => {
        const pattern = asRecord(item);
        const name = text(pattern?.name);
        if (!pattern || !name) return [];
        return [{ name, rationale: text(pattern.rationale), components: strings(pattern.components) }];
      }),
      components: valid,
    };
  }

  private component(item: unknown, index: number, issues: string[]): ComponentSpec | undefined {
    const record = asRecord(item);
    const where = `components[${index}]`;
    if (!record) {
      issues.push(`${where} must be an object.`);
      return undefined;
    }
    const before = issues.length;
    const id = text(record.id);
    const name = text(record.name);
    const kind = text(record.kind) as ComponentKind;
    if (!/^[a-z][a-z0-9-]{0,40}$/.test(id)) issues.push(`${where}.id must be lowercase letters, digits and hyphens.`);
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,60}$/.test(name)) issues.push(`${where}.name must be a valid identifier.`);
    if (!COMPONENT_KINDS.includes(kind)) issues.push(`${where}.kind must be one of ${COMPONENT_KINDS.join(", ")}.`);

    const source = this.path(record.path, `${where}.path`, issues, (value) => this.profile.isSourcePath(value), `a ${this.profile.id} source file`);
    const rawTest = text(record.testPath);
    const testPath = rawTest ? this.path(rawTest, `${where}.testPath`, issues, (value) => this.profile.isTestPath(value), "a test file") : undefined;
    if (kind === "class" && !testPath) issues.push(`${where} is a concrete class, so testPath is required.`);
    if (kind !== "class" && testPath) issues.push(`${where}: only concrete classes have a testPath.`);

    const methods = (Array.isArray(record.methods) ? record.methods : []).map((method, i) => this.method(method, `${where}.methods[${i}]`, issues));
    const named = methods.filter((method): method is MethodSpec => method !== undefined);
    if (kind === "class" && named.length === 0) issues.push(`${where} is a class with no methods; give it behavior or drop it.`);
    if (issues.length > before) return undefined;
    return {
      id,
      kind,
      name,
      path: source!,
      testPath,
      responsibility: text(record.responsibility),
      dependsOn: strings(record.dependsOn),
      implements: strings(record.implements),
      extends: text(record.extends) || undefined,
      usesExisting: this.existing(record.usesExisting, where, issues),
      pattern: text(record.pattern) || undefined,
      methods: named,
    };
  }

  private existing(raw: unknown, where: string, issues: string[]): string[] {
    const readable = this.limits.readableFiles ?? this.limits.existingFiles;
    return strings(raw).filter((file) => {
      if (readable.has(file)) return true;
      issues.push(`${where}.usesExisting "${file}" is not an existing, readable file of the app. List only files from the project file list.`);
      return false;
    });
  }

  private method(item: unknown, where: string, issues: string[]): MethodSpec | undefined {
    const record = asRecord(item);
    const name = text(record?.name);
    const signature = text(record?.signature);
    if (!record || !/^[A-Za-z_][A-Za-z0-9_]{0,60}$/.test(name) || !signature) {
      issues.push(`${where} needs a name and a full signature.`);
      return undefined;
    }
    return { name, signature, description: text(record.description) };
  }

  private path(raw: unknown, where: string, issues: string[], accepts: (path: string) => boolean, what: string): string | undefined {
    try {
      const normalized = SafePath.normalize(text(raw));
      if (!accepts(normalized)) issues.push(`${where} "${normalized}" must be ${what}.`);
      else if (this.limits.existingFiles.has(normalized))
        issues.push(`${where} "${normalized}" already exists. This agent only creates new files; choose another path.`);
      else return normalized;
    } catch (error) {
      issues.push(`${where}: ${(error as ProtocolError).issues.join(" ")}`);
    }
    return undefined;
  }

  private checkReferences(components: readonly ComponentSpec[], issues: string[]): void {
    const ids = new Set<string>();
    const names = new Set<string>();
    const paths = new Set<string>();
    for (const component of components) {
      if (ids.has(component.id)) issues.push(`Duplicate component id ${component.id}.`);
      if (names.has(component.name)) issues.push(`Duplicate component name ${component.name}.`);
      for (const file of [component.path, component.testPath]) {
        if (!file) continue;
        if (paths.has(file)) issues.push(`Two components use the file ${file}.`);
        paths.add(file);
      }
      ids.add(component.id);
      names.add(component.name);
    }
    for (const component of components) {
      for (const dependency of component.dependsOn)
        if (!ids.has(dependency)) issues.push(`${component.id} depends on unknown component "${dependency}".`);
      if (component.dependsOn.includes(component.id)) issues.push(`${component.id} depends on itself.`);
      for (const contract of component.implements)
        if (!names.has(contract)) issues.push(`${component.id} implements "${contract}", which is not a component. Use a component name.`);
    }
  }
}

/** The dependency graph of a design. A cycle between classes is a design defect, so it is reported, not worked around. */
export class DependencyGraph {
  constructor(private readonly components: readonly ComponentSpec[]) {}

  findCycle(): string[] | undefined {
    const byId = new Map(this.components.map((component) => [component.id, component]));
    const state = new Map<string, "visiting" | "done">();
    const stack: string[] = [];
    const visit = (id: string): string[] | undefined => {
      if (state.get(id) === "done") return undefined;
      if (state.get(id) === "visiting") return [...stack.slice(stack.indexOf(id)), id];
      state.set(id, "visiting");
      stack.push(id);
      for (const next of byId.get(id)?.dependsOn ?? []) {
        if (!byId.has(next)) continue;
        const cycle = visit(next);
        if (cycle) return cycle;
      }
      stack.pop();
      state.set(id, "done");
      return undefined;
    };
    for (const component of this.components) {
      const cycle = visit(component.id);
      if (cycle) return cycle;
    }
    return undefined;
  }

  /** The components `id` imports, directly and indirectly: what an implementer must see to write against them. */
  closure(id: string): ComponentSpec[] {
    const byId = new Map(this.components.map((component) => [component.id, component]));
    const seen = new Set<string>();
    const visit = (current: string): void => {
      for (const next of byId.get(current)?.dependsOn ?? []) {
        if (seen.has(next) || !byId.has(next)) continue;
        seen.add(next);
        visit(next);
      }
    };
    visit(id);
    return [...seen].map((dependency) => byId.get(dependency)!);
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim()) : [];
}
