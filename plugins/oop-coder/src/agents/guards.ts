import type { Blueprint, ComponentSpec } from "../domain/Blueprint";
import type { ILanguageProfile } from "../languages/ILanguageProfile";
import type { GeneratedFile } from "../protocol/ReplyParser";

export const MAX_FILE_CHARS = 64_000;

/**
 * Checks the skeleton the architect returned: exactly the planned files, every declaration present, and every concrete
 * method an empty stub. The checks are textual, so they catch the ordinary mistakes (a missing class, a body with logic left in it)
 * rather than prove the code correct; the tests do that.
 */
export class SkeletonGuard {
  constructor(private readonly profile: ILanguageProfile) {}

  check(blueprint: Blueprint, files: readonly GeneratedFile[]): string[] {
    const issues: string[] = [];
    const expected = new Map(blueprint.components.map((component) => [component.path, component]));
    const returned = new Map(files.map((file) => [file.path, file.content]));
    for (const path of expected.keys()) if (!returned.has(path)) issues.push(`Missing file ${path}.`);
    for (const path of returned.keys()) if (!expected.has(path)) issues.push(`Unexpected file ${path}: return only the planned source files, no tests.`);
    for (const [path, component] of expected) {
      const content = returned.get(path);
      if (content !== undefined) issues.push(...this.component(component, content));
    }
    return issues;
  }

  private component(component: ComponentSpec, content: string): string[] {
    const issues: string[] = [];
    const where = component.path;
    if (content.length > MAX_FILE_CHARS) issues.push(`${where} is too large for a skeleton.`);
    const declarations = this.profile.declarations(content);
    if (!declarations.names.includes(component.name)) issues.push(`${where} must declare ${component.name}.`);
    for (const method of component.methods)
      if (!new RegExp(`\\b${method.name}\\b`).test(content)) issues.push(`${where}: ${component.name} is missing the method ${method.name}.`);
    const header = declarations.headers.get(component.name) ?? "";
    for (const contract of component.implements) if (!header.includes(contract)) issues.push(`${where}: ${component.name} must implement ${contract}.`);
    if (component.extends && !header.includes(component.extends)) issues.push(`${where}: ${component.name} must extend ${component.extends}.`);
    if (component.kind === "class") {
      const stubs = content.split(this.profile.stubMarker).length - 1;
      if (stubs < component.methods.length)
        issues.push(
          `${where}: ${component.name} has ${component.methods.length} methods but only ${stubs} stubbed bodies. ` +
            `Every method body must be exactly ${this.profile.stubStatement(component.name, "method")}`,
        );
    }
    return issues;
  }
}

/** Checks a finished file against its skeleton: nothing left unimplemented and no declaration changed. */
export class ImplementationGuard {
  constructor(private readonly profile: ILanguageProfile) {}

  check(component: ComponentSpec, skeleton: string, candidate: string): string[] {
    const issues: string[] = [];
    if (candidate.length > MAX_FILE_CHARS) issues.push(`The file is larger than ${MAX_FILE_CHARS} characters. Write a smaller, simpler class.`);
    if (candidate.includes(this.profile.stubMarker)) issues.push(`A ${this.profile.stubMarker} stub is still in the file. Implement every method.`);
    const before = this.profile.declarations(skeleton);
    const after = this.profile.declarations(candidate);
    for (const name of before.names) if (!after.names.includes(name)) issues.push(`The declaration ${name} was removed or renamed. Keep it exactly.`);
    for (const [name, header] of before.headers)
      if (after.headers.get(name) !== header) issues.push(`The header of ${name} changed. It must stay: ${header}`);
    for (const method of component.methods)
      if (!new RegExp(`\\b${method.name}\\b`).test(candidate)) issues.push(`The method ${method.name} is missing.`);
    return issues;
  }
}
