import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { chat } from "../agent";
import { DEFAULT_MODEL_PLAN, MODEL_ROLES } from "../src/models/ModelPlan";
import { BLUEPRINT, CALCULATOR_RIGHT, CALCULATOR_TEST, DISCOUNT_RIGHT, DISCOUNT_TEST, SKELETON } from "./fixtures/PriceProject";
import { files } from "./fixtures/ScriptedModel";

const realFetch = globalThis.fetch;
let appDir: string;
let sent: Array<{ role: string; system: string; user: string; model: string; body: Record<string, unknown> }>;

/** cognition (the app list) and OpenRouter (catalog, key, completions) answered in-process. */
function install(apps: Array<{ id: string; name: string; appDir: string }>) {
  sent = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/local-apps")) return Response.json(apps);
    if (url.endsWith("/models"))
      return Response.json({ data: [...new Set(MODEL_ROLES.map((role) => DEFAULT_MODEL_PLAN[role].model))].map((id) => ({ id, context_length: 100_000 })) });
    if (url.endsWith("/key")) return Response.json({});
    if (!url.endsWith("/chat/completions")) throw new Error(`unexpected request ${url}`);
    const body = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ role: string; content: string }> };
    const system = body.messages.find((m) => m.role === "system")!.content;
    const user = body.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
    sent.push({ role: "", system, user, model: body.model, body });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: answer(system, user) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } });
  }) as typeof fetch;
}

function answer(system: string, user: string): string {
  if (system.startsWith("You decide what a user wants")) return user.includes("price calculator") ? '{"intent": "build"}' : '{"intent": "question"}';
  if (system.startsWith("You answer questions about the files")) {
    if (!user.includes("Result:")) return '{"action": "list", "path": ""}';
    if (!user.includes("export class Money")) return '{"action": "read", "paths": ["src/Money.ts"]}';
    return '{"action": "answer", "text": "The app has `src/Money.ts`, which defines `Money`."}';
  }
  if (system.startsWith("You choose which existing files")) return '{"files": []}';
  if (system.startsWith("You are a senior object-oriented")) return JSON.stringify(BLUEPRINT);
  if (system.includes("HOLLOW SKELETON")) return SKELETON;
  const discount = user.includes("Component PercentageDiscount");
  if (system.startsWith("You write tests FIRST"))
    return discount ? files({ "tests/PercentageDiscount.test.ts": DISCOUNT_TEST }) : files({ "tests/PriceCalculator.test.ts": CALCULATOR_TEST });
  if (system.startsWith("You implement ONE class"))
    return discount ? files({ "src/PercentageDiscount.ts": DISCOUNT_RIGHT }) : files({ "src/PriceCalculator.ts": CALCULATOR_RIGHT });
  throw new Error(`unscripted prompt: ${system.slice(0, 60)}`);
}

beforeEach(async () => {
  // The panel sees the app under /…/cognition/apps/demo-app; cognition records the same folder under its own root.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "oop-chat-"));
  appDir = path.join(root, "cognition", "apps", "demo-app");
  await fs.mkdir(appDir, { recursive: true });
  await fs.writeFile(path.join(appDir, "package.json"), '{ "name": "demo", "type": "module" }');
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await fs.rm(path.resolve(appDir, "../../.."), { recursive: true, force: true });
});

const request = (message: string, configuration: Record<string, unknown>) => {
  const progress: string[] = [];
  let usage: unknown;
  return {
    progress,
    usage: () => usage,
    request: { message, workspace: appDir, signal: new AbortController().signal, configuration, credentials: { openrouter: "sk-test" }, progress: (line: string) => void progress.push(line), usage: (tokens: unknown) => void (usage = tokens) },
  };
};

