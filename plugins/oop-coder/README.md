# OOP Coder (agent id `oop-coder`)

An object-oriented coding agent that runs on Chinese models through OpenRouter. It works the way a careful team would:
a strong model designs, light models write, the tests decide.

```text
task ──► DESIGN ──► SKELETON ──► TESTS FIRST ──► IMPLEMENT ──► TEST AND FIX ──► DELIVER
         architect   architect    light model     light model   light → architect   writes files
         blueprint   hollow code  per class,      per class,    bounded rounds      only if green
                                  must fail       in parallel
```

| Stage | Model role | What happens |
| --- | --- | --- |
| Design | `architect` (strong) | Returns a **blueprint**: components (interface, abstract class, class, enum, type), their files, methods with full signatures, dependencies, implemented interfaces and the design pattern each one takes part in. It knows the SOLID/GRASP principles and a catalog of 22 patterns (`src/knowledge/PatternCatalog.ts`). The blueprint is validated in code: no cycles (break them with an interface), no existing files, a test file for every concrete class, at most `maxComponents` components. |
| Skeleton | `architect` | Returns **only the hollow structure**: every interface and class with imports, fields, constructor and method signatures, doc comments that state the contract, and every body replaced by one stub statement (`throw new Error("NOT_IMPLEMENTED: A.b")`). A guard rejects a skeleton with a missing file, class, method, `implements`/`extends`, or a body with logic left in it, and the model is asked again with the exact issues. |
| Tests first | `tester` (light) | One session per class writes its tests from the skeleton alone, with hand-written fakes for collaborators. Each test file is then **run against the stubs and must fail with the stub's marker**. A test that passes asserts nothing; one that fails for another reason is broken. Both go back to the writer once. |
| Implement | `implementer` (light) | One session per class, in parallel: it sees its own skeleton, the declarations it imports and its tests, never anyone else's work. Guard: no stub left, every declaration and class header unchanged. |
| Test and fix | `fixer` (light), then `architect` | Runs the generated tests (and the project's type check, reading only errors in generated files). Failures are routed to the class they name. A class gets `arbiterAfter` light fixes; after that the strong model decides whether the code or the **test** contradicts the documented contract, and may correct the test (reported under "Architect decisions"). Bounded by `maxFixRounds`; stops early when a round changes nothing. |
| Deliver | none | Green: the new files are written into the project, all or nothing. Otherwise (or in `/design`): saved as a draft in `.oop-coder/<run>/`, and the project is untouched. |

The whole run happens in a **staged copy** of the project (`node_modules`/`.venv` are linked, not copied). The agent only
**creates new files**: a blueprint that names an existing file is rejected, and delivery never overwrites anything.
Changing existing code is out of scope for now.

## In cognition's app chat

Cognition's chat for an app runs the `cognition` router, which sends `/design`, `/build` and free text about building code to this agent
(`TARGET_AGENTS` in `plugins/cognition/agent.ts`). The router passes `configuration.appId`, and the chat's folder is the app's folder.

- **Scope.** With an `appId` the run first asks cognition (`GET /local-apps`, `COGNITION_API_URL`) for the app's folder and refuses to start unless
  the chat's folder is exactly that folder, compared from the end because the panel and cognition mount the checkout under different roots
  (`/roots/PersonalProjects/...` against `/Users/me/PersonalProjects/...`). A parent folder, a child folder or a neighbouring app is refused before any model
  call, and so is an unreachable cognition (it fails closed). Opened on a plain project in the panel, the project's folder is the scope.
- **Writing.** New files only, only inside that folder, all or nothing, and never through a symbolic link that leaves it (`RootGuard`). Drafts of a
  failed or `/design` run go to `<app>/.oop-coder/<run>/`. The panel's backend needs that folder writable: `docker/compose.local.yml` mounts
  `cognition/apps` read-write (the rest of the checkout stays read-only); recreate the backend after changing it.
- **Reading.** Read-only, through one reader (`AppFiles`). Before the design a light model (`scout`) picks up to 6 files from the app's file list, and
  files attached to the message are added; the architect and the people writing a component see them (a component sees the files it lists in
  `usesExisting`). Credentials files (`.env*`, keys, `credentials*`, `secrets*`, `.npmrc`) are never listed, read or sent to a model, even when attached;
  links that leave the app are not followed; a file is cut at 16 KB and the whole reading at 60 KB.

## Commands

Text without a command is a task for a full `/build`, so use the commands below to look at the app without starting a run.

| Command | Does |
| --- | --- |
| `/build <task>` (default) | The full run. |
| `/files [folder]` | Lists the app's folder (default: its root): folders first, then files with sizes. Read-only, **no model and no key needed**. |
| `/read <file>[:from-to] …` | Shows up to 5 files, or a line range such as `src/a.ts:10-40`. Read-only, no model. Credentials files, binaries, links and anything outside the app are refused. |
| `/design <task>` | Design, skeleton and failing tests only, saved under `.oop-coder/<run>/`. Use it to review the structure before paying for the implementation. |

## Models

Chinese models only: every role is checked against `CHINESE_MODEL_VENDORS` (`deepseek`, `qwen`, `moonshotai`, `z-ai`, `minimax`, …)
and a model from any other vendor is refused. Defaults are in `src/models/ModelPlan.ts`:

| Role | Used for | Default |
| --- | --- | --- |
| `architect` | design, skeleton, arbitration | `moonshotai/kimi-k3` |
| `scout` | choosing which app files to read | `deepseek/deepseek-v4.1-flash` |
| `tester` | tests | `deepseek/deepseek-v4.1-flash` |
| `implementer` | method bodies | `deepseek/deepseek-v4.1-flash` |
| `fixer` | repairs | `deepseek/deepseek-v4-flash-0731` |

Override a role with `OOP_CODER_<ROLE>_MODEL` (server environment) or per run with `configuration.models`, for example
`{ "architect": "qwen/qwen3-max", "fixer": { "model": "z-ai/glm-4.6", "reasoning": "high" } }`. Every id is checked against the
OpenRouter catalog before the first paid call, so a retired id fails at once with the role and the setting to change.
Requests set `zdr: true` and `data_collection: "deny"` (same policy as the other plugins).

The key is the one saved in **Settings → OpenRouter** (`oop-coder` is in `AGENTS_WITH_PROVIDER_CREDENTIALS`), else `OPENROUTER_API_KEY`.

## Settings (`configuration.settings`)

| Key | Default | Range | Meaning |
| --- | --- | --- | --- |
| `maxComponents` | 8 | 1-16 | Largest design the architect may return. |
| `maxFixRounds` | 4 | 0-8 | Test-and-fix rounds after the first test run. |
| `arbiterAfter` | 2 | 0-8 | Light fixes of one class before the strong model decides. |
| `parallelism` | 3 | 1-6 | Model calls and test processes at once. |
| `language` | auto | `typescript`, `python` | Otherwise detected from the project. |

## Languages

A language is an `ILanguageProfile` (`src/languages/`): file conventions, the stub statement, how declarations are read, the test and
type-check commands. TypeScript (vitest, jest, `node:test` with tsx or Node's type stripping, chosen from `package.json`) and
Python (pytest) are included. Add a language by writing a profile and registering it in `LanguageRegistry.default()`.

## Running generated code

Tests run as processes **without a shell**, with a timeout and a capped output, and only a small allowlist of environment variables
(the OpenRouter key never reaches them). There is **no network or filesystem sandbox** here: generated code runs with the
backend's permissions, like every plugin agent. In Docker that is the backend container; do not use this agent on a
checkout you would not run code from. The project's test tooling must already be installed (`npx --no-install` is used); a missing
tool is reported as such instead of being "fixed" in a loop.

## Layout

```text
agent.ts                 entry: chat(request)
src/OopCoder.ts          composition root of one run
src/pipeline/            IStage, the stages, Pipeline, RunContext (shared state), RunSettings, RunReport
src/agents/              RoleAgent (template method) and the six role agents; guards.ts
src/domain/Blueprint.ts  the design, its validation, DependencyGraph
src/knowledge/           PatternCatalog (principles and patterns as data), PromptLibrary (the role prompts)
src/languages/           ILanguageProfile, TypeScriptProfile, PythonProfile, LanguageRegistry
src/models/              ModelPlan, IModelClient, OpenRouterClient, UsageMeter
src/execution/           ITestRunner, ProcessTestRunner, FailureLocator, RunnerProblem
src/scope/               AppScopeResolver: which folder this run may touch (confirmed with cognition)
src/workspace/           ProjectScanner, AppBrowser (/files and /read), AppFiles (read-only reader for the models), SecretFiles, StagingArea, WorkspaceApplier, DraftStore, RootGuard, SafePath
src/protocol/            ReplyParser (JSON for plans, <file> blocks for code)
```

The patterns it applies to itself: Strategy (`ILanguageProfile`, `IModelClient`, `ITestRunner`), Template Method (`RoleAgent`),
pipeline of stages with a shared context, dependency injection through `OopCoder` and `Services`, and value objects for the plan.

## Tests

```sh
pnpm test:agent:oop-coder        # 69 tests, no network, no paid calls
pnpm typecheck:agent:oop-coder
```

The model is scripted, everything else is real: the end-to-end tests run a TypeScript project through `node --test` in a staged
copy, including a failing implementation that is fixed in a second round and a red run that must leave the project untouched.
Restart Cognition Panel after changing the manifest.

## Not done yet

- Editing existing files (new files only).
- A human approval step on the skeleton (use `/design`, review, then `/build`).
- kushibot debug events and a run that waits for a person; the agent does not use kushibot.
- A browser settings panel (settings come through `configuration`).
