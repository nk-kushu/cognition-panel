import { ConfigurationError } from "../errors";
import type { ProjectSnapshot } from "../workspace/ProjectScanner";
import type { ILanguageProfile } from "./ILanguageProfile";
import { PythonProfile } from "./PythonProfile";
import { TypeScriptProfile } from "./TypeScriptProfile";

/** The languages the agent can build in. The first profile is the fallback for an empty project. */
export class LanguageRegistry {
  constructor(private readonly profiles: readonly ILanguageProfile[]) {
    if (profiles.length === 0) throw new Error("A language registry needs at least one profile.");
  }

  static default(): LanguageRegistry {
    return new LanguageRegistry([new TypeScriptProfile(), new PythonProfile()]);
  }

  /** An explicit choice wins; otherwise the project decides; an empty project gets the first profile. */
  select(snapshot: ProjectSnapshot, requested?: string): ILanguageProfile {
    if (requested) {
      const found = this.profiles.find((profile) => profile.id === requested.toLowerCase());
      if (!found) throw new ConfigurationError(`Unsupported language "${requested}". Supported: ${this.profiles.map((p) => p.id).join(", ")}.`);
      return found;
    }
    return this.profiles.find((profile) => profile.detect(snapshot)) ?? this.profiles[0]!;
  }
}