describe("chat() from an app's chat", () => {
  it("builds inside the app, with each role on its own Chinese model, and reports usage", async () => {
    install([{ id: "app-1", name: "Demo App", appDir: "/Users/me/PersonalProjects/KushiBox/cognition/apps/demo-app" }]);
    const run = request("/build a price calculator with pluggable discounts", { appId: "app-1", appName: "Demo App" });

    const answerText = await chat(run.request);

    assert.match(answerText, /^# Built, tests green/);
    assert.match(answerText, /Worked in app Demo App/);
    assert.ok((await fs.readFile(path.join(appDir, "src/PriceCalculator.ts"), "utf8")).includes("class PriceCalculator"));
    assert.ok(run.progress.includes("App: Demo App (writes stay inside it)"));
    assert.deepEqual(new Set(sent.map((call) => call.model)), new Set([DEFAULT_MODEL_PLAN.architect.model, DEFAULT_MODEL_PLAN.implementer.model]));
    assert.ok(sent.every((call) => (call.body.provider as { zdr?: boolean }).zdr === true));
    assert.equal((run.usage() as { modelCalls: number }).modelCalls, sent.length);
  });

  it("refuses to run before any model call when the chat is open on another folder than the app's", async () => {
    install([{ id: "app-1", name: "Demo App", appDir: "/Users/me/PersonalProjects/KushiBox/cognition/apps/another-app" }]);
    const run = request("/build anything", { appId: "app-1" });

    await assert.rejects(chat(run.request), /only work inside the app's own folder/);
    assert.equal(sent.length, 0);
    assert.deepEqual(await fs.readdir(appDir), ["package.json"]);
  });

  it("lists and reads the app's files on request, without a model or a key, and only inside the app", async () => {
    install([{ id: "app-1", name: "Demo App", appDir: "/Users/me/PersonalProjects/KushiBox/cognition/apps/demo-app" }]);
    await fs.mkdir(path.join(appDir, "src"));
    await fs.writeFile(path.join(appDir, "src/Money.ts"), "export class Money {}\n");
    await fs.writeFile(path.join(appDir, ".env"), "TOKEN=abc123\n");
    const noKey = (message: string) => {
      const run = request(message, { appId: "app-1" });
      return chat({ ...run.request, credentials: {} });
    };

    const listing = await noKey("/files");
    assert.match(listing, /`src\/`/);
    assert.match(listing, /`\.env` · 13 B · credentials, never read/);
    assert.match(await noKey("/files src"), /`Money\.ts`/);
    const shown = await noKey("/read src/Money.ts .env");
    assert.match(shown, /export class Money/);
    assert.doesNotMatch(shown, /abc123/);
    assert.equal(sent.length, 0, "no model call was made");
    await assert.rejects(noKey("/read ../../etc/passwd"), /inside the project/);
    assert.deepEqual((await fs.readdir(appDir)).sort(), [".env", "package.json", "src"], "nothing was written");
  });

  it("answers a plain question in the user's language by looking at the files, without building or writing anything", async () => {
    install([{ id: "app-1", name: "Demo App", appDir: "/Users/me/PersonalProjects/KushiBox/cognition/apps/demo-app" }]);
    await fs.mkdir(path.join(appDir, "src"));
    await fs.writeFile(path.join(appDir, "src/Money.ts"), "export class Money {}\n");
    const run = request("Какви файлове има в проекта", { appId: "app-1" });
    const history = { conversation: [{ role: "user" as const, text: "Какви файлове има в проекта" }] };

    const reply = await chat({ ...run.request, host: history });

    assert.equal(reply, "The app has `src/Money.ts`, which defines `Money`.");
    assert.ok(run.progress.includes("Reading the app to answer"));
    assert.ok(run.progress.includes("  Listing ."));
    assert.ok(run.progress.includes("  Reading src/Money.ts"));
    assert.ok(sent.every((call) => call.model === DEFAULT_MODEL_PLAN.scout.model), "only the light model was used, no architect");
    assert.deepEqual((await fs.readdir(appDir)).sort(), ["package.json", "src"]);
    assert.equal(sent.filter((call) => call.system.includes("HOLLOW SKELETON")).length, 0);
  });

  it("builds from plain text only when the request clearly asks for code", async () => {
    install([{ id: "app-1", name: "Demo App", appDir: "/Users/me/PersonalProjects/KushiBox/cognition/apps/demo-app" }]);
    const reply = await chat(request("Make a price calculator with discounts", { appId: "app-1" }).request);
    assert.match(reply, /^# Built, tests green/);
  });

  it("answers /ask without a classification call", async () => {
    install([{ id: "app-1", name: "Demo App", appDir: "/Users/me/PersonalProjects/KushiBox/cognition/apps/demo-app" }]);
    await fs.mkdir(path.join(appDir, "src"));
    await fs.writeFile(path.join(appDir, "src/Money.ts"), "export class Money {}\n");
    await chat(request("/ask what is Money?", { appId: "app-1" }).request);
    assert.ok(!sent.some((call) => call.system.startsWith("You decide what a user wants")));
  });

  it("does not browse when the chat is open on another folder than the app's", async () => {
    install([{ id: "app-1", name: "Demo App", appDir: "/Users/me/PersonalProjects/KushiBox/cognition/apps/another-app" }]);
    await assert.rejects(chat(request("/files", { appId: "app-1" }).request), /only work inside the app's own folder/);
  });

  it("refuses unknown commands and an empty task without touching the network", async () => {
    install([]);
    await assert.rejects(chat(request("/plan x", {}).request), /Unknown command/);
    await assert.rejects(chat(request("/design", {}).request), /Describe what to build/);
    assert.equal(sent.length, 0);
  });
});
