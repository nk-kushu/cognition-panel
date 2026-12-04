import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ProcessTestRunner } from "../src/execution/ProcessTestRunner";
import { PatternCatalog } from "../src/knowledge/PatternCatalog";
import { PromptLibrary } from "../src/knowledge/PromptLibrary";
import { LanguageRegistry } from "../src/languages/LanguageRegistry";
import { OopCoder } from "../src/OopCoder";
import { DEFAULT_SETTINGS, type RunMode, type RunSettings } from "../src/pipeline/RunSettings";
import { ProjectScanner } from "../src/workspace/ProjectScanner";
import {
  BLUEPRINT, blueprintUsing, CALCULATOR_RIGHT, CALCULATOR_TEST, DISCOUNT_RIGHT, DISCOUNT_TEST, DISCOUNT_WRONG, SKELETON, VACUOUS_TEST,
} from "./fixtures/PriceProject";
import { files, ScriptedModel } from "./fixtures/ScriptedModel";
import { TempProject } from "./fixtures/TempProject";

let project: TempProject;
beforeEach(async () => {
  project = await TempProject.create();
});
afterEach(() => project.dispose());

function settings(mode: RunMode, overrides: Partial<RunSettings> = {}): RunSettings {
  return { ...DEFAULT_SETTINGS, mode, parallelism: 1, ...overrides };
}

/** A model that has been told the whole design, the tests and the first implementation. */
function scriptedUntilImplementation(): ScriptedModel {
  return new ScriptedModel()
    .on("Choose files to read", '{"files": []}')
    .on("Design", JSON.stringify(BLUEPRINT))
    .on("Skeleton", SKELETON)
    .on("Tests for PercentageDiscount", files({ "tests/PercentageDiscount.test.ts": DISCOUNT_TEST }))
    .on("Tests for PriceCalculator", files({ "tests/PriceCalculator.test.ts": CALCULATOR_TEST }));
}

async function run(model: ScriptedModel, mode: RunMode, overrides: Partial<RunSettings> = {}, attached: string[] = []) {
  const events: string[] = [];
  const report = await new OopCoder({
    model,
    runner: new ProcessTestRunner(),
    library: new PromptLibrary(PatternCatalog.default()),
    languages: LanguageRegistry.default(),
    scanner: new ProjectScanner(),
  }).run({
    task: "A price calculator with a pluggable discount.",
    workspace: project.root,
    settings: settings(mode, overrides),
    signal: new AbortController().signal,
    attached,
    scope: "app demo",
    observer: { stage: (name) => events.push(name), info: (message) => events.push(`  ${message}`) },
  });
  return { report, events };
}

/** A project with existing code the new design builds on, and credentials that no model may see. */
async function projectWithExistingCode() {
  await project.dispose();
  project = await TempProject.create({
    "package.json": '{ "name": "demo", "type": "module" }',
    "src/Money.ts": "export class Money { constructor(readonly cents: number) {} }\n",
    ".env": "SECRET_TOKEN=abc123\n",
    "config/secrets.json": '{ "token": "abc123" }\n',
  });
}

