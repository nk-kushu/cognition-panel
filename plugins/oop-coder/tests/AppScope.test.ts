import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { ConfigurationError, ConflictError } from "../src/errors";
import { AppScopeResolver, CognitionAppDirectory, cognitionApiUrl, type IAppDirectory } from "../src/scope/AppScope";
import { AppFiles } from "../src/workspace/AppFiles";
import { isSecretPath } from "../src/workspace/SecretFiles";
import { DraftStore, WorkspaceApplier } from "../src/workspace/WorkspaceApplier";
import { TempProject } from "./fixtures/TempProject";

const signal = () => new AbortController().signal;
const HOST = "/Users/me/PersonalProjects/KushiBox/cognition/apps/lng-trainer";
const PANEL = "/roots/PersonalProjects/KushiBox/cognition/apps/lng-trainer";
const directory = (apps: Array<{ id: string; name: string; appDir: string }>): IAppDirectory => ({ find: async (id) => apps.find((app) => app.id === id) });

describe("AppScopeResolver", () => {
  const resolver = new AppScopeResolver(directory([{ id: "a1", name: "LNG Trainer", appDir: HOST }]));

  it("accepts the chat's folder when it is the app's folder, under a different mount root", async () => {
    assert.deepEqual(await resolver.resolve({ appId: "a1" }, PANEL, signal()), { appId: "a1", name: "LNG Trainer", root: PANEL });
  });

  it("refuses a parent folder, a child folder, a neighbouring app and an unknown app", async () => {
    for (const workspace of [
      "/roots/PersonalProjects/KushiBox/cognition",
      "/roots/PersonalProjects/KushiBox/cognition/apps",
      `${PANEL}/src`,
      "/roots/PersonalProjects/KushiBox/cognition/apps/other-app",
      "/roots/PersonalProjects/elsewhere/apps/lng-trainer",
    ])
      await assert.rejects(resolver.resolve({ appId: "a1" }, workspace, signal()), /only work inside the app's own folder/, workspace);
    await assert.rejects(resolver.resolve({ appId: "ghost" }, PANEL, signal()), /no app ghost/);
  });

  it("uses the project's folder as the scope when there is no app", async () => {
    assert.deepEqual(await resolver.resolve({}, "/work/demo", signal()), { appId: undefined, name: "demo", root: "/work/demo" });
  });

  it("fails closed when cognition cannot be reached", async () => {
    const down = new AppScopeResolver(new CognitionAppDirectory("http://cognition.invalid/api", async () => { throw new Error("ECONNREFUSED"); }));
    await assert.rejects(down.resolve({ appId: "a1" }, PANEL, signal()), ConfigurationError);
    const broken = new AppScopeResolver(new CognitionAppDirectory("http://x/api", async () => new Response("", { status: 500 })));
    await assert.rejects(broken.resolve({ appId: "a1" }, PANEL, signal()), /HTTP 500/);
  });

  it("reads the cognition API address from the run configuration, then the environment", () => {
    assert.equal(cognitionApiUrl({ cognitionApiUrl: "http://a/api/" }, { COGNITION_API_URL: "http://b/api" }), "http://a/api");
    assert.equal(cognitionApiUrl({}, { COGNITION_API_URL: "http://b/api" }), "http://b/api");
    assert.match(cognitionApiUrl({}, {}), /host\.docker\.internal/);
  });
});

describe("reading the app", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const task of cleanup.splice(0)) await task();
  });
  async function app(files: Record<string, string>) {
    const made = await TempProject.create(files);
    cleanup.push(() => made.dispose());
    return made;
  }

  it("recognises credentials files by name, at any depth", () => {
    for (const file of [".env", ".env.local", "a/.env.production", "id_rsa", "keys/server.pem", "tls/private.key", ".npmrc", "config/credentials.json", "secrets.yml", "svc/service-account-prod.json"])
      assert.ok(isSecretPath(file), file);
    for (const file of ["src/environment.ts", "README.md", "src/keyboard.ts", "package.json"]) assert.ok(!isSecretPath(file), file);
  });

  it("reads listed text files within the budget and says what it refused", async () => {
    const root = await app({ "a.ts": "x".repeat(50), "b.ts": "y".repeat(50), ".env": "K=1", "bin.dat": "a\0b" });
    const files = await AppFiles.open(root.root, ["a.ts", "b.ts", ".env", "bin.dat"], { perFileBytes: 30, totalBytes: 45 });
    assert.deepEqual(files.readable().sort(), ["a.ts", "b.ts", "bin.dat"]);
    const { files: read, skipped } = await files.readMany(["a.ts", "b.ts", ".env", "../x", "bin.dat"]);
    assert.deepEqual(read.map((file) => [file.path, file.content.length, file.truncated]), [["a.ts", 30, true], ["b.ts", 15, true]]);
    assert.deepEqual(skipped, [".env", "../x", "bin.dat"]);
    assert.match(files.refusal(".env")!, /credentials/);
    assert.match(files.refusal("../x")!, /not a path inside the app/);
    assert.match(files.refusal("missing.ts")!, /not a regular file/);
  });

  it("never reads through a symbolic link that leaves the app", async () => {
    const outside = await app({ "outside.txt": "private" });
    const root = await app({ "inside.ts": "ok" });
    await fs.symlink(path.join(outside.root, "outside.txt"), path.join(root.root, "link.ts"));
    // Even if a listing named the link, the real path is outside the app.
    const files = await AppFiles.open(root.root, ["inside.ts", "link.ts"]);
    assert.equal((await files.read("inside.ts"))?.content, "ok");
    assert.equal(await files.read("link.ts"), undefined);
  });
});

describe("writing only inside the app", () => {
  it("refuses to write through a symbolic link that points outside, and leaves the outside untouched", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "oop-coder-outside-"));
    const app = await TempProject.create({ "package.json": "{}" });
    try {
      await fs.symlink(outside, path.join(app.root, "lib"), "dir");
      await assert.rejects(new WorkspaceApplier(app.root).apply([{ path: "src/ok.ts", content: "1" }, { path: "lib/evil.ts", content: "2" }]), ConflictError);
      assert.deepEqual(await fs.readdir(outside), []);
      assert.equal(await app.read("src/ok.ts"), undefined, "nothing is written when one file is refused");

      await fs.symlink(outside, path.join(app.root, ".oop-coder"), "dir");
      await assert.rejects(new DraftStore(app.root, "r1").save([{ path: "a.ts", content: "1" }]), ConflictError);
      assert.deepEqual(await fs.readdir(outside), []);
    } finally {
      await app.dispose();
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});
