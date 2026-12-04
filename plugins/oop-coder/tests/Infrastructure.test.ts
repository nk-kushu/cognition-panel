import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { CommandParser } from "../src/CommandParser";
import { ProcessTestRunner } from "../src/execution/ProcessTestRunner";
import { PatternCatalog } from "../src/knowledge/PatternCatalog";
import { mapLimit } from "../src/pipeline/mapLimit";
import { ProjectScanner } from "../src/workspace/ProjectScanner";
import { StagingArea } from "../src/workspace/StagingArea";
import { WorkspaceApplier } from "../src/workspace/WorkspaceApplier";
import { TempProject } from "./fixtures/TempProject";

const signal = () => new AbortController().signal;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const task of cleanup.splice(0)) await task();
});
async function project(files: Record<string, string>) {
  const made = await TempProject.create(files);
  cleanup.push(() => made.dispose());
  return made;
}

describe("ProcessTestRunner", () => {
  const runner = new ProcessTestRunner({ timeoutMs: 1_500, maxOutputBytes: 2_000 }, { PATH: process.env.PATH, OPENROUTER_API_KEY: "sk-secret", HOME: "/h" });

  it("reports the exit code and output, and never passes secrets to the child", async () => {
    const result = await runner.run({ argv: [process.execPath, "-e", "console.log('key=' + process.env.OPENROUTER_API_KEY, process.env.HOME, process.env.CI); process.exit(3)"] }, process.cwd(), signal());
    assert.equal(result.exitCode, 3);
    assert.match(result.output, /key=undefined \/h 1/);
  });

  it("kills a command that runs too long and keeps the start and end of a long output", async () => {
    const slow = await runner.run({ argv: [process.execPath, "-e", "setInterval(() => {}, 1000)"] }, process.cwd(), signal());
    assert.ok(slow.timedOut);
    const long = await runner.run({ argv: [process.execPath, "-e", "console.log('HEAD'); console.log('x'.repeat(20000)); console.log('TAIL')"] }, process.cwd(), signal());
    assert.match(long.output, /HEAD/);
    assert.match(long.output, /TAIL/);
    assert.match(long.output, /bytes of output omitted/);
  });

  it("says when the command cannot start", async () => {
    const result = await runner.run({ argv: ["definitely-not-a-program"] }, process.cwd(), signal());
    assert.ok(result.launchError);
  });
});

describe("workspace", () => {
  it("stages a copy, links dependencies and never overwrites a project file", async () => {
    const real = await project({ "package.json": "{}", "src/old.ts": "old", "node_modules/dep/index.js": "dep", "dist/skip.js": "x" });
    const snapshot = await new ProjectScanner().scan(real.root);
    assert.deepEqual(snapshot.files, ["package.json", "src/old.ts"]);
    assert.deepEqual(snapshot.linkedDirs, ["node_modules"]);

    const staging = await StagingArea.create(snapshot);
    cleanup.push(() => staging.dispose());
    assert.equal(await fs.readFile(path.join(staging.root, "src/old.ts"), "utf8"), "old");
    assert.equal(await fs.readFile(path.join(staging.root, "node_modules/dep/index.js"), "utf8"), "dep");
    await staging.write({ path: "src/new.ts", content: "new" });
    await assert.rejects(staging.write({ path: "src/old.ts", content: "changed" }), /existing project file/);
    assert.equal(await real.read("src/new.ts"), undefined, "the project is untouched until delivery");
    assert.deepEqual(staging.generated(), [{ path: "src/new.ts", content: "new" }]);
  });

  it("applies new files all or nothing", async () => {
    const real = await project({ "a.txt": "keep" });
    const applier = new WorkspaceApplier(real.root);
    await applier.apply([{ path: "x/one.ts", content: "1" }, { path: "x/two.ts", content: "2" }]);
    assert.deepEqual(await real.list(), ["a.txt", "x/one.ts", "x/two.ts"]);
    await assert.rejects(applier.apply([{ path: "y/fresh.ts", content: "f" }, { path: "a.txt", content: "overwrite" }]), /appeared in the project/);
    assert.equal(await real.read("a.txt"), "keep");
    assert.equal(await real.read("y/fresh.ts"), undefined);
  });

  it("refuses a project too large to stage", async () => {
    const real = await project({ "a.ts": "1", "b.ts": "2", "c.ts": "3" });
    await assert.rejects(new ProjectScanner({ maxFiles: 2, maxFileBytes: 100, maxTotalBytes: 1000 }).scan(real.root), /too large/);
  });
});

describe("CommandParser", () => {
  const parser = new CommandParser();

  it("picks the mode from the slash command and defaults to a build", () => {
    assert.deepEqual(parser.parse("/design a cache"), { kind: "run", mode: "design", task: "a cache" });
    assert.deepEqual(parser.parse("/BUILD\na cache"), { kind: "run", mode: "build", task: "a cache" });
  });

  it("leaves text without a command to a model to classify, and /ask is always a question", () => {
    assert.deepEqual(parser.parse("какви файлове има в проекта"), { kind: "text", text: "какви файлове има в проекта" });
    assert.deepEqual(parser.parse("/ask where is login?"), { kind: "ask", question: "where is login?" });
    assert.throws(() => parser.parse("/ask"), /Ask something/);
    assert.throws(() => parser.parse("   "), /Write a question/);
    assert.throws(() => parser.parse("x".repeat(8_001)), /longer than 8000/);
  });

  it("treats /files and /read as looking at the app, not as a task", () => {
    assert.deepEqual(parser.parse("/files"), { kind: "files", folder: "" });
    assert.deepEqual(parser.parse("/files  src/domain "), { kind: "files", folder: "src/domain" });
    assert.deepEqual(parser.parse("/read a.ts  b/c.ts:10-20"), { kind: "read", paths: ["a.ts", "b/c.ts:10-20"] });
    assert.deepEqual(parser.parse("/read"), { kind: "read", paths: [] });
  });

  it("rejects an unknown command and an empty task", () => {
    assert.throws(() => parser.parse("/plan x"), /Unknown command/);
    assert.throws(() => parser.parse("/build"), /Describe what to build/);
  });

  it("matches the commands declared in the plugin manifest, which the chat reads without running the plugin", async () => {
    const manifest = JSON.parse(await fs.readFile(new URL("../kushex-plugin.json", import.meta.url), "utf8"));
    const declared = manifest.agents[0].commands.map((command: { name: string }) => command.name).sort();
    assert.deepEqual(declared, Object.keys(CommandParser.COMMANDS).sort());
  });
});

describe("mapLimit and PatternCatalog", () => {
  it("never runs more than the limit at once and keeps the order", async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return n * 2;
    });
    assert.deepEqual(out, [2, 4, 6, 8, 10]);
    assert.equal(peak, 2);
  });

  it("stops starting work after the first failure", async () => {
    const started: number[] = [];
    await assert.rejects(
      mapLimit([1, 2, 3, 4], 1, async (n) => {
        started.push(n);
        if (n === 2) throw new Error("boom");
      }),
      /boom/,
    );
    assert.deepEqual(started, [1, 2]);
  });

  it("knows the classic patterns and the SOLID principles", () => {
    const catalog = PatternCatalog.default();
    assert.ok(catalog.names().length >= 20);
    assert.equal(catalog.find("strategy")?.name, "Strategy");
    assert.match(catalog.renderPrinciples(), /Single Responsibility.*Dependency Inversion/s);
    assert.match(catalog.renderPatterns(), /Repository: .* Use when .* Avoid when/);
  });
});
