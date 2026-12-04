import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BlueprintContract, DependencyGraph } from "../src/domain/Blueprint";
import { ProtocolError } from "../src/errors";
import { TypeScriptProfile } from "../src/languages/TypeScriptProfile";
import { BLUEPRINT } from "./fixtures/PriceProject";

const contract = (existing: string[] = [], maxComponents = 8) =>
  new BlueprintContract(new TypeScriptProfile(), { maxComponents, existingFiles: new Set(existing) });

function issuesOf(raw: unknown, existing: string[] = []): string {
  try {
    contract(existing).parse(raw);
  } catch (error) {
    if (error instanceof ProtocolError) return error.issues.join("\n");
    throw error;
  }
  return "";
}

type Fields = Record<string, unknown>;
// A mutable copy of the fixture, typed loosely so each test can break one field.
const clone = () => structuredClone(BLUEPRINT) as unknown as { components: [Fields, Fields, Fields] };

describe("BlueprintContract", () => {
  it("accepts a sound design", () => {
    const blueprint = contract().parse(BLUEPRINT);
    assert.equal(blueprint.components.length, 3);
    assert.equal(blueprint.language, "typescript");
    assert.deepEqual(blueprint.patterns[0]!.components, ["discount", "percentage"]);
  });

  it("rejects paths of existing project files: the agent only creates files", () => {
    assert.match(issuesOf(BLUEPRINT, ["src/IDiscount.ts"]), /already exists/);
  });

  it("requires tests for concrete classes only, and a source and a test path of the right kind", () => {
    const noTest = clone();
    delete noTest.components[1].testPath;
    assert.match(issuesOf(noTest), /testPath is required/);
    const interfaceWithTest = clone();
    interfaceWithTest.components[0].testPath = "tests/IDiscount.test.ts";
    assert.match(issuesOf(interfaceWithTest), /only concrete classes/);
    const wrongPath = clone();
    wrongPath.components[1].path = "src/PercentageDiscount.py";
    assert.match(issuesOf(wrongPath), /typescript source file/);
  });

  it("rejects cycles and unknown references with advice to use an interface", () => {
    const cyclic = clone();
    cyclic.components[1].dependsOn = ["calculator"];
    cyclic.components[2].dependsOn = ["percentage"];
    assert.match(issuesOf(cyclic), /cycle.*percentage → calculator → percentage|cycle.*calculator → percentage → calculator/);
    const unknown = clone();
    unknown.components[1].dependsOn = ["nothing"];
    unknown.components[1].implements = ["INothing"];
    const issues = issuesOf(unknown);
    assert.match(issues, /unknown component "nothing"/);
    assert.match(issues, /implements "INothing"/);
  });

  it("bounds the size of the design and refuses unsafe or duplicate paths", () => {
    assert.throws(() => contract([], 2).parse(BLUEPRINT), /at most 2 components/);
    const unsafe = clone();
    unsafe.components[0].path = "../outside.ts";
    assert.match(issuesOf(unsafe), /inside the project/);
    const duplicate = clone();
    duplicate.components[2].path = duplicate.components[1].path;
    assert.match(issuesOf(duplicate), /Two components use the file/);
  });
});

describe("DependencyGraph", () => {
  it("lists what a component imports, directly and indirectly", () => {
    const blueprint = contract().parse(BLUEPRINT);
    const graph = new DependencyGraph(blueprint.components);
    assert.deepEqual(graph.closure("calculator").map((component) => component.id), ["discount"]);
    assert.deepEqual(graph.closure("discount"), []);
    assert.equal(graph.findCycle(), undefined);
  });
});