describe("OopCoder, end to end with real test processes", () => {
  it("designs, writes tests against the skeleton, implements, fixes a failure and writes the files", async () => {
    const model = scriptedUntilImplementation()
      .on("Implement PercentageDiscount", files({ "src/PercentageDiscount.ts": DISCOUNT_WRONG }))
      .on("Implement PriceCalculator", files({ "src/PriceCalculator.ts": CALCULATOR_RIGHT }))
      .on("Fix PercentageDiscount", files({ "src/PercentageDiscount.ts": DISCOUNT_RIGHT }));

    const { report, events } = await run(model, "build");

    assert.equal(report.status, "green", String(report.unresolved));
    assert.ok(report.applied);
    assert.deepEqual(report.rounds.map((round) => round.passed), [false, true]);
    assert.deepEqual(report.rounds[0]!.failing, ["PercentageDiscount"]);
    assert.deepEqual(report.fixes, { PercentageDiscount: 1 });

    // Strong model plans and writes the skeleton; light models write tests, code and fixes.
    const roles = Object.fromEntries(model.calls.map((call) => [call.label, call.role]));
    assert.deepEqual(roles, {
      "Choose files to read": "scout",
      Design: "architect",
      Skeleton: "architect",
      "Tests for PercentageDiscount": "tester",
      "Tests for PriceCalculator": "tester",
      "Implement PercentageDiscount": "implementer",
      "Implement PriceCalculator": "implementer",
      "Fix PercentageDiscount": "fixer",
    });
    // Tests exist before any implementation is requested.
    const labels = model.labels();
    assert.ok(labels.indexOf("Tests for PriceCalculator") < labels.indexOf("Implement PercentageDiscount"));
    // Light models never see an implementation: only the skeleton of the component and what it imports.
    const implement = model.calls.find((call) => call.label === "Implement PriceCalculator")!;
    assert.match(implement.user, /NOT_IMPLEMENTED: PriceCalculator\.total/);
    assert.doesNotMatch(implement.user, /return amount \* this\.percent/);

    assert.equal(await project.read("src/PercentageDiscount.ts"), `${DISCOUNT_RIGHT}\n`);
    assert.deepEqual(await project.list(), [
      "package.json", "src/IDiscount.ts", "src/PercentageDiscount.ts", "src/PriceCalculator.ts",
      "tests/PercentageDiscount.test.ts", "tests/PriceCalculator.test.ts",
    ]);
    assert.deepEqual(events.filter((event) => !event.startsWith(" ")), ["Read the app", "Design", "Skeleton", "Tests first", "Implement", "Test and fix", "Deliver"]);
  });

  it("leaves the project untouched and saves a draft when the tests stay red", async () => {
    const model = scriptedUntilImplementation()
      .on("Implement PercentageDiscount", files({ "src/PercentageDiscount.ts": DISCOUNT_WRONG }))
      .on("Implement PriceCalculator", files({ "src/PriceCalculator.ts": CALCULATOR_RIGHT }))
      .on("Fix PercentageDiscount", files({ "src/PercentageDiscount.ts": DISCOUNT_WRONG.replace("percent / 100", "percent / 50") }))
      .on("Fix PercentageDiscount", files({ "src/PercentageDiscount.ts": DISCOUNT_WRONG }));

    model.on(
      "Arbitrate PercentageDiscount",
      `<analysis>I could not tell.</analysis>\n${files({ "src/PercentageDiscount.ts": DISCOUNT_WRONG })}`,
    );
    const { report } = await run(model, "build", { maxFixRounds: 3 });

    assert.equal(report.status, "red");
    assert.ok(!report.applied);
    assert.match(report.unresolved ?? "", /PercentageDiscount/);
    assert.ok(model.labels().includes("Arbitrate PercentageDiscount"), "a class that keeps failing goes to the strong model");
    // Two light fixes, then the strong model; its file equals the current one, so the loop stops instead of spinning.
    assert.equal(report.rounds.length, 3);
    assert.deepEqual(report.fixes, { PercentageDiscount: 3 });
    assert.ok(report.warnings.some((warning) => warning.startsWith("Stopped early")));
    assert.match(report.arbitrations.join("\n"), /could not tell/);
    const draft = report.draftDirectory!;
    assert.deepEqual(await project.list(), [
      `${draft}/src/IDiscount.ts`,
      `${draft}/src/PercentageDiscount.ts`,
      `${draft}/src/PriceCalculator.ts`,
      `${draft}/tests/PercentageDiscount.test.ts`,
      `${draft}/tests/PriceCalculator.test.ts`,
      "package.json",
    ]);
  });

  it("sends a test that passes against the stub back to its writer", async () => {
    const model = new ScriptedModel()
      .on("Choose files to read", '{"files": []}')
      .on("Design", JSON.stringify(BLUEPRINT))
      .on("Skeleton", SKELETON)
      .on("Tests for PercentageDiscount", files({ "tests/PercentageDiscount.test.ts": DISCOUNT_TEST }))
      .on("Tests for PriceCalculator", files({ "tests/PriceCalculator.test.ts": VACUOUS_TEST }), files({ "tests/PriceCalculator.test.ts": CALCULATOR_TEST }));

    const { report } = await run(model, "design");

    const second = model.calls.filter((call) => call.label === "Tests for PriceCalculator")[1]!;
    assert.match(second.user, /pass against the stubs/);
    assert.equal(report.warnings.length, 0);
  });

  it("in design mode stops after the tests and writes nothing implemented", async () => {
    const model = scriptedUntilImplementation();
    const { report } = await run(model, "design");

    assert.equal(report.status, "designed");
    assert.ok(!report.applied);
    assert.ok(!model.labels().some((label) => label.startsWith("Implement")));
    const written = await project.list();
    assert.ok(written.every((file) => file === "package.json" || file.startsWith(".oop-coder/")));
  });

  it("keeps what was written as a draft when the run stops half way", async () => {
    // The scripted model has no reply for the first implementation, as if the provider failed.
    const model = scriptedUntilImplementation();
    await assert.rejects(run(model, "build"), /No scripted reply for "Implement PercentageDiscount"/);
    const written = await project.list();
    assert.ok(written.some((file) => file.startsWith(".oop-coder/") && file.endsWith("src/PriceCalculator.ts")));
    assert.ok(!written.includes("src/PriceCalculator.ts"), "nothing reaches the project itself");
  });

  it("asks the model to correct a skeleton that still contains logic", async () => {
    const logic = SKELETON.replace('throw new Error("NOT_IMPLEMENTED: PriceCalculator.total");', "return 0;");
    const model = new ScriptedModel()
      .on("Choose files to read", '{"files": []}')
      .on("Design", JSON.stringify(BLUEPRINT))
      .on("Skeleton", logic, SKELETON)
      .on("Tests for PercentageDiscount", files({ "tests/PercentageDiscount.test.ts": DISCOUNT_TEST }))
      .on("Tests for PriceCalculator", files({ "tests/PriceCalculator.test.ts": CALCULATOR_TEST }));

    await run(model, "design");

    const second = model.calls.filter((call) => call.label === "Skeleton")[1]!;
    assert.match(second.user, /only 1 stubbed bodies|only 0 stubbed bodies/);
  });

  it("reads the app's files for the design but never a credentials file", async () => {
    await projectWithExistingCode();
    const blueprint = blueprintUsing("src/Money.ts");
    const model = new ScriptedModel()
      .on("Choose files to read", '{"files": ["src/Money.ts"]}')
      .on("Design", JSON.stringify(blueprint))
      .on("Skeleton", SKELETON)
      .on("Tests for PercentageDiscount", files({ "tests/PercentageDiscount.test.ts": DISCOUNT_TEST }))
      .on("Tests for PriceCalculator", files({ "tests/PriceCalculator.test.ts": CALCULATOR_TEST }));

    const { report } = await run(model, "design", {}, [".env", "config/secrets.json"]);

    const scout = model.calls.find((call) => call.label === "Choose files to read")!;
    assert.match(scout.user, /src\/Money\.ts/);
    assert.doesNotMatch(scout.user, /\.env|secrets\.json/, "credentials files are not even listed");
    assert.deepEqual(report.read, ["src/Money.ts"]);
    // The architect, the skeleton writer and the class that imports Money all see it; the others do not.
    for (const label of ["Design", "Skeleton", "Tests for PriceCalculator"]) assert.match(model.calls.find((c) => c.label === label)!.user, /class Money/, label);
    assert.doesNotMatch(model.calls.find((c) => c.label === "Tests for PercentageDiscount")!.user, /class Money/);
    // Nothing a model was sent contains a secret, even though the user attached the files.
    for (const call of model.calls) assert.doesNotMatch(call.user, /abc123|SECRET_TOKEN/, call.label);
    assert.equal(report.warnings.filter((warning) => warning.includes("may hold credentials")).length, 2);
    assert.equal(await project.read("src/Money.ts"), "export class Money { constructor(readonly cents: number) {} }\n");
  });

  it("goes on without extra context when the scout cannot name valid files, and refuses a design that imports an unreadable file", async () => {
    await projectWithExistingCode();
    const scouted = new ScriptedModel().on("Choose files to read", '{"files": [".env"]}', '{"files": ["../../etc/passwd"]}');
    const blueprint = blueprintUsing(".env");
    scouted.on("Design", JSON.stringify(blueprint), JSON.stringify(BLUEPRINT)).on("Skeleton", SKELETON);
    scouted
      .on("Tests for PercentageDiscount", files({ "tests/PercentageDiscount.test.ts": DISCOUNT_TEST }))
      .on("Tests for PriceCalculator", files({ "tests/PriceCalculator.test.ts": CALCULATOR_TEST }));

    const { report } = await run(scouted, "design");

    assert.deepEqual(report.read, []);
    assert.ok(report.warnings.some((warning) => warning.startsWith("No files were chosen to read")));
    const retry = scouted.calls.filter((call) => call.label === "Design")[1]!;
    assert.match(retry.user, /not an existing, readable file/);
  });
});
