import type { Declarations, ILanguageProfile, TestCommand } from "./ILanguageProfile";
import type { ProjectSnapshot } from "../workspace/ProjectScanner";

export class PythonProfile implements ILanguageProfile {
  readonly id = "python" as const;
  readonly stubMarker = "NOT_IMPLEMENTED";

  isSourcePath(path: string): boolean {
    return /\.py$/.test(path) && !this.isTestPath(path);
  }

  isTestPath(path: string): boolean {
    return /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(path);
  }

  stubStatement(owner: string, member: string): string {
    return `raise NotImplementedError("NOT_IMPLEMENTED: ${owner}.${member}")`;
  }

  detect(snapshot: ProjectSnapshot): boolean {
    return (
      snapshot.files.some((file) => ["pyproject.toml", "requirements.txt", "setup.py", "pytest.ini"].includes(file)) ||
      snapshot.files.some((file) => file.endsWith(".py"))
    );
  }

  styleNotes(): readonly string[] {
    return [
      "Language: Python 3.10+ with type hints on every signature.",
      "Interfaces are `abc.ABC` classes with `@abstractmethod`, or `typing.Protocol`. Name them `IName` only if the project already does.",
      "Receive collaborators through `__init__`; no module-level mutable state, no `import`-time side effects.",
      "Use `@dataclass(frozen=True)` for value objects and raise typed exceptions, never return error strings.",
      "Tests use pytest: plain `assert`, fixtures for setup, hand-written fakes for collaborators. Import project modules as the existing tests do.",
      "Every directory of generated modules needs an `__init__.py` only if the project's other packages have one.",
    ];
  }

  testCommand(_snapshot: ProjectSnapshot, testFiles: readonly string[]): TestCommand {
    return {
      argv: ["python3", "-m", "pytest", "-q", "--tb=short", "-p", "no:cacheprovider", ...testFiles],
      env: { PYTHONPATH: ".", PYTHONDONTWRITEBYTECODE: "1" },
    };
  }

  staticCheck(): TestCommand | undefined {
    return undefined;
  }

  declarations(content: string): Declarations {
    const names: string[] = [];
    for (const match of content.matchAll(/^(?:class|def|async def)\s+([A-Za-z_]\w*)/gm)) names.push(match[1]!);
    const headers = new Map<string, string>();
    for (const match of content.matchAll(/^class\s+([A-Za-z_]\w*)\s*(\([^)]*\))?\s*:/gm))
      headers.set(match[1]!, `${match[1]}${match[2] ?? ""}`.replace(/\s+/g, " ").trim());
    return { names, headers };
  }
}
