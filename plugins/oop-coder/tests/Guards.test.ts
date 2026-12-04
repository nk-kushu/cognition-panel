import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ImplementationGuard, SkeletonGuard } from "../src/agents/guards";
import { BlueprintContract } from "../src/domain/Blueprint";
import { PythonProfile } from "../src/languages/PythonProfile";
import { TypeScriptProfile } from "../src/languages/TypeScriptProfile";
import { ReplyParser } from "../src/protocol/ReplyParser";
import { BLUEPRINT, DISCOUNT_RIGHT, SKELETON } from "./fixtures/PriceProject";

const profile = new TypeScriptProfile();
const blueprint = new BlueprintContract(profile, { maxComponents: 8, existingFiles: new Set() }).parse(BLUEPRINT);
const skeleton = ReplyParser.files(SKELETON);

describe("SkeletonGuard", () => {
  const guard = new SkeletonGuard(profile);

  it("accepts a hollow skeleton", () => {
    assert.deepEqual(guard.check(blueprint, skeleton), []);
  });

  it("reports missing and unexpected files, a missing contract and bodies with logic", () => {
    const [first, second, third] = skeleton;
    assert.match(guard.check(blueprint, [first!, second!]).join("\n"), /Missing file src\/PriceCalculator\.ts/);
    assert.match(guard.check(blueprint, [...skeleton, { path: "tests/x.test.ts", content: "x" }]).join("\n"), /Unexpected file/);
    const noContract = { ...second!, content: second!.content.replace(" implements IDiscount", "") };
    assert.match(guard.check(blueprint, [first!, noContract, third!]).join("\n"), /must implement IDiscount/);
    const logic = { ...third!, content: third!.content.replace(/throw new Error\("NOT_IMPLEMENTED[^;]*;/, "return 0;") };
    assert.match(guard.check(blueprint, [first!, second!, logic]).join("\n"), /only 0 stubbed bodies/);
  });
});

describe("ImplementationGuard", () => {
  const guard = new ImplementationGuard(profile);
  const component = blueprint.components[1]!;
  const stub = skeleton.find((file) => file.path === component.path)!.content;

  it("accepts a complete implementation with the same declarations", () => {
    assert.deepEqual(guard.check(component, stub, DISCOUNT_RIGHT), []);
  });

  it("rejects leftover stubs, a changed header, a renamed class and a missing method", () => {
    assert.match(guard.check(component, stub, stub).join("\n"), /stub is still in the file/);
    assert.match(guard.check(component, stub, DISCOUNT_RIGHT.replace(" implements IDiscount", "")).join("\n"), /header of PercentageDiscount changed/);
    assert.match(guard.check(component, stub, DISCOUNT_RIGHT.replace("PercentageDiscount", "Other")).join("\n"), /declaration PercentageDiscount was removed/);
    assert.match(guard.check(component, stub, DISCOUNT_RIGHT.replaceAll("apply", "compute")).join("\n"), /method apply is missing/);
  });
});

describe("language profiles", () => {
  it("TypeScript reads exported names and class headers", () => {
    const declarations = profile.declarations("export abstract class A<T> extends B implements C {\n}\nexport interface IX { }\nexport function f() {}");
    assert.deepEqual(declarations.names, ["A", "IX", "f"]);
    assert.equal(declarations.headers.get("A"), "A<T> extends B implements C");
  });

  it("Python reads classes and functions and its stub raises the marker", () => {
    const python = new PythonProfile();
    const declarations = python.declarations("class Repo(ABC):\n    def get(self): ...\ndef helper(): ...\n");
    assert.deepEqual(declarations.names, ["Repo", "helper"]);
    assert.equal(declarations.headers.get("Repo"), "Repo(ABC)");
    assert.match(python.stubStatement("Repo", "get"), /NOT_IMPLEMENTED: Repo\.get/);
    assert.ok(python.isTestPath("tests/test_repo.py") && python.isTestPath("repo_test.py") && !python.isTestPath("repo.py"));
  });

  it("picks the test runner the project already uses", () => {
    const withVitest = { root: "/", files: ["package.json"], linkedDirs: [], samples: [], packageJson: { devDependencies: { vitest: "^3" } } };
    assert.deepEqual(profile.testCommand(withVitest, ["a.test.ts"]).argv.slice(0, 4), ["npx", "--no-install", "vitest", "run"]);
    const bare = { ...withVitest, packageJson: {} };
    assert.equal(profile.testCommand(bare, ["a.test.ts"]).argv[1], "--experimental-strip-types");
  });
});
