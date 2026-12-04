import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ExploreAgent, IntentAgent, type IAppReader } from "../src/ask/ExploreAgent";
import { PatternCatalog } from "../src/knowledge/PatternCatalog";
import { PromptLibrary } from "../src/knowledge/PromptLibrary";
import { ConfigurationError, RunFailure } from "../src/errors";
import { AppBrowser } from "../src/workspace/AppBrowser";
import { ScriptedModel } from "./fixtures/ScriptedModel";
import { TempProject } from "./fixtures/TempProject";

const library = new PromptLibrary(PatternCatalog.default());
const signal = new AbortController().signal;
const action = (value: object) => JSON.stringify(value);

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const task of cleanup.splice(0)) await task();
});

describe("ExploreAgent", () => {
  it("lists, reads and answers from what it saw, through the real read-only browser", async () => {
    const app = await TempProject.create({ "src/Money.ts": "export class Money {}\n", "src/Cart.ts": "export class Cart {}\n", ".env": "TOKEN=abc123\n" });
    cleanup.push(() => app.dispose());
    const model = new ScriptedModel()
      .on("Explore 1", action({ action: "list", path: "" }))
      .on("Explore 2", action({ action: "list", path: "src" }))
      .on("Explore 3", action({ action: "read", paths: ["src/Money.ts", ".env"] }))
      .on("Explore 4", action({ action: "answer", text: "`Money` is a class in `src/Money.ts`." }));
    const progress: string[] = [];

    const answer = await new ExploreAgent(model, library, await AppBrowser.open(app.root)).answer({ question: "What is Money?", conversation: [] }, signal, (m) => void progress.push(m));

    assert.equal(answer, "`Money` is a class in `src/Money.ts`.");
    assert.deepEqual(progress, ["  Listing .", "  Listing src", "  Reading src/Money.ts, .env"]);
    // The model got the real listing and file, and the credentials file came back refused, never its content.
    const fourth = model.calls[3]!.user;
    assert.match(fourth, /`Cart\.ts`/);
    assert.match(fourth, /export class Money/);
    assert.match(fourth, /Refused: this file may hold credentials/);
    for (const call of model.calls) assert.doesNotMatch(call.user, /abc123/);
    assert.ok(model.calls.every((call) => call.role === "scout"));
  });

  it("takes plain prose as the answer, and feeds a refused path back instead of failing", async () => {
    const reader: IAppReader = { list: async () => "", read: async () => { throw new ConfigurationError("nope.ts does not exist in the app."); } };
    const prose = new ScriptedModel().on("Explore 1", "Hello! Ask me about the files.");
    assert.equal(await new ExploreAgent(prose, library, reader).answer({ question: "hi", conversation: [] }, signal, () => {}), "Hello! Ask me about the files.");

    const model = new ScriptedModel().on("Explore 1", action({ action: "read", paths: ["nope.ts"] })).on("Explore 2", action({ action: "answer", text: "There is no nope.ts." }));
    await new ExploreAgent(model, library, reader).answer({ question: "q", conversation: [] }, signal, () => {});
    assert.match(model.calls[1]!.user, /Error: nope\.ts does not exist/);
  });

  it("remembers the chat so far, and makes the model answer when its steps are spent", async () => {
    const reader: IAppReader = { list: async () => "- `a.ts`", read: async () => "" };
    const model = new ScriptedModel()
      .on("Explore 1", action({ action: "list", path: "" }))
      .on("Explore 2", action({ action: "list", path: "" }))
      .on("Explore 3", action({ action: "answer", text: "Only a.ts." }));
    const answer = await new ExploreAgent(model, library, reader, { maxSteps: 2, maxResultChars: 100, maxTotalChars: 1000 }).answer(
      { question: "and now?", conversation: [{ role: "user", text: "list files" }, { role: "agent", text: "a.ts" }] },
      signal,
      () => {},
    );
    assert.equal(answer, "Only a.ts.");
    assert.match(model.calls[0]!.user, /User: list files[\s\S]*Assistant: a\.ts[\s\S]*and now\?/);
    assert.match(model.calls[2]!.user, /No steps are left/);
  });

  it("gives up with a clear error when the model never follows the format or never stops exploring", async () => {
    const reader: IAppReader = { list: async () => "x", read: async () => "x" };
    const garbage = new ScriptedModel().on("Explore 1", '{ "action": "dance" }').on("Explore 2", '{ "action": "read" }').on("Explore 3", '{ "oops": 1 }');
    await assert.rejects(new ExploreAgent(garbage, library, reader).answer({ question: "q", conversation: [] }, signal, () => {}), RunFailure);

    const endless = new ScriptedModel();
    for (let i = 1; i <= 3; i++) endless.on(`Explore ${i}`, action({ action: "list", path: "" }));
    await assert.rejects(
      new ExploreAgent(endless, library, reader, { maxSteps: 2, maxResultChars: 100, maxTotalChars: 1000 }).answer({ question: "q", conversation: [] }, signal, () => {}),
      /kept exploring/,
    );
  });
});

describe("IntentAgent", () => {
  it("separates questions from tasks and sends doubt to a question", async () => {
    const model = new ScriptedModel().on("Understand the request", '{"intent": "question"}', '```json\n{"intent": "build"}\n```', '{"intent": "maybe"}', '{"intent": "question"}');
    const intent = new IntentAgent(model, library);
    assert.equal(await intent.run({ message: "какви файлове има", conversation: [] }, signal), "question");
    assert.equal(await intent.run({ message: "add a cache class", conversation: [] }, signal), "build");
    assert.equal(await intent.run({ message: "hm", conversation: [] }, signal), "question", "an invalid answer is corrected once");
    assert.match(model.calls[3]!.user, /Your reply was rejected[\s\S]*must be "question" or "build"/);
  });
});
